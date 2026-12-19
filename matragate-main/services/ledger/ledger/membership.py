"""Family membership and partner invites (REQ-15).

Items in the single table:
  FAMILY#{familyId} / MEMBER#{userId}   who belongs to a family
  USER#{userId}     / FAMILY#{familyId} reverse index: which families a user belongs to
  INVITE#{code}     / INVITE            one-time partner invite (TTL), deleted when used
"""

from __future__ import annotations

import secrets
import threading
import time
from datetime import datetime, timezone
from typing import Any

from botocore.exceptions import ClientError

INVITE_TTL_SECONDS = 48 * 3600
_INVITE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"  # no 0/O or 1/I to read aloud safely


class InviteError(Exception):
    """The invite code is unknown, already used, or expired."""


def _iso(epoch: int) -> str:
    return datetime.fromtimestamp(epoch, tz=timezone.utc).isoformat().replace("+00:00", "Z")


def new_invite_code() -> str:
    return "".join(secrets.choice(_INVITE_ALPHABET) for _ in range(10))


def new_family_id() -> str:
    return f"fam-{secrets.token_hex(8)}"


def _member(family_id: str, user_id: str, email: str, display_name: str, role: str, now: int) -> dict[str, Any]:
    return {
        "familyId": str(family_id),
        "userId": str(user_id),
        "email": str(email or ""),
        "displayName": str(display_name or (email or "").split("@")[0] or "Parent")[:40],
        "role": role,
        "joinedAt": _iso(now),
    }


class DynamoMembershipMixin:
    """Membership methods for the DynamoDB LedgerClient (uses its _client and table_name)."""

    _client: Any
    table_name: str

    def _member_items(self, member: dict[str, Any]) -> list[dict[str, Any]]:
        from .client import _serialize_item

        return [
            {
                "Put": {
                    "TableName": self.table_name,
                    "Item": _serialize_item(
                        {"PK": f"FAMILY#{member['familyId']}", "SK": f"MEMBER#{member['userId']}",
                         "entityType": "FAMILY_MEMBER", **member}
                    ),
                }
            },
            {
                "Put": {
                    "TableName": self.table_name,
                    "Item": _serialize_item(
                        {"PK": f"USER#{member['userId']}", "SK": f"FAMILY#{member['familyId']}",
                         "entityType": "USER_FAMILY", **member}
                    ),
                }
            },
        ]

    def add_family_member(
        self, family_id: str, user_id: str, email: str = "", display_name: str = "",
        role: str = "parent", now_epoch_sec: int | None = None,
    ) -> dict[str, Any]:
        now = int(now_epoch_sec) if now_epoch_sec is not None else int(time.time())
        member = _member(family_id, user_id, email, display_name, role, now)
        self._client.transact_write_items(TransactItems=self._member_items(member))
        return member

    def is_family_member(self, family_id: str, user_id: str) -> bool:
        return self._get_item(f"FAMILY#{family_id}", f"MEMBER#{user_id}") is not None  # type: ignore[attr-defined]

    def list_user_families(self, user_id: str) -> list[dict[str, Any]]:
        rows = self._query_prefix(f"USER#{user_id}", "FAMILY#")  # type: ignore[attr-defined]
        return [{k: r[k] for k in ("familyId", "displayName", "role", "joinedAt") if k in r} for r in rows]

    def list_family_members(self, family_id: str) -> list[dict[str, Any]]:
        rows = self._query_prefix(f"FAMILY#{family_id}", "MEMBER#")  # type: ignore[attr-defined]
        return [{k: r[k] for k in ("userId", "displayName", "role", "joinedAt") if k in r} for r in rows]

    def create_invite(self, family_id: str, created_by: str, now_epoch_sec: int | None = None) -> dict[str, Any]:
        from .client import _serialize_item

        now = int(now_epoch_sec) if now_epoch_sec is not None else int(time.time())
        invite = {
            "code": new_invite_code(),
            "familyId": str(family_id),
            "createdBy": str(created_by),
            "expiresEpochSec": now + INVITE_TTL_SECONDS,
            "expiresAt": _iso(now + INVITE_TTL_SECONDS),
        }
        self._client.put_item(
            TableName=self.table_name,
            Item=_serialize_item(
                {"PK": f"INVITE#{invite['code']}", "SK": "INVITE", "entityType": "INVITE",
                 "ttl": invite["expiresEpochSec"], **invite}
            ),
            ConditionExpression="attribute_not_exists(PK)",
        )
        return invite

    def accept_invite(
        self, code: str, user_id: str, email: str = "", display_name: str = "",
        now_epoch_sec: int | None = None,
    ) -> dict[str, Any]:
        from .client import _serialize_item

        now = int(now_epoch_sec) if now_epoch_sec is not None else int(time.time())
        code = str(code).strip().upper()
        invite = self._get_item(f"INVITE#{code}", "INVITE")  # type: ignore[attr-defined]
        if invite is None or int(invite.get("expiresEpochSec", 0)) <= now:
            raise InviteError("This invite is not valid. Ask your partner for a new link.")
        family_id = str(invite["familyId"])
        if self.is_family_member(family_id, user_id):
            return _member(family_id, user_id, email, display_name, "parent", now)
        member = _member(family_id, user_id, email, display_name, "parent", now)
        try:
            # Single use: the invite is deleted in the same transaction that adds the member.
            self._client.transact_write_items(
                TransactItems=[
                    {
                        "Delete": {
                            "TableName": self.table_name,
                            "Key": _serialize_item({"PK": f"INVITE#{code}", "SK": "INVITE"}),
                            "ConditionExpression": "attribute_exists(PK) AND expiresEpochSec > :now",
                            "ExpressionAttributeValues": {":now": {"N": str(now)}},
                        }
                    },
                    *self._member_items(member),
                ]
            )
        except ClientError as exc:
            if exc.response.get("Error", {}).get("Code") == "TransactionCanceledException":
                raise InviteError("This invite was already used. Ask your partner for a new link.") from exc
            raise
        return member


