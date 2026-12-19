"""Boundary and contract tests for packages/pk-engine (T1.2, REQ-01..REQ-08)."""

from __future__ import annotations

import json
from pathlib import Path

import jsonschema
import pytest

from pk_engine import ceil_mg_per_kg_x100, compute_pk_and_context, floor_hours_x10

REPO_ROOT = Path(__file__).resolve().parents[3]
PK_CONTEXT_SCHEMA_PATH = REPO_ROOT / "specs" / "contracts" / "pk-context.schema.json"
PK_CONTEXT_SCHEMA = json.loads(PK_CONTEXT_SCHEMA_PATH.read_text(encoding="utf-8"))


def _base_kwargs() -> dict:
    return {
        "label_verified": True,
        "ocr_confidence_pct": 95,
        "kill_switch_active": False,
        "contains_cpm_pe_fdc": False,
        "is_split_tablet": False,
        "is_non_splittable": False,
        "duplicate_window_active": False,
    }


def test_req08_decimal_ceil_avoids_ieee754_float_drift() -> None:
    # 12.3 / 0.82 == 15.00 exact, whereas float 12.3 * 100 / 0.82 == 1500.0000000000002
    assert ceil_mg_per_kg_x100(12.3, 0.82) == 1500
    assert ceil_mg_per_kg_x100(154.5, 10.3) == 1500

    # Fail-safe upward ceiling for fractional excess
    assert ceil_mg_per_kg_x100(149.9, 10.0) == 1499
    assert ceil_mg_per_kg_x100(150.0, 10.0) == 1500
    assert ceil_mg_per_kg_x100(150.001, 10.0) == 1501
    assert ceil_mg_per_kg_x100(150.1, 10.0) == 1501


def test_req01_drops_mixup_500mg_13kg_equals_3847() -> None:
    # 5 mL of 100 mg/mL drops = 500 mg for a 13 kg child -> ceil(50000 / 13) = 3847
    now = 1_766_000_000
    result = compute_pk_and_context(
        child_age_months=28,
        child_weight_kg=13.0,
        proposed_ingredients_mg={"paracetamol": 500.0},
        prior_24h_doses=[],
        now_epoch_sec=now,
        **_base_kwargs(),
    )
    ctx = result["cedarContext"]
    jsonschema.validate(instance=ctx, schema=PK_CONTEXT_SCHEMA)

    assert ctx["pcm_single_mg_per_kg_x100"] == 3847
    assert ctx["pcm_24h_projected_mg_per_kg_x100"] == 3847
    assert ctx["has_prior_pcm_dose"] is False
    assert ctx["hours_since_last_pcm_x10"] == 240
    assert result["pkSummary"]["pcmSingleMgPerKg"] == pytest.approx(38.47)
    assert result["pkSummary"]["pcmSingleCapMgPerKg"] == pytest.approx(15.0)
    assert result["pkSummary"]["pcm24hCapMgPerKg"] == pytest.approx(60.0)
    assert result["pkSummary"]["hoursSinceLastPcm"] is None


@pytest.mark.parametrize(
    ("dose_mg", "expected_x100"),
    [
        (149.9, 1499),
        (150.0, 1500),
        (150.1, 1501),
    ],
)
def test_req01_single_dose_boundaries(dose_mg: float, expected_x100: int) -> None:
    now = 1_766_000_000
    result = compute_pk_and_context(
        child_age_months=28,
        child_weight_kg=10.0,
        proposed_ingredients_mg={"paracetamol": dose_mg},
        prior_24h_doses=[],
        now_epoch_sec=now,
        **_base_kwargs(),
    )
    ctx = result["cedarContext"]
    jsonschema.validate(instance=ctx, schema=PK_CONTEXT_SCHEMA)
    assert ctx["pcm_single_mg_per_kg_x100"] == expected_x100


@pytest.mark.parametrize(
    ("prior_mg", "proposed_mg", "expected_24h_x100"),
    [
        (450.0, 149.9, 5999),
        (450.0, 150.0, 6000),
        (450.0, 150.1, 6001),
    ],
)
def test_req02_24h_cumulative_boundaries_and_multi_bottle_stacking(
    prior_mg: float, proposed_mg: float, expected_24h_x100: int
) -> None:
    now = 1_766_000_000
    prior = [
        {"timestampEpochSec": now - 20000, "ingredientsMg": {"paracetamol": 300.0}},
        {"timestampEpochSec": now - 15000, "ingredientsMg": {"paracetamol": prior_mg - 300.0}},
    ]
    result = compute_pk_and_context(
        child_age_months=36,
        child_weight_kg=10.0,
        proposed_ingredients_mg={"paracetamol": proposed_mg},
        prior_24h_doses=prior,
        now_epoch_sec=now,
        **_base_kwargs(),
    )
    ctx = result["cedarContext"]
    jsonschema.validate(instance=ctx, schema=PK_CONTEXT_SCHEMA)
    assert ctx["pcm_24h_projected_mg_per_kg_x100"] == expected_24h_x100


