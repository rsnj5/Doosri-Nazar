"""AWS Lambda HTTP API v2 router implementing all 7 MATRAGATE OpenAPI endpoints."""

from __future__ import annotations

from datetime import datetime
import json
import logging
import os
import re
import time
import uuid
from typing import Any

import boto3

from . import deps
from .corroboration import corroborate_extraction
from .demo_scenarios import get_demo_scenario
from .extraction import DEFAULT_BEDROCK_MODEL_ID, run_parallel_extraction
from .strands_orchestrator import CedarCommitDeniedError, authorize_commit_via_cedar
from .tokens import issue_eval_token
from .voice import build_explanation_text, synthesize_voice_explanation

try:
    from aws_lambda_powertools import Logger, Tracer  # type: ignore

    logger = Logger(service="matragate-agent")
    tracer = Tracer(service="matragate-agent")
    HAS_POWERTOOLS = True
except ImportError:
    logger = logging.getLogger("matragate-agent")  # type: ignore
    tracer = None
    HAS_POWERTOOLS = False


CORS_HEADERS = {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type,Authorization,X-Amzn-Trace-Id",
    "Access-Control-Allow-Methods": "GET,POST,PUT,DELETE,OPTIONS",
}

VALID_DEMO_SCENARIOS = {
    "drops_mixup_5ml",
    "cpm_pe_stacking_under4",
    "cut_blister_dolo650",
    "safe_syrup_5ml",
}

_RUNTIME_LEDGER: Any = None
_KILL_SWITCH_CACHE: dict[str, Any] = {"value": False, "expiresAt": 0.0}


def get_ledger_client() -> Any:
    global _RUNTIME_LEDGER
    if _RUNTIME_LEDGER is None:
        _RUNTIME_LEDGER = deps.create_default_ledger_client()
    return _RUNTIME_LEDGER


def set_ledger_client(client: Any) -> None:
    global _RUNTIME_LEDGER
    _RUNTIME_LEDGER = client


def reset_runtime_state(ledger_client: Any = None) -> None:
    global _RUNTIME_LEDGER
    _RUNTIME_LEDGER = ledger_client if ledger_client is not None else deps.create_default_ledger_client()
    _KILL_SWITCH_CACHE["value"] = False
    _KILL_SWITCH_CACHE["expiresAt"] = 0.0


def _json_response(status_code: int, body: dict[str, Any]) -> dict[str, Any]:
    return {
        "statusCode": status_code,
        "headers": dict(CORS_HEADERS),
        "body": json.dumps(body),
    }


def _error_response(status_code: int, code: str, message: str) -> dict[str, Any]:
    return _json_response(status_code, {"code": code, "message": message})


def _get_trace_id(event: dict[str, Any]) -> str:
    env_trace = os.environ.get("_X_AMZN_TRACE_ID")
    if env_trace:
        return env_trace
    headers = {str(k).lower(): str(v) for k, v in (event.get("headers") or {}).items()}
    if "x-amzn-trace-id" in headers:
        return headers["x-amzn-trace-id"]
    return f"Root=1-local-{uuid.uuid4().hex[:24]}"


def _is_kill_switch_active(ssm_client: Any = None) -> bool:
    override = os.environ.get("KILL_SWITCH_OVERRIDE")
    if override is not None and override.strip() != "":
        return override.strip().lower() in {"true", "1", "yes", "on"}

    default_ssm = "true" if os.environ.get("AWS_LAMBDA_FUNCTION_NAME") else "false"
    use_ssm = os.environ.get("USE_AWS_SSM", default_ssm).lower() == "true"
    if not use_ssm and ssm_client is None:
        return False

    ttl_sec = float(os.environ.get("KILL_SWITCH_CACHE_TTL_SEC", "5"))
    now = time.monotonic()
    if ttl_sec > 0 and ssm_client is None and now < float(_KILL_SWITCH_CACHE["expiresAt"]):
        return bool(_KILL_SWITCH_CACHE["value"])

    param_name = (
        os.environ.get("SSM_KILL_SWITCH_PARAM")
        or os.environ.get("KILL_SWITCH_PARAM_NAME")
        or "/matragate/prod/kill-switch"
    )
    region = os.environ.get("AWS_REGION", "ap-south-1")
    try:
        client = ssm_client or boto3.client("ssm", region_name=region)
        resp = client.get_parameter(Name=param_name)
        val = str(resp.get("Parameter", {}).get("Value", "false")).strip().lower()
        active = val in {"true", "1", "yes", "on"}
    except Exception as exc:
        logger.warning("SSM kill switch check failed closed: %s", exc)
        active = True

    _KILL_SWITCH_CACHE["value"] = active
    _KILL_SWITCH_CACHE["expiresAt"] = now + ttl_sec
    return active


