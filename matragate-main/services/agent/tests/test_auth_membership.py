"""REQ-15: with sign-in on, only members of a family can read or write its records."""

from __future__ import annotations

import json
from typing import Any

import boto3
import pytest
from moto import mock_aws

from agent import deps, handler
from ledger import InviteError, LedgerClient

NOW = 1_766_000_000


def _event(method: str, path: str, body: dict | None = None, sub: str | None = None, email: str = "") -> dict:
    ctx: dict[str, Any] = {"http": {"method": method, "path": path}}
    if sub:
        ctx["authorizer"] = {"jwt": {"claims": {"sub": sub, "email": email}}}
    return {
        "rawPath": path,
        "headers": {"content-type": "application/json"},
        "requestContext": ctx,
        "body": json.dumps(body) if body is not None else "",
        "isBase64Encoded": False,
    }


def _call(ledger: Any, method: str, path: str, body: dict | None = None, sub: str | None = None, email: str = ""):
    resp = handler.handle_event(_event(method, path, body, sub, email), ledger_client=ledger, now_epoch_sec=NOW)
    return resp["statusCode"], json.loads(resp["body"]) if resp["body"] else {}


@pytest.fixture()
def ledger(monkeypatch: pytest.MonkeyPatch) -> Any:
    monkeypatch.setenv("MATRAGATE_AUTH_REQUIRED", "true")
    return deps.InMemoryLedgerClient(min_lock_seconds=60)


def test_family_routes_need_sign_in_and_membership(ledger: Any) -> None:
    assert _call(ledger, "GET", "/v1/families/fam-x/cabinet")[0] == 401

    status, fam = _call(ledger, "POST", "/v1/families", sub="mom-sub", email="mom@example.com")
    assert status == 201
    family = fam["familyId"]
    assert family.startswith("fam-") and len(family) >= 16

    assert _call(ledger, "GET", f"/v1/families/{family}/cabinet", sub="mom-sub")[0] == 200
    status, err = _call(ledger, "GET", f"/v1/families/{family}/cabinet", sub="stranger-sub")
    assert (status, err["code"]) == (403, "NOT_A_FAMILY_MEMBER")

    # Body-scoped routes are checked too: a stranger cannot evaluate or log for this family.
    body = {"familyId": family, "childId": "c1", "caregiverId": "x", "proposedAmount": 5, "proposedUnit": "ml"}
    assert _call(ledger, "POST", "/v1/evaluate", body, sub="stranger-sub")[0] == 403
    assert _call(ledger, "POST", "/v1/doses/commit", {"familyId": family}, sub="stranger-sub")[0] == 403


def test_partner_joins_with_one_time_invite(ledger: Any) -> None:
    _, fam = _call(ledger, "POST", "/v1/families", sub="mom-sub", email="mom@example.com")
    family = fam["familyId"]
    assert _call(ledger, "POST", f"/v1/families/{family}/invites", sub="stranger-sub")[0] == 403
    status, invite = _call(ledger, "POST", f"/v1/families/{family}/invites", sub="mom-sub")
    assert status == 201

    status, joined = _call(ledger, "POST", f"/v1/invites/{invite['code']}/accept", sub="dad-sub", email="dad@example.com")
    assert (status, joined["familyId"]) == (200, family)
    assert _call(ledger, "GET", f"/v1/families/{family}/cabinet", sub="dad-sub")[0] == 200

    status, err = _call(ledger, "POST", f"/v1/invites/{invite['code']}/accept", sub="someone-else")
    assert (status, err["code"]) == (404, "INVITE_INVALID")

    status, me = _call(ledger, "GET", "/v1/me", sub="dad-sub")
    assert [f["familyId"] for f in me["families"]] == [family]


def test_expired_invite_is_refused(ledger: Any) -> None:
    ledger.add_family_member("fam-old", "mom-sub")
    invite = ledger.create_invite("fam-old", "mom-sub", now_epoch_sec=NOW - 3 * 86400)
    status, err = _call(ledger, "POST", f"/v1/invites/{invite['code']}/accept", sub="dad-sub")
    assert (status, err["code"]) == (404, "INVITE_INVALID")


def test_public_routes_stay_open(ledger: Any) -> None:
    assert _call(ledger, "GET", "/v1/catalog")[0] == 200


def test_dynamodb_invite_is_single_use() -> None:
    with mock_aws():
        ddb = boto3.client("dynamodb", region_name="ap-south-1")
        ddb.create_table(
            TableName="MatraGateLedger",
            KeySchema=[{"AttributeName": "PK", "KeyType": "HASH"}, {"AttributeName": "SK", "KeyType": "RANGE"}],
            AttributeDefinitions=[
                {"AttributeName": "PK", "AttributeType": "S"},
                {"AttributeName": "SK", "AttributeType": "S"},
            ],
            BillingMode="PAY_PER_REQUEST",
        )
        client = LedgerClient(table_name="MatraGateLedger", region_name="ap-south-1")
        client.add_family_member("fam-d", "mom-sub", email="mom@example.com")
        invite = client.create_invite("fam-d", "mom-sub", now_epoch_sec=NOW)
        client.accept_invite(invite["code"], "dad-sub", now_epoch_sec=NOW + 60)
        assert client.is_family_member("fam-d", "dad-sub")
        assert [f["familyId"] for f in client.list_user_families("dad-sub")] == ["fam-d"]
        assert {m["userId"] for m in client.list_family_members("fam-d")} == {"mom-sub", "dad-sub"}
        with pytest.raises(InviteError):
            client.accept_invite(invite["code"], "third-sub", now_epoch_sec=NOW + 120)
        assert not client.is_family_member("fam-d", "third-sub")
