"""Cut-strip identification picker, verified cabinet adds, stock/expiry and reminders."""

from __future__ import annotations

import json
from typing import Any

import pytest

from agent import deps, handler

NOW = 1_766_000_000
FAM = "fam-test"
CHILD = "child-1"


def _event(method: str, path: str, body: dict[str, Any] | None = None, query: dict | None = None) -> dict:
    return {
        "rawPath": path,
        "headers": {"content-type": "application/json"},
        "requestContext": {"http": {"method": method, "path": path}},
        "queryStringParameters": query,
        "body": json.dumps(body) if body is not None else "",
        "isBase64Encoded": False,
    }


def _call(ledger: Any, method: str, path: str, body: dict | None = None, query: dict | None = None, now: int = NOW):
    resp = handler.handle_event(_event(method, path, body, query), ledger_client=ledger, now_epoch_sec=now)
    return resp["statusCode"], json.loads(resp["body"]) if resp["body"] else {}


@pytest.fixture()
def ledger() -> Any:
    client = deps.InMemoryLedgerClient(min_lock_seconds=60)
    client.upsert_child_profile(FAM, CHILD, name="Aarav", age_months=60, weight_kg=18.0)
    return client


def _evaluate(ledger: Any, now: int = NOW, **extra: Any) -> tuple[int, dict]:
    body = {
        "familyId": FAM,
        "childId": CHILD,
        "caregiverId": "Mom",
        "proposedAmount": 5,
        "proposedUnit": "ml",
        "language": "en",
        **extra,
    }
    return _call(ledger, "POST", "/v1/evaluate", body, now=now)


def test_cut_strip_offers_picker_and_confirmed_product_runs_check(ledger: Any) -> None:
    status, res = _evaluate(ledger, demoScenarioId="cut_blister_dolo650", proposedAmount=0.5, proposedUnit="tablet")
    assert status == 200
    assert res["verdict"] == "DENY"
    assert res["extraction"]["identificationSource"] == "unidentified"
    ids = [c["productId"] for c in res["identificationCandidates"]]
    assert "dolo_650_tablet" in ids
    dolo = next(c for c in res["identificationCandidates"] if c["productId"] == "dolo_650_tablet")
    assert dolo["composition"] == "Paracetamol 650 mg per tablet"
    assert res["cabinetOffer"] is None

    # Parent confirms "Dolo 650": the check now runs on catalog composition, and half the
    # adult tablet is still refused for this child (> 15 mg/kg). Halving itself is allowed.
    status, res = _evaluate(ledger, confirmedProductId="dolo_650_tablet", proposedAmount=0.5, proposedUnit="tablet")
    assert status == 200
    assert res["extraction"]["identificationSource"] == "parent_confirmed"
    assert res["extraction"]["identificationLabel"] == "Confirmed by you"
    assert res["verdict"] == "DENY"
    assert "UNSAFE_TABLET_SPLIT" not in res["reasonCodes"]
    assert "SINGLE_DOSE_EXCEEDED" in res["reasonCodes"]


def test_cabinet_short_list_comes_first(ledger: Any) -> None:
    _call(ledger, "POST", f"/v1/families/{FAM}/cabinet", {"catalogProductId": "dolo_650_tablet", "addedBy": "Dad"})
    _, res = _evaluate(ledger, demoScenarioId="cut_blister_dolo650", proposedAmount=1, proposedUnit="tablet")
    first = res["identificationCandidates"][0]
    assert first["productId"] == "dolo_650_tablet"
    assert first["source"] == "cabinet"


def test_unit_mismatch_is_rejected(ledger: Any) -> None:
    status, res = _evaluate(ledger, confirmedProductId="calpol_paediatric_syrup_120", proposedAmount=1, proposedUnit="tablet")
    assert status == 400
    assert res["code"] == "UNIT_MISMATCH"


def test_no_dose_rule_medicines_are_not_passed(ledger: Any) -> None:
    for pid in ("meftal_p_suspension", "cpm_pe_pcm_cold_syrup"):
        status, res = _evaluate(ledger, confirmedProductId=pid)
        assert status == 200, res
        assert res["verdict"] == "DENY", pid
        assert "NO_DOSE_RULE" in res["reasonCodes"], pid
        assert res["evalToken"] is None


