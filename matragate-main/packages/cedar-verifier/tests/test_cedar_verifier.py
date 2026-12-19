"""Unit tests for packages/cedar-verifier (T1.3, REQ-01..REQ-06, REQ-09, REQ-10)."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from cedar_verifier import evaluate_dose, get_policy_metadata


def _safe_context(**overrides) -> dict:
    ctx = {
        "label_verified": True,
        "ocr_confidence_pct": 95,
        "kill_switch_active": False,
        "child_age_months": 28,
        "pcm_single_mg_per_kg_x100": 924,
        "pcm_24h_projected_mg_per_kg_x100": 924,
        "ibu_single_mg_per_kg_x100": 0,
        "ibu_24h_projected_mg_per_kg_x100": 0,
        "has_prior_pcm_dose": False,
        "hours_since_last_pcm_x10": 240,
        "has_prior_ibu_dose": False,
        "hours_since_last_ibu_x10": 240,
        "has_unchecked_ingredient": False,
        "contains_cpm_pe_fdc": False,
        "is_split_tablet": False,
        "is_non_splittable": False,
        "duplicate_window_active": False,
        "cet_single_mg_x100": 0,
        "cet_24h_projected_mg_x100": 0,
        "has_prior_cet_dose": False,
        "hours_since_last_cet_x10": 240,
        "lcet_single_mg_x100": 0,
        "lcet_24h_projected_mg_x100": 0,
        "has_prior_lcet_dose": False,
        "hours_since_last_lcet_x10": 240,
    }
    ctx.update(overrides)
    return ctx


def _eval(ctx: dict, *, action: str = "ApproveDose", age_months: int | None = None) -> dict:
    return evaluate_dose(
        caregiver_id="parent-mom",
        family_id="fam-sharma",
        child_id="child-aarav",
        child_age_months=ctx["child_age_months"] if age_months is None else age_months,
        child_weight_kg=13.0,
        cedar_context=ctx,
        action=action,
    )


@pytest.mark.parametrize("action", ["ApproveDose", "CommitDose"])
def test_allow_verified_safe_dose_and_boundary_values(action: str) -> None:
    # Exact safe boundary: 15.00 mg/kg PCM, 60.00 mg/kg/24h PCM, 4.0h interval, 70% OCR
    ctx = _safe_context(
        ocr_confidence_pct=70,
        pcm_single_mg_per_kg_x100=1500,
        pcm_24h_projected_mg_per_kg_x100=6000,
        has_prior_pcm_dose=True,
        hours_since_last_pcm_x10=40,
    )
    res = _eval(ctx, action=action)
    assert res["verdict"] == "ALLOW"
    assert res["allowed"] is True
    assert res["reasonCodes"] == ["SAFE_WITHIN_LIMITS"]
    assert res["cedarPoliciesTriggered"] == ["permit_verified_safe_dose"]
    assert res["errors"] == []
    assert res["cedarLatencyMs"] >= 0
    assert len(res["policySha256"]) == 64


@pytest.mark.parametrize(
    ("overrides", "expected_policy", "expected_reason"),
    [
        ({"kill_switch_active": True}, "forbid_kill_switch_active", "KILL_SWITCH_ACTIVE"),
        ({"label_verified": False}, "forbid_unverified_or_clipped_label", "UNVERIFIABLE_LABEL"),
        ({"ocr_confidence_pct": 69}, "forbid_unverified_or_clipped_label", "UNVERIFIABLE_LABEL"),
        ({"pcm_single_mg_per_kg_x100": 1501}, "forbid_single_dose_exceeded", "SINGLE_DOSE_EXCEEDED"),
        ({"ibu_single_mg_per_kg_x100": 1001}, "forbid_single_dose_exceeded", "SINGLE_DOSE_EXCEEDED"),
        ({"pcm_24h_projected_mg_per_kg_x100": 6001}, "forbid_cumulative_24h_exceeded", "CUMULATIVE_24H_LIMIT"),
        ({"ibu_24h_projected_mg_per_kg_x100": 3001}, "forbid_cumulative_24h_exceeded", "CUMULATIVE_24H_LIMIT"),
        (
            {"has_prior_pcm_dose": True, "hours_since_last_pcm_x10": 39},
            "forbid_min_interval_violated",
            "MIN_INTERVAL_VIOLATED",
        ),
        (
            {"contains_cpm_pe_fdc": True, "child_age_months": 47},
            "forbid_under_4_cpm_pe_fdc",
            "UNDER_4_RESTRICTED_FDC",
        ),
        (
            {"ibu_single_mg_per_kg_x100": 500, "child_age_months": 5},
            "forbid_under_6m_ibuprofen",
            "UNDER_6M_IBUPROFEN",
        ),
        (
            {"is_split_tablet": True, "is_non_splittable": True, "child_age_months": 160},
            "forbid_unsafe_tablet_split",
            "UNSAFE_TABLET_SPLIT",
        ),
        (
            {"duplicate_window_active": True},
            "forbid_duplicate_caregiver_window",
            "DUPLICATE_CAREGIVER_WINDOW",
        ),
    ],
)
@pytest.mark.parametrize("action", ["ApproveDose", "CommitDose"])
def test_every_forbid_rule_and_commit_parity(
    overrides: dict,
    expected_policy: str,
    expected_reason: str,
    action: str,
) -> None:
    res = _eval(_safe_context(**overrides), action=action)
    assert res["verdict"] == "DENY"
    assert res["allowed"] is False
    assert expected_policy in res["cedarPoliciesTriggered"]
    assert expected_reason in res["reasonCodes"]
    assert res["errors"] == []


def test_age_boundary_allow_cases_for_cpm_pe_ibuprofen_and_split_tablet() -> None:
    # >= 48 months allowed for CPM+PE FDC
    res_cpm = _eval(_safe_context(contains_cpm_pe_fdc=True, child_age_months=48))
    assert res_cpm["verdict"] == "ALLOW"

    # >= 6 months allowed for safe ibuprofen dose
    res_ibu = _eval(
        _safe_context(
            child_age_months=6,
            ibu_single_mg_per_kg_x100=1000,
            ibu_24h_projected_mg_per_kg_x100=3000,
        )
    )
    assert res_ibu["verdict"] == "ALLOW"

    # An ordinary tablet may be halved at any age; the dose limits still apply to the half.
    for age in (24, 143, 144):
        res_split = _eval(
            _safe_context(child_age_months=age, is_split_tablet=True, is_non_splittable=False)
        )
        assert res_split["verdict"] == "ALLOW"

    # 70% photo-reader confidence is enough when both readers agree; 69% is not.
    assert _eval(_safe_context(ocr_confidence_pct=70))["verdict"] == "ALLOW"
    assert _eval(_safe_context(ocr_confidence_pct=69))["verdict"] == "DENY"


def test_multi_rule_violations_surface_all_matched_reasons() -> None:
    # Demo scenario 2: CPM+PE syrup in 28m child + 24h PCM exceeded + interval < 4h
    ctx = _safe_context(
        child_age_months=28,
        contains_cpm_pe_fdc=True,
        pcm_24h_projected_mg_per_kg_x100=6500,
        has_prior_pcm_dose=True,
        hours_since_last_pcm_x10=20,
    )
    res = _eval(ctx)
    assert res["verdict"] == "DENY"
    assert set(res["cedarPoliciesTriggered"]) == {
        "forbid_cumulative_24h_exceeded",
        "forbid_min_interval_violated",
        "forbid_under_4_cpm_pe_fdc",
    }
    assert set(res["reasonCodes"]) == {
        "CUMULATIVE_24H_LIMIT",
        "MIN_INTERVAL_VIOLATED",
        "UNDER_4_RESTRICTED_FDC",
    }


def test_proof_report_verification_detects_tampering(tmp_path: Path) -> None:
    meta = get_policy_metadata()
    assert meta["symccVerified"] is True
    assert meta["theoremsProved"] >= 11

    tampered = tmp_path / "proof-report.json"
    tampered.write_text(
        json.dumps(
            {
                "verified": True,
                "policySha256": "0" * 64,
                "schemaSha256": meta["schemaSha256"],
                "theorems": [],
            }
        ),
        encoding="utf-8",
    )
    assert get_policy_metadata(proof_report_path=tampered)["symccVerified"] is False


def test_req14_unchecked_ingredient_is_never_allowed() -> None:
    res = _eval(_safe_context(child_age_months=60, has_unchecked_ingredient=True))
    assert res["verdict"] == "DENY"
    assert "NO_DOSE_RULE" in res["reasonCodes"]
    assert "forbid_unchecked_ingredient" in res["cedarPoliciesTriggered"]


def test_req03_ibuprofen_min_interval_six_hours() -> None:
    blocked = _eval(
        _safe_context(
            child_age_months=60,
            pcm_single_mg_per_kg_x100=0,
            pcm_24h_projected_mg_per_kg_x100=0,
            ibu_single_mg_per_kg_x100=556,
            ibu_24h_projected_mg_per_kg_x100=1112,
            has_prior_ibu_dose=True,
            hours_since_last_ibu_x10=59,
        )
    )
    assert blocked["verdict"] == "DENY"
    assert "MIN_INTERVAL_VIOLATED" in blocked["reasonCodes"]

    allowed = _eval(
        _safe_context(
            child_age_months=60,
            pcm_single_mg_per_kg_x100=0,
            pcm_24h_projected_mg_per_kg_x100=0,
            ibu_single_mg_per_kg_x100=556,
            ibu_24h_projected_mg_per_kg_x100=1112,
            has_prior_ibu_dose=True,
            hours_since_last_ibu_x10=60,
        )
    )
    assert allowed["verdict"] == "ALLOW"

    # The ibuprofen gap is not the paracetamol gap: a recent ibuprofen dose
    # blocks paracetamol only through the switch rule (REQ-03.4).
    pcm_only = _eval(
        _safe_context(child_age_months=60, has_prior_ibu_dose=True, hours_since_last_ibu_x10=10)
    )
    assert pcm_only["verdict"] == "DENY"
    assert pcm_only["reasonCodes"] == ["PCM_IBU_SWITCH_NEEDS_ADVICE"]


def test_req04_under_3_months_needs_a_doctor() -> None:
    for age in (0, 1, 2):
        res = _eval(_safe_context(child_age_months=age))
        assert res["verdict"] == "DENY"
        assert "UNDER_3M_DOCTOR_REQUIRED" in res["reasonCodes"]
        assert "forbid_under_3m_doctor_required" in res["cedarPoliciesTriggered"]
    assert _eval(_safe_context(child_age_months=3))["verdict"] == "ALLOW"


def test_req03_paracetamol_gap_only_blocks_paracetamol() -> None:
    # A cetirizine-only dose 2 h after paracetamol is not a paracetamol dose.
    res = _eval(
        _safe_context(
            child_age_months=60,
            pcm_single_mg_per_kg_x100=0,
            pcm_24h_projected_mg_per_kg_x100=0,
            has_prior_pcm_dose=True,
            hours_since_last_pcm_x10=20,
            cet_single_mg_x100=250,
            cet_24h_projected_mg_x100=250,
        )
    )
    assert res["verdict"] == "ALLOW", res
    blocked = _eval(_safe_context(child_age_months=60, has_prior_pcm_dose=True, hours_since_last_pcm_x10=20))
    assert "MIN_INTERVAL_VIOLATED" in blocked["reasonCodes"]


def _ibu_only(**kw) -> dict:
    return _safe_context(
        child_age_months=60,
        pcm_single_mg_per_kg_x100=0,
        pcm_24h_projected_mg_per_kg_x100=0,
        ibu_single_mg_per_kg_x100=556,
        ibu_24h_projected_mg_per_kg_x100=556,
        **kw,
    )


def test_req03_4_ibuprofen_soon_after_paracetamol_is_denied() -> None:
    res = _eval(_ibu_only(has_prior_pcm_dose=True, hours_since_last_pcm_x10=20))
    assert res["verdict"] == "DENY"
    assert "PCM_IBU_SWITCH_NEEDS_ADVICE" in res["reasonCodes"]
    assert "forbid_pcm_ibu_switch_without_advice" in res["cedarPoliciesTriggered"]
    later = _eval(_ibu_only(has_prior_pcm_dose=True, hours_since_last_pcm_x10=40))
    assert "PCM_IBU_SWITCH_NEEDS_ADVICE" not in later["reasonCodes"]


def test_req03_4_paracetamol_soon_after_ibuprofen_is_denied() -> None:
    res = _eval(_safe_context(child_age_months=60, has_prior_ibu_dose=True, hours_since_last_ibu_x10=30))
    assert res["verdict"] == "DENY"
    assert "PCM_IBU_SWITCH_NEEDS_ADVICE" in res["reasonCodes"]
    later = _eval(_safe_context(child_age_months=60, has_prior_ibu_dose=True, hours_since_last_ibu_x10=60))
    assert "PCM_IBU_SWITCH_NEEDS_ADVICE" not in later["reasonCodes"]
