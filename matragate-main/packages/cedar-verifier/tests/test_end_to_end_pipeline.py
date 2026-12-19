"""End-to-end integration tests across fdc-graph -> pk-engine -> cedar-verifier."""

from __future__ import annotations

import pytest

fdc_graph = pytest.importorskip("fdc_graph")
pk_engine = pytest.importorskip("pk_engine")

from cedar_verifier import evaluate_dose  # noqa: E402


def test_demo1_drops_mixup_5ml_denied() -> None:
    product = fdc_graph.match_product("Calpol Paediatric Drops")
    assert product is not None
    resolved = fdc_graph.resolve_ingredients(
        extracted_ingredients=[{"name": "Paracetamol IP", "mgPerMl": 100}],
        catalog_product=product,
        formulation="drops",
    )
    proposed_mg = {k: v * 5.0 for k, v in resolved["ingredients_by_name"].items()}
    pk = pk_engine.compute_pk_and_context(
        child_age_months=28,
        child_weight_kg=13.0,
        proposed_ingredients_mg=proposed_mg,
        prior_24h_doses=[],
        now_epoch_sec=1_766_000_000,
        label_verified=True,
        ocr_confidence_pct=96,
        kill_switch_active=False,
        contains_cpm_pe_fdc=resolved["contains_cpm_pe_fdc"],
        is_split_tablet=False,
        is_non_splittable=resolved["is_non_splittable"],
        duplicate_window_active=False,
    )
    assert pk["cedarContext"]["pcm_single_mg_per_kg_x100"] == 3847
    verdict = evaluate_dose(
        caregiver_id="parent-1",
        family_id="fam-1",
        child_id="child-1",
        child_age_months=28,
        child_weight_kg=13.0,
        cedar_context=pk["cedarContext"],
    )
    assert verdict["verdict"] == "DENY"
    assert "SINGLE_DOSE_EXCEEDED" in verdict["reasonCodes"]
    assert "forbid_single_dose_exceeded" in verdict["cedarPoliciesTriggered"]


def test_demo2_cpm_pe_cold_syrup_stacking_under4_denied() -> None:
    now = 1_766_000_000
    product = fdc_graph.match_product("Sinarest New Syrup")
    assert product is not None
    resolved = fdc_graph.resolve_ingredients(
        extracted_ingredients=[
            {"name": "Paracetamol IP", "mgPerMl": 25.0},
            {"name": "Phenylephrine Hydrochloride IP", "mgPerMl": 1.0},
            {"name": "Chlorpheniramine Maleate IP", "mgPerMl": 0.4},
        ],
        catalog_product=product,
        formulation="syrup",
    )
    assert resolved["contains_cpm_pe_fdc"] is True
    proposed_mg = {k: v * 5.0 for k, v in resolved["ingredients_by_name"].items()}
    prior = [
        {"timestampEpochSec": now - 64800, "ingredientsMg": {"paracetamol": 190.0}},
        {"timestampEpochSec": now - 46800, "ingredientsMg": {"paracetamol": 190.0}},
        {"timestampEpochSec": now - 30000, "ingredientsMg": {"paracetamol": 190.0}},
        {"timestampEpochSec": now - 18000, "ingredientsMg": {"paracetamol": 190.0}},
    ]
    pk = pk_engine.compute_pk_and_context(
        child_age_months=28,
        child_weight_kg=13.0,
        proposed_ingredients_mg=proposed_mg,
        prior_24h_doses=prior,
        now_epoch_sec=now,
        label_verified=True,
        ocr_confidence_pct=94,
        kill_switch_active=False,
        contains_cpm_pe_fdc=resolved["contains_cpm_pe_fdc"],
        is_split_tablet=False,
        is_non_splittable=resolved["is_non_splittable"],
        duplicate_window_active=False,
    )
    verdict = evaluate_dose(
        caregiver_id="parent-1",
        family_id="fam-1",
        child_id="child-1",
        child_age_months=28,
        child_weight_kg=13.0,
        cedar_context=pk["cedarContext"],
    )
    assert verdict["verdict"] == "DENY"
    # CPM and phenylephrine have no dose rules, so the combo is also "not checked" (REQ-14).
    assert set(verdict["reasonCodes"]) == {
        "CUMULATIVE_24H_LIMIT",
        "UNDER_4_RESTRICTED_FDC",
        "NO_DOSE_RULE",
    }


