"""MATRAGATE single-table DynamoDB family ledger and Home Medicine Cabinet client.

Implements REQ-09 (atomic TransactWriteItems optimistic locking + time-window guard)
and REQ-13 (shared Home Medicine Cabinet + deterministic shelf hazard detection).
"""

from __future__ import annotations

import copy
import math
import os
import threading
import time
import uuid
from datetime import datetime, timezone
from decimal import Decimal, ROUND_CEILING
from typing import Any

import boto3
from boto3.dynamodb.types import TypeDeserializer, TypeSerializer
from botocore.exceptions import ClientError

from .errors import CaregiverRaceConflictError

_SERIALIZER = TypeSerializer()
_DESERIALIZER = TypeDeserializer()
_MOTO_TXN_LOCK = threading.RLock()


def _is_moto_client(ddb_client: Any) -> bool:
    """Detect in-process Moto mock so multithreaded tests simulate linearizable DDB txns."""
    try:
        handlers = ddb_client.meta.events._emitter._handlers.prefix_search(
            "before-send.dynamodb.TransactWriteItems"
        )
        return any("moto" in type(h).__module__ for h in handlers)
    except Exception:
        return False


_PARACETAMOL_ALIASES = frozenset(
    {"paracetamol", "paracetamol ip", "acetaminophen", "pcm"}
)


def _iso_utc(epoch_sec: int) -> str:
    return datetime.fromtimestamp(int(epoch_sec), tz=timezone.utc).strftime(
        "%Y-%m-%dT%H:%M:%SZ"
    )


