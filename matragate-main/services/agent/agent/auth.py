"""Caller identity and family membership checks (REQ-15).

API Gateway's Cognito JWT authorizer validates the token before the Lambda runs; the handler
only reads the verified claims it passes along. When MATRAGATE_AUTH_REQUIRED=true (set by the
CDK stack), every family route needs a signed-in caller who is a member of that family.
Local runs and tests leave it unset and keep the old open behaviour.
"""

from __future__ import annotations

import os
import re
from typing import Any

_FAMILY_PATH_RE = re.compile(r"^/v1/families/([^/]+)/")


def auth_required() -> bool:
    return os.environ.get("MATRAGATE_AUTH_REQUIRED", "").strip().lower() == "true"


def caller(event: dict[str, Any]) -> dict[str, str] | None:
    """Verified Cognito claims from the HTTP API JWT authorizer, or None if unauthenticated."""
    claims = (
        ((event.get("requestContext") or {}).get("authorizer") or {}).get("jwt") or {}
    ).get("claims") or {}
    sub = str(claims.get("sub") or "").strip()
    if not sub:
        return None
    email = str(claims.get("email") or "")
    name = str(claims.get("name") or claims.get("given_name") or email.split("@")[0] or "Parent")
    return {"userId": sub, "email": email, "displayName": name[:40]}


def family_for_request(method: str, path: str, body: dict[str, Any]) -> str | None:
    """The family a request touches: from the path, or from the body for evaluate/commit."""
    match = _FAMILY_PATH_RE.match(path + ("/" if not path.endswith("/") else ""))
    if match:
        return match.group(1)
    if method == "POST" and path in ("/v1/evaluate", "/v1/doses/commit"):
        fam = body.get("familyId")
        return str(fam) if fam else ""
    return None


def is_member(ledger_client: Any, family_id: str, user_id: str) -> bool:
    check = getattr(ledger_client, "is_family_member", None)
    if check is None:
        return False  # fail closed if the ledger cannot answer
    try:
        return bool(check(family_id, user_id))
    except Exception:
        return False