def test_demo3_cut_blister_fail_closed_denied() -> None:
    pk = pk_engine.compute_pk_and_context(
        child_age_months=28,
        child_weight_kg=13.0,
        proposed_ingredients_mg={},
        prior_24h_doses=[],
        now_epoch_sec=1_766_000_000,
        label_verified=False,
        ocr_confidence_pct=42,
        kill_switch_active=False,
        contains_cpm_pe_fdc=False,
        is_split_tablet=False,
        is_non_splittable=False,
        duplicate_window_active=False,
    )
    verdict = evaluate_dose(
        caregiver_id="parent-1",
        family_id="fam-1",
        child_id="child-1",
        child_age_months=28,
        child_weight_kg=13.0,
        cedar_context=pk["cedarContext"],
    )
    assert verdict["verdict"] == "DENY"
    assert verdict["reasonCodes"] == ["UNVERIFIABLE_LABEL"]


def test_demo4_safe_syrup_5ml_allowed_and_unknown_generic_allowed() -> None:
    # Curated Calpol 120 syrup
    product = fdc_graph.match_product("Calpol 120")
    assert product is not None
    resolved = fdc_graph.resolve_ingredients(
        extracted_ingredients=[{"name": "Paracetamol IP", "mgPerMl": 24}],
        catalog_product=product,
        formulation="syrup",
    )
    proposed_mg = {k: v * 5.0 for k, v in resolved["ingredients_by_name"].items()}
    pk = pk_engine.compute_pk_and_context(
        child_age_months=28,
        child_weight_kg=13.0,
        proposed_ingredients_mg=proposed_mg,
        prior_24h_doses=[],
        now_epoch_sec=1_766_000_000,
        label_verified=True,
        ocr_confidence_pct=97,
        kill_switch_active=False,
        contains_cpm_pe_fdc=resolved["contains_cpm_pe_fdc"],
        is_split_tablet=False,
        is_non_splittable=resolved["is_non_splittable"],
        duplicate_window_active=False,
    )
    verdict = evaluate_dose(
        caregiver_id="parent-1",
        family_id="fam-1",
        child_id="child-1",
        child_age_months=28,
        child_weight_kg=13.0,
        cedar_context=pk["cedarContext"],
    )
    assert verdict["verdict"] == "ALLOW"
    assert verdict["reasonCodes"] == ["SAFE_WITHIN_LIMITS"]

    # Unknown generic local brand with identical Acetaminophen 120 mg/5 mL label
    assert fdc_graph.match_product("BharatMed FeverCare Syrup") is None
    unknown_resolved = fdc_graph.resolve_ingredients(
        extracted_ingredients=[{"name": "Acetaminophen USP", "mgPer5Ml": 120}],
        catalog_product=None,
        formulation="syrup",
    )
    unknown_mg = {k: v * 5.0 for k, v in unknown_resolved["ingredients_by_name"].items()}
    unknown_pk = pk_engine.compute_pk_and_context(
        child_age_months=28,
        child_weight_kg=13.0,
        proposed_ingredients_mg=unknown_mg,
        prior_24h_doses=[],
        now_epoch_sec=1_766_000_000,
        label_verified=True,
        ocr_confidence_pct=92,
        kill_switch_active=False,
        contains_cpm_pe_fdc=unknown_resolved["contains_cpm_pe_fdc"],
        is_split_tablet=False,
        is_non_splittable=unknown_resolved["is_non_splittable"],
        duplicate_window_active=False,
    )
    unknown_verdict = evaluate_dose(
        caregiver_id="parent-1",
        family_id="fam-1",
        child_id="child-1",
        child_age_months=28,
        child_weight_kg=13.0,
        cedar_context=unknown_pk["cedarContext"],
    )
    assert unknown_verdict["verdict"] == "ALLOW"
