"""REQ-16: a next-dose reminder reaches the parents' phones as a push notification."""

from __future__ import annotations

import base64
import json
import os
from typing import Any

import boto3
import pytest
from moto import mock_aws

from agent import deps, handler, push
from ledger import LedgerClient, PushSubscriptionError

NOW = 1_766_000_000
FAM = "fam-push"
CHILD = "c1"
ENDPOINT = "https://fcm.googleapis.com/fcm/send/abc123"
SUB = {"endpoint": ENDPOINT, "keys": {"p256dh": "BNc-key", "auth": "auth-secret"}}


def _event(method: str, path: str, body: dict | None = None, sub: str | None = None) -> dict:
    ctx: dict[str, Any] = {"http": {"method": method, "path": path}}
    if sub:
        ctx["authorizer"] = {"jwt": {"claims": {"sub": sub, "email": f"{sub}@example.com"}}}
    return {
        "rawPath": path,
        "headers": {"content-type": "application/json"},
        "requestContext": ctx,
        "body": json.dumps(body) if body is not None else "",
        "isBase64Encoded": False,
    }


def _call(ledger: Any, method: str, path: str, body: dict | None = None, sub: str | None = "mom-sub", scheduler: Any = None):
    resp = handler.handle_event(
        _event(method, path, body, sub), ledger_client=ledger, scheduler_client=scheduler, now_epoch_sec=NOW
    )
    return resp["statusCode"], json.loads(resp["body"]) if resp["body"] else {}


@pytest.fixture()
def ledger(monkeypatch: pytest.MonkeyPatch) -> Any:
    monkeypatch.setenv("MATRAGATE_AUTH_REQUIRED", "true")
    client = deps.InMemoryLedgerClient(min_lock_seconds=60)
    client.add_family_member(FAM, "mom-sub")
    client.add_family_member(FAM, "dad-sub")
    client.upsert_child_profile(FAM, CHILD, name="Asha", age_months=60, weight_kg=18.0)
    client.add_cabinet_item(FAM, handler._cabinet_item_from_catalog(
        deps.lookup_catalog_product("", "calpol_paediatric_syrup_120"), added_by="Mom"))
    return client


def _reminder_body(offset: int = 6 * 3600) -> dict[str, Any]:
    return {
        "cabinetProductId": "calpol_paediatric_syrup_120",
        "proposedAmount": 5,
        "proposedUnit": "ml",
        "createdBy": "Mom",
        "dueAt": handler._iso(NOW + offset),
    }


def test_only_signed_in_family_members_can_subscribe_a_phone(ledger: Any) -> None:
    path = f"/v1/families/{FAM}/push-subscriptions"
    assert _call(ledger, "POST", path, {"subscription": SUB}, sub=None)[0] == 401
    assert _call(ledger, "POST", path, {"subscription": SUB}, sub="stranger")[0] == 403
    status, err = _call(ledger, "POST", path, {"subscription": {**SUB, "endpoint": "http://evil.test/x"}})
    assert (status, err["code"]) == (400, "INVALID_SUBSCRIPTION")

    status, saved = _call(ledger, "POST", path, {"subscription": SUB})
    assert status == 201 and saved["userId"] == "mom-sub"
    # Same phone subscribing again does not create a duplicate.
    _call(ledger, "POST", path, {"subscription": SUB})
    assert len(ledger.list_push_subscriptions(FAM)) == 1

    status, _ = _call(ledger, "DELETE", f"{path}/{saved['subscriptionId']}", sub="dad-sub")
    assert status == 200 and ledger.list_push_subscriptions(FAM) == []


