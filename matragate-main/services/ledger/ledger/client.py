"""MATRAGATE single-table DynamoDB family ledger and Home Medicine Cabinet client.

Implements REQ-09 (atomic TransactWriteItems optimistic locking + time-window guard)
and REQ-13 (shared Home Medicine Cabinet + deterministic shelf hazard detection).
"""

from __future__ import annotations

import copy
import math
import os
import re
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
from .membership import DynamoMembershipMixin, InMemoryMembershipMixin
from .push import DynamoPushMixin, InMemoryPushMixin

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


CABINET_SOURCES = ("label", "manual")
_EXPIRY_RE = re.compile(r"\d{4}-(0[1-9]|1[0-2])")
EXPIRING_SOON_DAYS = 30
DEFAULT_LOW_STOCK = {"ml": 20.0, "tablet": 4.0}
REMINDER_STATUSES = ("pending", "given", "skipped")


def _expiry_end_epoch(expiry: str) -> int:
    """Medicines are usable through the last day of the printed expiry month (UTC)."""
    year, month = (int(x) for x in expiry.split("-"))
    if month == 12:
        first_of_next = datetime(year + 1, 1, 1, tzinfo=timezone.utc)
    else:
        first_of_next = datetime(year, month + 1, 1, tzinfo=timezone.utc)
    return int(first_of_next.timestamp())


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
    source = str(item.get("source") or "manual")
    if source not in CABINET_SOURCES:
        source = "manual"
    normalized: dict[str, Any] = {
        "productId": str(item["productId"]),
        "displayName": str(item["displayName"]),
        "formulation": str(item["formulation"]),
        "containsCpmPeFdc": bool(item.get("containsCpmPeFdc", False)),
        "restrictedUnderMonths": restricted,
        "ingredients": ingredients_out,
        "addedBy": str(item["addedBy"]),
        "addedAt": str(added_at),
        "source": source,
        "adultFormulation": bool(item.get("adultFormulation", False)),
        "splittable": bool(item.get("splittable", False)),
    }
    expiry = item.get("expiry")
    if isinstance(expiry, str) and _EXPIRY_RE.fullmatch(expiry.strip()):
        normalized["expiry"] = expiry.strip()
    for key in ("quantityRemaining", "packSize", "lowStockThreshold"):
        val = item.get(key)
        if isinstance(val, (int, float)) and not isinstance(val, bool):
            # Stock is decremented atomically without a floor, so clamp negatives here.
            normalized[key] = max(0.0, float(val))
    if "quantityRemaining" in normalized or "packSize" in normalized:
        unit = item.get("quantityUnit")
        if unit not in ("ml", "tablet"):
            unit = "tablet" if normalized["formulation"] == "tablet" else "ml"
        normalized["quantityUnit"] = unit
    return normalized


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
    if raw.get("cabinetProductId"):
        record["cabinetProductId"] = str(raw["cabinetProductId"])
    return record


