"""Unit tests for composition-first dual-OCR corroboration gate (REQ-07, ADR-0002)."""

from __future__ import annotations

from agent.corroboration import corroborate_extraction
from agent.deps import get_product_by_id, get_salt_aliases


def test_req07_complete_bottle_corroboration_pass() -> None:
    aliases = get_salt_aliases()
    catalog_prod = get_product_by_id("calpol_paediatric_drops_100")
    nova = {
        "brandName": "Calpol Paediatric Drops",
        "formulation": "drops",
        "labelCompleteness": "complete",
        "confidencePct": 96,
        "ingredients": [{"name": "Paracetamol IP", "mgPerUnit": 100.0}],
    }
    textract_lines = [
        "CALPOL PAEDIATRIC DROPS",
        "Each ml contains:",
        "Paracetamol IP 100 mg",
    ]
    result = corroborate_extraction(nova, textract_lines, aliases, catalog_product=catalog_prod)
    assert result["labelVerified"] is True
    assert result["productId"] == "calpol_paediatric_drops_100"
    assert result["ingredients"][0]["name"] == "paracetamol"
    assert result["ingredients"][0]["mgPerUnit"] == 100.0
    assert "100" in result["textractTokensMatched"]


def test_req07_unknown_local_generic_brand_passes_via_printed_salt_and_strength() -> None:
    aliases = get_salt_aliases()
    nova = {
        "brandName": "Janseva Paracetamol IP 120mg/5ml",
        "formulation": "syrup",
        "labelCompleteness": "complete",
        "confidencePct": 93,
        "ingredients": [{"name": "Paracetamol IP", "mgPerUnit": 24.0}],
    }
    textract_lines = [
        "Janseva Generic Pharmacy",
        "Paracetamol IP 120mg/5ml Oral Suspension",
        "Each 5 ml contains Paracetamol IP 120 mg",
    ]
    # Brand is NOT in curated catalog (catalog_product=None)
    result = corroborate_extraction(nova, textract_lines, aliases, catalog_product=None)
    assert result["labelVerified"] is True
    assert result["productId"] is None
    assert result["ingredients"] == [{"name": "paracetamol", "mgPerUnit": 24.0}]
    assert any("120" in tok for tok in result["textractTokensMatched"])


def test_req07_unknown_generic_cpm_pe_syrup_flags_fdc_via_composition() -> None:
    aliases = get_salt_aliases()
    nova = {
        "brandName": "Bharat Cold Relief Generic",
        "formulation": "syrup",
        "labelCompleteness": "complete",
        "confidencePct": 92,
        "ingredients": [
            {"name": "Paracetamol IP", "mgPerUnit": 25.0},
            {"name": "Phenylephrine HCl", "mgPerUnit": 1.0},
            {"name": "Chlorpheniramine Maleate", "mgPerUnit": 0.4},
        ],
    }
    textract_lines = [
        "BHARAT COLD RELIEF",
        "Each 5 ml contains:",
        "Paracetamol IP 125 mg",
        "Phenylephrine HCl 5 mg",
        "Chlorpheniramine Maleate 2 mg",
    ]
    result = corroborate_extraction(nova, textract_lines, aliases, catalog_product=None)
    assert result["labelVerified"] is True
    assert result["containsCpmPeFdc"] is True


def test_req07_glare_or_strength_mismatch_fails_closed() -> None:
    aliases = get_salt_aliases()
    catalog_prod = get_product_by_id("calpol_paediatric_syrup_120")
    # Nova proposes 24 mg/mL (120 mg/5mL), but Textract read 250 mg (different strength / glare mismatch)
    nova = {
        "brandName": "Calpol 120",
        "formulation": "syrup",
        "labelCompleteness": "complete",
        "confidencePct": 91,
        "ingredients": [{"name": "Paracetamol IP", "mgPerUnit": 24.0}],
    }
    textract_lines = [
        "CALPOL",
        "Each 5 ml contains:",
        "Paracetamol IP 250 mg",
    ]
    result = corroborate_extraction(nova, textract_lines, aliases, catalog_product=catalog_prod)
    assert result["labelVerified"] is False


def test_req07_low_confidence_or_glare_fails_closed() -> None:
    aliases = get_salt_aliases()
    nova = {
        "brandName": "Calpol Drops",
        "formulation": "drops",
        "labelCompleteness": "complete",
        "confidencePct": 65,
        "ingredients": [{"name": "Paracetamol IP", "mgPerUnit": 100.0}],
    }
    textract_lines = ["Paracetamol IP 100 mg/ml"]
    result = corroborate_extraction(nova, textract_lines, aliases)
    assert result["labelVerified"] is False


