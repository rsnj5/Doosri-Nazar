"""HMAC-SHA256 evaluation token issuance and verification (REQ-10)."""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import time
from typing import Any

_DEFAULT_SECRET = "matragate-dev-eval-secret-change-in-prod"
DEFAULT_TOKEN_TTL_SECONDS = 300


def _get_secret() -> bytes:
    secret = os.environ.get("MATRAGATE_TOKEN_SECRET", _DEFAULT_SECRET)
    return secret.encode("utf-8")


def _b64url_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _b64url_decode(data: str) -> bytes:
    padding = "=" * (-len(data) % 4)
    return base64.urlsafe_b64decode(data + padding)


def issue_eval_token(
    *,
    family_id: str,
    child_id: str,
    expected_version: int,
    verdict: str,
    dose_summary: dict[str, Any],
    now_epoch_sec: int | None = None,
    ttl_seconds: int = DEFAULT_TOKEN_TTL_SECONDS,
) -> str | None:
    """Issue an HMAC-SHA256 signed token ONLY when verdict == 'ALLOW'.

    Returns None when verdict != 'ALLOW'.
    """
    if verdict != "ALLOW":
        return None

    now = int(now_epoch_sec if now_epoch_sec is not None else time.time())
    payload = {
        "familyId": str(family_id),
        "childId": str(child_id),
        "expectedVersion": int(expected_version),
        "verdict": "ALLOW",
        "doseSummary": dose_summary,
        "iat": now,
        "exp": now + int(ttl_seconds),
    }
    payload_bytes = json.dumps(payload, separators=(",", ":"), sort_keys=True).encode("utf-8")
    payload_b64 = _b64url_encode(payload_bytes)
    sig = hmac.new(_get_secret(), payload_b64.encode("ascii"), hashlib.sha256).digest()
    sig_b64 = _b64url_encode(sig)
    return f"{payload_b64}.{sig_b64}"


def verify_eval_token(
    token: str,
    *,
    family_id: str,
    child_id: str,
    expected_version: int,
    now_epoch_sec: int | None = None,
) -> dict[str, Any]:
    """Strictly verify an evalToken for commit execution.

    Raises ValueError on any tampering, expiration, version/entity mismatch, or non-ALLOW verdict.
    """
    if not token or not isinstance(token, str) or "." not in token:
        raise ValueError("Malformed evaluation token")

    parts = token.split(".")
    if len(parts) != 2:
        raise ValueError("Malformed evaluation token structure")

    payload_b64, sig_b64 = parts
    expected_sig = hmac.new(_get_secret(), payload_b64.encode("ascii"), hashlib.sha256).digest()
    try:
        provided_sig = _b64url_decode(sig_b64)
    except Exception as exc:
        raise ValueError("Invalid token signature encoding") from exc

    if not hmac.compare_digest(expected_sig, provided_sig):
        raise ValueError("Evaluation token signature verification failed")

    try:
        payload = json.loads(_b64url_decode(payload_b64).decode("utf-8"))
    except Exception as exc:
        raise ValueError("Invalid evaluation token payload") from exc

    if not isinstance(payload, dict):
        raise ValueError("Evaluation token payload must be a JSON object")

    if payload.get("verdict") != "ALLOW":
        raise ValueError("Evaluation token does not carry an ALLOW verdict")

    if payload.get("familyId") != str(family_id):
        raise ValueError("Evaluation token familyId mismatch")

    if payload.get("childId") != str(child_id):
        raise ValueError("Evaluation token childId mismatch")

    if payload.get("expectedVersion") != int(expected_version):
        raise ValueError("Evaluation token expectedVersion mismatch")

    now = int(now_epoch_sec if now_epoch_sec is not None else time.time())
    exp = payload.get("exp")
    if not isinstance(exp, int) or now > exp:
        raise ValueError("Evaluation token has expired")

    return payload


CABINET_TOKEN_TTL_SECONDS = 86400


def issue_cabinet_token(
    *, family_id: str, item: dict[str, Any], now_epoch_sec: int | None = None
) -> str:
    """Sign a label-verified cabinet item so only a verified scan can be saved as "label"."""
    now = int(now_epoch_sec if now_epoch_sec is not None else time.time())
    payload = {
        "kind": "cabinet",
        "familyId": str(family_id),
        "item": item,
        "iat": now,
        "exp": now + CABINET_TOKEN_TTL_SECONDS,
    }
    payload_b64 = _b64url_encode(
        json.dumps(payload, separators=(",", ":"), sort_keys=True).encode("utf-8")
    )
    sig = hmac.new(_get_secret(), payload_b64.encode("ascii"), hashlib.sha256).digest()
    return f"{payload_b64}.{_b64url_encode(sig)}"


def verify_cabinet_token(
    token: str, *, family_id: str, now_epoch_sec: int | None = None
) -> dict[str, Any]:
    """Return the signed cabinet item, or raise ValueError if forged, expired or for another family."""
    if not isinstance(token, str) or token.count(".") != 1:
        raise ValueError("Malformed cabinet token")
    payload_b64, sig_b64 = token.split(".")
    expected = hmac.new(_get_secret(), payload_b64.encode("ascii"), hashlib.sha256).digest()
    try:
        provided = _b64url_decode(sig_b64)
        payload = json.loads(_b64url_decode(payload_b64).decode("utf-8"))
    except Exception as exc:
        raise ValueError("Malformed cabinet token") from exc
    if not hmac.compare_digest(expected, provided):
        raise ValueError("Cabinet token signature verification failed")
    if not isinstance(payload, dict) or payload.get("kind") != "cabinet":
        raise ValueError("Not a cabinet token")
    if payload.get("familyId") != str(family_id):
        raise ValueError("Cabinet token familyId mismatch")
    now = int(now_epoch_sec if now_epoch_sec is not None else time.time())
    if not isinstance(payload.get("exp"), int) or now > payload["exp"]:
        raise ValueError("Cabinet token has expired")
    item = payload.get("item")
    if not isinstance(item, dict):
        raise ValueError("Cabinet token has no item")
    return item
