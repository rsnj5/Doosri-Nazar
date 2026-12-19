"""Tests for packages/fdc-graph (T1.1, REQ-04, REQ-07, REQ-08)."""

from __future__ import annotations

import json
from pathlib import Path

import jsonschema
import pytest

from fdc_graph import (
    canonicalize_salt,
    get_product_by_id,
    load_catalog,
    match_product,
    resolve_ingredients,
)

REPO_ROOT = Path(__file__).resolve().parents[3]
FDC_SCHEMA_PATH = REPO_ROOT / "specs" / "contracts" / "fdc-catalog.schema.json"

ALL_13_SALTS = [
    "paracetamol",
    "ibuprofen",
    "mefenamic_acid",
    "chlorpheniramine",
    "phenylephrine",
    "cetirizine",
    "levocetirizine",
    "dextromethorphan",
    "ambroxol",
    "guaifenesin",
    "bromhexine",
    "montelukast",
    "salbutamol",
]


def test_catalog_validates_against_frozen_schema() -> None:
    schema = json.loads(FDC_SCHEMA_PATH.read_text(encoding="utf-8"))
    catalog = load_catalog()

    jsonschema.Draft202012Validator.check_schema(schema)
    jsonschema.validate(instance=catalog, schema=schema)

    assert set(catalog["saltAliases"].keys()) == set(ALL_13_SALTS)
    assert len(catalog["products"]) == 16


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("Paracetamol IP", "paracetamol"),
        ("Paracetamol I.P.", "paracetamol"),
        ("Acetaminophen USP", "paracetamol"),
        ("PCM", "paracetamol"),
        ("Ibuprofen I.P.", "ibuprofen"),
        ("Mefenamic Acid IP", "mefenamic_acid"),
        ("Chlorpheniramine Maleate IP", "chlorpheniramine"),
        ("CPM", "chlorpheniramine"),
        ("Phenylephrine Hydrochloride IP", "phenylephrine"),
        ("Phenylephrine HCl", "phenylephrine"),
        ("PE", "phenylephrine"),
        ("Cetirizine Dihydrochloride IP", "cetirizine"),
        ("Levocetirizine Dihydrochloride", "levocetirizine"),
        ("Dextromethorphan Hydrobromide IP", "dextromethorphan"),
        ("Ambroxol HCl", "ambroxol"),
        ("Guaiphenesin IP", "guaifenesin"),
        ("Bromhexine Hydrochloride IP", "bromhexine"),
        ("Montelukast Sodium", "montelukast"),
        ("Salbutamol Sulphate IP", "salbutamol"),
        ("Unknown Herbal Extract", None),
    ],
)
def test_req07_salt_alias_canonicalization(raw: str, expected: str | None) -> None:
    assert canonicalize_salt(raw) == expected


def test_req07_short_pe_alias_does_not_false_match_words() -> None:
    assert canonicalize_salt("Pediatric Suspension Base") is None
    assert canonicalize_salt("Levocetirizine Hydrochloride") == "levocetirizine"


@pytest.mark.parametrize(
    ("query", "expected_id"),
    [
        ("Calpol Paediatric Drops 15 mL", "calpol_paediatric_drops_100"),
        ("Calpol 120 mg/5mL Suspension", "calpol_paediatric_syrup_120"),
        ("Calpol 250 Suspension", "calpol_paediatric_syrup_250"),
        ("Crocin Baby Drops", "crocin_drops_100"),
        ("Sinarest New Syrup", "cpm_pe_pcm_cold_syrup"),
        ("Wikoryl Syrup", "cpm_pe_pcm_cold_syrup"),
        ("Maxtra Syrup", "cpm_pe_pcm_cold_syrup"),
        ("Solvin Cold Syrup", "cpm_pe_pcm_cold_syrup"),
        ("Sinarest Oral Drops", "cpm_pe_cold_drops"),
        ("Dolo-650", "dolo_650_tablet"),
        ("Crocin 650 Tablet", "crocin_650_tablet"),
        ("Ibugesic Plus Suspension", "ibugesic_plus_syrup"),
        ("Combiflam Tablet", "combiflam_tablet"),
        ("Meftal-P Suspension", "meftal_p_suspension"),
        ("Okacet Syrup", "cetirizine_syrup_5"),
    ],
)
def test_req07_all_demo_and_household_product_families_match(
    query: str, expected_id: str
) -> None:
    matched = match_product(query)
    assert matched is not None
    assert matched["id"] == expected_id
    assert get_product_by_id(expected_id)["id"] == expected_id


