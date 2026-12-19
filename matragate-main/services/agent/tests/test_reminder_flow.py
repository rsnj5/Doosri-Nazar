"""Reminders are checked doses: checked when set, logged when the parent taps "Given"."""

from __future__ import annotations

import json
from typing import Any

import pytest

from agent import deps, handler

NOW = 1_766_000_000
FAM = "fam-rem"
CHILD = "child-1"
CALPOL = "calpol_paediatric_syrup_120"  # 120 mg paracetamol per 5 ml
H = 3600


def _event(method: str, path: str, body: dict | None = None) -> dict:
    return {
        "rawPath": path,
        "headers": {"content-type": "application/json"},
        "requestContext": {"http": {"method": method, "path": path}},
        "body": json.dumps(body) if body is not None else "",
        "isBase64Encoded": False,
    }


def _call(ledger: Any, method: str, path: str, body: dict | None = None, now: int = NOW):
    resp = handler.handle_event(_event(method, path, body), ledger_client=ledger, now_epoch_sec=now)
    return resp["statusCode"], json.loads(resp["body"]) if resp["body"] else {}


@pytest.fixture()
def ledger() -> Any:
    client = deps.InMemoryLedgerClient(min_lock_seconds=60)
    client.upsert_child_profile(FAM, CHILD, name="Asha", age_months=60, weight_kg=18.0)
    _call(client, "POST", f"/v1/families/{FAM}/cabinet", {"catalogProductId": CALPOL, "addedBy": "Mom"})
    return client


def _remind(ledger: Any, due_offset: int, amount: float = 5, now: int = NOW):
    body = {
        "cabinetProductId": CALPOL,
        "proposedAmount": amount,
        "proposedUnit": "ml",
        "createdBy": "Mom",
        "dueAt": handler._iso(NOW + due_offset),
    }
    return _call(ledger, "POST", f"/v1/families/{FAM}/children/{CHILD}/reminders", body, now=now)


def _given(ledger: Any, reminder_id: str, now: int, who: str = "Dad"):
    path = f"/v1/families/{FAM}/children/{CHILD}/reminders/{reminder_id}/resolve"
    return _call(ledger, "POST", path, {"status": "given", "caregiverId": who}, now=now)


def _doses(ledger: Any, now: int) -> list[dict]:
    _, led = _call(ledger, "GET", f"/v1/families/{FAM}/children/{CHILD}/ledger", now=now)
    return led["doses"]


def test_reminder_needs_a_saved_medicine(ledger: Any) -> None:
    body = {"displayName": "Calpol", "proposedAmount": 5, "proposedUnit": "ml", "createdBy": "Mom",
            "dueAt": handler._iso(NOW + H)}
    status, res = _call(ledger, "POST", f"/v1/families/{FAM}/children/{CHILD}/reminders", body)
    assert (status, res["code"]) == (400, "MEDICINE_REQUIRED")


def test_too_much_for_one_dose_is_refused_when_setting_the_reminder(ledger: Any) -> None:
    status, res = _remind(ledger, 2 * H, amount=20)  # 480 mg for 18 kg is over 15 mg/kg
    assert (status, res["code"]) == (400, "REMINDER_NOT_SAFE")
    assert "SINGLE_DOSE_EXCEEDED" in res["reasonCodes"]


def test_two_reminders_too_close_together_are_refused(ledger: Any) -> None:
    assert _remind(ledger, 2 * H)[0] == 201
    status, res = _remind(ledger, 4 * H)  # only 2 h after the first planned dose
    assert (status, res["code"]) == (400, "TOO_EARLY")
    assert res["earliestAt"] == handler._iso(NOW + 6 * H)
    assert _remind(ledger, 6 * H)[0] == 201


def test_an_earlier_reminder_cannot_crowd_a_later_one(ledger: Any) -> None:
    assert _remind(ledger, 10 * H)[0] == 201
    status, res = _remind(ledger, 7 * H)  # fine on its own, but 3 h before the 10 h reminder
    assert (status, res["code"]) == (400, "REMINDER_CLASH")
    assert res["clashWith"]["dueAt"] == handler._iso(NOW + 10 * H)


def test_given_logs_the_dose_once(ledger: Any) -> None:
    _, rem = _remind(ledger, 2 * H)
    status, res = _given(ledger, rem["reminderId"], now=NOW + 2 * H)
    assert status == 200 and res["status"] == "given" and res["doseId"]
    doses = _doses(ledger, NOW + 2 * H + 60)
    assert [d["doseId"] for d in doses] == [res["doseId"]]
    assert doses[0]["caregiverId"] == "Dad"

    status, res = _given(ledger, rem["reminderId"], now=NOW + 2 * H + 30, who="Mom")
    assert (status, res["code"]) == (409, "ALREADY_RESOLVED")
    assert len(_doses(ledger, NOW + 2 * H + 60)) == 1


def test_given_is_refused_if_a_dose_was_given_since(ledger: Any) -> None:
    _, rem = _remind(ledger, 6 * H)
    # The other parent scans and gives a dose an hour before the reminder.
    body = {"familyId": FAM, "childId": CHILD, "caregiverId": "Mom", "proposedAmount": 5,
            "proposedUnit": "ml", "language": "en", "cabinetProductId": CALPOL}
    _, ev = _call(ledger, "POST", "/v1/evaluate", body, now=NOW + 5 * H)
    assert ev["verdict"] == "ALLOW" and ev["reminderSource"] == {"cabinetProductId": CALPOL}
    status, _ = _call(
        ledger, "POST", "/v1/doses/commit",
        {"familyId": FAM, "childId": CHILD, "caregiverId": "Mom", "evalToken": ev["evalToken"],
         "expectedVersion": ev["expectedVersion"], "idempotencyKey": "idem-flow-0001"},
        now=NOW + 5 * H,
    )
    assert status == 201

    status, res = _given(ledger, rem["reminderId"], now=NOW + 6 * H)
    assert (status, res["code"]) == (409, "NOT_SAFE_NOW")
    assert res["earliestAt"] == handler._iso(NOW + 9 * H)
    assert len(_doses(ledger, NOW + 6 * H)) == 1


def test_children_are_listed_for_the_family(ledger: Any) -> None:
    _call(ledger, "PUT", f"/v1/families/{FAM}/children/child-b2", {"name": "Kabir", "ageMonths": 20, "weightKg": 11.5})
    status, res = _call(ledger, "GET", f"/v1/families/{FAM}/children")
    assert status == 200
    assert [(c["childId"], c["name"]) for c in res["children"]] == [("child-1", "Asha"), ("child-b2", "Kabir")]