def test_req03_interval_floor_boundaries_3_9h_vs_4_0h() -> None:
    now = 1_766_000_000
    # 3.9 hours = 14040s -> 39; 3h 59m 59s = 14399s -> 39; 4.0h = 14400s -> 40
    assert floor_hours_x10(14040) == 39
    assert floor_hours_x10(14399) == 39
    assert floor_hours_x10(14400) == 40

    res_39 = compute_pk_and_context(
        child_age_months=28,
        child_weight_kg=13.0,
        proposed_ingredients_mg={"paracetamol": 120.0},
        prior_24h_doses=[{"timestampEpochSec": now - 14040, "ingredientsMg": {"paracetamol": 120.0}}],
        now_epoch_sec=now,
        **_base_kwargs(),
    )
    jsonschema.validate(instance=res_39["cedarContext"], schema=PK_CONTEXT_SCHEMA)
    assert res_39["cedarContext"]["has_prior_pcm_dose"] is True
    assert res_39["cedarContext"]["hours_since_last_pcm_x10"] == 39
    assert res_39["pkSummary"]["hoursSinceLastPcm"] == pytest.approx(3.9)

    res_40 = compute_pk_and_context(
        child_age_months=28,
        child_weight_kg=13.0,
        proposed_ingredients_mg={"paracetamol": 120.0},
        prior_24h_doses=[{"timestampEpochSec": now - 14400, "ingredientsMg": {"paracetamol": 120.0}}],
        now_epoch_sec=now,
        **_base_kwargs(),
    )
    jsonschema.validate(instance=res_40["cedarContext"], schema=PK_CONTEXT_SCHEMA)
    assert res_40["cedarContext"]["hours_since_last_pcm_x10"] == 40
    assert res_40["pkSummary"]["hoursSinceLastPcm"] == pytest.approx(4.0)


def test_req08_expired_and_future_doses_excluded_and_non_pcm_ignored_for_pcm_interval() -> None:
    now = 1_766_000_000
    doses = [
        # Strictly older than 24h (excluded!)
        {"timestampEpochSec": now - 86401, "ingredientsMg": {"paracetamol": 500.0}},
        # Future dose > now (excluded!)
        {"timestampEpochSec": now + 1, "ingredientsMg": {"paracetamol": 500.0}},
        # Exactly at 24h boundary (included!)
        {"timestampEpochSec": now - 86400, "ingredientsMg": {"paracetamol": 120.0}},
        # Recent ibuprofen-only dose should NOT trigger has_prior_pcm_dose if no PCM in 24h?
        # Here we also have the 24h boundary PCM dose, so test separate case below too.
        {"timestampEpochSec": now - 3600, "ingredientsMg": {"ibuprofen": 100.0}},
    ]
    res = compute_pk_and_context(
        child_age_months=28,
        child_weight_kg=10.0,
        proposed_ingredients_mg={"paracetamol": 120.0, "ibuprofen": 50.0},
        prior_24h_doses=doses,
        now_epoch_sec=now,
        **_base_kwargs(),
    )
    ctx = res["cedarContext"]
    jsonschema.validate(instance=ctx, schema=PK_CONTEXT_SCHEMA)
    assert ctx["pcm_24h_projected_mg_per_kg_x100"] == 2400  # (120 + 120) * 100 / 10
    assert ctx["ibu_single_mg_per_kg_x100"] == 500
    assert ctx["ibu_24h_projected_mg_per_kg_x100"] == 1500  # (100 + 50) * 100 / 10
    assert ctx["hours_since_last_pcm_x10"] == 240

    # Ibuprofen-only history must leave has_prior_pcm_dose == False
    res_ibu_only = compute_pk_and_context(
        child_age_months=28,
        child_weight_kg=10.0,
        proposed_ingredients_mg={"paracetamol": 120.0},
        prior_24h_doses=[{"timestampEpochSec": now - 1800, "ingredientsMg": {"ibuprofen": 100.0}}],
        now_epoch_sec=now,
        **_base_kwargs(),
    )
    jsonschema.validate(instance=res_ibu_only["cedarContext"], schema=PK_CONTEXT_SCHEMA)
    assert res_ibu_only["cedarContext"]["has_prior_pcm_dose"] is False
    assert res_ibu_only["cedarContext"]["hours_since_last_pcm_x10"] == 240
    assert res_ibu_only["pkSummary"]["hoursSinceLastPcm"] is None