def compute_cabinet_hazards(
    items: list[dict[str, Any]], now_epoch_sec: int | None = None
) -> list[dict[str, Any]]:
    """Deterministically compute shelf-level hazards for Home Medicine Cabinet items (REQ-13)."""
    hazards: list[dict[str, Any]] = []
    now = int(now_epoch_sec) if now_epoch_sec is not None else int(time.time())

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

    expired_ids: list[str] = []
    expiring_ids: list[str] = []
    low_stock: list[tuple[str, str]] = []
    for item in items:
        product_id = str(item.get("productId", ""))
        expiry = item.get("expiry")
        if isinstance(expiry, str) and _EXPIRY_RE.fullmatch(expiry):
            end = _expiry_end_epoch(expiry)
            if now >= end:
                expired_ids.append(product_id)
            elif end - now <= EXPIRING_SOON_DAYS * 86400:
                expiring_ids.append(product_id)
        remaining = item.get("quantityRemaining")
        if isinstance(remaining, (int, float)) and not isinstance(remaining, bool):
            unit = str(item.get("quantityUnit") or "ml")
            threshold = item.get("lowStockThreshold")
            if not isinstance(threshold, (int, float)) or isinstance(threshold, bool):
                threshold = DEFAULT_LOW_STOCK.get(unit, 0.0)
                pack = item.get("packSize")
                if isinstance(pack, (int, float)) and not isinstance(pack, bool) and pack > 0:
                    # A full 15 mL drops bottle is not "low": cap the default at a quarter of the pack.
                    threshold = min(threshold, float(pack) * 0.25)
            if remaining <= threshold:
                low_stock.append((product_id, str(item.get("displayName") or product_id)))

    if expired_ids:
        hazards.append(
            {
                "code": "EXPIRED_ON_SHELF",
                "severity": "HIGH",
                "message": (
                    "A medicine on the shelf is past its printed expiry date. Do not use it; "
                    "ask a pharmacist how to dispose of it."
                ),
                "productIds": expired_ids,
            }
        )
    if expiring_ids:
        hazards.append(
            {
                "code": "EXPIRING_SOON",
                "severity": "MEDIUM",
                "message": f"A medicine on the shelf expires within {EXPIRING_SOON_DAYS} days.",
                "productIds": expiring_ids,
            }
        )
    if low_stock:
        names = ", ".join(name for _, name in low_stock)
        hazards.append(
            {
                "code": "LOW_STOCK",
                "severity": "MEDIUM",
                "message": f"Running low: {names}. Restock before the next night of fever.",
                "productIds": [pid for pid, _ in low_stock],
            }
        )

    return hazards


class ReminderConflictError(Exception):
    """Raised when a reminder was already resolved (e.g. both parents tapped "Given")."""

    def __init__(self, message: str, status: str) -> None:
        super().__init__(message)
        self.message = message
        self.status = status


def _normalize_reminder(raw: dict[str, Any]) -> dict[str, Any]:
    out: dict[str, Any] = {
        "reminderId": str(raw["reminderId"]),
        "dueAt": str(raw["dueAt"]),
        "dueEpochSec": int(raw["dueEpochSec"]),
        "displayName": str(raw["displayName"]),
        "proposedAmount": float(raw["proposedAmount"]),
        "proposedUnit": str(raw["proposedUnit"]),
        "createdBy": str(raw["createdBy"]),
        "createdAt": str(raw["createdAt"]),
        "status": str(raw.get("status") or "pending"),
    }
    for key in ("cabinetProductId", "note", "resolvedBy", "resolvedAt", "doseId"):
        if raw.get(key):
            out[key] = str(raw[key])
    if isinstance(raw.get("ingredientsMg"), dict):
        out["ingredientsMg"] = {str(k): float(v) for k, v in raw["ingredientsMg"].items()}
    return out


def _visible_reminders(reminders: list[dict[str, Any]], now: int) -> list[dict[str, Any]]:
    """Pending reminders plus anything resolved or due within the last 24 hours."""
    visible = [
        r for r in reminders if r["status"] == "pending" or r["dueEpochSec"] >= now - 86400
    ]
    visible.sort(key=lambda r: (r["dueEpochSec"], r["reminderId"]))
    return visible


def _build_reminder(
    family_id: str, child_id: str, reminder: dict[str, Any], now: int
) -> dict[str, Any]:
    due = int(reminder["dueEpochSec"])
    item: dict[str, Any] = {
        "reminderId": str(reminder.get("reminderId") or f"rem-{uuid.uuid4().hex[:12]}"),
        "familyId": str(family_id),
        "childId": str(child_id),
        "dueEpochSec": due,
        "dueAt": _iso_utc(due),
        "displayName": str(reminder["displayName"]),
        "proposedAmount": float(reminder["proposedAmount"]),
        "proposedUnit": str(reminder["proposedUnit"]),
        "createdBy": str(reminder["createdBy"]),
        "createdAt": _iso_utc(now),
        "status": "pending",
    }
    if reminder.get("cabinetProductId"):
        item["cabinetProductId"] = str(reminder["cabinetProductId"])
    if reminder.get("note"):
        item["note"] = str(reminder["note"])[:140]
    if isinstance(reminder.get("ingredientsMg"), dict):
        # The planned amount of each ingredient, so later reminders are checked against it.
        item["ingredientsMg"] = {str(k): float(v) for k, v in reminder["ingredientsMg"].items()}
    return item


