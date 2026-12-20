"""AWS Lambda HTTP API v2 router implementing all 7 MATRAGATE OpenAPI endpoints."""

from __future__ import annotations

from datetime import datetime, timezone
import hashlib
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
from .splitting import must_not_split
from .extraction import DEFAULT_BEDROCK_MODEL_ID, run_parallel_extraction
from .strands_orchestrator import CedarCommitDeniedError, authorize_commit_via_cedar
from .auth import auth_required, caller, family_for_request, is_member
from .label_metadata import corroborate_expiry, parse_pack_size
from .push import cancel_reminder_push, notify_dose_logged, schedule_reminder_push
from .tokens import issue_cabinet_token, issue_eval_token, verify_cabinet_token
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
    "Access-Control-Allow-Methods": "GET,POST,PUT,PATCH,DELETE,OPTIONS",
}

VALID_DEMO_SCENARIOS = {
    "drops_mixup_5ml",
    "cpm_pe_stacking_under4",
    "cut_blister_dolo650",
    "safe_syrup_5ml",
}

_RUNTIME_LEDGER: Any = None
_KILL_SWITCH_CACHE: dict[str, Any] = {"value": False, "expiresAt": 0.0}


LIQUID_FORMULATIONS = {"drops", "syrup", "suspension"}
TABLET_FORMULATIONS = {"tablet", "cut_blister"}
MIN_INTERVAL_SECONDS = {"paracetamol": 4 * 3600, "ibuprofen": 6 * 3600}
MAX_REMINDER_AHEAD_SECONDS = 48 * 3600
IDENTIFICATION_LABELS = {
    "label": "Verified from label",
    "cabinet": "Matched to your cabinet",
    "parent_confirmed": "Confirmed by you",
    "unidentified": "Not identified",
}


