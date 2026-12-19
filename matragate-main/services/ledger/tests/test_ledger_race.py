"""Tests for REQ-09 (atomic DynamoDB caregiver lock) and REQ-13 (Home Medicine Cabinet)."""

from __future__ import annotations

import threading
from concurrent.futures import ThreadPoolExecutor

import boto3
import pytest
from moto import mock_aws

from ledger import (
    CaregiverRaceConflictError,
    InMemoryLedgerClient,
    LedgerClient,
    compute_cabinet_hazards,
)

TABLE_NAME = "MatraGateLedger"
REGION = "ap-south-1"


def _create_ledger_table() -> None:
    ddb = boto3.client("dynamodb", region_name=REGION)
    ddb.create_table(
        TableName=TABLE_NAME,
        KeySchema=[
            {"AttributeName": "PK", "KeyType": "HASH"},
            {"AttributeName": "SK", "KeyType": "RANGE"},
        ],
        AttributeDefinitions=[
            {"AttributeName": "PK", "AttributeType": "S"},
            {"AttributeName": "SK", "AttributeType": "S"},
        ],
        BillingMode="PAY_PER_REQUEST",
    )


def _sample_dose(dose_id: str, pcm_mg: float = 120.0, **extra: object) -> dict[str, object]:
    payload: dict[str, object] = {
        "doseId": dose_id,
        "productId": "calpol_paediatric_syrup_120",
        "displayName": "Calpol 120 Paediatric Syrup",
        "proposedAmount": 5.0,
        "proposedUnit": "ml",
        "ingredientsMg": {"paracetamol": pcm_mg},
        "cedarDecision": "ALLOW",
        "evalHash": "sha256-eval-demo",
    }
    payload.update(extra)
    return payload


@pytest.fixture(params=["dynamodb", "memory"])
def client(request: pytest.FixtureRequest):
    if request.param == "memory":
        yield InMemoryLedgerClient(min_lock_seconds=60, table_name=TABLE_NAME)
    else:
        with mock_aws():
            _create_ledger_table()
            yield LedgerClient(
                table_name=TABLE_NAME,
                region_name=REGION,
                min_lock_seconds=60,
            )


def test_req09_child_upsert_and_ledger_read(client) -> None:
    profile = client.upsert_child_profile(
        family_id="fam-sharma",
        child_id="child-aarav",
        name="Aarav",
        age_months=28,
        weight_kg=13.0,
    )
    assert profile["familyId"] == "fam-sharma"
    assert profile["childId"] == "child-aarav"
    assert profile["name"] == "Aarav"
    assert profile["ageMonths"] == 28
    assert profile["weightKg"] == 13.0
    assert profile["stateVersion"] == 0
    assert profile["updatedAt"].endswith("Z")

    ledger = client.get_child_ledger("fam-sharma", "child-aarav", now_epoch_sec=1_766_000_000)
    assert ledger["stateVersion"] == 0
    assert ledger["rolling24hMg"] == {}
    assert ledger["rolling24hMgPerKg"] == {}
    assert ledger["doses"] == []
    assert ledger["lastDoseEpochSec"] is None
    assert ledger["duplicateWindowActive"] is False

    # Commit one dose, then update child weight; stateVersion must stay 1
    client.commit_dose(
        family_id="fam-sharma",
        child_id="child-aarav",
        caregiver_id="mom",
        expected_version=0,
        idempotency_key="idem-upsert-check-01",
        dose_record=_sample_dose("dose-001", pcm_mg=120.0),
        now_epoch_sec=1_766_000_000,
    )
    updated_profile = client.upsert_child_profile(
        family_id="fam-sharma",
        child_id="child-aarav",
        name="Aarav",
        age_months=29,
        weight_kg=13.5,
    )
    assert updated_profile["weightKg"] == 13.5
    assert updated_profile["stateVersion"] == 1