def _child_summary(raw: dict[str, Any]) -> dict[str, Any]:
    return {
        "childId": str(raw["childId"]),
        "name": str(raw.get("name") or ""),
        "ageMonths": int(raw["ageMonths"]),
        "weightKg": float(raw["weightKg"]),
        "profileSet": bool(str(raw.get("name") or "").strip()),
    }


class LedgerClient(DynamoMembershipMixin, DynamoPushMixin):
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
            "profileSet": True,
        }

    def list_children(self, family_id: str) -> list[dict[str, Any]]:
        """Every child profile in the family, oldest first by ID."""
        rows = self._query_prefix(f"FAMILY#{family_id}", "CHILD#")
        kids = [_child_summary(r) for r in rows if r.get("entityType") == "CHILD_PROFILE"]
        return sorted(kids, key=lambda c: c["childId"])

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
                "profileSet": True,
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
                "profileSet": False,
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

        reminders = _visible_reminders(
            [
                _normalize_reminder(r)
                for r in self._query_prefix(f"FAMILY#{family_id}#CHILD#{child_id}", "REMINDER#")
            ],
            now,
        )

        return {
            "child": child_profile,
            "stateVersion": state_version,
            "rolling24hMg": rolling_24h_mg,
            "rolling24hMgPerKg": rolling_24h_mg_per_kg,
            "doses": doses,
            "reminders": reminders,
            "lastDoseEpochSec": last_dose_epoch_sec,
            "duplicateWindowActive": duplicate_window_active,
        }

    def create_reminder(
        self, family_id: str, child_id: str, reminder: dict[str, Any], now_epoch_sec: int | None = None
    ) -> dict[str, Any]:
        now = int(now_epoch_sec) if now_epoch_sec is not None else int(time.time())
        item = _build_reminder(family_id, child_id, reminder, now)
        ddb_item = {
            "PK": f"FAMILY#{family_id}#CHILD#{child_id}",
            "SK": f"REMINDER#{item['reminderId']}",
            "entityType": "REMINDER",
            "ttl": int(item["dueEpochSec"]) + 7 * 86400,
            **item,
        }
        self._client.put_item(TableName=self.table_name, Item=_serialize_item(ddb_item))
        return _normalize_reminder(item)

    def resolve_reminder(
        self,
        family_id: str,
        child_id: str,
        reminder_id: str,
        status: str,
        caregiver_id: str,
        dose_id: str | None = None,
        now_epoch_sec: int | None = None,
    ) -> dict[str, Any]:
        now = int(now_epoch_sec) if now_epoch_sec is not None else int(time.time())
        names = {"#s": "status"}
        values: dict[str, Any] = {
            ":pending": {"S": "pending"},
            ":status": {"S": status},
            ":by": {"S": str(caregiver_id)},
            ":at": {"S": _iso_utc(now)},
        }
        update = "SET #s = :status, resolvedBy = :by, resolvedAt = :at"
        if dose_id:
            update += ", doseId = :dose"
            values[":dose"] = {"S": str(dose_id)}
        try:
            resp = self._client.update_item(
                TableName=self.table_name,
                Key=_serialize_item(
                    {"PK": f"FAMILY#{family_id}#CHILD#{child_id}", "SK": f"REMINDER#{reminder_id}"}
                ),
                ConditionExpression="attribute_exists(PK) AND #s = :pending",
                UpdateExpression=update,
                ExpressionAttributeNames=names,
                ExpressionAttributeValues=values,
                ReturnValues="ALL_NEW",
            )
        except ClientError as exc:
            if exc.response.get("Error", {}).get("Code") != "ConditionalCheckFailedException":
                raise
            current = self._get_item(
                f"FAMILY#{family_id}#CHILD#{child_id}", f"REMINDER#{reminder_id}"
            )
            if current is None:
                raise KeyError(reminder_id) from exc
            raise ReminderConflictError(
                "This reminder was already marked by another caregiver.",
                str(current.get("status")),
            ) from exc
        return _normalize_reminder(_deserialize_item(resp["Attributes"]))

    def consume_cabinet_stock(self, family_id: str, product_id: str, amount: float) -> None:
        """Best-effort: lower a cabinet item's remaining quantity after a logged dose."""
        key = _serialize_item({"PK": f"FAMILY#{family_id}", "SK": f"CABINET#{product_id}"})
        amt = {"N": str(Decimal(str(float(amount))))}
        try:
            self._client.update_item(
                TableName=self.table_name,
                Key=key,
                ConditionExpression="attribute_exists(quantityRemaining) AND quantityRemaining >= :amt",
                UpdateExpression="SET quantityRemaining = quantityRemaining - :amt",
                ExpressionAttributeValues={":amt": amt},
            )
        except ClientError as exc:
            if exc.response.get("Error", {}).get("Code") != "ConditionalCheckFailedException":
                raise
            try:
                self._client.update_item(
                    TableName=self.table_name,
                    Key=key,
                    ConditionExpression="attribute_exists(quantityRemaining)",
                    UpdateExpression="SET quantityRemaining = :zero",
                    ExpressionAttributeValues={":zero": {"N": "0"}},
                )
            except ClientError:
                pass

    def update_cabinet_item(
        self, family_id: str, product_id: str, changes: dict[str, Any]
    ) -> dict[str, Any]:
        current = self._get_item(f"FAMILY#{family_id}", f"CABINET#{product_id}")
        if current is None:
            raise KeyError(product_id)
        merged = _normalize_cabinet_item({**_normalize_cabinet_item(current), **changes})
        self._client.put_item(
            TableName=self.table_name,
            Item=_serialize_item(
                {"PK": f"FAMILY#{family_id}", "SK": f"CABINET#{product_id}", "entityType": "CABINET_ITEM", **merged}
            ),
        )
        return self.list_cabinet(family_id)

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
        cabinet_product_id = dose_record.get("cabinetProductId")
        if cabinet_product_id:
            dose_item["cabinetProductId"] = str(cabinet_product_id)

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
        # Stock goes down in the same transaction as the dose, so the two never disagree.
        # (No floor in the expression: DynamoDB cannot clamp, so reads clamp at 0.)
        stock_update: dict[str, Any] | None = None
        if cabinet_product_id and proposed_amount > 0:
            stock_update = {
                "Update": {
                    "TableName": self.table_name,
                    "Key": _serialize_item(
                        {"PK": f"FAMILY#{family_id}", "SK": f"CABINET#{cabinet_product_id}"}
                    ),
                    "ConditionExpression": "attribute_exists(quantityRemaining)",
                    "UpdateExpression": "SET quantityRemaining = quantityRemaining - :amt",
                    "ExpressionAttributeValues": {":amt": {"N": str(Decimal(str(proposed_amount)))}},
                }
            }

        def _write(items: list[dict[str, Any]]) -> None:
            if _is_moto_client(self._client):
                with _MOTO_TXN_LOCK:
                    self._client.transact_write_items(TransactItems=items)
            else:
                self._client.transact_write_items(TransactItems=items)

        try:
            try:
                _write(transact_items + ([stock_update] if stock_update else []))
            except ClientError as exc:
                reasons = exc.response.get("CancellationReasons", [])
                stock_only = (
                    stock_update is not None
                    and exc.response.get("Error", {}).get("Code") == "TransactionCanceledException"
                    and len(reasons) == 4
                    and reasons[3].get("Code") == "ConditionalCheckFailed"
                    and all(r.get("Code") in (None, "None") for r in reasons[:3])
                )
                if not stock_only:
                    raise
                # The bottle has no stock count (or was removed meanwhile): log the dose alone.
                _write(transact_items)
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