def test_partly_cut_photo_counts_when_salt_and_strength_are_both_read() -> None:
    nova = {
        "brandName": "Calpol 650",
        "formulation": "tablet",
        "labelCompleteness": "clipped",
        "confidencePct": 72,
        "ingredients": [{"name": "Paracetamol IP", "mgPerUnit": 650.0}],
    }
    assert corroborate_extraction(nova, ["Paracetamol IP 650 mg"], get_salt_aliases())["labelVerified"] is True
    # ...but not when the strength itself is cut off.
    assert corroborate_extraction(nova, ["Paracetamol IP"], get_salt_aliases())["labelVerified"] is False


def test_req07_scissor_cut_dolo_strip_always_fails_closed() -> None:
    aliases = get_salt_aliases()
    catalog_prod = get_product_by_id("dolo_650_tablet")
    nova = {
        "brandName": "Dolo-650",
        "formulation": "cut_blister",
        "labelCompleteness": "clipped",
        "confidencePct": 62,
        "ingredients": [{"name": "Paracetamol IP", "mgPerUnit": 650.0}],
    }
    # Even if brand text "Dolo" is visible, strength 650 is clipped off & label is clipped
    textract_lines = ["Dolo", "MICRO LABS", "Paracetamol IP"]
    result = corroborate_extraction(nova, textract_lines, aliases, catalog_product=catalog_prod)
    assert result["labelVerified"] is False
    assert result["productId"] is None


def test_req07_5_conservative_max_concentration_selection() -> None:
    aliases = get_salt_aliases()
    # Catalog default for calpol_paediatric_syrup_120 is 24 mg/mL (120mg/5ml).
    # Suppose verified printed label has a reformulated stronger 50 mg/mL (250mg/5ml):
    catalog_prod = get_product_by_id("calpol_paediatric_syrup_120")
    nova = {
        "brandName": "Calpol Paediatric Suspension",
        "formulation": "syrup",
        "labelCompleteness": "complete",
        "confidencePct": 95,
        "ingredients": [{"name": "Paracetamol IP", "mgPerUnit": 50.0}],
    }
    textract_lines = [
        "CALPOL",
        "Each 5 ml contains:",
        "Paracetamol IP 250 mg",
    ]
    result = corroborate_extraction(nova, textract_lines, aliases, catalog_product=catalog_prod)
    assert result["labelVerified"] is True
    assert result["ingredients"][0]["mgPerUnit"] == 50.0

    # Conversely, if printed verified concentration (e.g. 20 mg/mL) is lower than catalog (24 mg/mL),
    # REQ-07.5 picks the higher (more conservative) concentration (24.0 mg/mL).
    nova_lower = {
        "brandName": "Calpol 120",
        "formulation": "syrup",
        "labelCompleteness": "complete",
        "confidencePct": 95,
        "ingredients": [{"name": "Paracetamol IP", "mgPerUnit": 20.0}],
    }
    textract_lower = [
        "CALPOL",
        "Each 5 ml contains:",
        "Paracetamol IP 100 mg",
    ]
    result_lower = corroborate_extraction(
        nova_lower, textract_lower, aliases, catalog_product=catalog_prod
    )
    assert result_lower["labelVerified"] is True
    assert result_lower["ingredients"][0]["mgPerUnit"] == 24.0


def test_req07_price_on_label_cannot_corroborate_misread_strength() -> None:
    """Calpol 250 (250 mg/5 mL) misread as 120 mg/5 mL must not pass via "M.R.P. Rs. 120"."""
    aliases = get_salt_aliases()
    nova = {
        "brandName": "Calpol",
        "formulation": "syrup",
        "labelCompleteness": "complete",
        "confidencePct": 95,
        "ingredients": [{"name": "Paracetamol IP", "mgPerUnit": 24.0}],
    }
    textract_lines = [
        "CALPOL 250",
        "Paracetamol Paediatric Oral Suspension IP",
        "Each 5 ml contains:",
        "Paracetamol IP 250 mg",
        "60 ml",
        "M.R.P. Rs. 120 (Incl. of all taxes)",
        "Dose: 5 ml as directed by physician",
    ]
    result = corroborate_extraction(nova, textract_lines, aliases, catalog_product=None)
    assert result["labelVerified"] is False


def test_req07_bottle_volume_cannot_corroborate_misread_strength() -> None:
    """Drops misread as 15 mg/mL must not pass because the bottle says "15 ml"."""
    aliases = get_salt_aliases()
    nova = {
        "brandName": "Paediatric Drops",
        "formulation": "drops",
        "labelCompleteness": "complete",
        "confidencePct": 94,
        "ingredients": [{"name": "Paracetamol IP", "mgPerUnit": 15.0}],
    }
    textract_lines = [
        "PARACETAMOL PAEDIATRIC ORAL DROPS IP",
        "Each ml contains:",
        "Paracetamol IP 100 mg",
        "15 ml",
    ]
    result = corroborate_extraction(nova, textract_lines, aliases, catalog_product=None)
    assert result["labelVerified"] is False


