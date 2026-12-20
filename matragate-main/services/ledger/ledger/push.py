"""Phone push subscriptions and reminder lookups for push delivery.

Items in the single table:
  FAMILY#{familyId} / PUSHSUB#{subscriptionId}   one browser/phone that wants reminder pushes

The subscription id is a hash of the push endpoint, so subscribing the same
phone twice overwrites one item instead of sending duplicate notifications.
"""

from __future__ import annotations

import hashlib
import threading
import time
from typing import Any
from urllib.parse import urlparse

MAX_SUBSCRIPTIONS_PER_FAMILY = 20


class PushSubscriptionError(ValueError):
    """The browser's push subscription is malformed."""


def subscription_id_for(endpoint: str) -> str:
    return hashlib.sha256(endpoint.encode("utf-8")).hexdigest()[:32]


def validate_subscription(raw: Any) -> dict[str, Any]:
    """Accept only the shape PushSubscription.toJSON() produces, with an https endpoint."""
    if not isinstance(raw, dict):
        raise PushSubscriptionError("subscription must be an object")
    endpoint = raw.get("endpoint")
    keys = raw.get("keys")
    if not isinstance(endpoint, str) or len(endpoint) > 1024:
        raise PushSubscriptionError("subscription.endpoint is required")
    parsed = urlparse(endpoint)
    if parsed.scheme != "https" or not parsed.hostname:
        raise PushSubscriptionError("subscription.endpoint must be an https URL")
    if not isinstance(keys, dict):
        raise PushSubscriptionError("subscription.keys is required")
    p256dh, auth = keys.get("p256dh"), keys.get("auth")
    if not isinstance(p256dh, str) or not isinstance(auth, str) or not (0 < len(p256dh) <= 200) or not (0 < len(auth) <= 100):
        raise PushSubscriptionError("subscription.keys.p256dh and keys.auth are required")
    return {"endpoint": endpoint, "keys": {"p256dh": p256dh, "auth": auth}}


def _language(value: Any) -> str:
    return "hi" if value == "hi" else "en"


def _record(family_id: str, user_id: str, subscription: dict[str, Any], now: int, language: str = "en") -> dict[str, Any]:
    return {
        "subscriptionId": subscription_id_for(subscription["endpoint"]),
        "familyId": str(family_id),
        "userId": str(user_id),
        "endpoint": subscription["endpoint"],
        "p256dh": subscription["keys"]["p256dh"],
        "auth": subscription["keys"]["auth"],
        "createdAtEpochSec": int(now),
        "language": _language(language),
    }


def _public(record: dict[str, Any]) -> dict[str, Any]:
    return {k: record[k] for k in ("subscriptionId", "familyId", "userId")}


class DynamoPushMixin:
    _client: Any
    table_name: str

    def save_push_subscription(
        self,
        family_id: str,
        user_id: str,
        subscription: dict[str, Any],
        now_epoch_sec: int | None = None,
        language: str = "en",
    ) -> dict[str, Any]:
        from .client import _serialize_item

        now = int(now_epoch_sec) if now_epoch_sec is not None else int(time.time())
        record = _record(family_id, user_id, validate_subscription(subscription), now, language)
        existing = {s["subscriptionId"] for s in self.list_push_subscriptions(family_id)}
        if record["subscriptionId"] not in existing and len(existing) >= MAX_SUBSCRIPTIONS_PER_FAMILY:
            raise PushSubscriptionError("Too many phones are subscribed for this family")
        self._client.put_item(
            TableName=self.table_name,
            Item=_serialize_item(
                {
                    "PK": f"FAMILY#{family_id}",
                    "SK": f"PUSHSUB#{record['subscriptionId']}",
                    "entityType": "PUSH_SUBSCRIPTION",
                    **record,
                }
            ),
        )
        return _public(record)

    def list_push_subscriptions(self, family_id: str) -> list[dict[str, Any]]:
        items = self._query_prefix(f"FAMILY#{family_id}", "PUSHSUB#")  # type: ignore[attr-defined]
        return [
            {
                **{k: item[k] for k in ("subscriptionId", "familyId", "userId", "endpoint", "p256dh", "auth")},
                "language": _language(item.get("language")),
            }
            for item in items
        ]

    def delete_push_subscription(self, family_id: str, subscription_id: str) -> None:
        from .client import _serialize_item

        self._client.delete_item(
            TableName=self.table_name,
            Key=_serialize_item({"PK": f"FAMILY#{family_id}", "SK": f"PUSHSUB#{subscription_id}"}),
        )

    def get_reminder(self, family_id: str, child_id: str, reminder_id: str) -> dict[str, Any] | None:
        from .client import _normalize_reminder

        raw = self._get_item(f"FAMILY#{family_id}#CHILD#{child_id}", f"REMINDER#{reminder_id}")  # type: ignore[attr-defined]
        return _normalize_reminder(raw) if raw else None


class InMemoryPushMixin:
    _lock: threading.RLock

    def _push_state(self) -> dict[str, dict[str, dict[str, Any]]]:
        if not hasattr(self, "_push_subs"):
            self._push_subs: dict[str, dict[str, dict[str, Any]]] = {}
        return self._push_subs

    def save_push_subscription(
        self,
        family_id: str,
        user_id: str,
        subscription: dict[str, Any],
        now_epoch_sec: int | None = None,
        language: str = "en",
    ) -> dict[str, Any]:
        now = int(now_epoch_sec) if now_epoch_sec is not None else int(time.time())
        record = _record(family_id, user_id, validate_subscription(subscription), now, language)
        with self._lock:
            subs = self._push_state().setdefault(str(family_id), {})
            if record["subscriptionId"] not in subs and len(subs) >= MAX_SUBSCRIPTIONS_PER_FAMILY:
                raise PushSubscriptionError("Too many phones are subscribed for this family")
            subs[record["subscriptionId"]] = record
        return _public(record)

    def list_push_subscriptions(self, family_id: str) -> list[dict[str, Any]]:
        with self._lock:
            return [
                {
                    **{k: r[k] for k in ("subscriptionId", "familyId", "userId", "endpoint", "p256dh", "auth")},
                    "language": _language(r.get("language")),
                }
                for r in self._push_state().get(str(family_id), {}).values()
            ]

    def delete_push_subscription(self, family_id: str, subscription_id: str) -> None:
        with self._lock:
            self._push_state().get(str(family_id), {}).pop(str(subscription_id), None)

    def get_reminder(self, family_id: str, child_id: str, reminder_id: str) -> dict[str, Any] | None:
        from .client import _normalize_reminder

        with self._lock:
            item = self._reminders.get((str(family_id), str(child_id)), {}).get(str(reminder_id))  # type: ignore[attr-defined]
            return _normalize_reminder(dict(item)) if item else None