class InMemoryLedgerClient(InMemoryMembershipMixin, InMemoryPushMixin):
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
        self._reminders: dict[tuple[str, str], dict[str, dict[str, Any]]] = {}

    def create_reminder(
        self, family_id: str, child_id: str, reminder: dict[str, Any], now_epoch_sec: int | None = None
    ) -> dict[str, Any]:
        now = int(now_epoch_sec) if now_epoch_sec is not None else int(time.time())
        item = _build_reminder(family_id, child_id, reminder, now)
        with self._lock:
            self._reminders.setdefault((str(family_id), str(child_id)), {})[item["reminderId"]] = item
        return _normalize_reminder(item)

    def resolve_reminder(
        self,
        family_id: str,
        child_id: str,
        reminder_id: str,
        status: str,
        caregiver_id: str,
        dose_id: str | None = None,
        now_epoch_sec: int | None = None,
    ) -> dict[str, Any]:
        now = int(now_epoch_sec) if now_epoch_sec is not None else int(time.time())
        with self._lock:
            item = self._reminders.get((str(family_id), str(child_id)), {}).get(str(reminder_id))
            if item is None:
                raise KeyError(reminder_id)
            if item["status"] != "pending":
                raise ReminderConflictError(
                    "This reminder was already marked by another caregiver.", item["status"]
                )
            item["status"] = status
            item["resolvedBy"] = str(caregiver_id)
            item["resolvedAt"] = _iso_utc(now)
            if dose_id:
                item["doseId"] = str(dose_id)
            return _normalize_reminder(item)

    def consume_cabinet_stock(self, family_id: str, product_id: str, amount: float) -> None:
        with self._lock:
            item = self._cabinets.get(str(family_id), {}).get(str(product_id))
            if item is not None and "quantityRemaining" in item:
                item["quantityRemaining"] = max(0.0, float(item["quantityRemaining"]) - float(amount))

    def update_cabinet_item(
        self, family_id: str, product_id: str, changes: dict[str, Any]
    ) -> dict[str, Any]:
        with self._lock:
            cab = self._cabinets.get(str(family_id), {})
            if str(product_id) not in cab:
                raise KeyError(product_id)
            cab[str(product_id)] = _normalize_cabinet_item({**cab[str(product_id)], **changes})
            return self.list_cabinet(family_id)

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
                "profileSet": True,
            }
            self._profiles[(str(family_id), str(child_id))] = profile
            return copy.deepcopy(profile)

    def list_children(self, family_id: str) -> list[dict[str, Any]]:
        with self._lock:
            kids = [
                _child_summary(p) for (fam, _), p in self._profiles.items() if fam == str(family_id)
            ]
        return sorted(kids, key=lambda c: c["childId"])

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
                    "profileSet": False,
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
            reminders = _visible_reminders(
                [_normalize_reminder(r) for r in self._reminders.get(key, {}).values()], now
            )

            return {
                "child": child_profile,
                "stateVersion": state_version,
                "rolling24hMg": rolling_24h_mg,
                "rolling24hMgPerKg": rolling_24h_mg_per_kg,
                "doses": doses,
                "reminders": reminders,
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
            if dose_record.get("cabinetProductId"):
                stored_dose["cabinetProductId"] = str(dose_record["cabinetProductId"])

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
            if dose_record.get("cabinetProductId"):
                self.consume_cabinet_stock(family_id, str(dose_record["cabinetProductId"]), proposed_amount)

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