def test_cetirizine_is_checked_against_the_label_for_the_childs_age(ledger: Any) -> None:
    # Aarav is 28 months: cetirizine label limit 2.5 mg per dose (REQ-17).
    status, res = _evaluate(ledger, confirmedProductId="cetirizine_syrup_5", proposedAmount=5, proposedUnit="ml")
    assert status == 200, res
    assert res["verdict"] == "DENY"
    assert "ANTIHISTAMINE_SINGLE_DOSE_EXCEEDED" in res["reasonCodes"]
    assert "NO_DOSE_RULE" not in res["reasonCodes"]
    status, res = _evaluate(ledger, confirmedProductId="cetirizine_syrup_5", proposedAmount=2.5, proposedUnit="ml")
    assert res["verdict"] == "ALLOW", res
    assert res["pkSummary"]["antihistamines"]["cetirizine"]["singleMaxMg"] == 2.5


def test_verified_scan_offers_signed_cabinet_add_and_forgery_is_refused(ledger: Any) -> None:
    status, res = _evaluate(ledger, demoScenarioId="safe_syrup_5ml")
    assert status == 200
    offer = res["cabinetOffer"]
    assert offer["candidate"]["source"] == "label"
    assert offer["candidate"]["expiry"] == "2027-12"

    status, cab = _call(
        ledger, "POST", f"/v1/families/{FAM}/cabinet", {"cabinetToken": offer["cabinetToken"], "addedBy": "Mom"}
    )
    assert status == 200
    item = cab["items"][0]
    assert item["source"] == "label"
    assert item["productId"] == "calpol_paediatric_syrup_120"

    # A token for another family, or a tampered one, is refused.
    status, _ = _call(ledger, "POST", "/v1/families/other/cabinet", {"cabinetToken": offer["cabinetToken"], "addedBy": "Mom"})
    assert status == 403
    status, _ = _call(
        ledger, "POST", f"/v1/families/{FAM}/cabinet", {"cabinetToken": offer["cabinetToken"][:-3] + "abc", "addedBy": "Mom"}
    )
    assert status == 403

    # Legacy body that claims source=label is stored as manual.
    status, cab = _call(
        ledger,
        "POST",
        f"/v1/families/{FAM}/cabinet",
        {
            "productId": "x1",
            "displayName": "Typed In",
            "formulation": "syrup",
            "containsCpmPeFdc": False,
            "ingredients": [{"name": "paracetamol", "mgPerMl": 1}],
            "addedBy": "Dad",
            "source": "label",
        },
    )
    assert next(i for i in cab["items"] if i["productId"] == "x1")["source"] == "manual"


def test_scan_my_cabinet_adds_only_verified_labels(ledger: Any) -> None:
    status, res = _call(ledger, "POST", f"/v1/families/{FAM}/cabinet/scan", {"demoScenarioId": "drops_mixup_5ml", "addedBy": "Mom"})
    assert status == 200
    assert res["addedItem"]["source"] == "label"
    assert res["addedItem"]["expiry"] == "2027-11"

    status, res = _call(ledger, "POST", f"/v1/families/{FAM}/cabinet/scan", {"demoScenarioId": "cut_blister_dolo650", "addedBy": "Mom"})
    assert status == 422
    assert res["code"] == "UNVERIFIABLE_LABEL"
    assert any(c["productId"] == "dolo_650_tablet" for c in res["candidates"])
    _, cab = _call(ledger, "GET", f"/v1/families/{FAM}/cabinet")
    assert [i["productId"] for i in cab["items"]] == ["calpol_paediatric_drops_100"]


def test_logged_dose_lowers_stock_and_raises_low_stock_alert(ledger: Any) -> None:
    _call(
        ledger,
        "POST",
        f"/v1/families/{FAM}/cabinet",
        {"catalogProductId": "calpol_paediatric_syrup_120", "addedBy": "Mom", "quantityRemaining": 24, "expiry": "2027-12"},
    )
    status, res = _evaluate(ledger, cabinetProductId="calpol_paediatric_syrup_120", proposedAmount=5)
    assert status == 200 and res["verdict"] == "ALLOW", res
    assert res["extraction"]["identificationSource"] == "cabinet"
    assert res["extraction"]["cabinetItemSource"] == "manual"
    status, _ = _call(
        ledger,
        "POST",
        "/v1/doses/commit",
        {
            "familyId": FAM,
            "childId": CHILD,
            "caregiverId": "Mom",
            "evalToken": res["evalToken"],
            "expectedVersion": res["expectedVersion"],
            "idempotencyKey": "idem-stock-0001",
        },
    )
    assert status == 201
    _, cab = _call(ledger, "GET", f"/v1/families/{FAM}/cabinet")
    item = cab["items"][0]
    assert item["quantityRemaining"] == 19.0
    assert any(h["code"] == "LOW_STOCK" for h in cab["hazards"])

    # Restock clears the alert.
    status, cab = _call(ledger, "PATCH", f"/v1/families/{FAM}/cabinet/calpol_paediatric_syrup_120", {"quantityRemaining": 60})
    assert status == 200
    assert not any(h["code"] == "LOW_STOCK" for h in cab["hazards"])