def _to_ddb_value(value: Any) -> Any:
    if isinstance(value, bool):
        return value
    if isinstance(value, int):
        return value
    if isinstance(value, float):
        return Decimal(str(value))
    if isinstance(value, Decimal):
        return value
    if isinstance(value, dict):
        return {str(k): _to_ddb_value(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [_to_ddb_value(v) for v in value]
    return value


def _serialize_item(item: dict[str, Any]) -> dict[str, dict[str, Any]]:
    converted = _to_ddb_value(item)
    return {k: _SERIALIZER.serialize(v) for k, v in converted.items()}


def _from_ddb_value(value: Any) -> Any:
    if isinstance(value, Decimal):
        if value == value.to_integral_value():
            return int(value)
        return float(value)
    if isinstance(value, dict):
        return {k: _from_ddb_value(v) for k, v in value.items()}
    if isinstance(value, list):
        return [_from_ddb_value(v) for v in value]
    return value


def _deserialize_item(raw_item: dict[str, Any]) -> dict[str, Any]:
    plain = {k: _DESERIALIZER.deserialize(v) for k, v in raw_item.items()}
    return _from_ddb_value(plain)


def _ceil_mg_per_kg_2dp(total_mg: float, weight_kg: float) -> float:
    if total_mg <= 0 or weight_kg <= 0:
        return 0.0
    scaled = (Decimal(str(total_mg)) * Decimal("100")) / Decimal(str(weight_kg))
    ceiled_x100 = int(scaled.to_integral_value(rounding=ROUND_CEILING))
    return ceiled_x100 / 100.0


def _normalize_ingredients_mg(dose_record: dict[str, Any]) -> dict[str, float]:
    raw_map = dose_record.get("ingredientsMg")
    if raw_map is None:
        raw_map = dose_record.get("ingredients_mg")
    if isinstance(raw_map, dict):
        return {str(k): float(v) for k, v in raw_map.items()}

    raw_list = dose_record.get("ingredients")
    if isinstance(raw_list, list):
        result: dict[str, float] = {}
        for entry in raw_list:
            if not isinstance(entry, dict):
                continue
            name = entry.get("name")
            if not name:
                continue
            mg_val = entry.get("proposedDoseMg")
            if mg_val is None:
                mg_val = entry.get("mg")
            if mg_val is not None:
                result[str(name)] = result.get(str(name), 0.0) + float(mg_val)
        return result

    return {}


def _item_has_paracetamol(item: dict[str, Any]) -> bool:
    for ing in item.get("ingredients", []):
        name = str(ing.get("name", "")).strip().lower()
        if name in _PARACETAMOL_ALIASES:
            return True
    return False


def _normalize_cabinet_item(item: dict[str, Any], default_added_at: str | None = None) -> dict[str, Any]:
    ingredients_out: list[dict[str, Any]] = []
    for ing in item.get("ingredients", []):
        cleaned: dict[str, Any] = {"name": str(ing["name"])}
        if ing.get("mgPerMl") is not None:
            cleaned["mgPerMl"] = float(ing["mgPerMl"])
        if ing.get("mgPerTablet") is not None:
            cleaned["mgPerTablet"] = float(ing["mgPerTablet"])
        ingredients_out.append(cleaned)

    restricted = item.get("restrictedUnderMonths")
    if restricted is not None:
        restricted = int(restricted)

    added_at = item.get("addedAt") or default_added_at or _iso_utc(int(time.time()))
    return {
        "productId": str(item["productId"]),
        "displayName": str(item["displayName"]),
        "formulation": str(item["formulation"]),
        "containsCpmPeFdc": bool(item.get("containsCpmPeFdc", False)),
        "restrictedUnderMonths": restricted,
        "ingredients": ingredients_out,
        "addedBy": str(item["addedBy"]),
        "addedAt": str(added_at),
    }


def _normalize_dose_record(raw: dict[str, Any]) -> dict[str, Any]:
    ingredients_mg = {
        str(k): float(v) for k, v in (raw.get("ingredientsMg") or {}).items()
    }
    record: dict[str, Any] = {
        "doseId": str(raw["doseId"]),
        "timestamp": str(raw["timestamp"]),
        "timestampEpochSec": int(raw["timestampEpochSec"]),
        "productId": str(raw["productId"]),
        "displayName": str(raw["displayName"]),
        "proposedAmount": float(raw["proposedAmount"]),
        "proposedUnit": str(raw["proposedUnit"]),
        "caregiverId": str(raw["caregiverId"]),
        "ingredientsMg": ingredients_mg,
    }
    if raw.get("cedarDecision") is not None:
        record["cedarDecision"] = str(raw["cedarDecision"])
    if raw.get("evalHash") is not None:
        record["evalHash"] = str(raw["evalHash"])
    return record


def compute_cabinet_hazards(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Deterministically compute shelf-level hazards for Home Medicine Cabinet items (REQ-13)."""
    hazards: list[dict[str, Any]] = []

    pcm_drops_ids: list[str] = []
    pcm_syrup_ids: list[str] = []
    pcm_distinct_ids: list[str] = []
    cpm_pe_ids: list[str] = []

    for item in items:
        product_id = str(item.get("productId", ""))
        formulation = str(item.get("formulation", "")).strip().lower()
        has_pcm = _item_has_paracetamol(item)

        if has_pcm:
            if product_id and product_id not in pcm_distinct_ids:
                pcm_distinct_ids.append(product_id)
            if formulation == "drops" and product_id not in pcm_drops_ids:
                pcm_drops_ids.append(product_id)
            if formulation in ("syrup", "suspension") and product_id not in pcm_syrup_ids:
                pcm_syrup_ids.append(product_id)

        if item.get("containsCpmPeFdc") is True and product_id not in cpm_pe_ids:
            cpm_pe_ids.append(product_id)

    if pcm_drops_ids and pcm_syrup_ids:
        combined_ids = pcm_drops_ids + [
            pid for pid in pcm_syrup_ids if pid not in pcm_drops_ids
        ]
        hazards.append(
            {
                "code": "CONCENTRATION_MIXUP_RISK",
                "severity": "HIGH",
                "message": (
                    "Cabinet contains both paracetamol drops and paracetamol syrup/suspension. "
                    "Infant drops can be over 4x more concentrated per mL than syrup—always "
                    "verify the label and dosing dropper/syringe before measuring."
                ),
                "productIds": combined_ids,
            }
        )

    if len(pcm_distinct_ids) >= 2:
        hazards.append(
            {
                "code": "HIDDEN_PARACETAMOL_STACKING_RISK",
                "severity": "HIGH",
                "message": (
                    f"{len(pcm_distinct_ids)} distinct products on the shelf contain paracetamol. "
                    "Administering multiple products in the same day risks hidden cumulative overdose."
                ),
                "productIds": pcm_distinct_ids,
            }
        )

    if cpm_pe_ids:
        hazards.append(
            {
                "code": "UNDER_4_RESTRICTED_ITEM_ON_SHELF",
                "severity": "HIGH",
                "message": (
                    "Cabinet holds a chlorpheniramine + phenylephrine (CPM+PE) FDC product "
                    "restricted for children below 4 years under MoHFW/CDSCO S.O. 4595(E)."
                ),
                "productIds": cpm_pe_ids,
            }
        )

    return hazards


class LedgerClient:
    """Amazon DynamoDB single-table client for MATRAGATE family ledger & cabinet."""

    def __init__(
        self,
        table_name: str | None = None,
        region_name: str | None = None,
        min_lock_seconds: int = 60,
        dynamodb_client: Any = None,
    ) -> None:
        self.table_name = table_name or os.environ.get(
            "LEDGER_TABLE_NAME", "MatraGateLedger"
        )
        self.region_name = region_name or os.environ.get("AWS_REGION", "ap-south-1")
        self.min_lock_seconds = int(min_lock_seconds)
        self._client = dynamodb_client or boto3.client(
            "dynamodb", region_name=self.region_name
        )

    def _get_item(self, pk: str, sk: str) -> dict[str, Any] | None:
        resp = self._client.get_item(
            TableName=self.table_name,
            Key=_serialize_item({"PK": pk, "SK": sk}),
            ConsistentRead=True,
        )
        raw = resp.get("Item")
        return _deserialize_item(raw) if raw else None

    def _query_prefix(self, pk: str, sk_prefix: str) -> list[dict[str, Any]]:
        items: list[dict[str, Any]] = []
        kwargs: dict[str, Any] = {
            "TableName": self.table_name,
            "KeyConditionExpression": "PK = :pk AND begins_with(SK, :prefix)",
            "ExpressionAttributeValues": {
                ":pk": {"S": pk},
                ":prefix": {"S": sk_prefix},
            },
            "ConsistentRead": True,
        }
        while True:
            resp = self._client.query(**kwargs)
            for raw in resp.get("Items", []):
                items.append(_deserialize_item(raw))
            last_key = resp.get("LastEvaluatedKey")
            if not last_key:
                break
            kwargs["ExclusiveStartKey"] = last_key
        return items

    def _get_state_item(self, family_id: str, child_id: str) -> dict[str, Any] | None:
        return self._get_item(f"FAMILY#{family_id}#CHILD#{child_id}", "STATE#LATEST")

    def _get_current_version(self, family_id: str, child_id: str) -> int:
        state = self._get_state_item(family_id, child_id)
        if not state:
            return 0
        return int(state.get("version", 0))

    def upsert_child_profile(
        self,
        family_id: str,
        child_id: str,
        name: str,
        age_months: int,
        weight_kg: float,
    ) -> dict[str, Any]:
        now = int(time.time())
        updated_at = _iso_utc(now)
        age_val = int(age_months)
        weight_val = float(weight_kg)

        item = {
            "PK": f"FAMILY#{family_id}",
            "SK": f"CHILD#{child_id}",
            "entityType": "CHILD_PROFILE",
            "familyId": str(family_id),
            "childId": str(child_id),
            "name": str(name),
            "ageMonths": age_val,
            "weightKg": weight_val,
            "updatedAt": updated_at,
        }
        self._client.put_item(
            TableName=self.table_name,
            Item=_serialize_item(item),
        )
        state_version = self._get_current_version(family_id, child_id)
        return {
            "familyId": str(family_id),
            "childId": str(child_id),
            "name": str(name),
            "ageMonths": age_val,
            "weightKg": weight_val,
            "stateVersion": state_version,
            "updatedAt": updated_at,
        }

    def get_child_ledger(
        self,
        family_id: str,
        child_id: str,
        now_epoch_sec: int | None = None,
    ) -> dict[str, Any]:
        now = int(now_epoch_sec) if now_epoch_sec is not None else int(time.time())
        window_start = now - 86400

        state = self._get_state_item(family_id, child_id)
        state_version = int(state.get("version", 0)) if state else 0
        last_dose_epoch_sec = (
            int(state["lastDoseEpochSec"])
            if state and state.get("lastDoseEpochSec") is not None
            else None
        )

        profile_raw = self._get_item(f"FAMILY#{family_id}", f"CHILD#{child_id}")
        if profile_raw:
            child_profile = {
                "familyId": str(profile_raw["familyId"]),
                "childId": str(profile_raw["childId"]),
                "name": str(profile_raw["name"]),
                "ageMonths": int(profile_raw["ageMonths"]),
                "weightKg": float(profile_raw["weightKg"]),
                "stateVersion": state_version,
                "updatedAt": str(profile_raw["updatedAt"]),
            }
        else:
            child_profile = {
                "familyId": str(family_id),
                "childId": str(child_id),
                "name": str(child_id),
                "ageMonths": 28,
                "weightKg": 13.0,
                "stateVersion": state_version,
                "updatedAt": _iso_utc(now),
            }

        raw_doses = self._query_prefix(
            f"FAMILY#{family_id}#CHILD#{child_id}", "DOSE#"
        )
        doses: list[dict[str, Any]] = []
        for raw_dose in raw_doses:
            dose_epoch = int(raw_dose.get("timestampEpochSec", 0))
            if window_start <= dose_epoch <= now:
                doses.append(_normalize_dose_record(raw_dose))

        doses.sort(key=lambda d: (d["timestampEpochSec"], d["doseId"]))

        rolling_24h_mg: dict[str, float] = {}
        for dose in doses:
            for ing_name, mg_val in dose["ingredientsMg"].items():
                rolling_24h_mg[ing_name] = round(
                    rolling_24h_mg.get(ing_name, 0.0) + float(mg_val), 6
                )

        weight_kg = float(child_profile["weightKg"])
        rolling_24h_mg_per_kg = {
            ing_name: _ceil_mg_per_kg_2dp(total_mg, weight_kg)
            for ing_name, total_mg in rolling_24h_mg.items()
        }

        duplicate_window_active = bool(
            last_dose_epoch_sec is not None
            and (now - last_dose_epoch_sec) < self.min_lock_seconds
        )

        return {
            "child": child_profile,
            "stateVersion": state_version,
            "rolling24hMg": rolling_24h_mg,
            "rolling24hMgPerKg": rolling_24h_mg_per_kg,
            "doses": doses,
            "lastDoseEpochSec": last_dose_epoch_sec,
            "duplicateWindowActive": duplicate_window_active,
        }

    def commit_dose(
        self,
        family_id: str,
        child_id: str,
        caregiver_id: str,
        expected_version: int,
        idempotency_key: str,
        dose_record: dict[str, Any],
        now_epoch_sec: int | None = None,
    ) -> dict[str, Any]:
        expected_ver = int(expected_version)
        if expected_ver < 0:
            raise ValueError("expected_version must be >= 0")

        now = int(now_epoch_sec) if now_epoch_sec is not None else int(time.time())
        epoch_ms = (
            int(now * 1000)
            if now_epoch_sec is not None
            else (time.time_ns() // 1_000_000)
        )
        committed_at = _iso_utc(now)

        dose_id = str(
            dose_record.get("doseId")
            or dose_record.get("dose_id")
            or f"dose-{uuid.uuid4().hex[:12]}"
        )
        product_id = str(
            dose_record.get("productId") or dose_record.get("product_id") or "unknown"
        )
        display_name = str(
            dose_record.get("displayName")
            or dose_record.get("display_name")
            or dose_record.get("brandName")
            or product_id
        )
        raw_amount = dose_record.get("proposedAmount")
        if raw_amount is None:
            raw_amount = dose_record.get("proposed_amount", 0.0)
        proposed_amount = float(raw_amount)
        proposed_unit = str(
            dose_record.get("proposedUnit") or dose_record.get("proposed_unit") or "ml"
        )
        ingredients_mg = _normalize_ingredients_mg(dose_record)
        last_ingredient = str(
            dose_record.get("lastIngredient")
            or (
                "paracetamol"
                if "paracetamol" in ingredients_mg
                else next(iter(ingredients_mg), "unknown")
            )
        )

        idem_item = {
            "PK": f"IDEM#{idempotency_key}",
            "SK": "LOCK",
            "entityType": "IDEMPOTENCY_LOCK",
            "doseId": dose_id,
            "familyId": str(family_id),
            "childId": str(child_id),
            "createdAt": committed_at,
            "ttl": now + 86400,
        }

        dose_item: dict[str, Any] = {
            "PK": f"FAMILY#{family_id}#CHILD#{child_id}",
            "SK": f"DOSE#{epoch_ms:013d}#{dose_id}",
            "entityType": "DOSE_EVENT",
            "doseId": dose_id,
            "timestamp": committed_at,
            "timestampEpochSec": now,
            "productId": product_id,
            "displayName": display_name,
            "proposedAmount": proposed_amount,
            "proposedUnit": proposed_unit,
            "caregiverId": str(caregiver_id),
            "ingredientsMg": ingredients_mg,
            "ttl": now + (30 * 86400),
        }
        if dose_record.get("cedarDecision") is not None:
            dose_item["cedarDecision"] = str(dose_record["cedarDecision"])
        if dose_record.get("evalHash") is not None:
            dose_item["evalHash"] = str(dose_record["evalHash"])

        state_key = _serialize_item(
            {"PK": f"FAMILY#{family_id}#CHILD#{child_id}", "SK": "STATE#LATEST"}
        )

        if expected_ver == 0:
            state_update = {
                "TableName": self.table_name,
                "Key": state_key,
                "ConditionExpression": "attribute_not_exists(PK)",
                "UpdateExpression": (
                    "SET #v = :one, lastDoseEpochSec = :now, "
                    "lastCaregiverId = :cg, lastIngredient = :ing, entityType = :et"
                ),
                "ExpressionAttributeNames": {"#v": "version"},
                "ExpressionAttributeValues": {
                    ":one": {"N": "1"},
                    ":now": {"N": str(now)},
                    ":cg": {"S": str(caregiver_id)},
                    ":ing": {"S": last_ingredient},
                    ":et": {"S": "STATE_LATEST"},
                },
            }
        else:
            # Algebraically equivalent to (:now - lastDoseEpochSec) >= :minLockSeconds
            # because DynamoDB ConditionExpressions disallow arithmetic operators.
            max_allowed_last_epoch = now - self.min_lock_seconds
            state_update = {
                "TableName": self.table_name,
                "Key": state_key,
                "ConditionExpression": (
                    "#v = :expectedVersion AND lastDoseEpochSec <= :maxAllowedLastEpoch"
                ),
                "UpdateExpression": (
                    "SET #v = #v + :one, lastDoseEpochSec = :now, "
                    "lastCaregiverId = :cg, lastIngredient = :ing, entityType = :et"
                ),
                "ExpressionAttributeNames": {"#v": "version"},
                "ExpressionAttributeValues": {
                    ":one": {"N": "1"},
                    ":expectedVersion": {"N": str(expected_ver)},
                    ":maxAllowedLastEpoch": {"N": str(max_allowed_last_epoch)},
                    ":now": {"N": str(now)},
                    ":cg": {"S": str(caregiver_id)},
                    ":ing": {"S": last_ingredient},
                    ":et": {"S": "STATE_LATEST"},
                },
            }

        transact_items = [
            {
                "Put": {
                    "TableName": self.table_name,
                    "Item": _serialize_item(idem_item),
                    "ConditionExpression": "attribute_not_exists(PK)",
                }
            },
            {"Update": state_update},
            {
                "Put": {
                    "TableName": self.table_name,
                    "Item": _serialize_item(dose_item),
                }
            },
        ]

        try:
            if _is_moto_client(self._client):
                with _MOTO_TXN_LOCK:
                    self._client.transact_write_items(TransactItems=transact_items)
            else:
                self._client.transact_write_items(TransactItems=transact_items)
        except ClientError as exc:
            error_code = exc.response.get("Error", {}).get("Code")
            if error_code != "TransactionCanceledException":
                raise

            reasons = exc.response.get("CancellationReasons", [])
            current_version = self._get_current_version(family_id, child_id)
            if len(reasons) > 0 and reasons[0].get("Code") == "ConditionalCheckFailed":
                raise CaregiverRaceConflictError(
                    code="DUPLICATE_IDEMPOTENCY_KEY",
                    message=(
                        "This dose commit request was already processed "
                        "(duplicate idempotency key)."
                    ),
                    current_version=current_version,
                ) from exc

            raise CaregiverRaceConflictError(
                code="DUPLICATE_CAREGIVER_RACE",
                message=(
                    "Another caregiver logged a dose just now. Refreshing family ledger."
                ),
                current_version=current_version,
            ) from exc

        return {
            "doseId": dose_id,
            "newVersion": expected_ver + 1,
            "committedAt": committed_at,
            "dynamodbConditionalWrite": "COMMITTED",
        }

    def list_cabinet(self, family_id: str) -> dict[str, Any]:
        raw_items = self._query_prefix(f"FAMILY#{family_id}", "CABINET#")
        items = [_normalize_cabinet_item(raw) for raw in raw_items]
        items.sort(key=lambda item: (item["addedAt"], item["productId"]))
        return {
            "familyId": str(family_id),
            "items": items,
            "hazards": compute_cabinet_hazards(items),
        }

    def add_cabinet_item(
        self, family_id: str, item: dict[str, Any]
    ) -> dict[str, Any]:
        normalized = _normalize_cabinet_item(
            item, default_added_at=_iso_utc(int(time.time()))
        )
        ddb_item = {
            "PK": f"FAMILY#{family_id}",
            "SK": f"CABINET#{normalized['productId']}",
            "entityType": "CABINET_ITEM",
            **normalized,
        }
        self._client.put_item(
            TableName=self.table_name,
            Item=_serialize_item(ddb_item),
        )
        return self.list_cabinet(family_id)

    def remove_cabinet_item(
        self, family_id: str, product_id: str
    ) -> dict[str, Any]:
        self._client.delete_item(
            TableName=self.table_name,
            Key=_serialize_item(
                {"PK": f"FAMILY#{family_id}", "SK": f"CABINET#{product_id}"}
            ),
        )
        return self.list_cabinet(family_id)


class InMemoryLedgerClient:
    """Thread-safe in-memory mirror of LedgerClient for offline/demo fallback mode."""

    def __init__(
        self,
        min_lock_seconds: int = 60,
        table_name: str = "MatraGateLedger",
    ) -> None:
        self.table_name = table_name
        self.min_lock_seconds = int(min_lock_seconds)
        self._lock = threading.RLock()
        self._profiles: dict[tuple[str, str], dict[str, Any]] = {}
        self._states: dict[tuple[str, str], dict[str, Any]] = {}
        self._doses: dict[tuple[str, str], list[dict[str, Any]]] = {}
        self._idempotency: dict[str, dict[str, Any]] = {}
        self._cabinets: dict[str, dict[str, dict[str, Any]]] = {}

    def upsert_child_profile(
        self,
        family_id: str,
        child_id: str,
        name: str,
        age_months: int,
        weight_kg: float,
    ) -> dict[str, Any]:
        with self._lock:
            now = int(time.time())
            updated_at = _iso_utc(now)
            state = self._states.get((family_id, child_id))
            state_version = int(state["version"]) if state else 0
            profile = {
                "familyId": str(family_id),
                "childId": str(child_id),
                "name": str(name),
                "ageMonths": int(age_months),
                "weightKg": float(weight_kg),
                "stateVersion": state_version,
                "updatedAt": updated_at,
            }
            self._profiles[(str(family_id), str(child_id))] = profile
            return copy.deepcopy(profile)

    def get_child_ledger(
        self,
        family_id: str,
        child_id: str,
        now_epoch_sec: int | None = None,
    ) -> dict[str, Any]:
        with self._lock:
            now = int(now_epoch_sec) if now_epoch_sec is not None else int(time.time())
            window_start = now - 86400
            key = (str(family_id), str(child_id))

            state = self._states.get(key)
            state_version = int(state["version"]) if state else 0
            last_dose_epoch_sec = (
                int(state["lastDoseEpochSec"])
                if state and state.get("lastDoseEpochSec") is not None
                else None
            )

            stored_profile = self._profiles.get(key)
            if stored_profile:
                child_profile = {
                    **copy.deepcopy(stored_profile),
                    "stateVersion": state_version,
                }
            else:
                child_profile = {
                    "familyId": str(family_id),
                    "childId": str(child_id),
                    "name": str(child_id),
                    "ageMonths": 28,
                    "weightKg": 13.0,
                    "stateVersion": state_version,
                    "updatedAt": _iso_utc(now),
                }

            all_doses = self._doses.get(key, [])
            doses = [
                copy.deepcopy(d)
                for d in all_doses
                if window_start <= int(d["timestampEpochSec"]) <= now
            ]
            doses.sort(key=lambda d: (d["timestampEpochSec"], d["doseId"]))

            rolling_24h_mg: dict[str, float] = {}
            for dose in doses:
                for ing_name, mg_val in dose["ingredientsMg"].items():
                    rolling_24h_mg[ing_name] = round(
                        rolling_24h_mg.get(ing_name, 0.0) + float(mg_val), 6
                    )

            weight_kg = float(child_profile["weightKg"])
            rolling_24h_mg_per_kg = {
                ing_name: _ceil_mg_per_kg_2dp(total_mg, weight_kg)
                for ing_name, total_mg in rolling_24h_mg.items()
            }

            duplicate_window_active = bool(
                last_dose_epoch_sec is not None
                and (now - last_dose_epoch_sec) < self.min_lock_seconds
            )

            return {
                "child": child_profile,
                "stateVersion": state_version,
                "rolling24hMg": rolling_24h_mg,
                "rolling24hMgPerKg": rolling_24h_mg_per_kg,
                "doses": doses,
                "lastDoseEpochSec": last_dose_epoch_sec,
                "duplicateWindowActive": duplicate_window_active,
            }

    def commit_dose(
        self,
        family_id: str,
        child_id: str,
        caregiver_id: str,
        expected_version: int,
        idempotency_key: str,
        dose_record: dict[str, Any],
        now_epoch_sec: int | None = None,
    ) -> dict[str, Any]:
        expected_ver = int(expected_version)
        if expected_ver < 0:
            raise ValueError("expected_version must be >= 0")

        now = int(now_epoch_sec) if now_epoch_sec is not None else int(time.time())
        committed_at = _iso_utc(now)
        key = (str(family_id), str(child_id))

        with self._lock:
            state = self._states.get(key)
            current_version = int(state["version"]) if state else 0

            if idempotency_key in self._idempotency:
                raise CaregiverRaceConflictError(
                    code="DUPLICATE_IDEMPOTENCY_KEY",
                    message=(
                        "This dose commit request was already processed "
                        "(duplicate idempotency key)."
                    ),
                    current_version=current_version,
                )

            if expected_ver == 0:
                if state is not None:
                    raise CaregiverRaceConflictError(
                        code="DUPLICATE_CAREGIVER_RACE",
                        message=(
                            "Another caregiver logged a dose just now. Refreshing family ledger."
                        ),
                        current_version=current_version,
                    )
            else:
                if (
                    state is None
                    or int(state["version"]) != expected_ver
                    or (now - int(state["lastDoseEpochSec"])) < self.min_lock_seconds
                ):
                    raise CaregiverRaceConflictError(
                        code="DUPLICATE_CAREGIVER_RACE",
                        message=(
                            "Another caregiver logged a dose just now. Refreshing family ledger."
                        ),
                        current_version=current_version,
                    )

            dose_id = str(
                dose_record.get("doseId")
                or dose_record.get("dose_id")
                or f"dose-{uuid.uuid4().hex[:12]}"
            )
            product_id = str(
                dose_record.get("productId")
                or dose_record.get("product_id")
                or "unknown"
            )
            display_name = str(
                dose_record.get("displayName")
                or dose_record.get("display_name")
                or dose_record.get("brandName")
                or product_id
            )
            raw_amount = dose_record.get("proposedAmount")
            if raw_amount is None:
                raw_amount = dose_record.get("proposed_amount", 0.0)
            proposed_amount = float(raw_amount)
            proposed_unit = str(
                dose_record.get("proposedUnit")
                or dose_record.get("proposed_unit")
                or "ml"
            )
            ingredients_mg = _normalize_ingredients_mg(dose_record)
            last_ingredient = str(
                dose_record.get("lastIngredient")
                or (
                    "paracetamol"
                    if "paracetamol" in ingredients_mg
                    else next(iter(ingredients_mg), "unknown")
                )
            )

            stored_dose: dict[str, Any] = {
                "doseId": dose_id,
                "timestamp": committed_at,
                "timestampEpochSec": now,
                "productId": product_id,
                "displayName": display_name,
                "proposedAmount": proposed_amount,
                "proposedUnit": proposed_unit,
                "caregiverId": str(caregiver_id),
                "ingredientsMg": ingredients_mg,
            }
            if dose_record.get("cedarDecision") is not None:
                stored_dose["cedarDecision"] = str(dose_record["cedarDecision"])
            if dose_record.get("evalHash") is not None:
                stored_dose["evalHash"] = str(dose_record["evalHash"])

            self._idempotency[str(idempotency_key)] = {
                "doseId": dose_id,
                "ttl": now + 86400,
            }
            self._states[key] = {
                "version": expected_ver + 1,
                "lastDoseEpochSec": now,
                "lastCaregiverId": str(caregiver_id),
                "lastIngredient": last_ingredient,
            }
            self._doses.setdefault(key, []).append(stored_dose)

            return {
                "doseId": dose_id,
                "newVersion": expected_ver + 1,
                "committedAt": committed_at,
                "dynamodbConditionalWrite": "COMMITTED",
            }

    def list_cabinet(self, family_id: str) -> dict[str, Any]:
        with self._lock:
            cab = self._cabinets.get(str(family_id), {})
            items = [copy.deepcopy(v) for v in cab.values()]
            items.sort(key=lambda item: (item["addedAt"], item["productId"]))
            return {
                "familyId": str(family_id),
                "items": items,
                "hazards": compute_cabinet_hazards(items),
            }

    def add_cabinet_item(
        self, family_id: str, item: dict[str, Any]
    ) -> dict[str, Any]:
        with self._lock:
            normalized = _normalize_cabinet_item(
                item, default_added_at=_iso_utc(int(time.time()))
            )
            self._cabinets.setdefault(str(family_id), {})[
                normalized["productId"]
            ] = normalized
            return self.list_cabinet(family_id)

    def remove_cabinet_item(
        self, family_id: str, product_id: str
    ) -> dict[str, Any]:
        with self._lock:
            cab = self._cabinets.get(str(family_id), {})
            cab.pop(str(product_id), None)
            return self.list_cabinet(family_id)
