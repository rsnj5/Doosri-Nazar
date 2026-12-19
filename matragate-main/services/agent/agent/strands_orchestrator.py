"""Strands Agents SDK + CedarAuthorization tool-level commit guard (REQ-10)."""

from __future__ import annotations

from collections.abc import Callable
import json
from typing import Any

import cedarpy

from . import deps
from .tokens import verify_eval_token

try:
    from strands import Agent, tool
    from strands.vended_interventions.cedar import CedarAuthorization

    HAS_STRANDS = True
except ImportError:  # pragma: no cover - fallback only when strands-agents is omitted in minimal test runner
    Agent = None  # type: ignore
    CedarAuthorization = None  # type: ignore

    def tool(fn: Callable[..., Any]) -> Callable[..., Any]:  # type: ignore
        return fn

    HAS_STRANDS = False


COMMIT_CEDAR_POLICIES = """
@id("permit_commit_verified_allow")
permit(
  principal is User,
  action == Action::"commit_dose_to_ledger",
  resource == Resource::"agent"
) when {
  context.session.eval_verdict == "ALLOW" &&
  context.session.kill_switch_active == false &&
  context.session.token_valid == true
};

@id("forbid_commit_unless_allow")
forbid(
  principal,
  action == Action::"commit_dose_to_ledger",
  resource
) when {
  context.session.eval_verdict != "ALLOW" ||
  context.session.kill_switch_active == true ||
  context.session.token_valid == false
};
""".strip()


class CedarCommitDeniedError(Exception):
    """Raised when CedarAuthorization or evalToken verification refuses dose commit."""

    def __init__(self, message: str, *, code: str = "CEDAR_AUTHORIZATION_DENIED") -> None:
        super().__init__(message)
        self.code = code
        self.message = message


def _is_race_conflict(exc: Exception) -> bool:
    if isinstance(exc, deps.CaregiverRaceConflictError):
        return True
    return type(exc).__name__ == "CaregiverRaceConflictError" or getattr(exc, "code", None) in {
        "DUPLICATE_CAREGIVER_RACE",
        "DUPLICATE_IDEMPOTENCY_KEY",
    }


def _build_principal_resolver() -> Callable[[dict[str, Any]], dict[str, str] | None]:
    def principal_resolver(invocation_state: dict[str, Any]) -> dict[str, str] | None:
        caregiver_id = str(invocation_state.get("caregiver_id") or "").strip()
        if not caregiver_id or '"' in caregiver_id:
            return None
        return {"type": "User", "id": caregiver_id}

    return principal_resolver


def _build_context_enricher(
    kill_switch_fn: Callable[[], bool],
    now_epoch_fn: Callable[[], int] | None = None,
) -> Callable[[dict[str, Any]], dict[str, Any]]:
    def context_enricher(info: dict[str, Any]) -> dict[str, Any]:
        tool_input = info.get("tool_input") or {}
        eval_token = str(tool_input.get("eval_token") or "")
        family_id = str(tool_input.get("family_id") or "")
        child_id = str(tool_input.get("child_id") or "")
        expected_version = int(tool_input.get("expected_version"))
        now_epoch = now_epoch_fn() if now_epoch_fn else None

        kill_active = bool(kill_switch_fn())
        try:
            payload = verify_eval_token(
                eval_token,
                family_id=family_id,
                child_id=child_id,
                expected_version=expected_version,
                now_epoch_sec=now_epoch,
            )
            return {
                "eval_verdict": str(payload.get("verdict") or "DENY"),
                "kill_switch_active": kill_active,
                "token_valid": True,
            }
        except ValueError as exc:
            # Fail closed; Cedar forbid rule denies AND on_error='deny' backs it up
            raise ValueError(f"Invalid evaluation token: {exc}") from exc

    return context_enricher


def _execute_ledger_commit(
    *,
    ledger_client: Any,
    family_id: str,
    child_id: str,
    caregiver_id: str,
    eval_token: str,
    expected_version: int,
    idempotency_key: str,
    now_epoch_sec: int | None = None,
) -> dict[str, Any]:
    payload = verify_eval_token(
        eval_token,
        family_id=family_id,
        child_id=child_id,
        expected_version=expected_version,
        now_epoch_sec=now_epoch_sec,
    )
    dose_summary = payload.get("doseSummary") or {}
    try:
        committed = deps.ledger_commit_dose(
            ledger_client,
            family_id=family_id,
            child_id=child_id,
            caregiver_id=caregiver_id,
            expected_version=expected_version,
            idempotency_key=idempotency_key,
            dose_summary=dose_summary,
            now_epoch_sec=now_epoch_sec,
        )
        return {"ok": True, "statusCode": 201, **committed}
    except Exception as exc:
        if _is_race_conflict(exc):
            code, msg, current_ver = deps.get_race_conflict_details(exc)
            return {
                "ok": False,
                "statusCode": 409,
                "code": code,
                "message": msg,
                "currentVersion": current_ver,
            }
        raise