def test_req09_rolling_24h_aggregation_excludes_expired_doses(client) -> None:
    client.upsert_child_profile("fam-01", "child-01", "Aarav", 28, 13.0)
    t0 = 1_766_000_000

    # Dose 1 at t0: 120 mg paracetamol
    client.commit_dose(
        "fam-01",
        "child-01",
        "mom",
        0,
        "idem-roll-0001",
        _sample_dose("dose-1", pcm_mg=120.0),
        now_epoch_sec=t0,
    )
    # Dose 2 at t0 + 4h: 120 mg paracetamol + 2 mg chlorpheniramine
    client.commit_dose(
        "fam-01",
        "child-01",
        "dad",
        1,
        "idem-roll-0002",
        _sample_dose(
            "dose-2",
            ingredientsMg={"paracetamol": 120.0, "chlorpheniramine": 2.0},
        ),
        now_epoch_sec=t0 + 4 * 3600,
    )

    # Exactly at t0 + 86400, Dose 1 is still inside [now - 86400, now]
    at_boundary = client.get_child_ledger("fam-01", "child-01", now_epoch_sec=t0 + 86400)
    assert len(at_boundary["doses"]) == 2
    assert at_boundary["rolling24hMg"]["paracetamol"] == pytest.approx(240.0)

    # Dose 3 at t0 + 86401: Dose 1 expires (>24h ago)
    client.commit_dose(
        "fam-01",
        "child-01",
        "mom",
        2,
        "idem-roll-0003",
        _sample_dose("dose-3", pcm_mg=60.0),
        now_epoch_sec=t0 + 86401,
    )

    after_expiry = client.get_child_ledger("fam-01", "child-01", now_epoch_sec=t0 + 86401)
    assert after_expiry["stateVersion"] == 3
    assert [d["doseId"] for d in after_expiry["doses"]] == ["dose-2", "dose-3"]
    assert after_expiry["rolling24hMg"] == {"paracetamol": 180.0, "chlorpheniramine": 2.0}
    # 180 / 13 = 13.8461... -> fail-safe ceiling 13.85
    assert after_expiry["rolling24hMgPerKg"]["paracetamol"] == pytest.approx(13.85)
    assert after_expiry["doses"][0]["timestampEpochSec"] == t0 + 4 * 3600
    assert after_expiry["lastDoseEpochSec"] == t0 + 86401


def test_req09_sequential_commits_and_min_lock_window(client) -> None:
    client.upsert_child_profile("fam-seq", "child-seq", "Vihaan", 30, 14.0)
    t0 = 1_766_010_000

    res1 = client.commit_dose(
        "fam-seq",
        "child-seq",
        "mom",
        expected_version=0,
        idempotency_key="idem-seq-00001",
        dose_record=_sample_dose("dose-seq-1", pcm_mg=120.0),
        now_epoch_sec=t0,
    )
    assert res1["newVersion"] == 1
    assert res1["dynamodbConditionalWrite"] == "COMMITTED"
    assert res1["doseId"] == "dose-seq-1"

    # Inside min_lock_seconds (t0 + 30 < t0 + 60): duplicateWindowActive must be True
    ledger_mid = client.get_child_ledger("fam-seq", "child-seq", now_epoch_sec=t0 + 30)
    assert ledger_mid["duplicateWindowActive"] is True

    # Even with updated expected_version=1 and fresh idempotency_key, lock window blocks commit
    with pytest.raises(CaregiverRaceConflictError) as exc_info:
        client.commit_dose(
            "fam-seq",
            "child-seq",
            "dad",
            expected_version=1,
            idempotency_key="idem-seq-00002",
            dose_record=_sample_dose("dose-seq-2", pcm_mg=120.0),
            now_epoch_sec=t0 + 30,
        )
    assert exc_info.value.code == "DUPLICATE_CAREGIVER_RACE"
    assert exc_info.value.current_version == 1

    # Once elapsed >= min_lock_seconds (t0 + 60), duplicateWindowActive is False and commit succeeds
    ledger_clear = client.get_child_ledger("fam-seq", "child-seq", now_epoch_sec=t0 + 60)
    assert ledger_clear["duplicateWindowActive"] is False

    res2 = client.commit_dose(
        "fam-seq",
        "child-seq",
        "dad",
        expected_version=1,
        idempotency_key="idem-seq-00003",
        dose_record=_sample_dose("dose-seq-3", pcm_mg=120.0),
        now_epoch_sec=t0 + 60,
    )
    assert res2["newVersion"] == 2
    assert res2["dynamodbConditionalWrite"] == "COMMITTED"