def _emit_deny_audit_event(
    *,
    family_id: str,
    child_id: str,
    caregiver_id: str,
    reason_codes: list[str],
    cedar_policies: list[str],
    trace_id: str,
    events_client: Any = None,
) -> None:
    bus_name = os.environ.get("EVENT_BUS_NAME")
    default_eb = "true" if os.environ.get("AWS_LAMBDA_FUNCTION_NAME") else "false"
    use_eb = os.environ.get("USE_AWS_EVENTBRIDGE", default_eb).lower() == "true"
    if not bus_name and not use_eb and events_client is None:
        return

    region = os.environ.get("AWS_REGION", "ap-south-1")
    event_source = os.environ.get("EVENT_SOURCE", "matragate.safety")
    try:
        client = events_client or boto3.client("events", region_name=region)
        client.put_events(
            Entries=[
                {
                    "Source": event_source,
                    "DetailType": "HighSeverityDoseDenied",
                    "EventBusName": bus_name or "default",
                    "Detail": json.dumps(
                        {
                            "familyId": family_id,
                            "childId": child_id,
                            "caregiverId": caregiver_id,
                            "reasonCodes": reason_codes,
                            "cedarPoliciesTriggered": cedar_policies,
                            "xrayTraceId": trace_id,
                        }
                    ),
                }
            ]
        )
    except Exception as exc:
        logger.warning("Non-fatal EventBridge audit emit failed: %s", exc)


def _parse_body(event: dict[str, Any]) -> dict[str, Any]:
    raw_body = event.get("body")
    if raw_body is None or raw_body == "":
        return {}
    if isinstance(raw_body, dict):
        return raw_body
    if event.get("isBase64Encoded"):
        import base64

        raw_body = base64.b64decode(raw_body).decode("utf-8")
    parsed = json.loads(raw_body)
    if not isinstance(parsed, dict):
        raise ValueError("Request body must be a JSON object")
    return parsed


def _parse_route(event: dict[str, Any]) -> tuple[str, str]:
    req_ctx = event.get("requestContext") or {}
    http_info = req_ctx.get("http") or {}
    method = str(http_info.get("method") or event.get("httpMethod") or "GET").upper()
    path = str(event.get("rawPath") or http_info.get("path") or event.get("path") or "/")
    stage = req_ctx.get("stage")
    if stage and stage != "$default" and path.startswith(f"/{stage}/"):
        path = path[len(stage) + 1 :]
    if len(path) > 1 and path.endswith("/"):
        path = path.rstrip("/")
    return method, path


def _compute_duplicate_window_active(ledger_data: dict[str, Any], now_epoch: int) -> bool:
    if isinstance(ledger_data.get("duplicateWindowActive"), bool):
        return bool(ledger_data["duplicateWindowActive"])

    min_lock_seconds = int(os.environ.get("MIN_LOCK_SECONDS", "60"))
    if min_lock_seconds <= 0:
        return False

    last_epoch = ledger_data.get("lastDoseEpochSec")
    if last_epoch is None:
        last_epoch = ledger_data.get("_lastDoseEpochSec")
    if last_epoch is None:
        doses = ledger_data.get("_dosesWithEpoch") or ledger_data.get("doses") or []
        for d in doses:
            ep = d.get("timestampEpochSec")
            if ep is None:
                ep = d.get("epochSec")
            if ep is None and isinstance(d.get("timestamp"), str):
                try:
                    ep = int(datetime.fromisoformat(d["timestamp"].replace("Z", "+00:00")).timestamp())
                except ValueError:
                    ep = None
            if ep is not None and (last_epoch is None or ep > last_epoch):
                last_epoch = ep
    if last_epoch is None:
        return False
    return (now_epoch - int(last_epoch)) < min_lock_seconds