def create_commit_tool_and_cedar(
    *,
    ledger_client: Any,
    kill_switch_fn: Callable[[], bool],
    now_epoch_fn: Callable[[], int] | None = None,
) -> tuple[Any, Any]:
    """Create a @tool commit_dose_to_ledger and Strands CedarAuthorization intervention."""

    @tool
    def commit_dose_to_ledger(
        family_id: str,
        child_id: str,
        caregiver_id: str,
        eval_token: str,
        expected_version: int,
        idempotency_key: str,
    ) -> dict[str, Any]:
        """Atomically commit a Cedar-ALLOWed dose to the family DynamoDB ledger."""
        now_ep = now_epoch_fn() if now_epoch_fn else None
        return _execute_ledger_commit(
            ledger_client=ledger_client,
            family_id=family_id,
            child_id=child_id,
            caregiver_id=caregiver_id,
            eval_token=eval_token,
            expected_version=expected_version,
            idempotency_key=idempotency_key,
            now_epoch_sec=now_ep,
        )

    cedar_authz = None
    if HAS_STRANDS and CedarAuthorization is not None:
        cedar_authz = CedarAuthorization(
            policies=COMMIT_CEDAR_POLICIES,
            principal_resolver=_build_principal_resolver(),
            context_enricher=_build_context_enricher(kill_switch_fn, now_epoch_fn),
            on_error="deny",
        )

    return commit_dose_to_ledger, cedar_authz


def authorize_commit_via_cedar(
    *,
    ledger_client: Any,
    kill_switch_fn: Callable[[], bool],
    family_id: str,
    child_id: str,
    caregiver_id: str,
    eval_token: str,
    expected_version: int,
    idempotency_key: str,
    now_epoch_fn: Callable[[], int] | None = None,
) -> dict[str, Any]:
    """Authorize and execute dose commit through Strands CedarAuthorization intervention.

    Raises:
        CedarCommitDeniedError: When Cedar / evalToken verification / kill switch denies (HTTP 403).
        CaregiverRaceConflictError: When DynamoDB/ledger blocks concurrent caregiver race (HTTP 409).
    """
    commit_tool, cedar_authz = create_commit_tool_and_cedar(
        ledger_client=ledger_client,
        kill_switch_fn=kill_switch_fn,
        now_epoch_fn=now_epoch_fn,
    )

    if HAS_STRANDS and Agent is not None and cedar_authz is not None:
        agent = Agent(
            tools=[commit_tool],
            interventions=[cedar_authz],
            callback_handler=None,
            record_direct_tool_call=False,
        )
        tool_result = agent.tool.commit_dose_to_ledger(
            family_id=family_id,
            child_id=child_id,
            caregiver_id=caregiver_id,
            eval_token=eval_token,
            expected_version=int(expected_version),
            idempotency_key=idempotency_key,
        )

        content = tool_result.get("content") or []
        raw_text = str(content[0].get("text", "")) if content else ""

        if tool_result.get("status") == "error":
            if "kill_switch" in raw_text.lower() or kill_switch_fn():
                raise CedarCommitDeniedError(
                    raw_text or "Denied: emergency kill switch active.",
                    code="KILL_SWITCH_ACTIVE",
                )
            raise CedarCommitDeniedError(
                raw_text or "Access denied by CedarAuthorization.",
                code="CEDAR_AUTHORIZATION_DENIED",
            )

        parsed = json.loads(raw_text)
    else:
        # Minimal-runner fallback (e.g. scripts/verify.sh without strands-agents wheel):
        # still enforces identical CedarAuthorization policy logic via cedarpy.is_authorized.
        principal = _build_principal_resolver()({"caregiver_id": caregiver_id})
        if not principal:
            raise CedarCommitDeniedError("No caregiver principal identity provided")

        enricher = _build_context_enricher(kill_switch_fn, now_epoch_fn)
        try:
            session_ctx = enricher(
                {
                    "tool_name": "commit_dose_to_ledger",
                    "tool_input": {
                        "family_id": family_id,
                        "child_id": child_id,
                        "caregiver_id": caregiver_id,
                        "eval_token": eval_token,
                        "expected_version": int(expected_version),
                        "idempotency_key": idempotency_key,
                    },
                    "invocation_state": {"caregiver_id": caregiver_id},
                }
            )
        except Exception as exc:
            raise CedarCommitDeniedError(f"DENIED: {exc}") from exc

        cedar_res = cedarpy.is_authorized(
            request={
                "principal": f'{principal["type"]}::"{principal["id"]}"',
                "action": 'Action::"commit_dose_to_ledger"',
                "resource": 'Resource::"agent"',
                "context": {"input": {}, "session": session_ctx},
            },
            policies=COMMIT_CEDAR_POLICIES,
            entities=[],
        )
        if not cedar_res.allowed:
            code = "KILL_SWITCH_ACTIVE" if session_ctx.get("kill_switch_active") else "CEDAR_AUTHORIZATION_DENIED"
            raise CedarCommitDeniedError("Access denied by Cedar policy", code=code)

        now_ep = now_epoch_fn() if now_epoch_fn else None
        parsed = _execute_ledger_commit(
            ledger_client=ledger_client,
            family_id=family_id,
            child_id=child_id,
            caregiver_id=caregiver_id,
            eval_token=eval_token,
            expected_version=int(expected_version),
            idempotency_key=idempotency_key,
            now_epoch_sec=now_ep,
        )

    if not parsed.get("ok"):
        if parsed.get("statusCode") == 409:
            raise deps.CaregiverRaceConflictError(
                code=parsed.get("code", "DUPLICATE_CAREGIVER_RACE"),
                message=parsed.get("message", "Concurrent caregiver race blocked"),
                current_version=int(parsed.get("currentVersion", 0)),
            )
        raise CedarCommitDeniedError(parsed.get("message", "Dose commit rejected"))

    return {
        "doseId": parsed["doseId"],
        "newVersion": int(parsed["newVersion"]),
        "committedAt": parsed["committedAt"],
        "dynamodbConditionalWrite": parsed.get("dynamodbConditionalWrite", "COMMITTED"),
    }