def test_req09_duplicate_idempotency_key_rejected(client) -> None:
    t0 = 1_766_020_000
    client.commit_dose(
        "fam-idem",
        "child-idem",
        "mom",
        expected_version=0,
        idempotency_key="idem-fixed-key-1234",
        dose_record=_sample_dose("dose-idem-1", pcm_mg=120.0),
        now_epoch_sec=t0,
    )

    with pytest.raises(CaregiverRaceConflictError) as exc_info:
        client.commit_dose(
            "fam-idem",
            "child-idem",
            "mom",
            expected_version=1,
            idempotency_key="idem-fixed-key-1234",
            dose_record=_sample_dose("dose-idem-1b", pcm_mg=120.0),
            now_epoch_sec=t0 + 120,
        )
    assert exc_info.value.code == "DUPLICATE_IDEMPOTENCY_KEY"
    assert exc_info.value.current_version == 1


def test_req09_five_way_parallel_caregiver_race_initial_version(client) -> None:
    client.upsert_child_profile("fam-race", "child-race", "Aarav", 28, 13.0)
    t0 = 1_766_030_000
    barrier = threading.Barrier(5)

    def attempt(idx: int):
        barrier.wait()
        try:
            res = client.commit_dose(
                family_id="fam-race",
                child_id="child-race",
                caregiver_id=f"caregiver-{idx}",
                expected_version=0,
                idempotency_key=f"idem-race-v0-{idx:02d}",
                dose_record=_sample_dose(f"dose-race-v0-{idx}", pcm_mg=120.0),
                now_epoch_sec=t0,
            )
            return ("COMMITTED", res)
        except CaregiverRaceConflictError as err:
            return ("CONFLICT", err)

    with ThreadPoolExecutor(max_workers=5) as pool:
        outcomes = list(pool.map(attempt, range(5)))

    committed = [o for o in outcomes if o[0] == "COMMITTED"]
    conflicts = [o for o in outcomes if o[0] == "CONFLICT"]

    assert len(committed) == 1
    assert committed[0][1]["newVersion"] == 1
    assert committed[0][1]["dynamodbConditionalWrite"] == "COMMITTED"

    assert len(conflicts) == 4
    for _, err in conflicts:
        assert err.code == "DUPLICATE_CAREGIVER_RACE"
        assert err.current_version == 1

    # Second 5-way race at expected_version=1 after lock window clears
    barrier2 = threading.Barrier(5)
    t1 = t0 + 120

    def attempt_v1(idx: int):
        barrier2.wait()
        try:
            res = client.commit_dose(
                family_id="fam-race",
                child_id="child-race",
                caregiver_id=f"caregiver-{idx}",
                expected_version=1,
                idempotency_key=f"idem-race-v1-{idx:02d}",
                dose_record=_sample_dose(f"dose-race-v1-{idx}", pcm_mg=120.0),
                now_epoch_sec=t1,
            )
            return ("COMMITTED", res)
        except CaregiverRaceConflictError as err:
            return ("CONFLICT", err)

    with ThreadPoolExecutor(max_workers=5) as pool:
        outcomes_v1 = list(pool.map(attempt_v1, range(5)))

    committed_v1 = [o for o in outcomes_v1 if o[0] == "COMMITTED"]
    conflicts_v1 = [o for o in outcomes_v1 if o[0] == "CONFLICT"]

    assert len(committed_v1) == 1
    assert committed_v1[0][1]["newVersion"] == 2
    assert len(conflicts_v1) == 4
    for _, err in conflicts_v1:
        assert err.code == "DUPLICATE_CAREGIVER_RACE"
        assert err.current_version == 2

    ledger = client.get_child_ledger("fam-race", "child-race", now_epoch_sec=t1)
    assert ledger["stateVersion"] == 2
    assert len(ledger["doses"]) == 2