def _iso(epoch_sec: int) -> str:
    return datetime.fromtimestamp(int(epoch_sec), tz=timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _parse_iso_epoch(value: Any) -> int | None:
    if not isinstance(value, str) or not value:
        return None
    try:
        dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return int(dt.timestamp())


def _composition_text(ingredients: list[dict[str, Any]], formulation: str) -> str:
    parts: list[str] = []
    for ing in ingredients:
        name = str(ing.get("name") or "").replace("_", " ").title()
        if ing.get("mgPerTablet") is not None:
            parts.append(f"{name} {float(ing['mgPerTablet']):g} mg per tablet")
        elif ing.get("mgPerMl") is not None:
            per_ml = float(ing["mgPerMl"])
            if formulation in ("syrup", "suspension"):
                parts.append(f"{name} {per_ml * 5:g} mg per 5 mL")
            else:
                parts.append(f"{name} {per_ml:g} mg per mL")
    return " + ".join(parts)


def _catalog_public(product: dict[str, Any]) -> dict[str, Any]:
    return {
        "productId": product["id"],
        "displayName": product["displayName"],
        "formulation": product["formulation"],
        "composition": _composition_text(product.get("ingredients", []), product["formulation"]),
        "ingredients": product.get("ingredients", []),
        "containsCpmPeFdc": bool(product.get("containsCpmPeFdc", False)),
        "restrictedUnderMonths": product.get("restrictedUnderMonths"),
    }


def _cabinet_item_from_catalog(product: dict[str, Any], *, added_by: str) -> dict[str, Any]:
    return {
        "productId": product["id"],
        "displayName": product["displayName"],
        "formulation": product["formulation"],
        "containsCpmPeFdc": bool(product.get("containsCpmPeFdc", False)),
        "restrictedUnderMonths": product.get("restrictedUnderMonths"),
        "ingredients": [dict(i) for i in product.get("ingredients", [])],
        "addedBy": added_by,
        "source": "manual",
        "adultFormulation": bool(product.get("adultFormulation", False)),
        "splittable": bool(product.get("splittable", False)),
    }


def _cabinet_item_from_label(
    corroborated: dict[str, Any],
    catalog_product: dict[str, Any] | None,
    textract_lines: list[str],
    nova_extraction: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Build a cabinet item from a label-verified scan (composition exactly as verified)."""
    formulation = corroborated["formulation"]
    is_tablet = formulation == "tablet"
    ingredients = []
    for ing in corroborated["ingredients"]:
        mg = float(ing.get("mgPerUnit") or 0.0)
        ingredients.append({"name": ing["name"], ("mgPerTablet" if is_tablet else "mgPerMl"): mg})
    if catalog_product is not None:
        product_id = str(catalog_product["id"])
        display_name = str(catalog_product["displayName"])
        restricted = catalog_product.get("restrictedUnderMonths")
    else:
        digest = hashlib.sha256(
            json.dumps([corroborated["brandName"], ingredients], sort_keys=True).encode("utf-8")
        ).hexdigest()[:8]
        slug = re.sub(r"[^a-z0-9]+", "-", corroborated["brandName"].lower()).strip("-")[:40] or "medicine"
        product_id = f"label-{slug}-{digest}"
        display_name = corroborated["brandName"]
        restricted = None
    if corroborated["containsCpmPeFdc"]:
        restricted = max(int(restricted or 0), 48)
    item: dict[str, Any] = {
        "productId": product_id,
        "displayName": display_name,
        "formulation": formulation,
        "containsCpmPeFdc": bool(corroborated["containsCpmPeFdc"]),
        "restrictedUnderMonths": restricted,
        "ingredients": ingredients,
        "source": "label",
        "adultFormulation": bool(corroborated.get("adultFormulation", False)),
        "splittable": bool(corroborated.get("splittable", False)),
    }
    expiry = corroborate_expiry((nova_extraction or {}).get("expiry"), textract_lines)
    if expiry:
        item["expiry"] = expiry
    pack = parse_pack_size(textract_lines, formulation)
    if pack:
        item.update(pack)
        item["quantityRemaining"] = pack["packSize"]
    return item


def _corroborated_from_known_composition(
    *,
    display_name: str,
    product_id: str,
    formulation: str,
    ingredients: list[dict[str, Any]],
    contains_cpm_pe_fdc: bool,
    adult_formulation: bool,
    splittable: bool,
) -> dict[str, Any]:
    """Composition already known (cabinet item or parent-confirmed catalog product)."""
    normalized = []
    for ing in ingredients:
        mg = ing.get("mgPerTablet") if ing.get("mgPerTablet") is not None else ing.get("mgPerMl")
        if mg is None:
            mg = ing.get("mgPerUnit")
        entry: dict[str, Any] = {"name": str(ing["name"])}
        if mg is not None and float(mg) > 0:
            entry["mgPerUnit"] = float(mg)
        normalized.append(entry)
    names = {i["name"] for i in normalized}
    complete = bool(normalized) and all("mgPerUnit" in i for i in normalized)
    return {
        "brandName": display_name,
        "productId": product_id,
        "formulation": formulation,
        "labelCompleteness": "complete" if complete else "unreadable",
        "confidencePct": 100 if complete else 0,
        "labelVerified": complete,
        "textractTokensMatched": [],
        "ingredients": normalized,
        "containsCpmPeFdc": bool(contains_cpm_pe_fdc or {"chlorpheniramine", "phenylephrine"} <= names),
        "adultFormulation": bool(adult_formulation),
        "splittable": bool(splittable),
    }


def _brand_query(brand_name: str) -> str:
    text = re.sub(r"\([^)]*\)", " ", brand_name or "")
    text = re.sub(r"(?i)\b(scissor|cut|blister|strip|tablet|tab|tablets|syrup|suspension|drops)\b", " ", text)
    return " ".join(text.replace("-", " ").split())


def _identification_candidates(
    brand_name: str, cabinet_items: list[dict[str, Any]], limit: int = 6
) -> list[dict[str, Any]]:
    """Short list for the cut-strip picker: the family's cabinet first, then the catalog."""
    query = _brand_query(brand_name)
    if not query:
        return []
    catalog_hits = deps.catalog_search(query, limit=limit)
    hit_ids = [p["id"] for p in catalog_hits]
    out: list[dict[str, Any]] = []
    first_word = query.split()[0].lower()
    for item in cabinet_items:
        words = re.sub(r"[^a-z0-9 ]+", " ", str(item.get("displayName", "")).lower()).split()
        if item.get("productId") in hit_ids or (len(first_word) >= 3 and first_word in words):
            out.append(
                {
                    "productId": item["productId"],
                    "displayName": item["displayName"],
                    "formulation": item["formulation"],
                    "composition": _composition_text(item.get("ingredients", []), item["formulation"]),
                    "source": "cabinet",
                }
            )
    in_cabinet = {c["productId"] for c in out}
    for product in catalog_hits:
        if product["id"] not in in_cabinet:
            out.append({**_catalog_public(product), "source": "catalog"})
    for entry in out:
        entry.pop("ingredients", None)
        entry.pop("containsCpmPeFdc", None)
        entry.pop("restrictedUnderMonths", None)
    return out[:limit]


def _child_age_months(ledger: dict[str, Any]) -> int | None:
    child = ledger.get("child") or {}
    age = child.get("ageMonths")
    return int(age) if isinstance(age, (int, float)) and not isinstance(age, bool) else None


def _next_eligible_at(doses: list[dict[str, Any]], age_months: int | None = None) -> dict[str, str | None]:
    """Earliest time each ruled ingredient may be given again (minimum gap only, not a schedule)."""
    out: dict[str, str | None] = {}
    gaps = {
        **MIN_INTERVAL_SECONDS,
        **{name: deps.antihistamine_min_gap_seconds(name, age_months) for name in ("cetirizine", "levocetirizine")},
    }
    for ingredient, gap in gaps.items():
        last: int | None = None
        for dose in doses:
            if float((dose.get("ingredientsMg") or {}).get(ingredient, 0) or 0) <= 0:
                continue
            epoch = dose.get("timestampEpochSec")
            if epoch is None:
                epoch = _parse_iso_epoch(dose.get("timestamp"))
            if epoch is not None and (last is None or int(epoch) > last):
                last = int(epoch)
        out[ingredient] = _iso(last + gap) if last is not None else None
    # No switching between paracetamol and ibuprofen inside the other's gap (REQ-03.4).
    pcm, ibu = out.get("paracetamol"), out.get("ibuprofen")
    out["paracetamol"] = max(filter(None, (pcm, ibu)), default=None)
    out["ibuprofen"] = max(filter(None, (ibu, pcm)), default=None)
    return out


def _ingredients_mg_for(item: dict[str, Any], amount: float) -> dict[str, float]:
    """mg of each ingredient in `amount` ml or tablets of a saved medicine."""
    out: dict[str, float] = {}
    for ing in item.get("ingredients") or []:
        per_unit = ing.get("mgPerTablet") if ing.get("mgPerTablet") is not None else ing.get("mgPerMl")
        if per_unit is None:
            per_unit = ing.get("mgPerUnit")
        if per_unit is not None and float(per_unit) > 0:
            out[str(ing["name"])] = round(float(per_unit) * float(amount), 4)
    return out


def _reminder_as_dose(reminder: dict[str, Any], cabinet_by_id: dict[str, dict[str, Any]]) -> dict[str, Any] | None:
    """A pending reminder counted as a dose at its due time (planned, not yet given)."""
    mg = reminder.get("ingredientsMg")
    if not mg:
        item = cabinet_by_id.get(str(reminder.get("cabinetProductId") or ""))
        mg = _ingredients_mg_for(item, float(reminder["proposedAmount"])) if item else None
    if not mg:
        return None
    return {
        "doseId": f"planned-{reminder['reminderId']}",
        "timestampEpochSec": int(reminder["dueEpochSec"]),
        "ingredientsMg": dict(mg),
    }


def _check_saved_medicine_dose(
    *,
    item: dict[str, Any],
    amount: float,
    unit: str,
    at_epoch: int,
    prior_doses: list[dict[str, Any]],
    child: dict[str, Any],
    family_id: str,
    child_id: str,
    caregiver_id: str,
    kill_active: bool,
    duplicate_window: bool = False,
) -> dict[str, Any]:
    """The same dose check as /v1/evaluate, for a saved medicine at a chosen time."""
    corroborated = _corroborated_from_known_composition(
        display_name=str(item["displayName"]),
        product_id=str(item["productId"]),
        formulation=str(item["formulation"]),
        ingredients=list(item.get("ingredients") or []),
        contains_cpm_pe_fdc=bool(item.get("containsCpmPeFdc")),
        adult_formulation=bool(item.get("adultFormulation")),
        splittable=bool(item.get("splittable")),
    )
    extraction_ingredients: list[dict[str, Any]] = []
    for ing in corroborated["ingredients"]:
        entry: dict[str, Any] = {
            "name": ing["name"],
            "proposedDoseMg": round(float(ing.get("mgPerUnit") or 0.0) * float(amount), 4),
        }
        if ing.get("mgPerUnit"):
            entry["mgPerUnit"] = float(ing["mgPerUnit"])
        extraction_ingredients.append(entry)
    pk_out = deps.run_pk_engine(
        child_weight_kg=float(child["weightKg"]),
        child_age_months=int(child["ageMonths"]),
        proposed_ingredients=extraction_ingredients,
        proposed_unit=unit,
        proposed_amount=float(amount),
        prior_doses=[d for d in prior_doses if int(d["timestampEpochSec"]) <= at_epoch],
        label_verified=bool(corroborated["labelVerified"]),
        ocr_confidence_pct=int(corroborated["confidencePct"]),
        kill_switch_active=kill_active,
        contains_cpm_pe_fdc=bool(corroborated["containsCpmPeFdc"]),
        is_non_splittable=must_not_split(corroborated["brandName"], corroborated["formulation"]),
        duplicate_window_active=duplicate_window,
        now_epoch_sec=at_epoch,
    )
    cedar_res = deps.run_cedar_evaluation(
        pk_out["cedarContext"],
        family_id=family_id,
        child_id=child_id,
        caregiver_id=caregiver_id,
        child_age_months=int(child["ageMonths"]),
        child_weight_kg=float(child["weightKg"]),
    )
    ingredients_mg = {
        i["name"]: float(i["proposedDoseMg"]) for i in extraction_ingredients if float(i["proposedDoseMg"]) > 0
    }
    return {
        "verdict": cedar_res["verdict"],
        "reasonCodes": list(cedar_res["reasonCodes"]),
        "doseSummary": {
            "productId": str(item["productId"]),
            "displayName": str(item["displayName"]),
            "proposedAmount": float(amount),
            "proposedUnit": unit,
            "ingredientsMg": ingredients_mg,
            "cabinetProductId": str(item["productId"]),
        },
    }


def _earliest_for(item: dict[str, Any], doses: list[dict[str, Any]], age_months: int | None) -> int:
    eligible = _next_eligible_at(doses, age_months)
    names = {str(i.get("name")) for i in item.get("ingredients") or []}
    return max((_parse_iso_epoch(eligible[n]) or 0 for n in names if eligible.get(n)), default=0)


def _handle_list_children(ledger_client: Any, family_id: str) -> dict[str, Any]:
    lister = getattr(ledger_client, "list_children", None)
    children = deps._to_plain(lister(family_id)) if callable(lister) else []
    return _json_response(200, {"children": children})


def _find_cabinet_item(ledger_client: Any, family_id: str, product_id: str) -> dict[str, Any] | None:
    cabinet = deps.ledger_get_cabinet(ledger_client, family_id)
    for item in cabinet.get("items", []):
        if item.get("productId") == product_id:
            return item
    return None


def _unit_mismatch(formulation: str, unit: str) -> str | None:
    if formulation in LIQUID_FORMULATIONS and unit != "ml":
        return f"{formulation} is measured in mL, not tablets"
    if formulation in TABLET_FORMULATIONS and unit != "tablet":
        return "tablets are counted in tablets, not mL"
    return None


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


def _handle_get_ledger(
    ledger_client: Any, family_id: str, child_id: str, *, now_epoch_sec: int | None = None
) -> dict[str, Any]:
    data = deps.ledger_get_child_ledger(ledger_client, family_id, child_id, now_epoch_sec=now_epoch_sec)
    doses_with_epoch = data.get("_dosesWithEpoch") or data.get("doses") or []
    cleaned = {k: v for k, v in data.items() if not str(k).startswith("_")}
    cleaned.setdefault("reminders", [])
    cleaned["nextEligibleAt"] = _next_eligible_at(doses_with_epoch, _child_age_months(data))
    return _json_response(200, cleaned)


def _handle_catalog(event: dict[str, Any]) -> dict[str, Any]:
    params = event.get("queryStringParameters") or {}
    query = str(params.get("q") or "").strip()[:80]
    products = deps.catalog_search(query, limit=8) if query else deps.catalog_list()
    return _json_response(200, {"query": query, "products": [_catalog_public(p) for p in products]})


def _handle_cabinet_scan(
    ledger_client: Any,
    family_id: str,
    body: dict[str, Any],
    *,
    textract_client: Any = None,
    bedrock_client: Any = None,
    s3_client: Any = None,
) -> dict[str, Any]:
    """"Scan my cabinet": verify a label with no dose involved and add it if verified."""
    added_by = str(body.get("addedBy") or "").strip()
    if not added_by:
        return _error_response(400, "INVALID_REQUEST", "Missing required field: addedBy")
    demo_id = body.get("demoScenarioId")
    if demo_id is not None and demo_id not in VALID_DEMO_SCENARIOS:
        return _error_response(400, "INVALID_REQUEST", f"Unsupported demoScenarioId: {demo_id}")
    if not demo_id and not body.get("imageBase64"):
        return _error_response(400, "INVALID_REQUEST", "Provide imageBase64 or demoScenarioId")

    label = _run_label_extraction(
        body,
        region=os.environ.get("AWS_REGION", "ap-south-1"),
        textract_client=textract_client,
        bedrock_client=bedrock_client,
        s3_client=s3_client,
    )
    nova_ext = label["novaExtraction"]
    catalog_product = deps.lookup_catalog_product(
        str(nova_ext.get("brandName") or ""), nova_ext.get("productId")
    )
    corroborated = corroborate_extraction(
        nova_ext, label["textractLines"], deps.get_salt_aliases(), catalog_product=catalog_product
    )
    if not corroborated["labelVerified"] or corroborated["formulation"] not in {
        "drops", "syrup", "suspension", "tablet"
    }:
        items = deps.ledger_get_cabinet(ledger_client, family_id).get("items", [])
        return _json_response(
            422,
            {
                "code": "UNVERIFIABLE_LABEL",
                "message": (
                    "The label could not be verified, so it was not added. Photograph the side "
                    "that says what each mL or tablet contains, or pick the medicine from the list."
                ),
                "candidates": _identification_candidates(corroborated["brandName"], items),
            },
        )
    item = _cabinet_item_from_label(corroborated, catalog_product, label["textractLines"], nova_ext)
    item["addedBy"] = added_by
    data = deps.ledger_add_cabinet_item(ledger_client, family_id, item)
    return _json_response(200, {**data, "addedItem": item})



def _handle_get_cabinet(ledger_client: Any, family_id: str) -> dict[str, Any]:
    data = deps.ledger_get_cabinet(ledger_client, family_id)
    if "hazards" not in data:
        data["hazards"] = deps.compute_cabinet_hazards(data.get("items", []))
    return _json_response(200, data)


_CABINET_EDITABLE = ("expiry", "quantityRemaining", "packSize", "lowStockThreshold", "quantityUnit")


def _validate_cabinet_edits(body: dict[str, Any]) -> tuple[dict[str, Any], str | None]:
    changes: dict[str, Any] = {}
    if "expiry" in body and body["expiry"] not in (None, ""):
        if not isinstance(body["expiry"], str) or not re.fullmatch(r"\d{4}-(0[1-9]|1[0-2])", body["expiry"]):
            return {}, "expiry must look like YYYY-MM"
        changes["expiry"] = body["expiry"]
    for key in ("quantityRemaining", "packSize", "lowStockThreshold"):
        if key in body and body[key] is not None:
            val = body[key]
            if isinstance(val, bool) or not isinstance(val, (int, float)) or not (0 <= float(val) <= 5000):
                return {}, f"{key} must be a number between 0 and 5000"
            changes[key] = float(val)
    if "quantityUnit" in body and body["quantityUnit"] is not None:
        if body["quantityUnit"] not in ("ml", "tablet"):
            return {}, "quantityUnit must be 'ml' or 'tablet'"
        changes["quantityUnit"] = body["quantityUnit"]
    return changes, None


def _handle_add_cabinet_item(
    ledger_client: Any, family_id: str, body: dict[str, Any], *, now_epoch_sec: int | None = None
) -> dict[str, Any]:
    edits, err = _validate_cabinet_edits(body)
    if err:
        return _error_response(400, "INVALID_REQUEST", err)

    if body.get("cabinetToken"):
        try:
            item = verify_cabinet_token(
                str(body["cabinetToken"]), family_id=family_id, now_epoch_sec=now_epoch_sec
            )
        except ValueError as exc:
            return _error_response(403, "INVALID_CABINET_TOKEN", str(exc))
        added_by = str(body.get("addedBy") or "").strip()
        if not added_by:
            return _error_response(400, "INVALID_REQUEST", "Missing required field: addedBy")
        data = deps.ledger_add_cabinet_item(
            ledger_client, family_id, {**item, **edits, "addedBy": added_by, "source": "label"}
        )
        if "hazards" not in data:
            data["hazards"] = deps.compute_cabinet_hazards(data.get("items", []))
        return _json_response(200, data)

    if body.get("catalogProductId"):
        product = deps.lookup_catalog_product("", str(body["catalogProductId"]))
        if product is None:
            return _error_response(404, "NOT_FOUND", "Unknown catalog product")
        added_by = str(body.get("addedBy") or "").strip()
        if not added_by:
            return _error_response(400, "INVALID_REQUEST", "Missing required field: addedBy")
        item = _cabinet_item_from_catalog(product, added_by=added_by)
        if "quantityRemaining" in edits and "quantityUnit" not in edits:
            edits["quantityUnit"] = "tablet" if product["formulation"] == "tablet" else "ml"
        data = deps.ledger_add_cabinet_item(ledger_client, family_id, {**item, **edits})
        if "hazards" not in data:
            data["hazards"] = deps.compute_cabinet_hazards(data.get("items", []))
        return _json_response(200, data)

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

    # A client-supplied composition is never trusted as label-verified.
    data = deps.ledger_add_cabinet_item(ledger_client, family_id, {**body, "source": "manual"})
    if "hazards" not in data:
        data["hazards"] = deps.compute_cabinet_hazards(data.get("items", []))
    return _json_response(200, data)


def _handle_update_cabinet_item(
    ledger_client: Any, family_id: str, product_id: str, body: dict[str, Any]
) -> dict[str, Any]:
    changes, err = _validate_cabinet_edits(body)
    if err:
        return _error_response(400, "INVALID_REQUEST", err)
    if not changes:
        return _error_response(400, "INVALID_REQUEST", "Nothing to update")
    try:
        data = deps.ledger_update_cabinet_item(ledger_client, family_id, product_id, changes)
    except KeyError:
        return _error_response(404, "NOT_FOUND", "That medicine is not in this family's cabinet")
    return _json_response(200, data)


def _handle_create_reminder(
    ledger_client: Any,
    family_id: str,
    child_id: str,
    body: dict[str, Any],
    *,
    now_epoch_sec: int | None = None,
    scheduler_client: Any = None,
    ssm_client: Any = None,
) -> dict[str, Any]:
    now = int(now_epoch_sec if now_epoch_sec is not None else time.time())
    created_by = str(body.get("createdBy") or "").strip()
    if not created_by:
        return _error_response(400, "INVALID_REQUEST", "Missing required field: createdBy")
    amount = body.get("proposedAmount")
    unit = body.get("proposedUnit")
    if isinstance(amount, bool) or not isinstance(amount, (int, float)) or not (0 < float(amount) <= 100):
        return _error_response(400, "INVALID_REQUEST", "proposedAmount must be > 0 and <= 100")
    if unit not in ("ml", "tablet"):
        return _error_response(400, "INVALID_REQUEST", "proposedUnit must be 'ml' or 'tablet'")
    due = _parse_iso_epoch(body.get("dueAt"))
    if due is None:
        return _error_response(400, "INVALID_REQUEST", "dueAt must be an ISO-8601 time")
    if due <= now or due > now + MAX_REMINDER_AHEAD_SECONDS:
        return _error_response(400, "INVALID_REQUEST", "dueAt must be in the next 48 hours")

    display_name = str(body.get("displayName") or "").strip()
    cabinet_pid = body.get("cabinetProductId")
    if not cabinet_pid:
        # Every reminder is a checked dose, so it must name a saved medicine.
        return _error_response(400, "MEDICINE_REQUIRED", "Choose a saved medicine for the reminder")
    if cabinet_pid:
        item = _find_cabinet_item(ledger_client, family_id, str(cabinet_pid))
        if item is None:
            return _error_response(404, "NOT_FOUND", "That medicine is not in this family's cabinet")
        display_name = display_name or str(item["displayName"])
        mismatch = _unit_mismatch(str(item["formulation"]), str(unit))
        if mismatch:
            return _error_response(400, "UNIT_MISMATCH", f"Unit does not fit this medicine: {mismatch}")
        # The reminder is the safety check: the planned dose is checked now, at its due time,
        # against the doses already given and every other pending reminder for this child.
        ledger = deps.ledger_get_child_ledger(ledger_client, family_id, child_id, now_epoch_sec=now)
        child = ledger["child"]
        if child.get("profileSet") is False:
            return _error_response(400, "PROFILE_NOT_SET", "Add the child's age and weight first")
        cabinet_by_id = {
            str(i.get("productId")): i for i in deps.ledger_get_cabinet(ledger_client, family_id).get("items", [])
        }
        logged = list(ledger.get("_dosesWithEpoch") or ledger.get("doses") or [])
        for d in logged:
            if d.get("timestampEpochSec") is None:
                d["timestampEpochSec"] = _parse_iso_epoch(d.get("timestamp")) or 0
        # Overdue reminders nobody marked are left out: they were either given (and logged) or not.
        pending = [
            r for r in ledger.get("reminders") or [] if r.get("status") == "pending" and int(r["dueEpochSec"]) >= now
        ]
        planned = {r["reminderId"]: _reminder_as_dose(r, cabinet_by_id) for r in pending}
        before = logged + [d for r in pending if int(r["dueEpochSec"]) <= due and (d := planned[r["reminderId"]])]
        new_mg = _ingredients_mg_for(item, float(amount))
        kill_active = _is_kill_switch_active(ssm_client=ssm_client)
        check = _check_saved_medicine_dose(
            item=item, amount=float(amount), unit=str(unit), at_epoch=due, prior_doses=before,
            child=child, family_id=family_id, child_id=child_id, caregiver_id=created_by,
            kill_active=kill_active,
        )
        if check["verdict"] != "ALLOW":
            payload: dict[str, Any] = {
                "code": "REMINDER_NOT_SAFE",
                "message": "That dose would not be safe at that time.",
                "reasonCodes": check["reasonCodes"],
            }
            earliest = _earliest_for(item, before, _child_age_months(ledger))
            if earliest > due:
                payload.update(code="TOO_EARLY", earliestAt=_iso(earliest),
                               message="That is sooner than the minimum gap since the last dose.")
            return _json_response(400, payload)
        new_dose = {"doseId": "planned-new", "timestampEpochSec": due, "ingredientsMg": new_mg}
        # A later reminder must still be safe once this one is added.
        for later in sorted(pending, key=lambda r: int(r["dueEpochSec"])):
            later_due = int(later["dueEpochSec"])
            later_item = cabinet_by_id.get(str(later.get("cabinetProductId") or ""))
            if later_due <= due or later_due - due >= 86400 or later_item is None:
                continue
            prior = logged + [new_dose] + [
                d for r in pending
                if r["reminderId"] != later["reminderId"] and int(r["dueEpochSec"]) <= later_due
                and (d := planned[r["reminderId"]])
            ]
            later_check = _check_saved_medicine_dose(
                item=later_item, amount=float(later["proposedAmount"]), unit=str(later["proposedUnit"]),
                at_epoch=later_due, prior_doses=prior, child=child, family_id=family_id,
                child_id=child_id, caregiver_id=created_by, kill_active=kill_active,
            )
            if later_check["verdict"] != "ALLOW":
                return _json_response(
                    400,
                    {
                        "code": "REMINDER_CLASH",
                        "message": "This would make a later reminder unsafe.",
                        "reasonCodes": later_check["reasonCodes"],
                        "clashWith": {"displayName": later["displayName"], "dueAt": later["dueAt"]},
                    },
                )
    if not (1 <= len(display_name) <= 120):
        return _error_response(400, "INVALID_REQUEST", "displayName or cabinetProductId is required")

    reminder = deps.ledger_create_reminder(
        ledger_client,
        family_id,
        child_id,
        {
            "dueEpochSec": due,
            "displayName": display_name,
            "proposedAmount": float(amount),
            "proposedUnit": unit,
            "createdBy": created_by,
            "cabinetProductId": str(cabinet_pid) if cabinet_pid else None,
            "note": body.get("note"),
            "ingredientsMg": new_mg if cabinet_pid else None,
        },
        now_epoch_sec=now,
    )
    push_scheduled = schedule_reminder_push(family_id, child_id, reminder, client=scheduler_client)
    return _json_response(201, {**reminder, "pushScheduled": push_scheduled})


def _log_reminder_dose(
    ledger_client: Any,
    family_id: str,
    child_id: str,
    reminder_id: str,
    caregiver_id: str,
    *,
    now_epoch_sec: int | None,
    ssm_client: Any,
) -> dict[str, Any]:
    """Log the dose a reminder planned. Returns {"doseId": ...} or {"error": response}."""
    now = int(now_epoch_sec if now_epoch_sec is not None else time.time())
    ledger = deps.ledger_get_child_ledger(ledger_client, family_id, child_id, now_epoch_sec=now)
    reminder = next((r for r in ledger.get("reminders") or [] if r.get("reminderId") == reminder_id), None)
    if reminder is None:
        return {"error": _error_response(404, "NOT_FOUND", "Reminder not found")}
    if reminder.get("status") != "pending":
        return {
            "error": _json_response(
                409,
                {
                    "code": "ALREADY_RESOLVED",
                    "message": "This reminder was already marked by another caregiver.",
                    "status": reminder.get("status"),
                },
            )
        }
    item = _find_cabinet_item(ledger_client, family_id, str(reminder.get("cabinetProductId") or ""))
    if item is None:
        return {"error": _error_response(409, "MEDICINE_REMOVED", "This medicine is no longer saved")}
    logged = list(ledger.get("_dosesWithEpoch") or ledger.get("doses") or [])
    for d in logged:
        if d.get("timestampEpochSec") is None:
            d["timestampEpochSec"] = _parse_iso_epoch(d.get("timestamp")) or 0
    check = _check_saved_medicine_dose(
        item=item,
        amount=float(reminder["proposedAmount"]),
        unit=str(reminder["proposedUnit"]),
        at_epoch=now,
        prior_doses=logged,
        child=ledger["child"],
        family_id=family_id,
        child_id=child_id,
        caregiver_id=caregiver_id,
        kill_active=_is_kill_switch_active(ssm_client=ssm_client),
        duplicate_window=_compute_duplicate_window_active(ledger, now),
    )
    if check["verdict"] != "ALLOW":
        payload: dict[str, Any] = {
            "code": "NOT_SAFE_NOW",
            "message": "Something changed since the reminder was set. Don't give this dose now.",
            "reasonCodes": check["reasonCodes"],
        }
        earliest = _earliest_for(item, logged, _child_age_months(ledger))
        if earliest > now:
            payload["earliestAt"] = _iso(earliest)
        return {"error": _json_response(409, payload)}
    token = issue_eval_token(
        family_id=family_id,
        child_id=child_id,
        expected_version=int(ledger["stateVersion"]),
        verdict="ALLOW",
        dose_summary=check["doseSummary"],
        now_epoch_sec=now,
    )
    try:
        committed = authorize_commit_via_cedar(
            ledger_client=ledger_client,
            kill_switch_fn=lambda: _is_kill_switch_active(ssm_client=ssm_client),
            family_id=family_id,
            child_id=child_id,
            caregiver_id=caregiver_id,
            eval_token=str(token),
            expected_version=int(ledger["stateVersion"]),
            # One reminder logs at most one dose, even if both parents tap "Given".
            idempotency_key=f"reminder-{family_id}-{reminder_id}"[:128],
            now_epoch_fn=(lambda: now) if now_epoch_sec is not None else None,
        )
    except CedarCommitDeniedError as exc:
        return {"error": _error_response(403, exc.code, exc.message)}
    except Exception as exc:
        if isinstance(exc, deps.CaregiverRaceConflictError) or type(exc).__name__ == "CaregiverRaceConflictError":
            code, msg, current_ver = deps.get_race_conflict_details(exc)
            return {"error": _json_response(409, {"code": code, "message": msg, "currentVersion": current_ver})}
        raise
    return {"doseId": committed["doseId"]}


def _handle_resolve_reminder(
    ledger_client: Any,
    family_id: str,
    child_id: str,
    reminder_id: str,
    body: dict[str, Any],
    *,
    now_epoch_sec: int | None = None,
    scheduler_client: Any = None,
    ssm_client: Any = None,
) -> dict[str, Any]:
    status = body.get("status")
    caregiver_id = str(body.get("caregiverId") or "").strip()
    dose_id = body.get("doseId")
    if status not in ("given", "skipped"):
        return _error_response(400, "INVALID_REQUEST", "status must be 'given' or 'skipped'")
    if not caregiver_id:
        return _error_response(400, "INVALID_REQUEST", "Missing required field: caregiverId")
    if status == "given" and not dose_id:
        # The dose was checked when the reminder was set. "Given" logs it, after a last look at
        # the ledger in case something changed since (the other parent gave a dose, for example).
        logged = _log_reminder_dose(
            ledger_client, family_id, child_id, reminder_id, caregiver_id,
            now_epoch_sec=now_epoch_sec, ssm_client=ssm_client,
        )
        if "error" in logged:
            return logged["error"]
        dose_id = logged["doseId"]
    elif status == "given":
        # A dose logged separately (scanned and checked) can also close the reminder.
        ledger = deps.ledger_get_child_ledger(ledger_client, family_id, child_id, now_epoch_sec=now_epoch_sec)
        if not any(d.get("doseId") == dose_id for d in ledger.get("doses") or []):
            return _error_response(
                400, "DOSE_NOT_LOGGED", "Mark as given after the dose is checked and logged"
            )
    try:
        reminder = deps.ledger_resolve_reminder(
            ledger_client,
            family_id,
            child_id,
            reminder_id,
            status=str(status),
            caregiver_id=caregiver_id,
            dose_id=str(dose_id) if dose_id else None,
            now_epoch_sec=now_epoch_sec,
        )
    except KeyError:
        return _error_response(404, "NOT_FOUND", "Reminder not found")
    except deps.ReminderConflictError as exc:
        return _json_response(
            409, {"code": "ALREADY_RESOLVED", "message": exc.message, "status": exc.status}
        )
    cancel_reminder_push(reminder_id, client=scheduler_client)
    return _json_response(200, reminder)


def _handle_remove_cabinet_item(ledger_client: Any, family_id: str, product_id: str) -> dict[str, Any]:
    data = deps.ledger_remove_cabinet_item(ledger_client, family_id, product_id)
    if "hazards" not in data:
        data["hazards"] = deps.compute_cabinet_hazards(data.get("items", []))
    return _json_response(200, data)


def _run_label_extraction(
    body: dict[str, Any],
    *,
    region: str,
    textract_client: Any = None,
    bedrock_client: Any = None,
    s3_client: Any = None,
) -> dict[str, Any]:
    """Run the demo scenario or live Textract + Nova extraction, if a label was provided."""
    bedrock_model_id = os.environ.get("BEDROCK_MODEL_ID", DEFAULT_BEDROCK_MODEL_ID)
    demo_id = body.get("demoScenarioId")
    image_b64 = body.get("imageBase64")
    if demo_id:
        sim = get_demo_scenario(demo_id)
        return {
            "provided": True,
            "novaExtraction": sim["novaExtraction"],
            "textractLines": sim["textractLines"],
            "textractBlockCount": int(sim["textractBlockCount"]),
            "bedrockModelId": bedrock_model_id,
        }
    if image_b64:
        ext_out = run_parallel_extraction(
            str(image_b64),
            region_name=region,
            model_id=bedrock_model_id,
            textract_client=textract_client,
            bedrock_client=bedrock_client,
            s3_client=s3_client,
        )
        return {
            "provided": True,
            "novaExtraction": ext_out["novaExtraction"],
            "textractLines": ext_out["textractLines"],
            "textractBlockCount": int(ext_out["textractBlockCount"]),
            "bedrockModelId": str(ext_out["bedrockModelId"]),
        }
    return {
        "provided": False,
        "novaExtraction": None,
        "textractLines": [],
        "textractBlockCount": 0,
        "bedrockModelId": bedrock_model_id,
    }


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

    cabinet_pid = body.get("cabinetProductId")
    confirmed_pid = body.get("confirmedProductId")
    cabinet_items = deps.ledger_get_cabinet(ledger_client, family_id).get("items", [])
    cabinet_by_id = {str(i.get("productId")): i for i in cabinet_items}

    label = _run_label_extraction(
        body,
        region=region,
        textract_client=textract_client,
        bedrock_client=bedrock_client,
        s3_client=s3_client,
    )
    bedrock_model_id = label["bedrockModelId"]
    textract_block_count = label["textractBlockCount"]
    textract_lines = label["textractLines"]
    identification_candidates: list[dict[str, Any]] = []
    cabinet_item_source: str | None = None
    catalog_product: dict[str, Any] | None = None

    if label["provided"]:
        nova_ext = label["novaExtraction"]
        catalog_product = deps.lookup_catalog_product(
            str(nova_ext.get("brandName") or ""),
            nova_ext.get("productId"),
        )
        corroborated = corroborate_extraction(
            nova_ext,
            textract_lines,
            deps.get_salt_aliases(),
            catalog_product=catalog_product,
        )
        identification_source = "label" if corroborated["labelVerified"] else "unidentified"
        if not corroborated["labelVerified"]:
            identification_candidates = _identification_candidates(
                corroborated["brandName"], cabinet_items
            )
    elif cabinet_pid:
        item = cabinet_by_id.get(str(cabinet_pid))
        if item is None:
            return _error_response(404, "NOT_FOUND", "That medicine is not in this family's cabinet")
        corroborated = _corroborated_from_known_composition(
            display_name=str(item["displayName"]),
            product_id=str(item["productId"]),
            formulation=str(item["formulation"]),
            ingredients=list(item.get("ingredients") or []),
            contains_cpm_pe_fdc=bool(item.get("containsCpmPeFdc")),
            adult_formulation=bool(item.get("adultFormulation")),
            splittable=bool(item.get("splittable")),
        )
        identification_source = "cabinet"
        cabinet_item_source = str(item.get("source") or "manual")
    elif confirmed_pid:
        product = deps.lookup_catalog_product("", str(confirmed_pid))
        if product is None:
            return _error_response(404, "NOT_FOUND", "Unknown catalog product")
        corroborated = _corroborated_from_known_composition(
            display_name=str(product["displayName"]),
            product_id=str(product["id"]),
            formulation=str(product["formulation"]),
            ingredients=list(product.get("ingredients") or []),
            contains_cpm_pe_fdc=bool(product.get("containsCpmPeFdc")),
            adult_formulation=bool(product.get("adultFormulation")),
            splittable=bool(product.get("splittable")),
        )
        identification_source = "parent_confirmed"
    else:
        corroborated = corroborate_extraction(
            {
                "brandName": "Unprovided Label Image",
                "formulation": "unknown",
                "labelCompleteness": "unreadable",
                "confidencePct": 0,
                "ingredients": [],
            },
            [],
            deps.get_salt_aliases(),
        )
        identification_source = "unidentified"

    if corroborated["labelVerified"]:
        mismatch = _unit_mismatch(corroborated["formulation"], proposed_unit)
        if mismatch:
            return _error_response(400, "UNIT_MISMATCH", f"Unit does not fit this medicine: {mismatch}")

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
        "identificationSource": identification_source,
        "identificationLabel": IDENTIFICATION_LABELS[identification_source],
    }
    if cabinet_item_source is not None:
        extraction_response["cabinetItemSource"] = cabinet_item_source

    is_non_splittable = must_not_split(corroborated["brandName"], corroborated["formulation"])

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
    dose_summary: dict[str, Any] = {
        "productId": corroborated["productId"] or "generic_verified",
        "displayName": corroborated["brandName"],
        "proposedAmount": float(proposed_amount),
        "proposedUnit": proposed_unit,
        "ingredientsMg": ingredients_mg_map,
    }
    if corroborated["productId"] and str(corroborated["productId"]) in cabinet_by_id:
        dose_summary["cabinetProductId"] = str(corroborated["productId"])
    eval_token = issue_eval_token(
        family_id=family_id,
        child_id=child_id,
        expected_version=expected_version,
        verdict=verdict,
        dose_summary=dose_summary,
        now_epoch_sec=now_epoch,
    )

    cabinet_offer: dict[str, Any] | None = None
    reminder_source: dict[str, str] | None = None
    if identification_source == "label" and corroborated["formulation"] in {"drops", "syrup", "suspension", "tablet"}:
        candidate = _cabinet_item_from_label(
            corroborated, catalog_product, textract_lines, label.get("novaExtraction")
        )
        if candidate["productId"] not in cabinet_by_id:
            cabinet_offer = {
                "candidate": {
                    **candidate,
                    "composition": _composition_text(candidate["ingredients"], candidate["formulation"]),
                },
                "cabinetToken": issue_cabinet_token(family_id=family_id, item=candidate, now_epoch_sec=now_epoch),
            }
        else:
            reminder_source = {"cabinetProductId": candidate["productId"]}

    # What a reminder for this medicine can point to (reminders need a saved medicine).
    if identification_source == "cabinet":
        reminder_source = {"cabinetProductId": str(cabinet_pid)}
    elif cabinet_offer is not None:
        reminder_source = {"cabinetToken": cabinet_offer["cabinetToken"]}
    elif identification_source == "parent_confirmed":
        reminder_source = (
            {"cabinetProductId": str(confirmed_pid)}
            if str(confirmed_pid) in cabinet_by_id
            else {"catalogProductId": str(confirmed_pid)}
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
            "identificationCandidates": identification_candidates,
            "cabinetOffer": cabinet_offer,
            "reminderSource": reminder_source,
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


def _handle_me(ledger_client: Any, user: dict[str, str]) -> dict[str, Any]:
    lister = getattr(ledger_client, "list_user_families", None)
    families = lister(user["userId"]) if lister else []
    return _json_response(200, {**user, "families": families})


def _handle_create_family(ledger_client: Any, user: dict[str, str], *, now_epoch_sec: int | None) -> dict[str, Any]:
    from ledger.membership import new_family_id

    adder = getattr(ledger_client, "add_family_member", None)
    if adder is None:
        return _error_response(503, "MEMBERSHIP_UNAVAILABLE", "Family accounts are not available right now.")
    family_id = new_family_id()
    member = adder(
        family_id, user["userId"], email=user["email"], display_name=user["displayName"],
        role="owner", now_epoch_sec=now_epoch_sec,
    )
    return _json_response(201, {"familyId": family_id, "member": member})


def _handle_create_invite(
    ledger_client: Any, family_id: str, user: dict[str, str], *, now_epoch_sec: int | None
) -> dict[str, Any]:
    creator = getattr(ledger_client, "create_invite", None)
    if creator is None:
        return _error_response(503, "MEMBERSHIP_UNAVAILABLE", "Invites are not available right now.")
    invite = creator(family_id, user["userId"], now_epoch_sec=now_epoch_sec)
    return _json_response(201, {k: invite[k] for k in ("code", "familyId", "expiresAt")})


def _handle_accept_invite(
    ledger_client: Any, code: str, user: dict[str, str], *, now_epoch_sec: int | None
) -> dict[str, Any]:
    from ledger.membership import InviteError

    accept = getattr(ledger_client, "accept_invite", None)
    if accept is None:
        return _error_response(503, "MEMBERSHIP_UNAVAILABLE", "Invites are not available right now.")
    try:
        member = accept(
            code, user["userId"], email=user["email"], display_name=user["displayName"],
            now_epoch_sec=now_epoch_sec,
        )
    except InviteError as exc:
        return _error_response(404, "INVITE_INVALID", str(exc))
    return _json_response(200, {"familyId": member["familyId"], "member": member})


def _handle_save_push_subscription(
    ledger_client: Any, family_id: str, user: dict[str, str], body: dict[str, Any], *, now_epoch_sec: int | None
) -> dict[str, Any]:
    if not hasattr(ledger_client, "save_push_subscription"):
        return _error_response(503, "PUSH_UNAVAILABLE", "Phone notifications are not available right now.")
    try:
        saved = ledger_client.save_push_subscription(
            family_id,
            user["userId"],
            body.get("subscription"),
            now_epoch_sec=now_epoch_sec,
            language="hi" if body.get("language") == "hi" else "en",
        )
    except ValueError as exc:
        return _error_response(400, "INVALID_SUBSCRIPTION", str(exc))
    return _json_response(201, saved)


def _handle_delete_push_subscription(ledger_client: Any, family_id: str, subscription_id: str) -> dict[str, Any]:
    if not hasattr(ledger_client, "delete_push_subscription"):
        return _error_response(503, "PUSH_UNAVAILABLE", "Phone notifications are not available right now.")
    ledger_client.delete_push_subscription(family_id, subscription_id)
    return _json_response(200, {"subscriptionId": subscription_id, "deleted": True})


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
    scheduler_client: Any = None,
    lambda_client: Any = None,
    now_epoch_sec: int | None = None,
) -> dict[str, Any]:
    """Testable entrypoint supporting explicit client injection."""
    method, path = _parse_route(event)
    if method == "OPTIONS":
        return {"statusCode": 204, "headers": dict(CORS_HEADERS), "body": ""}

    active_ledger = ledger_client if ledger_client is not None else get_ledger_client()

    try:
        body = _parse_body(event) if method in {"POST", "PUT", "PATCH"} else {}
    except Exception as exc:
        return _error_response(400, "INVALID_JSON", str(exc))

    if method == "GET" and path == "/v1/health":
        return _handle_health(ssm_client=ssm_client)

    if method == "GET" and path == "/v1/catalog":
        return _handle_catalog(event)

    user = caller(event)
    if path == "/v1/me" or path == "/v1/families" or path.startswith("/v1/invites/") or (
        method == "POST" and re.fullmatch(r"/v1/families/[^/]+/invites", path)
    ) or re.fullmatch(r"/v1/families/[^/]+/push-subscriptions(/[^/]+)?", path):
        if user is None:
            return _error_response(401, "UNAUTHENTICATED", "Sign in first.")
    family_in_scope = family_for_request(method, path, body)
    if family_in_scope is not None and (auth_required() or user is not None):
        if user is None:
            return _error_response(401, "UNAUTHENTICATED", "Sign in first.")
        if not family_in_scope or not is_member(active_ledger, family_in_scope, user["userId"]):
            return _error_response(
                403, "NOT_A_FAMILY_MEMBER", "You are not a member of this family. Ask your partner for an invite."
            )

    if method == "GET" and path == "/v1/me":
        return _handle_me(active_ledger, user)
    if method == "POST" and path == "/v1/families":
        return _handle_create_family(active_ledger, user, now_epoch_sec=now_epoch_sec)
    m_invite_create = re.fullmatch(r"/v1/families/([^/]+)/invites", path)
    if method == "POST" and m_invite_create:
        return _handle_create_invite(active_ledger, m_invite_create.group(1), user, now_epoch_sec=now_epoch_sec)
    m_invite_accept = re.fullmatch(r"/v1/invites/([A-Za-z0-9]{6,20})/accept", path)
    if method == "POST" and m_invite_accept:
        return _handle_accept_invite(active_ledger, m_invite_accept.group(1), user, now_epoch_sec=now_epoch_sec)

    m_push = re.fullmatch(r"/v1/families/([^/]+)/push-subscriptions", path)
    if method == "POST" and m_push:
        return _handle_save_push_subscription(
            active_ledger, m_push.group(1), user, body, now_epoch_sec=now_epoch_sec
        )
    m_push_item = re.fullmatch(r"/v1/families/([^/]+)/push-subscriptions/([0-9a-f]{32})", path)
    if method == "DELETE" and m_push_item:
        return _handle_delete_push_subscription(active_ledger, m_push_item.group(1), m_push_item.group(2))

    m_children = re.fullmatch(r"/v1/families/([^/]+)/children", path)
    if method == "GET" and m_children:
        return _handle_list_children(active_ledger, m_children.group(1))

    m_child = re.fullmatch(r"/v1/families/([^/]+)/children/([^/]+)", path)
    if method == "PUT" and m_child:
        return _handle_upsert_child(active_ledger, m_child.group(1), m_child.group(2), body)

    m_ledger = re.fullmatch(r"/v1/families/([^/]+)/children/([^/]+)/ledger", path)
    if method == "GET" and m_ledger:
        return _handle_get_ledger(
            active_ledger, m_ledger.group(1), m_ledger.group(2), now_epoch_sec=now_epoch_sec
        )

    m_scan = re.fullmatch(r"/v1/families/([^/]+)/cabinet/scan", path)
    if method == "POST" and m_scan:
        return _handle_cabinet_scan(
            active_ledger,
            m_scan.group(1),
            body,
            textract_client=textract_client,
            bedrock_client=bedrock_client,
            s3_client=s3_client,
        )

    m_reminders = re.fullmatch(r"/v1/families/([^/]+)/children/([^/]+)/reminders", path)
    if method == "POST" and m_reminders:
        return _handle_create_reminder(
            active_ledger,
            m_reminders.group(1),
            m_reminders.group(2),
            body,
            now_epoch_sec=now_epoch_sec,
            scheduler_client=scheduler_client,
            ssm_client=ssm_client,
        )
    m_resolve = re.fullmatch(
        r"/v1/families/([^/]+)/children/([^/]+)/reminders/([^/]+)/resolve", path
    )
    if method == "POST" and m_resolve:
        resp = _handle_resolve_reminder(
            active_ledger,
            m_resolve.group(1),
            m_resolve.group(2),
            m_resolve.group(3),
            body,
            now_epoch_sec=now_epoch_sec,
            scheduler_client=scheduler_client,
            ssm_client=ssm_client,
        )
        if resp["statusCode"] == 200 and user is not None and body.get("status") == "given" and not body.get("doseId"):
            dose_id = json.loads(resp["body"]).get("doseId")
            if dose_id:
                notify_dose_logged(m_resolve.group(1), m_resolve.group(2), dose_id, user["userId"], client=lambda_client)
        return resp

    m_cabinet = re.fullmatch(r"/v1/families/([^/]+)/cabinet", path)
    if method == "GET" and m_cabinet:
        return _handle_get_cabinet(active_ledger, m_cabinet.group(1))
    if method == "POST" and m_cabinet:
        return _handle_add_cabinet_item(
            active_ledger, m_cabinet.group(1), body, now_epoch_sec=now_epoch_sec
        )

    m_cabinet_item = re.fullmatch(r"/v1/families/([^/]+)/cabinet/([^/]+)", path)
    if method == "PATCH" and m_cabinet_item:
        return _handle_update_cabinet_item(
            active_ledger, m_cabinet_item.group(1), m_cabinet_item.group(2), body
        )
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
        resp = _handle_commit(
            body,
            ledger_client=active_ledger,
            ssm_client=ssm_client,
            now_epoch_sec=now_epoch_sec,
        )
        if resp["statusCode"] == 201 and user is not None:
            # Let the other parent's phones know (REQ-16.6); best effort, never blocks the log.
            notify_dose_logged(
                str(body["familyId"]),
                str(body["childId"]),
                json.loads(resp["body"])["doseId"],
                user["userId"],
                client=lambda_client,
            )
        return resp

    return _error_response(404, "NOT_FOUND", f"No route for {method} {path}")


def lambda_handler(event: dict[str, Any], context: Any = None) -> dict[str, Any]:
    """AWS Lambda HTTP API v2 handler."""
    return handle_event(event)


if HAS_POWERTOOLS and tracer is not None:
    lambda_handler = tracer.capture_lambda_handler(lambda_handler)
