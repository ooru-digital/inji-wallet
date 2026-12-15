"""Verification of an ICAO DTC (Type 1 / eMRTD bound) presented over OpenID4VP.

Python standard library plus the `openssl` command-line tool (3.x or later, which reads the
explicit-curve EC keys many CSCAs use). Nothing here logs personal data.

Checks, in the order a border system would make them:
  1. Device proof: a compact JWS (ES256, key in the header) over the verifier's nonce and id
     and the DTC-VC itself, made by the wallet's hardware key for this presentation.
  2. DTC-VC structure: DER DTCContentInfo, ICAO TR "DTC Virtual Component Data Structure and
     PKI Mechanisms" v1.2, eMRTD bound (no DTC signature; SOD, DG1, DG2 present).
  3. Data integrity: each data group's hash equals the one in the SOD (Doc 9303-10/-11).
  4. SOD signature: valid, by the Document Signer certificate inside the SOD.
  5. Trust: the Document Signer certificate chains to a trusted CSCA (Doc 9303-12).
  6. Revocation: the issuing CSCA's CRL does not list the Document Signer certificate.
"""

from __future__ import annotations

import base64
import hashlib
import json
import os
import re
import subprocess
import tempfile
import time
import urllib.request
from dataclasses import dataclass, field

# --- DER -------------------------------------------------------------------------------------


def read_tlv(data: bytes, at: int = 0) -> tuple[int, bytes, int]:
    """(tag, value, end) of the TLV at `at`. Tags are returned as one integer (0x5F1F...)."""
    if at >= len(data):
        raise ValueError("truncated")
    tag = data[at]
    at += 1
    if tag & 0x1F == 0x1F:
        while True:
            b = data[at]
            at += 1
            tag = (tag << 8) | b
            if not b & 0x80:
                break
    length = data[at]
    at += 1
    if length & 0x80:
        count = length & 0x7F
        if count == 0 or count > 4:
            raise ValueError("unsupported length")
        length = int.from_bytes(data[at : at + count], "big")
        at += count
    end = at + length
    if end > len(data):
        raise ValueError("truncated")
    return tag, data[at:end], end


def children(value: bytes) -> list[tuple[int, bytes]]:
    out, at = [], 0
    while at < len(value):
        tag, v, at = read_tlv(value, at)
        out.append((tag, v))
    return out