def test_req13_home_medicine_cabinet_crud_and_hazards(client) -> None:
    # Ensure child profile in same FAMILY# partition does not pollute cabinet queries
    client.upsert_child_profile("fam-cab", "child-1", "Aarav", 28, 13.0)

    empty = client.list_cabinet("fam-cab")
    assert empty == {"familyId": "fam-cab", "items": [], "hazards": []}

    drops_item = {
        "productId": "calpol_paediatric_drops_100",
        "displayName": "Calpol Paediatric Drops (100 mg/mL)",
        "formulation": "drops",
        "containsCpmPeFdc": False,
        "restrictedUnderMonths": None,
        "ingredients": [{"name": "paracetamol", "mgPerMl": 100}],
        "addedBy": "mom",
    }
    syrup_item = {
        "productId": "calpol_paediatric_syrup_120",
        "displayName": "Calpol 120 Paediatric Syrup",
        "formulation": "syrup",
        "containsCpmPeFdc": False,
        "restrictedUnderMonths": None,
        "ingredients": [{"name": "paracetamol", "mgPerMl": 24}],
        "addedBy": "dad",
    }
    cpm_pe_item = {
        "productId": "cpm_pe_pcm_cold_syrup",
        "displayName": "Sinarest / Wikoryl Cold Syrup",
        "formulation": "syrup",
        "containsCpmPeFdc": True,
        "restrictedUnderMonths": 48,
        "ingredients": [
            {"name": "paracetamol", "mgPerMl": 25},
            {"name": "phenylephrine", "mgPerMl": 1},
            {"name": "chlorpheniramine", "mgPerMl": 0.4},
        ],
        "addedBy": "mom",
    }

    res1 = client.add_cabinet_item("fam-cab", drops_item)
    assert len(res1["items"]) == 1
    assert res1["items"][0]["addedAt"].endswith("Z")
    assert res1["hazards"] == []

    res2 = client.add_cabinet_item("fam-cab", syrup_item)
    assert len(res2["items"]) == 2
    codes2 = {h["code"]: h for h in res2["hazards"]}
    assert set(codes2.keys()) == {
        "CONCENTRATION_MIXUP_RISK",
        "HIDDEN_PARACETAMOL_STACKING_RISK",
    }
    assert codes2["CONCENTRATION_MIXUP_RISK"]["severity"] == "HIGH"
    assert codes2["HIDDEN_PARACETAMOL_STACKING_RISK"]["severity"] == "HIGH"

    res3 = client.add_cabinet_item("fam-cab", cpm_pe_item)
    assert len(res3["items"]) == 3
    codes3 = {h["code"]: h for h in res3["hazards"]}
    assert set(codes3.keys()) == {
        "CONCENTRATION_MIXUP_RISK",
        "HIDDEN_PARACETAMOL_STACKING_RISK",
        "UNDER_4_RESTRICTED_ITEM_ON_SHELF",
    }
    assert codes3["UNDER_4_RESTRICTED_ITEM_ON_SHELF"]["severity"] == "HIGH"
    assert codes3["UNDER_4_RESTRICTED_ITEM_ON_SHELF"]["productIds"] == [
        "cpm_pe_pcm_cold_syrup"
    ]

    listed = client.list_cabinet("fam-cab")
    assert len(listed["items"]) == 3
    assert {h["code"] for h in listed["hazards"]} == set(codes3.keys())

    # Remove drops: CONCENTRATION_MIXUP_RISK clears, stacking + under-4 remain
    after_remove_drops = client.remove_cabinet_item("fam-cab", "calpol_paediatric_drops_100")
    assert len(after_remove_drops["items"]) == 2
    assert {h["code"] for h in after_remove_drops["hazards"]} == {
        "HIDDEN_PARACETAMOL_STACKING_RISK",
        "UNDER_4_RESTRICTED_ITEM_ON_SHELF",
    }

    # Remove CPM+PE syrup: only 1 paracetamol product left -> zero hazards
    after_remove_cold = client.remove_cabinet_item("fam-cab", "cpm_pe_pcm_cold_syrup")
    assert len(after_remove_cold["items"]) == 1
    assert after_remove_cold["hazards"] == []


def test_req13_compute_cabinet_hazards_supports_suspension() -> None:
    hazards = compute_cabinet_hazards(
        [
            {
                "productId": "pcm_drops",
                "formulation": "drops",
                "containsCpmPeFdc": False,
                "ingredients": [{"name": "paracetamol", "mgPerMl": 100}],
            },
            {
                "productId": "pcm_susp",
                "formulation": "suspension",
                "containsCpmPeFdc": False,
                "ingredients": [{"name": "paracetamol", "mgPerMl": 50}],
            },
        ]
    )
    assert {h["code"] for h in hazards} == {
        "CONCENTRATION_MIXUP_RISK",
        "HIDDEN_PARACETAMOL_STACKING_RISK",
    }
    assert all(h["severity"] == "HIGH" for h in hazards)


def test_req09_negative_expected_version_raises(client) -> None:
    with pytest.raises(ValueError):
        client.commit_dose(
            "fam-neg",
            "child-neg",
            "mom",
            expected_version=-1,
            idempotency_key="idem-neg-0001",
            dose_record=_sample_dose("dose-neg-1"),
            now_epoch_sec=1_766_000_000,
        )