def test_reminder_without_scheduler_config_still_works_in_app(ledger: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    for name in ("REMINDER_SCHEDULE_GROUP", "REMINDER_SENDER_ARN", "REMINDER_SCHEDULER_ROLE_ARN"):
        monkeypatch.delenv(name, raising=False)
    status, rem = _call(ledger, "POST", f"/v1/families/{FAM}/children/{CHILD}/reminders", _reminder_body())
    assert status == 201 and rem["pushScheduled"] is False


def test_reminder_creates_one_time_schedule_and_resolve_cancels_it(ledger: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("REMINDER_SCHEDULE_GROUP", "matragate-reminders")
    monkeypatch.setenv("REMINDER_SENDER_ARN", "arn:aws:lambda:ap-south-1:123456789012:function:MatraGatePushSender")
    monkeypatch.setenv("REMINDER_SCHEDULER_ROLE_ARN", "arn:aws:iam::123456789012:role/scheduler")
    with mock_aws():
        scheduler = boto3.client("scheduler", region_name="ap-south-1")
        scheduler.create_schedule_group(Name="matragate-reminders")
        status, rem = _call(
            ledger, "POST", f"/v1/families/{FAM}/children/{CHILD}/reminders", _reminder_body(), scheduler=scheduler
        )
        assert status == 201 and rem["pushScheduled"] is True

        sched = scheduler.get_schedule(Name=push.schedule_name(rem["reminderId"]), GroupName="matragate-reminders")
        due = handler._iso(NOW + 6 * 3600).replace("Z", "")
        assert sched["ScheduleExpression"] == f"at({due})"
        assert sched["ActionAfterCompletion"] == "DELETE"
        assert json.loads(sched["Target"]["Input"]) == {
            "familyId": FAM, "childId": CHILD, "reminderId": rem["reminderId"],
        }

        status, _ = _call(
            ledger,
            "POST",
            f"/v1/families/{FAM}/children/{CHILD}/reminders/{rem['reminderId']}/resolve",
            {"status": "skipped", "caregiverId": "Dad"},
            sub="dad-sub",
            scheduler=scheduler,
        )
        assert status == 200
        names = [s["Name"] for s in scheduler.list_schedules(GroupName="matragate-reminders")["Schedules"]]
        assert push.schedule_name(rem["reminderId"]) not in names


def test_each_phone_gets_the_reminder_in_its_own_language(ledger: Any) -> None:
    rem = ledger.create_reminder(FAM, CHILD, {
        "dueEpochSec": NOW + 3600, "displayName": "Calpol 250", "proposedAmount": 5,
        "proposedUnit": "ml", "createdBy": "Mom",
    }, now_epoch_sec=NOW)
    ledger.save_push_subscription(FAM, "mom-sub", SUB, language="hi")
    english = {"endpoint": "https://fcm.googleapis.com/fcm/send/dad", "keys": {"p256dh": "k", "auth": "a"}}
    ledger.save_push_subscription(FAM, "dad-sub", english)

    delivered: dict[str, dict] = {}
    push.deliver_reminder(ledger, FAM, CHILD, rem["reminderId"], lambda sub, msg: delivered.update({sub["userId"]: msg}))
    hindi = delivered["mom-sub"]["title"] + delivered["mom-sub"]["body"]
    assert "खुराक" in hindi and "मि.ली." in hindi
    assert not any(word in hindi for word in ("due", "Open", "dose", "ml "))
    assert delivered["dad-sub"]["body"] == "Calpol 250 5 ml is due. Open Doosri Nazar before you give it."


def test_sender_skips_resolved_reminders_and_drops_dead_phones(ledger: Any) -> None:
    rem = ledger.create_reminder(FAM, CHILD, {
        "dueEpochSec": NOW + 3600, "displayName": "Calpol 250", "proposedAmount": 5,
        "proposedUnit": "ml", "createdBy": "Mom",
    }, now_epoch_sec=NOW)
    ledger.save_push_subscription(FAM, "mom-sub", SUB)
    dead = {"endpoint": "https://web.push.apple.com/gone", "keys": {"p256dh": "k", "auth": "a"}}
    ledger.save_push_subscription(FAM, "dad-sub", dead)

    delivered: list[tuple[str, dict]] = []

    def fake_send(sub: dict[str, Any], message: dict[str, Any]) -> None:
        if sub["endpoint"] == dead["endpoint"]:
            raise push.PushGone(sub["subscriptionId"])
        delivered.append((sub["endpoint"], message))

    result = push.deliver_reminder(ledger, FAM, CHILD, rem["reminderId"], fake_send)
    assert result == {"sent": 1, "failed": 0, "removedExpired": 1}
    assert [e for e, _ in delivered] == [ENDPOINT]
    message = delivered[0][1]
    assert "Calpol 250 5 ml is due" in message["body"]
    assert "Doosri Nazar" in message["body"]
    assert [s["endpoint"] for s in ledger.list_push_subscriptions(FAM)] == [ENDPOINT]

    ledger.resolve_reminder(FAM, CHILD, rem["reminderId"], status="skipped", caregiver_id="Dad", now_epoch_sec=NOW + 60)
    delivered.clear()
    assert push.deliver_reminder(ledger, FAM, CHILD, rem["reminderId"], fake_send)["skipped"] == "ALREADY_RESOLVED"
    assert delivered == []


def test_dynamodb_push_subscriptions_and_reminder_lookup() -> None:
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
        saved = client.save_push_subscription(FAM, "mom-sub", SUB, now_epoch_sec=NOW)
        client.save_push_subscription(FAM, "mom-sub", SUB, now_epoch_sec=NOW + 5)
        subs = client.list_push_subscriptions(FAM)
        assert [s["subscriptionId"] for s in subs] == [saved["subscriptionId"]]
        assert subs[0]["p256dh"] == "BNc-key"
        with pytest.raises(PushSubscriptionError):
            client.save_push_subscription(FAM, "mom-sub", {"endpoint": ENDPOINT})

        rem = client.create_reminder(FAM, CHILD, {
            "dueEpochSec": NOW + 3600, "displayName": "Calpol 250", "proposedAmount": 5,
            "proposedUnit": "ml", "createdBy": "Mom",
        }, now_epoch_sec=NOW)
        assert client.get_reminder(FAM, CHILD, rem["reminderId"])["status"] == "pending"
        assert client.get_reminder(FAM, CHILD, "rem-missing") is None

        client.delete_push_subscription(FAM, saved["subscriptionId"])
        assert client.list_push_subscriptions(FAM) == []


def test_real_web_push_payload_is_encrypted_for_the_phone(monkeypatch: pytest.MonkeyPatch) -> None:
    """End to end through pywebpush: only the subscribed phone's key can read the message."""
    pywebpush = pytest.importorskip("pywebpush")
    http_ece = pytest.importorskip("http_ece")
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric import ec

    def b64(data: bytes) -> str:
        return base64.urlsafe_b64encode(data).decode().rstrip("=")

    phone_key = ec.generate_private_key(ec.SECP256R1())
    phone_pub = phone_key.public_key().public_bytes(
        serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint
    )
    auth_secret = os.urandom(16)
    vapid_key = ec.generate_private_key(ec.SECP256R1())
    vapid_raw = b64(vapid_key.private_numbers().private_value.to_bytes(32, "big"))

    captured: dict[str, Any] = {}

    class _Resp:
        status_code = 201
        text = ""
        headers: dict[str, str] = {}

    def fake_post(url: str, data: bytes, headers: dict[str, str], timeout: Any = None, **_: Any) -> _Resp:
        captured.update(url=url, data=data, headers=headers)
        return _Resp()

    monkeypatch.setattr(pywebpush.requests, "post", fake_post)
    send = push.webpush_sender(vapid_raw, "mailto:alerts@example.invalid")
    message = {"title": "Next dose reminder", "body": "Calpol 250 5 ml is due."}
    send(
        {"subscriptionId": "s1", "endpoint": ENDPOINT, "p256dh": b64(phone_pub), "auth": b64(auth_secret)},
        message,
    )

    assert captured["url"] == ENDPOINT
    assert captured["headers"]["content-encoding"] == "aes128gcm"
    assert captured["headers"]["authorization"].lower().startswith("vapid t=")
    assert captured["headers"]["ttl"] == str(push.PUSH_TTL_SECONDS)
    assert b"Calpol" not in captured["data"]
    plain = http_ece.decrypt(captured["data"], private_key=phone_key, auth_secret=auth_secret, version="aes128gcm")
    assert json.loads(plain) == message


def test_partner_gets_dose_logged_push_but_not_the_parent_who_logged_it(
    ledger: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("REMINDER_SENDER_ARN", "arn:aws:lambda:ap-south-1:123456789012:function:MatraGatePushSender")
    mom_phone = SUB
    dad_phone = {"endpoint": "https://web.push.apple.com/dad", "keys": {"p256dh": "k", "auth": "a"}}
    ledger.save_push_subscription(FAM, "mom-sub", mom_phone)
    ledger.save_push_subscription(FAM, "dad-sub", dad_phone)

    assert _call(ledger, "PUT", f"/v1/families/{FAM}/children/{CHILD}", {"name": "Aarav", "ageMonths": 28, "weightKg": 13.0})[0] == 200
    status, ev = _call(ledger, "POST", "/v1/evaluate", {
        "familyId": FAM, "childId": CHILD, "caregiverId": "Mom", "demoScenarioId": "safe_syrup_5ml",
        "proposedAmount": 5, "proposedUnit": "ml", "language": "en",
    })
    assert status == 200 and ev["verdict"] == "ALLOW", ev

    invoked: list[dict[str, Any]] = []

    class FakeLambda:
        def invoke(self, **kwargs: Any) -> dict:
            invoked.append(kwargs)
            return {"StatusCode": 202}

    resp = handler.handle_event(
        _event("POST", "/v1/doses/commit", {
            "familyId": FAM, "childId": CHILD, "caregiverId": "Mom", "evalToken": ev["evalToken"],
            "expectedVersion": ev["expectedVersion"], "idempotencyKey": "idem-push-0001",
        }, "mom-sub"),
        ledger_client=ledger, lambda_client=FakeLambda(), now_epoch_sec=NOW,
    )
    assert resp["statusCode"] == 201, resp["body"]
    dose_id = json.loads(resp["body"])["doseId"]
    assert len(invoked) == 1 and invoked[0]["InvocationType"] == "Event"
    payload = json.loads(invoked[0]["Payload"])
    assert payload == {"type": "dose_logged", "familyId": FAM, "childId": CHILD, "doseId": dose_id, "byUserId": "mom-sub"}

    delivered: list[tuple[str, dict]] = []
    result = push.deliver_dose_logged(
        ledger, FAM, CHILD, dose_id, "mom-sub", lambda sub, msg: delivered.append((sub["endpoint"], msg)),
        now_epoch_sec=NOW + 5,
    )
    assert result["sent"] == 1
    assert [e for e, _ in delivered] == [dad_phone["endpoint"]]
    body = delivered[0][1]["body"]
    assert body.startswith("Mom just logged") and "5 ml" in body
    assert "before giving any other medicine" in body


def test_failed_commit_sends_no_dose_logged_push(ledger: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("REMINDER_SENDER_ARN", "arn:aws:lambda:ap-south-1:123456789012:function:MatraGatePushSender")
    invoked: list[dict] = []

    class FakeLambda:
        def invoke(self, **kwargs: Any) -> dict:
            invoked.append(kwargs)
            return {}

    resp = handler.handle_event(
        _event("POST", "/v1/doses/commit", {
            "familyId": FAM, "childId": CHILD, "caregiverId": "Mom", "evalToken": "forged",
            "expectedVersion": 0, "idempotencyKey": "idem-push-0002",
        }, "mom-sub"),
        ledger_client=ledger, lambda_client=FakeLambda(), now_epoch_sec=NOW,
    )
    assert resp["statusCode"] != 201
    assert invoked == []