def test_req07_numbers_after_batch_mfg_exp_are_ignored() -> None:
    aliases = get_salt_aliases()
    nova = {
        "brandName": "Generic Drops",
        "formulation": "drops",
        "labelCompleteness": "complete",
        "confidencePct": 94,
        "ingredients": [{"name": "Paracetamol IP", "mgPerUnit": 26.0}],
    }
    textract_lines = [
        "Each ml contains:",
        "Paracetamol IP 100 mg  Batch 26 mg",
        "Mfg 26 mg Exp 26 mg",
    ]
    result = corroborate_extraction(nova, textract_lines, aliases, catalog_product=None)
    assert result["labelVerified"] is False


def test_req07_strength_on_another_salts_line_does_not_count() -> None:
    """A CPM strength line must not corroborate a paracetamol strength."""
    aliases = get_salt_aliases()
    nova = {
        "brandName": "Cold Syrup",
        "formulation": "syrup",
        "labelCompleteness": "complete",
        "confidencePct": 94,
        "ingredients": [
            {"name": "Paracetamol IP", "mgPerUnit": 0.4},
            {"name": "Chlorpheniramine Maleate IP", "mgPerUnit": 0.4},
        ],
    }
    textract_lines = [
        "Each 5 ml contains:",
        "Paracetamol IP 125 mg",
        "Chlorpheniramine Maleate IP 2 mg",
    ]
    result = corroborate_extraction(nova, textract_lines, aliases, catalog_product=None)
    assert result["labelVerified"] is False


def test_req07_salt_and_strength_split_across_lines_inside_composition_block() -> None:
    aliases = get_salt_aliases()
    nova = {
        "brandName": "Generic Suspension",
        "formulation": "suspension",
        "labelCompleteness": "complete",
        "confidencePct": 93,
        "ingredients": [{"name": "Paracetamol IP", "mgPerUnit": 24.0}],
    }
    textract_lines = ["Each 5 ml contains:", "Paracetamol IP", "120 mg"]
    result = corroborate_extraction(nova, textract_lines, aliases, catalog_product=None)
    assert result["labelVerified"] is True
    assert "120mg/5ml" in result["textractTokensMatched"]


def test_label_with_ingredient_without_dose_rule_is_verified_and_named() -> None:
    """A well-read label is verified even if one salt has no dose rule; the dose engine refuses it."""
    nova = {
        "brandName": "Saridon",
        "formulation": "tablet",
        "labelCompleteness": "complete",
        "confidencePct": 95,
        "ingredients": [
            {"name": "Paracetamol IP", "mgPerUnit": 250.0},
            {"name": "Caffeine (Anhydrous) IP", "mgPerUnit": 50.0},
        ],
    }
    lines = ["Each uncoated tablet contains:", "Paracetamol IP 250 mg", "Caffeine (Anhydrous) IP 50 mg"]
    result = corroborate_extraction(nova, lines, get_salt_aliases())
    assert result["labelVerified"] is True
    assert [i["name"] for i in result["ingredients"]] == ["paracetamol", "caffeine"]
    assert result["ingredients"][1]["mgPerUnit"] == 50.0


def test_unknown_ingredient_with_unprinted_strength_still_fails_closed() -> None:
    nova = {
        "brandName": "Saridon",
        "formulation": "tablet",
        "labelCompleteness": "complete",
        "confidencePct": 95,
        "ingredients": [
            {"name": "Paracetamol IP", "mgPerUnit": 250.0},
            {"name": "Caffeine IP", "mgPerUnit": 50.0},
        ],
    }
    lines = ["Each uncoated tablet contains:", "Paracetamol IP 250 mg", "Caffeine IP"]
    assert corroborate_extraction(nova, lines, get_salt_aliases())["labelVerified"] is False


def test_tablet_strength_on_the_line_below_inside_tablet_composition_block() -> None:
    nova = {
        "brandName": "Calpol 650",
        "formulation": "tablet",
        "labelCompleteness": "complete",
        "confidencePct": 92,
        "ingredients": [{"name": "Paracetamol IP", "mgPerUnit": 650.0}],
    }
    lines = ["CALPOL 650", "Each film coated tablet contains:", "Paracetamol IP", "650 mg"]
    result = corroborate_extraction(nova, lines, get_salt_aliases())
    assert result["labelVerified"] is True
    assert "650" in result["textractTokensMatched"]


def test_tablet_strength_on_next_line_outside_a_composition_block_does_not_count() -> None:
    nova = {
        "brandName": "Calpol 650",
        "formulation": "tablet",
        "labelCompleteness": "complete",
        "confidencePct": 92,
        "ingredients": [{"name": "Paracetamol IP", "mgPerUnit": 650.0}],
    }
    lines = ["CALPOL 650", "Paracetamol IP", "650 mg"]
    assert corroborate_extraction(nova, lines, get_salt_aliases())["labelVerified"] is False