def _syrup_item(**extra: object) -> dict[str, object]:
    item: dict[str, object] = {
        "productId": "calpol_paediatric_syrup_120",
        "displayName": "Calpol 120",
        "formulation": "syrup",
        "containsCpmPeFdc": False,
        "restrictedUnderMonths": None,
        "ingredients": [{"name": "paracetamol", "mgPerMl": 24}],
        "addedBy": "Mom",
    }
    item.update(extra)
    return item


def _remaining(client, family: str) -> float | None:
    items = client.list_cabinet(family)["items"]
    return next(i.get("quantityRemaining") for i in items if i["productId"] == "calpol_paediatric_syrup_120")


def test_stock_drops_in_the_same_commit_and_never_shows_negative(client) -> None:
    client.add_cabinet_item("fam-s", _syrup_item(packSize=60, quantityRemaining=7))
    client.commit_dose("fam-s", "kid", "Mom", 0, "idem-s1", _sample_dose("d1", cabinetProductId="calpol_paediatric_syrup_120"), now_epoch_sec=1_800_000_000)
    assert _remaining(client, "fam-s") == 2.0
    client.commit_dose("fam-s", "kid", "Mom", 1, "idem-s2", _sample_dose("d2", cabinetProductId="calpol_paediatric_syrup_120"), now_epoch_sec=1_800_020_000)
    assert _remaining(client, "fam-s") == 0.0


def test_dose_still_logs_when_bottle_has_no_stock_count(client) -> None:
    client.add_cabinet_item("fam-n", _syrup_item())
    out = client.commit_dose("fam-n", "kid", "Mom", 0, "idem-n1", _sample_dose("d1", cabinetProductId="calpol_paediatric_syrup_120"), now_epoch_sec=1_800_000_000)
    assert out["dynamodbConditionalWrite"] == "COMMITTED"
    assert _remaining(client, "fam-n") is None
    # A losing race still reports the race, not a stock problem, and stock is untouched.
    with pytest.raises(CaregiverRaceConflictError):
        client.commit_dose("fam-n", "kid", "Dad", 0, "idem-n2", _sample_dose("d2", cabinetProductId="calpol_paediatric_syrup_120"), now_epoch_sec=1_800_000_005)


def test_losing_race_does_not_lower_stock(client) -> None:
    client.add_cabinet_item("fam-r", _syrup_item(packSize=60, quantityRemaining=60))
    client.commit_dose("fam-r", "kid", "Mom", 0, "idem-r1", _sample_dose("d1", cabinetProductId="calpol_paediatric_syrup_120"), now_epoch_sec=1_800_000_000)
    with pytest.raises(CaregiverRaceConflictError):
        client.commit_dose("fam-r", "kid", "Dad", 0, "idem-r2", _sample_dose("d2", cabinetProductId="calpol_paediatric_syrup_120"), now_epoch_sec=1_800_000_005)
    assert _remaining(client, "fam-r") == 55.0


def test_children_list_and_reminder_planned_amounts(client) -> None:
    client.upsert_child_profile("fam-kids", "child-1", name="Asha", age_months=60, weight_kg=18.0)
    client.upsert_child_profile("fam-kids", "child-b2", name="Kabir", age_months=20, weight_kg=11.5)
    client.upsert_child_profile("fam-other", "child-1", name="Zoe", age_months=30, weight_kg=13.0)
    kids = client.list_children("fam-kids")
    assert [(k["childId"], k["name"], k["profileSet"]) for k in kids] == [
        ("child-1", "Asha", True),
        ("child-b2", "Kabir", True),
    ]
    rem = client.create_reminder(
        "fam-kids",
        "child-b2",
        {
            "dueEpochSec": 1_766_010_000,
            "displayName": "Calpol",
            "proposedAmount": 5.0,
            "proposedUnit": "ml",
            "createdBy": "Mom",
            "cabinetProductId": "calpol",
            "ingredientsMg": {"paracetamol": 120.0},
        },
        now_epoch_sec=1_766_000_000,
    )
    assert rem["ingredientsMg"] == {"paracetamol": 120.0}
    led = client.get_child_ledger("fam-kids", "child-b2", now_epoch_sec=1_766_000_000)
    assert led["reminders"][0]["ingredientsMg"] == {"paracetamol": 120.0}