def _handle_health(ssm_client: Any = None) -> dict[str, Any]:
    region = os.environ.get("AWS_REGION", "ap-south-1")
    policy_sha, symcc_verified = deps.get_policy_metadata()
    kill_active = _is_kill_switch_active(ssm_client=ssm_client)
    return _json_response(
        200,
        {
            "status": "ok",
            "region": region,
            "killSwitchActive": kill_active,
            "policySha256": policy_sha,
            "symccVerified": symcc_verified,
            "disclaimer": deps.DISCLAIMER,
        },
    )


def _handle_upsert_child(ledger_client: Any, family_id: str, child_id: str, body: dict[str, Any]) -> dict[str, Any]:
    name = body.get("name")
    age_months = body.get("ageMonths")
    weight_kg = body.get("weightKg")

    if not isinstance(name, str) or not (1 <= len(name.strip()) <= 64):
        return _error_response(400, "INVALID_REQUEST", "name must be 1..64 characters")
    if isinstance(age_months, bool) or not isinstance(age_months, int) or not (0 <= age_months <= 216):
        return _error_response(400, "INVALID_REQUEST", "ageMonths must be an integer 0..216")
    if isinstance(weight_kg, bool) or not isinstance(weight_kg, (int, float)) or not (2.0 <= float(weight_kg) <= 80.0):
        return _error_response(400, "INVALID_REQUEST", "weightKg must be between 2.0 and 80.0")

    profile = deps.ledger_upsert_child(
        ledger_client,
        family_id,
        child_id,
        name=name.strip(),
        age_months=age_months,
        weight_kg=float(weight_kg),
    )
    return _json_response(200, profile)


def _handle_get_ledger(ledger_client: Any, family_id: str, child_id: str) -> dict[str, Any]:
    data = deps.ledger_get_child_ledger(ledger_client, family_id, child_id)
    cleaned = {k: v for k, v in data.items() if not str(k).startswith("_")}
    return _json_response(200, cleaned)


def _handle_get_cabinet(ledger_client: Any, family_id: str) -> dict[str, Any]:
    data = deps.ledger_get_cabinet(ledger_client, family_id)
    if "hazards" not in data:
        data["hazards"] = deps.compute_cabinet_hazards(data.get("items", []))
    return _json_response(200, data)


def _handle_add_cabinet_item(ledger_client: Any, family_id: str, body: dict[str, Any]) -> dict[str, Any]:
    required = ("productId", "displayName", "formulation", "containsCpmPeFdc", "ingredients", "addedBy")
    for field in required:
        if field not in body:
            return _error_response(400, "INVALID_REQUEST", f"Missing required field: {field}")

    if body["formulation"] not in {"drops", "syrup", "suspension", "tablet"}:
        return _error_response(400, "INVALID_REQUEST", "Invalid formulation")
    if not isinstance(body["containsCpmPeFdc"], bool):
        return _error_response(400, "INVALID_REQUEST", "containsCpmPeFdc must be boolean")
    if not isinstance(body["ingredients"], list) or len(body["ingredients"]) < 1:
        return _error_response(400, "INVALID_REQUEST", "ingredients must be a non-empty array")

    data = deps.ledger_add_cabinet_item(ledger_client, family_id, body)
    if "hazards" not in data:
        data["hazards"] = deps.compute_cabinet_hazards(data.get("items", []))
    return _json_response(200, data)


def _handle_remove_cabinet_item(ledger_client: Any, family_id: str, product_id: str) -> dict[str, Any]:
    data = deps.ledger_remove_cabinet_item(ledger_client, family_id, product_id)
    if "hazards" not in data:
        data["hazards"] = deps.compute_cabinet_hazards(data.get("items", []))
    return _json_response(200, data)


