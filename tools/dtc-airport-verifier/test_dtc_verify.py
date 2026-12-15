"""End-to-end tests of dtc_verify with a test PKI made here with openssl (Utopia, "UT").

Run: python3 -I tools/dtc-airport-verifier/test_dtc_verify.py
"""

import base64
import hashlib
import json
import os
import subprocess
import sys
import tempfile
import time
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import dtc_verify as v  # noqa: E402


def sh(*args, data=None):
    done = subprocess.run(args, input=data, capture_output=True)
    if done.returncode:
        raise RuntimeError(done.stderr.decode())
    return done.stdout


def tlv(tag: int, value: bytes) -> bytes:
    tag_bytes = tag.to_bytes((tag.bit_length() + 7) // 8 or 1, "big")
    n = len(value)
    length = bytes([n]) if n < 0x80 else bytes([0x80 | ((n.bit_length() + 7) // 8)]) + n.to_bytes((n.bit_length() + 7) // 8, "big")
    return tag_bytes + length + value


def integer(n: int) -> bytes:
    return tlv(0x02, n.to_bytes(max(1, (n.bit_length() + 8) // 8), "big"))


SHA256_ALG = tlv(0x30, tlv(0x06, bytes.fromhex("608648016503040201")) + b"\x05\x00")
MRZ = (
    "P<UTOERIKSSON<<ANNA<MARIA<<<<<<<<<<<<<<<<<<<"
    "L898902C36UTO7408122F1204159ZE184226B<<<<<10"
)


class TestPki:
    def __init__(self, explicit: bool = False):
        self.dir = tempfile.mkdtemp(prefix="dtc-test-")
        p = lambda n: os.path.join(self.dir, n)  # noqa: E731
        self.p = p
        curve = ["-name", "prime256v1"] + (["-param_enc", "explicit"] if explicit else [])
        sh("openssl", "ecparam", *curve, "-genkey", "-noout", "-out", p("csca.key"))
        sh("openssl", "req", "-new", "-x509", "-key", p("csca.key"), "-out", p("csca.pem"),
           "-days", "3650", "-subj", "/C=UT/O=Utopia/CN=CSCA Utopia",
           "-addext", "basicConstraints=critical,CA:TRUE,pathlen:0",
           "-addext", "keyUsage=critical,keyCertSign,cRLSign",
           "-addext", "crlDistributionPoints=URI:https://pkd.example.test/UTO.crl")
        sh("openssl", "ecparam", *curve, "-genkey", "-noout", "-out", p("ds.key"))
        sh("openssl", "req", "-new", "-key", p("ds.key"), "-out", p("ds.csr"),
           "-subj", "/C=UT/O=Utopia/CN=DS Utopia")
        v._write(p("ds.ext"), "keyUsage=critical,digitalSignature\n")
        sh("openssl", "x509", "-req", "-in", p("ds.csr"), "-CA", p("csca.pem"),
           "-CAkey", p("csca.key"), "-out", p("ds.pem"), "-days", "3650",
           "-set_serial", "4242", "-extfile", p("ds.ext"))
        # A CA database for CRLs.
        v._write(p("index.txt"), "")
        v._write(p("crlnumber"), "01\n")
        v._write(p("ca.cnf"), 
            "[ca]\ndefault_ca=c\n[c]\ndatabase=" + p("index.txt") + "\ncrlnumber=" + p("crlnumber")
            + "\ndefault_md=sha256\ndefault_crl_days=30\n"
        )

    def crl(self, revoke_ds: bool) -> bytes:
        if revoke_ds:
            sh("openssl", "ca", "-config", self.p("ca.cnf"), "-revoke", self.p("ds.pem"),
               "-keyfile", self.p("csca.key"), "-cert", self.p("csca.pem"))
        sh("openssl", "ca", "-config", self.p("ca.cnf"), "-gencrl", "-keyfile", self.p("csca.key"),
           "-cert", self.p("csca.pem"), "-out", self.p("crl.pem"))
        return v._read(self.p("crl.pem"), True)

    def trust_json(self) -> str:
        der = sh("openssl", "x509", "-in", self.p("csca.pem"), "-outform", "DER")
        path = self.p("cscas.json")
        json.dump({"cscas": [{"country": "UT", "subject": "CN=CSCA Utopia,O=Utopia,C=UT",
                              "sha256": hashlib.sha256(der).hexdigest(),
                              "der": base64.b64encode(der).decode()}]}, f := open(path, "w"))
        f.close()
        return path

    def passport(self, dg1: bytes | None = None) -> bytes:
        dg1 = dg1 or tlv(0x61, tlv(0x5F1F, MRZ.encode()))
        dg2 = tlv(0x75, b"\x7f\x61" + b"\x03" + b"abc" + b"\xff\xd8\xff\xe0" + b"jpeg-bytes")
        signed_dg1 = tlv(0x61, tlv(0x5F1F, MRZ.encode()))
        lso = tlv(0x30, integer(0) + SHA256_ALG + tlv(0x30,
            tlv(0x30, integer(1) + tlv(0x04, hashlib.sha256(signed_dg1).digest()))
            + tlv(0x30, integer(2) + tlv(0x04, hashlib.sha256(dg2).digest()))))
        v._write(self.p("lso.der"), lso)
        cms = sh("openssl", "cms", "-sign", "-binary", "-nodetach", "-in", self.p("lso.der"),
                 "-signer", self.p("ds.pem"), "-inkey", self.p("ds.key"), "-md", "sha256",
                 "-econtent_type", "2.23.136.1.1.1", "-outform", "DER", "-nosmimecap")
        sod = tlv(0x77, cms)
        data = tlv(0x80, sod) + tlv(0x81, dg1) + tlv(0x82, dg2)
        return tlv(0x30, integer(1) + tlv(0x30, data))

    def device_proof(self, payload: dict) -> str:
        sh("openssl", "ecparam", "-name", "prime256v1", "-genkey", "-noout", "-out", self.p("dev.key"))
        pub = sh("openssl", "ec", "-in", self.p("dev.key"), "-pubout", "-outform", "DER")
        point = pub[-64:]
        b64 = lambda b: base64.urlsafe_b64encode(b).rstrip(b"=").decode()  # noqa: E731
        header = {"alg": "ES256", "typ": "dtc-presentation+jwt",
                  "jwk": {"kty": "EC", "crv": "P-256", "x": b64(point[:32]), "y": b64(point[32:])}}
        signing_input = f"{b64(json.dumps(header).encode())}.{b64(json.dumps(payload).encode())}"
        der_sig = sh("openssl", "dgst", "-sha256", "-sign", self.p("dev.key"),
                     data=signing_input.encode())
        _, seq, _ = v.read_tlv(der_sig)
        (_, r), (_, s) = v.children(seq)
        raw = r.lstrip(b"\x00").rjust(32, b"\x00") + s.lstrip(b"\x00").rjust(32, b"\x00")
        return f"{signing_input}.{b64(raw)}"


PKI = TestPki()
TRUST = v.TrustStore(PKI.trust_json())


def checks(result):
    return {c.key: c.ok for c in result.checks}


class VerifyTest(unittest.TestCase):
    def test_genuine_passport_verifies(self):
        crl = PKI.crl(revoke_ds=False)
        result = v.verify_dtc_vc(PKI.passport(), TRUST, fetch_crl=lambda url: crl)
        self.assertEqual(checks(result), {"structure": True, "hashes": True, "signature": True,
                                          "trust": True, "revocation": True})
        self.assertEqual(result.holder["surname"], "ERIKSSON")
        self.assertEqual(result.holder["given_names"], "ANNA MARIA")
        self.assertEqual(result.holder["document_number"], "L898902C3")
        self.assertEqual(result.holder["date_of_expiry"], "120415")
        self.assertTrue(result.photo_jpeg.startswith(b"\xff\xd8\xff"))

    def test_explicit_curve_parameters_are_accepted(self):
        # ICAO Doc 9303-12 uses explicit EC domain parameters (as India's CSCA and DS do);
        # web-PKI checks such as `openssl verify` reject them, so the chain check must not.
        pki = TestPki(explicit=True)
        trust = v.TrustStore(pki.trust_json())
        crl = pki.crl(revoke_ds=False)
        result = v.verify_dtc_vc(pki.passport(), trust, fetch_crl=lambda url: crl)
        self.assertEqual(checks(result), {"structure": True, "hashes": True, "signature": True,
                                          "trust": True, "revocation": True})

    def test_altered_data_fails(self):
        forged = tlv(0x61, tlv(0x5F1F, MRZ.replace("ANNA", "ANNE").encode()))
        result = v.verify_dtc_vc(PKI.passport(dg1=forged), TRUST, fetch_crl=lambda url: b"")
        self.assertFalse(checks(result)["hashes"])
        self.assertFalse(result.verified)

    def test_untrusted_issuer_fails(self):
        other = TestPki()
        result = v.verify_dtc_vc(other.passport(), TRUST, fetch_crl=lambda url: b"")
        self.assertTrue(checks(result)["signature"])
        self.assertFalse(checks(result)["trust"])
        self.assertFalse(result.verified)

    def test_unavailable_crl_is_unknown_not_a_pass(self):
        def offline(url):
            raise OSError("offline")
        fresh = v.TrustStore(PKI.trust_json())  # no CRL cached from another test
        result = v.verify_dtc_vc(PKI.passport(), fresh, fetch_crl=offline)
        self.assertIsNone(checks(result)["revocation"])

    def test_revoked_document_signer_fails(self):
        pki = TestPki()
        trust = v.TrustStore(pki.trust_json())
        crl = pki.crl(revoke_ds=True)
        result = v.verify_dtc_vc(pki.passport(), trust, fetch_crl=lambda url: crl)
        self.assertFalse(checks(result)["revocation"])
        self.assertFalse(result.verified)


class DeviceProofTest(unittest.TestCase):
    def test_accepts_a_fresh_proof_for_this_request(self):
        jws = PKI.device_proof({"aud": "verifier", "nonce": "n1", "iat": int(time.time()), "x": 1})
        self.assertEqual(v.verify_device_proof(jws, "verifier", "n1")["x"], 1)

    def test_rejects_wrong_nonce_audience_age_or_tampering(self):
        now = int(time.time())
        jws = PKI.device_proof({"aud": "verifier", "nonce": "n1", "iat": now})
        with self.assertRaisesRegex(ValueError, "nonce"):
            v.verify_device_proof(jws, "verifier", "n2")
        with self.assertRaisesRegex(ValueError, "another verifier"):
            v.verify_device_proof(jws, "someone-else", "n1")
        with self.assertRaisesRegex(ValueError, "fresh"):
            v.verify_device_proof(jws, "verifier", "n1", now=now + 3600)
        h, p, s = jws.split(".")
        forged = base64.urlsafe_b64encode(json.dumps(
            {"aud": "verifier", "nonce": "n1", "iat": now, "evil": 1}).encode()).rstrip(b"=").decode()
        with self.assertRaisesRegex(ValueError, "signature"):
            v.verify_device_proof(f"{h}.{forged}.{s}", "verifier", "n1")


if __name__ == "__main__":
    unittest.main(verbosity=2)
