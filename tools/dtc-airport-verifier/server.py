"""Mock airport verifier: asks a wallet for an ICAO DTC over OpenID4VP and verifies it.

    python3 -I tools/dtc-airport-verifier/server.py
    adb reverse tcp:8099 tcp:8099        # lets the phone reach http://localhost:8099 over USB

A TEST verifier for a fictional airport. It keeps everything in memory, forgets each check
after SESSION_TTL seconds and logs no personal data (only request lines, which carry none).

OpenID4VP (1.0) request, by value in the QR code, unsigned, client_id prefix `redirect_uri`:
  response_type=vp_token, response_mode=direct_post, response_uri, nonce, state,
  dcql_query = {"credentials": [{"id": "passport", "format": "icao_dtc_vc"}]}
`icao_dtc_vc` is this project's provisional format identifier: ICAO/ISO have none yet.
The wallet answers vp_token = {"passport": ["<device-signed JWS carrying the DTC-VC>"]}.
"""

from __future__ import annotations

import base64
import json
import os
import secrets
import sys
import threading
import time
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import dtc_verify  # noqa: E402

PORT = int(os.environ.get("DTC_VERIFIER_PORT", "8099"))
BASE = os.environ.get("DTC_VERIFIER_BASE", f"http://localhost:{PORT}")
RESPONSE_URI = f"{BASE}/response"
CLIENT_ID = f"redirect_uri:{RESPONSE_URI}"
TRUST_BUNDLE = os.environ.get(
    "DTC_TRUST_BUNDLE",
    os.path.join(HERE, "..", "..", "android", "app", "src", "main", "assets", "dtc", "cscas.json"),
)
SESSION_TTL = 600
FORMAT = "icao_dtc_vc"

TRUST = dtc_verify.TrustStore(TRUST_BUNDLE)
SESSIONS: dict[str, dict] = {}
LOCK = threading.Lock()


def new_session() -> dict:
    session = {
        "id": secrets.token_urlsafe(12),
        "nonce": secrets.token_urlsafe(24),
        "state": secrets.token_urlsafe(16),
        "created": time.time(),
        "status": "waiting",
    }
    params = {
        "response_type": "vp_token",
        "client_id": CLIENT_ID,
        "response_mode": "direct_post",
        "response_uri": RESPONSE_URI,
        "nonce": session["nonce"],
        "state": session["state"],
        "dcql_query": json.dumps(
            {"credentials": [{"id": "passport", "format": FORMAT}]}, separators=(",", ":")
        ),
        "client_metadata": json.dumps(
            {
                "client_name": "Demo International Airport (test verifier)",
                "purpose": "Online check-in: verify your passport before you fly",
            },
            separators=(",", ":"),
        ),
    }
    session["request"] = "openid4vp://authorize?" + urllib.parse.urlencode(params)
    with LOCK:
        _expire()
        SESSIONS[session["id"]] = session
    return session


def _expire() -> None:
    now = time.time()
    for sid in [k for k, s in SESSIONS.items() if now - s["created"] > SESSION_TTL]:
        del SESSIONS[sid]


def receive(form: dict[str, str]) -> tuple[int, dict]:
    with LOCK:
        session = next((s for s in SESSIONS.values() if s["state"] == form.get("state")), None)
    if not session or session["status"] != "waiting":
        return 400, {"error": "invalid_request", "error_description": "unknown or used request"}
    session["status"] = "verifying"
    try:
        vp_token = json.loads(form.get("vp_token", "{}"))
        presentation = vp_token.get("passport")
        if isinstance(presentation, list):
            presentation = presentation[0]
        payload = dtc_verify.verify_device_proof(presentation, CLIENT_ID, session["nonce"])
        device = dtc_verify.Check("device", True, "signed for this request (nonce, verifier, time)")
        dtc_vc = dtc_verify.b64url_decode(payload["dtc_vc"])
        result = dtc_verify.verify_dtc_vc(dtc_vc, TRUST)
        result.checks.insert(0, device)
        result.checks.append(holder_check(payload.get("holder_check")))
    except Exception as e:  # noqa: BLE001 - any failure is reported, never trusted
        result = dtc_verify.Verification(
            checks=[dtc_verify.Check("device", False, f"presentation rejected: {e}")]
        )
    session["result"] = result
    session["status"] = "verified" if result.verified else "failed"
    session["received_at"] = time.time()
    # The OpenID4VP response: an empty JSON object acknowledges receipt (ICAO: the endpoint
    # acknowledges the DTC-VC). No redirect_uri: the wallet stays where it is.
    return 200, {}


def holder_check(claim) -> "dtc_verify.Check":
    """The wallet's own face check (live capture vs the chip photo), signed into the
    presentation. A statement by the wallet, shown as such: a border would also match the
    traveller at the gate."""
    if not isinstance(claim, dict):
        return dtc_verify.Check("holder", None, "not performed by the wallet")
    if claim.get("liveness") is True and claim.get("face_match") is True:
        return dtc_verify.Check(
            "holder", True,
            f"live face matched the chip photo on the holder's phone ({claim.get('method', '?')})",
        )
    return dtc_verify.Check("holder", False, "the wallet's face check did not pass")


def session_view(session: dict) -> dict:
    view = {"id": session["id"], "status": session["status"], "request": session["request"]}
    result = session.get("result")
    if result:
        view["checks"] = [
            {"key": c.key, "ok": c.ok, "detail": c.detail} for c in result.checks
        ]
        view["holder"] = result.holder
        view["photo"] = bool(result.photo_jpeg)
        view["verified"] = result.verified
    return view


class Handler(BaseHTTPRequestHandler):
    server_version = "DemoAirportVerifier/1.0"

    def _send(self, code: int, body: bytes, content_type: str) -> None:
        self.send_response(code)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _json(self, code: int, value: dict) -> None:
        self._send(code, json.dumps(value).encode(), "application/json")

    def do_GET(self):  # noqa: N802
        path = urllib.parse.urlparse(self.path).path
        if path in ("/", "/index.html"):
            with open(os.path.join(HERE, "static", "index.html"), "rb") as f:
                self._send(200, f.read(), "text/html; charset=utf-8")
        elif path.startswith("/api/sessions/"):
            session = SESSIONS.get(path.rsplit("/", 1)[-1])
            self._json(200, session_view(session)) if session else self._json(404, {})
        elif path.startswith("/photo/"):
            session = SESSIONS.get(path.rsplit("/", 1)[-1].removesuffix(".jpg"))
            photo = session and session.get("result") and session["result"].photo_jpeg
            self._send(200, photo, "image/jpeg") if photo else self._json(404, {})
        else:
            self._json(404, {})

    def do_POST(self):  # noqa: N802
        path = urllib.parse.urlparse(self.path).path
        length = int(self.headers.get("Content-Length", "0"))
        if length > 512 * 1024:
            self._json(413, {"error": "too_large"})
            return
        body = self.rfile.read(length)
        if path == "/api/sessions":
            self._json(200, session_view(new_session()))
        elif path == "/response":
            form = {k: v[0] for k, v in urllib.parse.parse_qs(body.decode()).items()}
            code, value = receive(form)
            self._json(code, value)
        else:
            self._json(404, {})


if __name__ == "__main__":
    print(f"Demo airport verifier on {BASE}  ({TRUST.count} trusted CSCAs)")
    print(f"Phone over USB: adb reverse tcp:{PORT} tcp:{PORT}")
    ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