def decode_oid(value: bytes) -> str:
    first = value[0]
    parts = [first // 40, first % 40]
    n = 0
    for b in value[1:]:
        n = (n << 7) | (b & 0x7F)
        if not b & 0x80:
            parts.append(n)
            n = 0
    return ".".join(map(str, parts))


def b64url_decode(s: str) -> bytes:
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


# --- DTC-VC ----------------------------------------------------------------------------------

FILE_NAMES = {0: "SOD", **{n: f"DG{n}" for n in range(1, 17)}}


def decode_dtc_vc(der: bytes) -> dict[str, bytes]:
    """The chip files of an eMRTD bound DTCContentInfo (ICAO TR DTC-VC v1.2 §2.1.4)."""
    tag, outer, end = read_tlv(der)
    if tag != 0x30 or end != len(der):
        raise ValueError("not a DTCContentInfo")
    parts = children(outer)
    if len(parts) < 2 or parts[0] != (0x02, b"\x01"):
        raise ValueError("unsupported DTC-VC version")
    if parts[1][0] != 0x30:
        raise ValueError("missing DTCData")
    if len(parts) != 2:
        raise ValueError("only eMRTD bound DTCs are supported (DTC signature present)")
    files: dict[str, bytes] = {}
    for tag, value in children(parts[1][1]):
        number = tag & 0x1F
        if tag & 0xE0 != 0x80 or number not in FILE_NAMES:
            raise ValueError("only eMRTD bound DTCs are supported")
        files[FILE_NAMES[number]] = value
    for required in ("SOD", "DG1", "DG2"):
        if required not in files:
            raise ValueError(f"DTC-VC has no {required}")
    if "DG3" in files or "DG4" in files:
        raise ValueError("DTC-VC carries DG3/DG4")
    return files


# --- SOD -------------------------------------------------------------------------------------

HASHES = {
    "1.3.14.3.2.26": "sha1",
    "2.16.840.1.101.3.4.2.4": "sha224",
    "2.16.840.1.101.3.4.2.1": "sha256",
    "2.16.840.1.101.3.4.2.2": "sha384",
    "2.16.840.1.101.3.4.2.3": "sha512",
}


def sod_cms(sod: bytes) -> bytes:
    """EF.SOD is [APPLICATION 23] (0x77) around a CMS ContentInfo."""
    tag, value, _ = read_tlv(sod)
    if tag != 0x77:
        raise ValueError("not an EF.SOD")
    return value


def lds_security_object(cms: bytes) -> tuple[str, dict[int, bytes]]:
    """(hash algorithm, {DG number: hash}) from the SOD's LDSSecurityObject."""
    _, content_info, _ = read_tlv(cms)
    _, explicit, _ = read_tlv(children(content_info)[1][1])  # [0] EXPLICIT SignedData
    signed_data = children(explicit)
    encap = children(signed_data[2][1])  # version, digestAlgorithms, encapContentInfo
    _, econtent_octets, _ = read_tlv(encap[1][1])  # [0] EXPLICIT OCTET STRING
    _, lso, _ = read_tlv(econtent_octets)
    fields = children(lso)
    algorithm = decode_oid(children(fields[1][1])[0][1])
    hashes = {}
    for _, dg in children(fields[2][1]):
        number, value = children(dg)
        hashes[int.from_bytes(number[1], "big")] = value[1]
    if algorithm not in HASHES:
        raise ValueError(f"unknown hash algorithm {algorithm}")
    return HASHES[algorithm], hashes


# --- openssl ---------------------------------------------------------------------------------


def _openssl(*args: str, data: bytes | None = None) -> subprocess.CompletedProcess:
    return subprocess.run(["openssl", *args], input=data, capture_output=True, timeout=30)


class TrustStore:
    """Trusted CSCAs, from the wallet's bundle (assets/dtc/cscas.json) or any PEM files."""

    def __init__(self, bundle_json: str):
        with open(bundle_json) as f:
            entries = json.load(f)["cscas"]
        self.dir = tempfile.mkdtemp(prefix="dtc-trust-")
        self.pem_path = os.path.join(self.dir, "cscas.pem")
        self.by_subject: dict[str, list[str]] = {}
        with open(self.pem_path, "w") as bundle:
            for i, entry in enumerate(entries):
                der = base64.b64decode(entry["der"])
                if hashlib.sha256(der).hexdigest() != entry["sha256"]:
                    continue
                pem = _pem("CERTIFICATE", der)
                bundle.write(pem)
                path = os.path.join(self.dir, f"csca-{i}.pem")
                with open(path, "w") as one:
                    one.write(pem)
                self.by_subject.setdefault(_canonical_dn(entry["subject"]), []).append(path)
        self.count = sum(len(v) for v in self.by_subject.values())
        self.crl_cache: dict[str, tuple[float, set[str]]] = {}


def _pem(label: str, der: bytes) -> str:
    body = base64.encodebytes(der).decode().replace("\n", "")
    lines = "\n".join(body[i : i + 64] for i in range(0, len(body), 64))
    return f"-----BEGIN {label}-----\n{lines}\n-----END {label}-----\n"


def _canonical_dn(dn: str) -> str:
    return ",".join(sorted(p.strip().lower() for p in re.split(r"(?<!\\),", dn) if p.strip()))


def _write(path: str, data: bytes | str) -> None:
    with open(path, "wb" if isinstance(data, bytes) else "w") as f:
        f.write(data)


def _read(path: str, binary: bool = False) -> bytes | str:
    with open(path, "rb" if binary else "r") as f:
        return f.read()


def _cert_field(pem: str, *args: str) -> str:
    out = _openssl("x509", "-noout", *args, data=pem.encode())
    return out.stdout.decode().strip()


# --- device proof ----------------------------------------------------------------------------

P256_SPKI_PREFIX = bytes.fromhex("3059301306072a8648ce3d020106082a8648ce3d030107034200")


def _ecdsa_der(raw: bytes) -> bytes:
    def integer(b: bytes) -> bytes:
        b = b.lstrip(b"\x00") or b"\x00"
        if b[0] & 0x80:
            b = b"\x00" + b
        return bytes([0x02, len(b)]) + b

    half = len(raw) // 2
    body = integer(raw[:half]) + integer(raw[half:])
    return bytes([0x30, len(body)]) + body


def verify_device_proof(jws: str, client_id: str, nonce: str, now: float | None = None) -> dict:
    """The JWS's payload, if its ES256 signature, audience, nonce and time are right."""
    header_b64, payload_b64, sig_b64 = jws.split(".")
    header = json.loads(b64url_decode(header_b64))
    payload = json.loads(b64url_decode(payload_b64))
    jwk = header.get("jwk") or {}
    if header.get("alg") != "ES256" or jwk.get("kty") != "EC" or jwk.get("crv") != "P-256":
        raise ValueError("device proof must be ES256 with a P-256 key")
    spki = P256_SPKI_PREFIX + b"\x04" + b64url_decode(jwk["x"]) + b64url_decode(jwk["y"])
    with tempfile.TemporaryDirectory() as d:
        key, sig, msg = (os.path.join(d, n) for n in ("k.pem", "s.der", "m"))
        _write(key, _pem("PUBLIC KEY", spki))
        _write(sig, _ecdsa_der(b64url_decode(sig_b64)))
        _write(msg, f"{header_b64}.{payload_b64}".encode())
        ok = _openssl("dgst", "-sha256", "-verify", key, "-signature", sig, msg).returncode == 0
    if not ok:
        raise ValueError("device proof signature is invalid")
    if payload.get("aud") != client_id:
        raise ValueError("device proof is for another verifier")
    if payload.get("nonce") != nonce:
        raise ValueError("device proof is for another request (nonce)")
    if abs((now or time.time()) - float(payload.get("iat", 0))) > 300:
        raise ValueError("device proof is not fresh")
    return payload


# --- passive authentication ------------------------------------------------------------------


@dataclass
class Check:
    key: str
    ok: bool | None  # None: could not be decided
    detail: str


@dataclass
class Verification:
    checks: list[Check] = field(default_factory=list)
    holder: dict = field(default_factory=dict)
    photo_jpeg: bytes | None = None

    @property
    def verified(self) -> bool:
        required = {"device", "structure", "hashes", "signature", "trust"}
        by_key = {c.key: c for c in self.checks}
        return all(by_key.get(k) and by_key[k].ok for k in required) and (
            by_key.get("revocation") is None or by_key["revocation"].ok is not False
        )


def verify_dtc_vc(der: bytes, trust: TrustStore, fetch_crl=None) -> Verification:
    result = Verification()
    try:
        files = decode_dtc_vc(der)
        result.checks.append(Check("structure", True, "ICAO DTC-VC v1.2, eMRTD bound"))
    except ValueError as e:
        result.checks.append(Check("structure", False, str(e)))
        return result

    cms = sod_cms(files["SOD"])
    algorithm, expected = lds_security_object(cms)
    mismatched = [
        name
        for name, data in files.items()
        if name.startswith("DG")
        and hashlib.new(algorithm, data).digest() != expected.get(int(name[2:]))
    ]
    result.checks.append(
        Check(
            "hashes",
            not mismatched,
            f"{', '.join(sorted(k for k in files if k.startswith('DG')))} match the SOD ({algorithm})"
            if not mismatched
            else f"altered: {', '.join(mismatched)}",
        )
    )

    with tempfile.TemporaryDirectory() as d:
        cms_path = os.path.join(d, "sod.der")
        _write(cms_path, cms)
        signed = _openssl(
            "cms", "-verify", "-inform", "DER", "-in", cms_path, "-binary", "-noverify",
            "-out", os.devnull,
        )
        result.checks.append(
            Check("signature", signed.returncode == 0,
                  "SOD signed by its Document Signer" if signed.returncode == 0
                  else "SOD signature invalid")
        )
        certs = _openssl("pkcs7", "-inform", "DER", "-in", cms_path, "-print_certs").stdout.decode()
        ds_pem = re.search(r"-----BEGIN CERTIFICATE-----.+?-----END CERTIFICATE-----\n", certs, re.S)
        if not ds_pem:
            result.checks.append(Check("trust", False, "no Document Signer certificate in the SOD"))
            return result
        ds = ds_pem.group(0)
        ds_path = os.path.join(d, "ds.pem")
        _write(ds_path, ds)
        issuer = _cert_field(ds, "-issuer", "-nameopt", "RFC2253").removeprefix("issuer=")
        chain = icao_chain(ds, issuer, trust)
        if os.environ.get("DTC_DEBUG_DIR"):
            # Certificates only (public issuer data, no personal data), for diagnosing trust.
            debug = os.environ["DTC_DEBUG_DIR"]
            os.makedirs(debug, exist_ok=True)
            _write(os.path.join(debug, "ds.pem"), ds)
            _write(os.path.join(debug, "verify.txt"), chain.reason)
        country = re.search(r"(?:^|,)C=([A-Z]{2})", issuer)
        result.checks.append(
            Check("trust", chain.ok,
                  f"Document Signer chains to {issuer.split(',')[0]} ({country.group(1) if country else '?'})"
                  if chain.ok
                  else "Document Signer does not chain to a trusted CSCA: " + chain.reason)
        )
        if chain.ok:
            result.checks.append(_revocation(ds, issuer, trust, fetch_crl))

    result.holder = parse_dg1(files["DG1"])
    result.photo_jpeg = portrait_jpeg(files["DG2"])
    return result


SIGNATURE_DIGESTS = {
    "1.2.840.10045.4.3.2": ("sha256", None),
    "1.2.840.10045.4.3.3": ("sha384", None),
    "1.2.840.10045.4.3.4": ("sha512", None),
    "1.2.840.113549.1.1.11": ("sha256", None),
    "1.2.840.113549.1.1.12": ("sha384", None),
    "1.2.840.113549.1.1.13": ("sha512", None),
    "1.2.840.113549.1.1.10": (None, "pss"),
}


@dataclass
class Chain:
    ok: bool
    reason: str


def _pem_der(pem: str) -> bytes:
    body = re.sub(r"-----[^-]+-----|\s", "", pem)
    return base64.b64decode(body)


def _cert_parts(der: bytes) -> tuple[bytes, str, bytes]:
    """(tbsCertificate DER, signature algorithm OID, signature bytes) of an X.509 certificate."""
    _, cert, _ = read_tlv(der)
    tbs_tag_end = read_tlv(cert, 0)[2]
    tbs = cert[:tbs_tag_end]
    rest = children(cert[tbs_tag_end:])
    algorithm = decode_oid(children(rest[0][1])[0][1])
    signature = rest[1][1][1:]  # BIT STRING: skip the unused-bits byte
    return tbs, algorithm, signature


def _signature_ok(tbs: bytes, algorithm: str, signature: bytes, issuer_pem: str) -> bool:
    digest, padding = SIGNATURE_DIGESTS.get(algorithm, (None, None))
    if not digest and not padding:
        return False
    key = _openssl("x509", "-noout", "-pubkey", data=issuer_pem.encode()).stdout
    with tempfile.TemporaryDirectory() as d:
        key_path, sig_path, tbs_path = (os.path.join(d, n) for n in ("k.pem", "s", "t"))
        _write(key_path, key)
        _write(sig_path, signature)
        _write(tbs_path, tbs)
        options = [["-" + digest]] if digest else [
            ["-" + h, "-sigopt", "rsa_padding_mode:pss", "-sigopt", "rsa_pss_saltlen:auto"]
            for h in ("sha256", "sha384", "sha512")
        ]
        return any(
            _openssl("dgst", *o, "-verify", key_path, "-signature", sig_path, tbs_path).returncode == 0
            for o in options
        )


def _date(pem: str, which: str) -> float:
    value = _cert_field(pem, f"-{which}").split("=", 1)[-1]
    return time.mktime(time.strptime(value, "%b %d %H:%M:%S %Y %Z"))


def icao_chain(ds_pem: str, issuer: str, trust: TrustStore) -> Chain:
    """ICAO Doc 9303-12 chain: a trusted CSCA named as the DS issuer signed the DS certificate,
    and the DS certificate was issued within that CSCA's validity. Checked with the raw
    signature, not `openssl verify`, whose web-PKI rules reject the explicit EC domain
    parameters that Doc 9303 uses for CSCA and Document Signer keys."""
    candidates = trust.by_subject.get(_canonical_dn(issuer), [])
    if not candidates:
        return Chain(False, "no trusted CSCA for this issuer")
    tbs, algorithm, signature = _cert_parts(_pem_der(ds_pem))
    ds_from = _date(ds_pem, "startdate")
    for path in candidates:
        csca = _read(path)
        if not _signature_ok(tbs, algorithm, signature, csca):
            continue
        if not _date(csca, "startdate") <= ds_from <= _date(csca, "enddate"):
            return Chain(False, "Document Signer issued outside the CSCA's validity")
        return Chain(True, "signed by the CSCA")
    return Chain(False, "signature does not match any trusted CSCA for this issuer")


def _openssl_reason(done: subprocess.CompletedProcess) -> str:
    text = (done.stdout + done.stderr).decode(errors="replace")
    match = re.search(r"error \d+ at \d+ depth lookup: ([^\n]+)", text)
    return match.group(1).strip() if match else text.strip().splitlines()[-1][:160] if text.strip() else "unknown"


def _crl_urls(pem: str) -> list[str]:
    text = _cert_field(pem, "-ext", "crlDistributionPoints")
    urls = re.findall(r"URI:(\S+)", text)
    return sorted(urls, key=lambda u: 0 if u.startswith("https://") else 1)


def _download(url: str) -> bytes:
    with urllib.request.urlopen(url, timeout=15) as response:
        return response.read(5 * 1024 * 1024)


def _revocation(ds_pem: str, issuer: str, trust: TrustStore, fetch_crl=None) -> Check:
    fetch = fetch_crl or _download
    ds_serial = _cert_field(ds_pem, "-serial").removeprefix("serial=").upper()
    for csca_path in trust.by_subject.get(_canonical_dn(issuer), []):
        csca_pem = _read(csca_path)
        cached = trust.crl_cache.get(csca_path)
        if cached and cached[0] > time.time():
            revoked = cached[1]
        else:
            revoked = None
            for url in _crl_urls(ds_pem) + _crl_urls(csca_pem):
                try:
                    raw = fetch(url)
                except Exception:
                    continue
                revoked = _crl_revoked(raw, csca_path)
                if revoked is not None:
                    trust.crl_cache[csca_path] = (revoked[0], revoked[1])
                    revoked = revoked[1]
                    break
        if revoked is not None:
            if ds_serial in revoked:
                return Check("revocation", False, "Document Signer certificate is revoked")
            return Check("revocation", True, "not on the issuing CSCA's CRL")
    return Check("revocation", None, "CRL unavailable; revocation not checked")


def _crl_revoked(raw: bytes, csca_path: str) -> tuple[float, set[str]] | None:
    """(nextUpdate epoch, revoked serials) for a current CRL signed by the CSCA, else None."""
    with tempfile.TemporaryDirectory() as d:
        path = os.path.join(d, "crl")
        _write(path, raw)
        form = "PEM" if raw.lstrip().startswith(b"-----") else "DER"
        verified = _openssl("crl", "-inform", form, "-in", path, "-CAfile", csca_path, "-noout")
        if verified.returncode != 0 or b"verify ok" not in (verified.stderr + verified.stdout).lower():
            return None
        text = _openssl("crl", "-inform", form, "-in", path, "-noout", "-text").stdout.decode()
    next_update = re.search(r"Next Update:\s*(.+)", text)
    if not next_update:
        return None
    try:
        expires = time.mktime(time.strptime(next_update.group(1).strip(), "%b %d %H:%M:%S %Y %Z"))
    except ValueError:
        return None
    if expires <= time.time():
        return None
    serials = {s.upper() for s in re.findall(r"Serial Number:\s*([0-9A-Fa-f]+)", text)}
    return expires, serials


# --- holder data -----------------------------------------------------------------------------


def parse_dg1(dg1: bytes) -> dict:
    """The TD3 (passport) MRZ in DG1, for showing to the officer."""
    _, value, _ = read_tlv(dg1)
    mrz = next(v for t, v in children(value) if t == 0x5F1F).decode("ascii")
    if len(mrz) != 88:
        return {"mrz_format": f"TD{'1' if len(mrz) == 90 else '2'}"}
    one, two = mrz[:44], mrz[44:]
    surname, _, given = one[5:].partition("<<")
    return {
        "document_code": one[0:2].replace("<", ""),
        "issuing_state": one[2:5].replace("<", ""),
        "surname": surname.replace("<", " ").strip(),
        "given_names": " ".join(given.replace("<", " ").split()),
        "document_number": two[0:9].replace("<", ""),
        "nationality": two[10:13].replace("<", ""),
        "date_of_birth": two[13:19],
        "sex": {"M": "Male", "F": "Female"}.get(two[20], "Unspecified"),
        "date_of_expiry": two[21:27],
    }


JPEG = b"\xff\xd8\xff"
JP2 = bytes.fromhex("0000000c6a5020200d0a870a")
J2K = bytes.fromhex("ff4fff51")


def portrait_jpeg(dg2: bytes) -> bytes | None:
    """The DG2 portrait as JPEG (JPEG 2000 converted with macOS `sips`), or None."""
    for magic, ext in ((JPEG, None), (JP2, "jp2"), (J2K, "j2k")):
        at = dg2.find(magic)
        if at < 0:
            continue
        image = dg2[at:]
        if ext is None:
            return image
        with tempfile.TemporaryDirectory() as d:
            src, dst = os.path.join(d, f"p.{ext}"), os.path.join(d, "p.jpg")
            _write(src, image)
            done = subprocess.run(["sips", "-s", "format", "jpeg", src, "--out", dst],
                                  capture_output=True, timeout=30)
            return _read(dst, True) if done.returncode == 0 else None
    return None