def _handle_evaluate(
    event: dict[str, Any],
    body: dict[str, Any],
    *,
    ledger_client: Any,
    ssm_client: Any = None,
    textract_client: Any = None,
    bedrock_client: Any = None,
    s3_client: Any = None,
    polly_client: Any = None,
    events_client: Any = None,
    now_epoch_sec: int | None = None,
) -> dict[str, Any]:
    for field in ("familyId", "childId", "caregiverId", "proposedAmount", "proposedUnit"):
        if field not in body or body[field] in (None, ""):
            return _error_response(400, "INVALID_REQUEST", f"Missing required field: {field}")

    family_id = str(body["familyId"]).strip()
    child_id = str(body["childId"]).strip()
    caregiver_id = str(body["caregiverId"]).strip()
    proposed_amount = body["proposedAmount"]
    proposed_unit = str(body["proposedUnit"])
    language = str(body.get("language") or "en")

    if isinstance(proposed_amount, bool) or not isinstance(proposed_amount, (int, float)) or not (
        0 < float(proposed_amount) <= 100
    ):
        return _error_response(400, "INVALID_REQUEST", "proposedAmount must be > 0 and <= 100")
    if proposed_unit not in {"ml", "tablet"}:
        return _error_response(400, "INVALID_REQUEST", "proposedUnit must be 'ml' or 'tablet'")
    if language not in {"hi", "en"}:
        return _error_response(400, "INVALID_REQUEST", "language must be 'hi' or 'en'")

    demo_id = body.get("demoScenarioId")
    image_b64 = body.get("imageBase64")
    if demo_id is not None and demo_id not in VALID_DEMO_SCENARIOS:
        return _error_response(400, "INVALID_REQUEST", f"Unsupported demoScenarioId: {demo_id}")

    region = os.environ.get("AWS_REGION", "ap-south-1")
    trace_id = _get_trace_id(event)
    now_epoch = int(now_epoch_sec if now_epoch_sec is not None else time.time())
    kill_active = _is_kill_switch_active(ssm_client=ssm_client)

    ledger_data = deps.ledger_get_child_ledger(
        ledger_client, family_id, child_id, now_epoch_sec=now_epoch
    )
    child = ledger_data["child"]
    expected_version = int(ledger_data["stateVersion"])
    prior_doses = ledger_data.get("_dosesWithEpoch") or ledger_data.get("doses") or []
    duplicate_window = _compute_duplicate_window_active(ledger_data, now_epoch)

    bedrock_model_id = os.environ.get("BEDROCK_MODEL_ID", DEFAULT_BEDROCK_MODEL_ID)
    if demo_id:
        sim = get_demo_scenario(demo_id)
        nova_ext = sim["novaExtraction"]
        textract_lines = sim["textractLines"]
        textract_block_count = int(sim["textractBlockCount"])
    elif image_b64:
        ext_out = run_parallel_extraction(
            str(image_b64),
            region_name=region,
            model_id=bedrock_model_id,
            textract_client=textract_client,
            bedrock_client=bedrock_client,
            s3_client=s3_client,
        )
        nova_ext = ext_out["novaExtraction"]
        textract_lines = ext_out["textractLines"]
        textract_block_count = int(ext_out["textractBlockCount"])
        bedrock_model_id = str(ext_out["bedrockModelId"])
    else:
        nova_ext = {
            "brandName": "Unprovided Label Image",
            "formulation": "unknown",
            "labelCompleteness": "unreadable",
            "confidencePct": 0,
            "ingredients": [],
        }
        textract_lines = []
        textract_block_count = 0

    catalog_product = deps.lookup_catalog_product(
        str(nova_ext.get("brandName") or ""),
        nova_ext.get("productId"),
    )
    salt_aliases = deps.get_salt_aliases()

    corroborated = corroborate_extraction(
        nova_ext,
        textract_lines,
        salt_aliases,
        catalog_product=catalog_product,
    )

    extraction_ingredients: list[dict[str, Any]] = []
    for ing in corroborated["ingredients"]:
        mg_per_unit = float(ing.get("mgPerUnit") or 0.0)
        proposed_dose_mg = round(mg_per_unit * float(proposed_amount), 4)
        entry: dict[str, Any] = {
            "name": ing["name"],
            "proposedDoseMg": proposed_dose_mg,
        }
        if mg_per_unit > 0:
            entry["mgPerUnit"] = mg_per_unit
        extraction_ingredients.append(entry)

    extraction_response = {
        "brandName": corroborated["brandName"],
        "productId": corroborated["productId"],
        "formulation": corroborated["formulation"],
        "labelCompleteness": corroborated["labelCompleteness"],
        "confidencePct": corroborated["confidencePct"],
        "labelVerified": corroborated["labelVerified"],
        "textractTokensMatched": corroborated["textractTokensMatched"],
        "ingredients": extraction_ingredients,
    }

    is_non_splittable = bool(
        corroborated["adultFormulation"]
        or (corroborated["formulation"] in {"tablet", "cut_blister"} and not corroborated["splittable"])
    )

    pk_out = deps.run_pk_engine(
        child_weight_kg=float(child["weightKg"]),
        child_age_months=int(child["ageMonths"]),
        proposed_ingredients=extraction_ingredients,
        proposed_unit=proposed_unit,
        proposed_amount=float(proposed_amount),
        prior_doses=prior_doses,
        label_verified=bool(corroborated["labelVerified"]),
        ocr_confidence_pct=int(corroborated["confidencePct"]),
        kill_switch_active=kill_active,
        contains_cpm_pe_fdc=bool(corroborated["containsCpmPeFdc"]),
        is_non_splittable=is_non_splittable,
        duplicate_window_active=duplicate_window,
        now_epoch_sec=now_epoch,
    )
    pk_summary = pk_out["pkSummary"]
    cedar_context = pk_out["cedarContext"]

    cedar_res = deps.run_cedar_evaluation(
        cedar_context,
        family_id=family_id,
        child_id=child_id,
        caregiver_id=caregiver_id,
        child_age_months=int(child["ageMonths"]),
        child_weight_kg=float(child["weightKg"]),
    )

    verdict = cedar_res["verdict"]
    reason_codes = cedar_res["reasonCodes"]
    policies_triggered = cedar_res["cedarPoliciesTriggered"]

    if verdict == "DENY":
        _emit_deny_audit_event(
            family_id=family_id,
            child_id=child_id,
            caregiver_id=caregiver_id,
            reason_codes=reason_codes,
            cedar_policies=policies_triggered,
            trace_id=trace_id,
            events_client=events_client,
        )

    explanation_text = build_explanation_text(
        verdict=verdict,
        reason_codes=reason_codes,
        language=language,
        pk_summary=pk_summary,
        extraction=extraction_response,
    )
    audio_b64 = synthesize_voice_explanation(
        explanation_text,
        language=language,
        region_name=region,
        polly_client=polly_client,
    )

    ingredients_mg_map = {
        ing["name"]: float(ing["proposedDoseMg"])
        for ing in extraction_ingredients
        if float(ing.get("proposedDoseMg", 0.0)) > 0
    }
    eval_token = issue_eval_token(
        family_id=family_id,
        child_id=child_id,
        expected_version=expected_version,
        verdict=verdict,
        dose_summary={
            "productId": corroborated["productId"] or "generic_verified",
            "displayName": corroborated["brandName"],
            "proposedAmount": float(proposed_amount),
            "proposedUnit": proposed_unit,
            "ingredientsMg": ingredients_mg_map,
        },
        now_epoch_sec=now_epoch,
    )

    return _json_response(
        200,
        {
            "verdict": verdict,
            "reasonCodes": reason_codes,
            "cedarPoliciesTriggered": policies_triggered,
            "extraction": extraction_response,
            "pkSummary": pk_summary,
            "explanationText": explanation_text,
            "language": language,
            "audioBase64": audio_b64,
            "evalToken": eval_token,
            "expectedVersion": expected_version,
            "disclaimer": deps.DISCLAIMER,
            "awsProof": {
                "region": region,
                "xrayTraceId": trace_id,
                "bedrockModelId": bedrock_model_id,
                "textractBlockCount": textract_block_count,
                "cedarLatencyMs": cedar_res["cedarLatencyMs"],
                "policySha256": cedar_res["policySha256"],
                "symccVerified": cedar_res["symccVerified"],
                "killSwitchActive": kill_active,
            },
        },
    )


