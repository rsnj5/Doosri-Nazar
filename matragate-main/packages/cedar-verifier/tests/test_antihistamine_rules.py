"""REQ-17: cetirizine and levocetirizine are checked against label limits for the child's age."""

from __future__ import annotations

import pytest

from cedar_verifier import evaluate_dose
from pk_engine import compute_pk_and_context
from pk_engine.antihistamines import min_gap_seconds

NOW = 1_766_000_000
HOUR = 3600


def _check(age_months: int, proposed: dict[str, float], prior: list[tuple[int, dict[str, float]]] = ()) -> dict:
    pk = compute_pk_and_context(
        child_age_months=age_months,
        child_weight_kg=20.0,
        proposed_ingredients_mg=proposed,
        prior_24h_doses=[{"timestampEpochSec": NOW - ago, "ingredientsMg": mg} for ago, mg in prior],
        now_epoch_sec=NOW,
        label_verified=True,
        ocr_confidence_pct=95,
        kill_switch_active=False,
        contains_cpm_pe_fdc=False,
        is_split_tablet=False,
        is_non_splittable=False,
        duplicate_window_active=False,
    )
    verdict = evaluate_dose(
        caregiver_id="mom",
        family_id="fam",
        child_id="kid",
        child_age_months=age_months,
        child_weight_kg=20.0,
        cedar_context=pk["cedarContext"],
        action="ApproveDose",
    )
    return {**verdict, "pk": pk["pkSummary"]}


@pytest.mark.parametrize(
    "ingredient,age,at_limit,over_limit",
    [
        ("cetirizine", 24, 2.5, 2.6),
        ("cetirizine", 71, 2.5, 2.6),
        ("cetirizine", 72, 5.0, 5.1),
        ("cetirizine", 143, 5.0, 5.1),
        ("cetirizine", 144, 10.0, 10.1),
        ("levocetirizine", 24, 1.25, 1.26),
        ("levocetirizine", 72, 2.5, 2.6),
        ("levocetirizine", 144, 5.0, 5.1),
    ],
)
def test_single_dose_limit_per_age_band(ingredient: str, age: int, at_limit: float, over_limit: float) -> None:
    assert _check(age, {ingredient: at_limit})["verdict"] == "ALLOW"
    res = _check(age, {ingredient: over_limit})
    assert res["verdict"] == "DENY"
    assert "ANTIHISTAMINE_SINGLE_DOSE_EXCEEDED" in res["reasonCodes"]


@pytest.mark.parametrize("ingredient", ["cetirizine", "levocetirizine"])
def test_under_two_years_always_needs_a_doctor(ingredient: str) -> None:
    res = _check(23, {ingredient: 0.5})
    assert res["verdict"] == "DENY"
    assert "ANTIHISTAMINE_UNDER_2Y" in res["reasonCodes"]
    assert res["pk"]["antihistamines"][ingredient]["singleMaxMg"] is None


def test_cetirizine_twice_daily_for_young_children_but_not_closer_than_12_hours() -> None:
    # 2-5 years: 2.5 mg twice a day is allowed (5 mg per 24 h) ...
    assert _check(36, {"cetirizine": 2.5}, [(12 * HOUR, {"cetirizine": 2.5})])["verdict"] == "ALLOW"
    # ... but not 11.9 h after the last dose,
    res = _check(36, {"cetirizine": 2.5}, [(int(11.9 * HOUR), {"cetirizine": 2.5})])
    assert "ANTIHISTAMINE_MIN_INTERVAL" in res["reasonCodes"]
    # ... and never a third dose inside 24 h.
    res = _check(36, {"cetirizine": 2.5}, [(23 * HOUR, {"cetirizine": 2.5}), (12 * HOUR, {"cetirizine": 2.5})])
    assert "ANTIHISTAMINE_24H_LIMIT" in res["reasonCodes"]


def test_from_twelve_years_cetirizine_is_once_daily() -> None:
    res = _check(150, {"cetirizine": 5.0}, [(13 * HOUR, {"cetirizine": 5.0})])
    assert res["verdict"] == "DENY"
    assert "ANTIHISTAMINE_MIN_INTERVAL" in res["reasonCodes"]
    assert min_gap_seconds("cetirizine", 150) == 24 * HOUR
    assert min_gap_seconds("cetirizine", 100) == 12 * HOUR


def test_levocetirizine_is_once_daily_at_every_age() -> None:
    res = _check(100, {"levocetirizine": 1.0}, [(20 * HOUR, {"levocetirizine": 1.0})])
    assert res["verdict"] == "DENY"
    assert res["reasonCodes"] == ["ANTIHISTAMINE_MIN_INTERVAL"]
    assert _check(100, {"levocetirizine": 2.5}, [(25 * HOUR, {"levocetirizine": 2.5})])["verdict"] == "ALLOW"


def test_other_medicines_do_not_trip_antihistamine_rules() -> None:
    res = _check(60, {"paracetamol": 250.0}, [(5 * HOUR, {"cetirizine": 2.5})])
    assert res["verdict"] == "ALLOW"
    assert not any(code.startswith("ANTIHISTAMINE") for code in res["reasonCodes"])


def test_cetirizine_two_hours_after_paracetamol_is_allowed() -> None:
    res = _check(60, {"cetirizine": 2.5}, [(2 * 3600, {"paracetamol": 300.0})])
    assert res["verdict"] == "ALLOW", res