def test_req07_2_composition_first_unknown_local_generic_brand() -> None:
    # Unseen local generic brand (e.g. Janaushadhi or small regional manufacturer)
    assert match_product("Janaushadhi Cold-Relief Syrup") is None

    resolved = resolve_ingredients(
        extracted_ingredients=[
            {"name": "Acetaminophen USP", "mgPer5Ml": 125},
            {"name": "Chlorpheniramine Maleate IP", "mgPerMl": 0.4},
            {"name": "Phenylephrine HCl IP", "mgPerMl": 1.0},
        ],
        catalog_product=None,
        formulation="syrup",
    )

    assert resolved["resolution_mode"] == "composition_first"
    assert resolved["matched_product_id"] is None
    assert resolved["ingredients_by_name"] == {
        "paracetamol": pytest.approx(25.0),
        "chlorpheniramine": pytest.approx(0.4),
        "phenylephrine": pytest.approx(1.0),
    }
    # REQ-04: automatic CPM + PE detection even when brand is completely unknown
    assert resolved["contains_cpm_pe_fdc"] is True
    assert resolved["restricted_under_months"] == 48


def test_req07_5_conservative_max_concentration_rule() -> None:
    # Printed label says 50 mg/mL (250 mg/5 mL), whereas catalog product is Calpol 120 (24 mg/mL)
    calpol_120 = get_product_by_id("calpol_paediatric_syrup_120")
    assert calpol_120 is not None

    resolved_higher_printed = resolve_ingredients(
        extracted_ingredients=[{"name": "Paracetamol IP", "mgPerMl": 50.0}],
        catalog_product=calpol_120,
        formulation="syrup",
    )
    assert resolved_higher_printed["ingredients_by_name"]["paracetamol"] == pytest.approx(50.0)
    assert len(resolved_higher_printed["conservative_overrides"]) == 1
    assert resolved_higher_printed["ingredients"][0]["source"] == "conservative_max"

    # Conversely, if printed OCR under-reads (e.g. 24 mg/mL) on a 100 mg/mL drops catalog product,
    # conservative max picks 100 mg/mL!
    calpol_drops = get_product_by_id("calpol_paediatric_drops_100")
    resolved_higher_catalog = resolve_ingredients(
        extracted_ingredients=[{"name": "Paracetamol", "mgPerMl": 24.0}],
        catalog_product=calpol_drops,
        formulation="drops",
    )
    assert resolved_higher_catalog["ingredients_by_name"]["paracetamol"] == pytest.approx(100.0)


def test_req06_adult_tablet_and_non_splittable_flags() -> None:
    dolo = get_product_by_id("dolo_650_tablet")
    resolved = resolve_ingredients(
        extracted_ingredients=[{"name": "Paracetamol IP", "mgPerTablet": 650}],
        catalog_product=dolo,
        formulation="tablet",
    )
    assert resolved["adult_formulation"] is True
    assert resolved["is_non_splittable"] is True
    assert resolved["ingredients_by_name"]["paracetamol"] == pytest.approx(650.0)

    # Unknown generic adult FDC tablet also fails safe as non-splittable
    unknown_fdc_tab = resolve_ingredients(
        extracted_ingredients=[
            {"name": "Ibuprofen IP", "mgPerUnit": 400},
            {"name": "PCM", "mgPerUnit": 325},
        ],
        catalog_product=None,
        formulation="tablet",
    )
    assert unknown_fdc_tab["adult_formulation"] is True
    assert unknown_fdc_tab["is_non_splittable"] is True


def test_search_products_tolerates_spelling_but_never_changes_strength() -> None:
    from fdc_graph import search_products

    assert [p["id"] for p in search_products("dollo 650")] == ["dolo_650_tablet"]
    assert [p["id"] for p in search_products("dolo 500")] == ["dolo_500_tablet"]
    assert {p["id"] for p in search_products("dolo")} == {"dolo_500_tablet", "dolo_650_tablet"}
    # A typed strength that no product carries returns nothing rather than a near miss.
    assert search_products("dolo 625") == []
    assert search_products("") == []