def test_expired_and_expiring_hazards() -> None:
    from ledger import compute_cabinet_hazards

    base = {"formulation": "syrup", "ingredients": [], "containsCpmPeFdc": False}
    now = 1_766_000_000  # mid-December 2025
    hazards = compute_cabinet_hazards(
        [
            {**base, "productId": "old", "displayName": "Old", "expiry": "2025-11"},
            {**base, "productId": "soon", "displayName": "Soon", "expiry": "2025-12"},
            {**base, "productId": "fine", "displayName": "Fine", "expiry": "2027-01"},
        ],
        now_epoch_sec=now,
    )
    codes = {h["code"]: h["productIds"] for h in hazards}
    assert codes["EXPIRED_ON_SHELF"] == ["old"]
    assert codes["EXPIRING_SOON"] == ["soon"]


def test_reminders_respect_min_gap_and_given_needs_a_logged_dose(ledger: Any) -> None:
    _call(ledger, "POST", f"/v1/families/{FAM}/cabinet", {"catalogProductId": "calpol_paediatric_syrup_120", "addedBy": "Mom"})
    _, res = _evaluate(ledger, cabinetProductId="calpol_paediatric_syrup_120")
    _, committed = _call(
        ledger,
        "POST",
        "/v1/doses/commit",
        {
            "familyId": FAM,
            "childId": CHILD,
            "caregiverId": "Mom",
            "evalToken": res["evalToken"],
            "expectedVersion": res["expectedVersion"],
            "idempotencyKey": "idem-rem-00001",
        },
    )

    _, led = _call(ledger, "GET", f"/v1/families/{FAM}/children/{CHILD}/ledger")
    assert led["nextEligibleAt"]["paracetamol"] == handler._iso(NOW + 4 * 3600)
    # REQ-03.4: no ibuprofen within the paracetamol gap.
    assert led["nextEligibleAt"]["ibuprofen"] == handler._iso(NOW + 4 * 3600)

    def iso(offset: int) -> str:
        return handler._iso(NOW + offset)

    base = {"cabinetProductId": "calpol_paediatric_syrup_120", "proposedAmount": 5, "proposedUnit": "ml", "createdBy": "Mom"}
    status, res = _call(ledger, "POST", f"/v1/families/{FAM}/children/{CHILD}/reminders", {**base, "dueAt": iso(3 * 3600)})
    assert status == 400 and res["code"] == "TOO_EARLY"
    assert res["earliestAt"] == iso(4 * 3600)

    status, rem = _call(ledger, "POST", f"/v1/families/{FAM}/children/{CHILD}/reminders", {**base, "dueAt": iso(6 * 3600)})
    assert status == 201
    _, led = _call(ledger, "GET", f"/v1/families/{FAM}/children/{CHILD}/ledger")
    assert [r["reminderId"] for r in led["reminders"]] == [rem["reminderId"]]

    path = f"/v1/families/{FAM}/children/{CHILD}/reminders/{rem['reminderId']}/resolve"
    status, res = _call(ledger, "POST", path, {"status": "given", "caregiverId": "Dad", "doseId": "dose-made-up"})
    assert status == 400 and res["code"] == "DOSE_NOT_LOGGED"
    status, res = _call(ledger, "POST", path, {"status": "given", "caregiverId": "Dad", "doseId": committed["doseId"]})
    assert status == 200 and res["status"] == "given"
    status, res = _call(ledger, "POST", path, {"status": "skipped", "caregiverId": "Mom"})
    assert status == 409 and res["code"] == "ALREADY_RESOLVED"


def test_catalog_search_endpoint(ledger: Any) -> None:
    status, res = _call(ledger, "GET", "/v1/catalog", query={"q": "dollo 650"})
    assert status == 200
    assert [p["productId"] for p in res["products"]] == ["dolo_650_tablet"]
    status, res = _call(ledger, "GET", "/v1/catalog")
    assert len(res["products"]) >= 13