def _handle_commit(
    body: dict[str, Any],
    *,
    ledger_client: Any,
    ssm_client: Any = None,
    now_epoch_sec: int | None = None,
) -> dict[str, Any]:
    for field in ("familyId", "childId", "caregiverId", "evalToken", "expectedVersion", "idempotencyKey"):
        if field not in body or body[field] in (None, ""):
            return _error_response(400, "INVALID_REQUEST", f"Missing required field: {field}")

    family_id = str(body["familyId"]).strip()
    child_id = str(body["childId"]).strip()
    caregiver_id = str(body["caregiverId"]).strip()
    eval_token = str(body["evalToken"])
    expected_version = body["expectedVersion"]
    idempotency_key = str(body["idempotencyKey"])

    if isinstance(expected_version, bool) or not isinstance(expected_version, int) or expected_version < 0:
        return _error_response(400, "INVALID_REQUEST", "expectedVersion must be a non-negative integer")
    if not (8 <= len(idempotency_key) <= 128):
        return _error_response(400, "INVALID_REQUEST", "idempotencyKey must be 8..128 characters")

    try:
        committed = authorize_commit_via_cedar(
            ledger_client=ledger_client,
            kill_switch_fn=lambda: _is_kill_switch_active(ssm_client=ssm_client),
            family_id=family_id,
            child_id=child_id,
            caregiver_id=caregiver_id,
            eval_token=eval_token,
            expected_version=expected_version,
            idempotency_key=idempotency_key,
            now_epoch_fn=(lambda: int(now_epoch_sec)) if now_epoch_sec is not None else None,
        )
        return _json_response(201, committed)
    except CedarCommitDeniedError as exc:
        return _error_response(403, exc.code, exc.message)
    except Exception as exc:
        if isinstance(exc, deps.CaregiverRaceConflictError) or type(exc).__name__ == "CaregiverRaceConflictError":
            code, msg, current_ver = deps.get_race_conflict_details(exc)
            return _json_response(
                409,
                {
                    "code": code,
                    "message": msg,
                    "currentVersion": current_ver,
                },
            )
        raise