def test_req02_req03_ibuprofen_boundaries_and_most_recent_pcm_interval() -> None:
    now = 1_766_000_000
    doses = [
        {"timestampEpochSec": now - 28800, "ingredientsMg": {"paracetamol": 120.0, "ibuprofen": 100.0}},
        {"timestampEpochSec": now - 7200, "ingredientsMg": {"paracetamol": 120.0, "ibuprofen": 100.0}},
    ]
    res = compute_pk_and_context(
        child_age_months=36,
        child_weight_kg=10.0,
        proposed_ingredients_mg={"paracetamol": 100.0, "ibuprofen": 100.1},
        prior_24h_doses=doses,
        now_epoch_sec=now,
        **_base_kwargs(),
    )
    ctx = res["cedarContext"]
    jsonschema.validate(instance=ctx, schema=PK_CONTEXT_SCHEMA)
    # Most recent PCM dose was 7200s (2.0h) ago -> 20
    assert ctx["has_prior_pcm_dose"] is True
    assert ctx["hours_since_last_pcm_x10"] == 20
    # Ibuprofen: proposed 100.1 mg / 10 kg = 1001; 24h projected = 300.1 mg / 10 kg = 3001
    assert ctx["ibu_single_mg_per_kg_x100"] == 1001
    assert ctx["ibu_24h_projected_mg_per_kg_x100"] == 3001



def test_req14_ingredient_without_dose_rule_is_flagged_unchecked() -> None:
    for proposed in (
        {"mefenamic_acid": 100.0},
        {"chlorpheniramine": 2.0},
        {"paracetamol": 125.0, "chlorpheniramine": 2.0, "phenylephrine": 5.0},
    ):
        result = compute_pk_and_context(
            child_age_months=60,
            child_weight_kg=18.0,
            proposed_ingredients_mg=proposed,
            prior_24h_doses=[],
            now_epoch_sec=1_766_000_000,
            **_base_kwargs(),
        )
        ctx = result["cedarContext"]
        jsonschema.validate(instance=ctx, schema=PK_CONTEXT_SCHEMA)
        assert ctx["has_unchecked_ingredient"] is True
        assert result["pkSummary"]["uncheckedIngredients"]


def test_req14_paracetamol_and_ibuprofen_only_are_fully_checked() -> None:
    result = compute_pk_and_context(
        child_age_months=60,
        child_weight_kg=18.0,
        proposed_ingredients_mg={"paracetamol": 162.5, "ibuprofen": 100.0},
        prior_24h_doses=[],
        now_epoch_sec=1_766_000_000,
        **_base_kwargs(),
    )
    assert result["cedarContext"]["has_unchecked_ingredient"] is False
    assert result["pkSummary"]["uncheckedIngredients"] == []


def test_req03_ibuprofen_interval_is_tracked_separately_from_paracetamol() -> None:
    now = 1_766_000_000
    result = compute_pk_and_context(
        child_age_months=60,
        child_weight_kg=18.0,
        proposed_ingredients_mg={"ibuprofen": 100.0},
        prior_24h_doses=[
            {"timestampEpochSec": now - 5 * 3600 - 59 * 60, "ingredientsMg": {"ibuprofen": 100.0}},
            {"timestampEpochSec": now - 1 * 3600, "ingredientsMg": {"paracetamol": 240.0}},
        ],
        now_epoch_sec=now,
        **_base_kwargs(),
    )
    ctx = result["cedarContext"]
    assert ctx["has_prior_ibu_dose"] is True
    assert ctx["hours_since_last_ibu_x10"] == 59  # 5.98h floors to 5.9h, below the 6.0h minimum
    assert ctx["hours_since_last_pcm_x10"] == 10
    assert result["pkSummary"]["hoursSinceLastIbu"] == pytest.approx(5.9)


def test_req01_heavy_child_never_exceeds_adult_maximum() -> None:
    # 80 kg teenager: 1200 mg paracetamol is only 15.0 mg/kg by weight but exceeds the
    # 1000 mg adult single-dose maximum, so it must read above the 15 mg/kg cap.
    result = compute_pk_and_context(
        child_age_months=200,
        child_weight_kg=80.0,
        proposed_ingredients_mg={"paracetamol": 1200.0, "ibuprofen": 600.0},
        prior_24h_doses=[],
        now_epoch_sec=1_766_000_000,
        **_base_kwargs(),
    )
    ctx = result["cedarContext"]
    assert ctx["pcm_single_mg_per_kg_x100"] == 1800  # 1200 mg x 15 / 1000 mg
    assert ctx["ibu_single_mg_per_kg_x100"] == 1500  # 600 mg x 10 / 400 mg

    # Exactly the adult maximum sits exactly on the cap, not above it.
    at_max = compute_pk_and_context(
        child_age_months=200,
        child_weight_kg=80.0,
        proposed_ingredients_mg={"paracetamol": 1000.0},
        prior_24h_doses=[],
        now_epoch_sec=1_766_000_000,
        **_base_kwargs(),
    )
    assert at_max["cedarContext"]["pcm_single_mg_per_kg_x100"] == 1500

    # A light child is unaffected by the adult cap.
    light = compute_pk_and_context(
        child_age_months=28,
        child_weight_kg=13.0,
        proposed_ingredients_mg={"paracetamol": 120.0},
        prior_24h_doses=[],
        now_epoch_sec=1_766_000_000,
        **_base_kwargs(),
    )
    assert light["cedarContext"]["pcm_single_mg_per_kg_x100"] == 924