class InMemoryMembershipMixin:
    """Membership methods for InMemoryLedgerClient."""

    _lock: threading.RLock

    def _membership_state(self) -> tuple[dict[str, dict[str, dict[str, Any]]], dict[str, dict[str, Any]]]:
        if not hasattr(self, "_members"):
            self._members: dict[str, dict[str, dict[str, Any]]] = {}
            self._invites: dict[str, dict[str, Any]] = {}
        return self._members, self._invites

    def add_family_member(
        self, family_id: str, user_id: str, email: str = "", display_name: str = "",
        role: str = "parent", now_epoch_sec: int | None = None,
    ) -> dict[str, Any]:
        now = int(now_epoch_sec) if now_epoch_sec is not None else int(time.time())
        member = _member(family_id, user_id, email, display_name, role, now)
        with self._lock:
            members, _ = self._membership_state()
            members.setdefault(str(family_id), {})[str(user_id)] = member
        return dict(member)

    def is_family_member(self, family_id: str, user_id: str) -> bool:
        with self._lock:
            members, _ = self._membership_state()
            return str(user_id) in members.get(str(family_id), {})

    def list_user_families(self, user_id: str) -> list[dict[str, Any]]:
        with self._lock:
            members, _ = self._membership_state()
            return [
                {k: m[k] for k in ("familyId", "displayName", "role", "joinedAt")}
                for fam in members.values()
                for uid, m in fam.items()
                if uid == str(user_id)
            ]

    def list_family_members(self, family_id: str) -> list[dict[str, Any]]:
        with self._lock:
            members, _ = self._membership_state()
            return [
                {k: m[k] for k in ("userId", "displayName", "role", "joinedAt")}
                for m in members.get(str(family_id), {}).values()
            ]

    def create_invite(self, family_id: str, created_by: str, now_epoch_sec: int | None = None) -> dict[str, Any]:
        now = int(now_epoch_sec) if now_epoch_sec is not None else int(time.time())
        invite = {
            "code": new_invite_code(),
            "familyId": str(family_id),
            "createdBy": str(created_by),
            "expiresEpochSec": now + INVITE_TTL_SECONDS,
            "expiresAt": _iso(now + INVITE_TTL_SECONDS),
        }
        with self._lock:
            _, invites = self._membership_state()
            invites[invite["code"]] = invite
        return dict(invite)

    def accept_invite(
        self, code: str, user_id: str, email: str = "", display_name: str = "",
        now_epoch_sec: int | None = None,
    ) -> dict[str, Any]:
        now = int(now_epoch_sec) if now_epoch_sec is not None else int(time.time())
        with self._lock:
            members, invites = self._membership_state()
            invite = invites.get(str(code).strip().upper())
            if invite is None or int(invite["expiresEpochSec"]) <= now:
                raise InviteError("This invite is not valid. Ask your partner for a new link.")
            family_id = invite["familyId"]
            if str(user_id) not in members.get(family_id, {}):
                del invites[invite["code"]]
            member = _member(family_id, user_id, email, display_name, "parent", now)
            members.setdefault(family_id, {}).setdefault(str(user_id), member)
            return dict(members[family_id][str(user_id)])