def handle_event(
    event: dict[str, Any],
    *,
    ledger_client: Any = None,
    ssm_client: Any = None,
    textract_client: Any = None,
    bedrock_client: Any = None,
    s3_client: Any = None,
    polly_client: Any = None,
    events_client: Any = None,
    now_epoch_sec: int | None = None,
) -> dict[str, Any]:
    """Testable entrypoint supporting explicit client injection."""
    method, path = _parse_route(event)
    if method == "OPTIONS":
        return {"statusCode": 204, "headers": dict(CORS_HEADERS), "body": ""}

    active_ledger = ledger_client if ledger_client is not None else get_ledger_client()

    try:
        body = _parse_body(event) if method in {"POST", "PUT"} else {}
    except Exception as exc:
        return _error_response(400, "INVALID_JSON", str(exc))

    if method == "GET" and path == "/v1/health":
        return _handle_health(ssm_client=ssm_client)

    m_child = re.fullmatch(r"/v1/families/([^/]+)/children/([^/]+)", path)
    if method == "PUT" and m_child:
        return _handle_upsert_child(active_ledger, m_child.group(1), m_child.group(2), body)

    m_ledger = re.fullmatch(r"/v1/families/([^/]+)/children/([^/]+)/ledger", path)
    if method == "GET" and m_ledger:
        return _handle_get_ledger(active_ledger, m_ledger.group(1), m_ledger.group(2))

    m_cabinet = re.fullmatch(r"/v1/families/([^/]+)/cabinet", path)
    if method == "GET" and m_cabinet:
        return _handle_get_cabinet(active_ledger, m_cabinet.group(1))
    if method == "POST" and m_cabinet:
        return _handle_add_cabinet_item(active_ledger, m_cabinet.group(1), body)

    m_cabinet_item = re.fullmatch(r"/v1/families/([^/]+)/cabinet/([^/]+)", path)
    if method == "DELETE" and m_cabinet_item:
        return _handle_remove_cabinet_item(active_ledger, m_cabinet_item.group(1), m_cabinet_item.group(2))

    if method == "POST" and path == "/v1/evaluate":
        return _handle_evaluate(
            event,
            body,
            ledger_client=active_ledger,
            ssm_client=ssm_client,
            textract_client=textract_client,
            bedrock_client=bedrock_client,
            s3_client=s3_client,
            polly_client=polly_client,
            events_client=events_client,
            now_epoch_sec=now_epoch_sec,
        )

    if method == "POST" and path == "/v1/doses/commit":
        return _handle_commit(
            body,
            ledger_client=active_ledger,
            ssm_client=ssm_client,
            now_epoch_sec=now_epoch_sec,
        )

    return _error_response(404, "NOT_FOUND", f"No route for {method} {path}")


def lambda_handler(event: dict[str, Any], context: Any = None) -> dict[str, Any]:
    """AWS Lambda HTTP API v2 handler."""
    return handle_event(event)


if HAS_POWERTOOLS and tracer is not None:
    lambda_handler = tracer.capture_lambda_handler(lambda_handler)
