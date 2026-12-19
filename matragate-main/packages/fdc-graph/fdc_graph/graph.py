"""Composition-First Indian OTC FDC Ingredient Graph & Salt Canonicalizer."""

from __future__ import annotations

import copy
import difflib
import json
import re
from functools import lru_cache
from pathlib import Path
from typing import Any

CATALOG_PATH = Path(__file__).with_name("catalog.v1.json")

_PUNCT_RE = re.compile(r"[-_/,()\[\]:;]+")
_SPACE_RE = re.compile(r"\s+")
_PHARMACOPEIA_SUFFIX_RE = re.compile(r"\b(?:ip|bp|usp|ph\s*eur)\b")
_DOSAGE_TAIL_RE = re.compile(
    r"\b\d+(?:\.\d+)?\s*(?:mg|mcg|g|ml)(?:\s*/\s*(?:5\s*ml|ml|tab(?:let)?))?\b"
)


def _normalize_text(text: str) -> str:
    cleaned = text.lower().replace(".", "")
    cleaned = _PUNCT_RE.sub(" ", cleaned)
    return _SPACE_RE.sub(" ", cleaned).strip()


@lru_cache(maxsize=1)
def _load_default_catalog() -> dict[str, Any]:
    with CATALOG_PATH.open("r", encoding="utf-8") as fh:
        return json.load(fh)


def load_catalog(catalog_path: str | Path | None = None) -> dict[str, Any]:
    """Load the Indian OTC FDC catalog (deep copy to prevent caller mutation)."""
    if catalog_path is None:
        return copy.deepcopy(_load_default_catalog())
    with Path(catalog_path).open("r", encoding="utf-8") as fh:
        return json.load(fh)


@lru_cache(maxsize=1)
def _build_salt_index() -> tuple[dict[str, str], list[tuple[str, re.Pattern[str], str]]]:
    catalog = _load_default_catalog()
    exact_map: dict[str, str] = {}
    patterns: list[tuple[str, re.Pattern[str], str]] = []

    for canonical, aliases in catalog["saltAliases"].items():
        all_forms = [canonical, canonical.replace("_", " "), *aliases]
        for form in all_forms:
            norm = _normalize_text(form)
            if not norm:
                continue
            exact_map.setdefault(norm, canonical)
            stripped = _SPACE_RE.sub(" ", _PHARMACOPEIA_SUFFIX_RE.sub("", norm)).strip()
            if stripped:
                exact_map.setdefault(stripped, canonical)

    # Sort longest aliases first so e.g. levocetirizine matches before cetirizine,
    # and short abbreviations like "pe" only match on whole word boundaries.
    for norm_alias in sorted(exact_map.keys(), key=len, reverse=True):
        canonical = exact_map[norm_alias]
        pat = re.compile(rf"\b{re.escape(norm_alias)}\b")
        patterns.append((norm_alias, pat, canonical))

    return exact_map, patterns


def canonicalize_salt(raw_name: str) -> str | None:
    """Normalize an Indian IP salt label synonym to its canonical molecule ID.

    Examples:
        "Paracetamol I.P." -> "paracetamol"
        "Chlorpheniramine Maleate IP" -> "chlorpheniramine"
        "Phenylephrine Hydrochloride" -> "phenylephrine"
        "Acetaminophen USP" -> "paracetamol"
    """
    if not raw_name or not isinstance(raw_name, str):
        return None

    exact_map, patterns = _build_salt_index()
    norm = _normalize_text(raw_name)
    if not norm:
        return None

    if norm in exact_map:
        return exact_map[norm]

    without_dosage = _SPACE_RE.sub(" ", _DOSAGE_TAIL_RE.sub("", norm)).strip()
    if without_dosage in exact_map:
        return exact_map[without_dosage]

    without_pharm = _SPACE_RE.sub(" ", _PHARMACOPEIA_SUFFIX_RE.sub("", without_dosage)).strip()
    if without_pharm in exact_map:
        return exact_map[without_pharm]

    for _, pattern, canonical in patterns:
        if pattern.search(without_dosage):
            return canonical

    return None


def get_product_by_id(product_id: str) -> dict[str, Any] | None:
    """Look up a curated product entry by exact `id`."""
    if not product_id or not isinstance(product_id, str):
        return None
    catalog = _load_default_catalog()
    for product in catalog["products"]:
        if product["id"] == product_id:
            return copy.deepcopy(product)
    return None


def match_product(query_text: str) -> dict[str, Any] | None:
    """Match a brand/OCR query string against curated catalog aliases (secondary cross-check).

    Returns None for unknown local generic brands so Composition-First resolution handles them.
    """
    if not query_text or not isinstance(query_text, str):
        return None

    norm_query = _normalize_text(query_text)
    if not norm_query:
        return None

    catalog = _load_default_catalog()

    # 1. Exact ID or displayName or alias match first
    for product in catalog["products"]:
        if query_text.strip() == product["id"] or norm_query == _normalize_text(product["id"]):
            return copy.deepcopy(product)
        if norm_query == _normalize_text(product["displayName"]):
            return copy.deepcopy(product)
        for alias in product["aliases"]:
            if norm_query == _normalize_text(alias):
                return copy.deepcopy(product)

    # 2. Longest word-boundary alias match inside OCR/brand text
    candidates: list[tuple[int, int, dict[str, Any]]] = []
    for idx, product in enumerate(catalog["products"]):
        for alias in product["aliases"]:
            norm_alias = _normalize_text(alias)
            if not norm_alias:
                continue
            if re.search(rf"\b{re.escape(norm_alias)}\b", norm_query):
                candidates.append((len(norm_alias), -idx, product))

    if not candidates:
        return None

    candidates.sort(key=lambda item: (item[0], item[1]), reverse=True)
    return copy.deepcopy(candidates[0][2])


_NUMBER_RE = re.compile(r"\d+(?:\.\d+)?")


def _search_score(norm_query: str, candidate: str) -> float:
    """Similarity of a typed query to one catalog name, tolerant of spelling slips."""
    norm_cand = _normalize_text(candidate)
    if not norm_cand:
        return 0.0
    if norm_query == norm_cand:
        return 1.0
    if norm_cand.startswith(norm_query) or f" {norm_query}" in f" {norm_cand}":
        return 0.95
    whole = difflib.SequenceMatcher(None, norm_query, norm_cand).ratio()
    # Word-level: every query word should be close to some word in the candidate.
    cand_words = norm_cand.split()
    word_scores = [
        max((difflib.SequenceMatcher(None, w, cw).ratio() for cw in cand_words), default=0.0)
        for w in norm_query.split()
    ]
    words = sum(word_scores) / len(word_scores) if word_scores else 0.0
    return max(whole, words)


def search_products(query: str, limit: int = 8, min_score: float = 0.72) -> list[dict[str, Any]]:
    """Spelling-tolerant catalog search ("dollo 650" finds "Dolo 650").

    Numbers in the query must appear exactly in the product's name or aliases, so a typed
    strength never silently matches a different strength (e.g. "dolo 650" never returns Dolo 500).
    """
    if not query or not isinstance(query, str):
        return []
    norm_query = _normalize_text(query)
    if not norm_query:
        return []
    query_numbers = set(_NUMBER_RE.findall(norm_query))

    scored: list[tuple[float, int, dict[str, Any]]] = []
    for idx, product in enumerate(_load_default_catalog()["products"]):
        names = [product["displayName"], *product["aliases"]]
        if query_numbers:
            name_numbers = {n for name in names for n in _NUMBER_RE.findall(_normalize_text(name))}
            if not query_numbers <= name_numbers:
                continue
        best = max(_search_score(norm_query, name) for name in names)
        if best >= min_score:
            scored.append((best, -idx, product))

    scored.sort(key=lambda item: (item[0], item[1]), reverse=True)
    return [copy.deepcopy(p) for _, _, p in scored[: max(1, int(limit))]]


def list_products() -> list[dict[str, Any]]:
    """All curated catalog products (for the manual "pick from list" fallback)."""
    return copy.deepcopy(_load_default_catalog()["products"])


def _extract_mg_per_unit(item: dict[str, Any], is_tablet: bool) -> tuple[float | None, str]:
    """Extract numeric concentration (mg per mL or mg per tablet) from flexible ingredient dicts."""
    explicit_unit = str(item.get("unit", "")).strip().lower()
    if "mgPerTablet" in item and item["mgPerTablet"] is not None:
        return float(item["mgPerTablet"]), "tablet"
    if "mg_per_tablet" in item and item["mg_per_tablet"] is not None:
        return float(item["mg_per_tablet"]), "tablet"
    if "mgPerMl" in item and item["mgPerMl"] is not None:
        return float(item["mgPerMl"]), "ml"
    if "mg_per_ml" in item and item["mg_per_ml"] is not None:
        return float(item["mg_per_ml"]), "ml"
    if "mgPer5Ml" in item and item["mgPer5Ml"] is not None:
        return float(item["mgPer5Ml"]) / 5.0, "ml"
    if "mg_per_5ml" in item and item["mg_per_5ml"] is not None:
        return float(item["mg_per_5ml"]) / 5.0, "ml"
    if "mgPerUnit" in item and item["mgPerUnit"] is not None:
        unit = "tablet" if (explicit_unit == "tablet" or is_tablet) else "ml"
        return float(item["mgPerUnit"]), unit
    if "mg_per_unit" in item and item["mg_per_unit"] is not None:
        unit = "tablet" if (explicit_unit == "tablet" or is_tablet) else "ml"
        return float(item["mg_per_unit"]), unit
    return None, ("tablet" if is_tablet else "ml")


def resolve_ingredients(
    extracted_ingredients: list[dict[str, Any]] | None,
    catalog_product: dict[str, Any] | str | None = None,
    formulation: str = "unknown",
) -> dict[str, Any]:
    """Resolve active generic salts using the 3-tier Composition-First hierarchy (REQ-07).

    1. Primary truth: printed generic salts canonicalized via `saltAliases` (works for any
       unseen local Indian generic brand when `catalog_product` is None).
    2. Secondary cross-check: if `catalog_product` is provided, compare each canonical
       ingredient and pick `max(printed_strength, catalog_strength)` (REQ-07.5).
    3. Automatic regulatory detection: sets `contains_cpm_pe_fdc = True` whenever canonical
       `chlorpheniramine` and `phenylephrine` co-occur (or catalog flags it).
    """
    product_obj: dict[str, Any] | None
    if isinstance(catalog_product, str):
        product_obj = get_product_by_id(catalog_product) or match_product(catalog_product)
    else:
        product_obj = catalog_product

    effective_formulation = formulation
    if (not effective_formulation or effective_formulation == "unknown") and product_obj:
        effective_formulation = product_obj.get("formulation", "unknown")

    is_tablet = effective_formulation in ("tablet", "cut_blister")

    printed_strengths: dict[str, float] = {}
    printed_units: dict[str, str] = {}
    raw_names_map: dict[str, list[str]] = {}
    unknown_salts: list[str] = []

    for item in extracted_ingredients or []:
        raw_name = str(
            item.get("name") or item.get("salt") or item.get("ingredient") or ""
        ).strip()
        if not raw_name:
            continue
        canonical = canonicalize_salt(raw_name)
        strength, unit = _extract_mg_per_unit(item, is_tablet=is_tablet)

        if canonical is None:
            unknown_salts.append(raw_name)
            continue

        raw_names_map.setdefault(canonical, [])
        if raw_name not in raw_names_map[canonical]:
            raw_names_map[canonical].append(raw_name)

        if strength is not None and strength > 0:
            if canonical in printed_strengths:
                printed_strengths[canonical] = max(printed_strengths[canonical], strength)
            else:
                printed_strengths[canonical] = strength
                printed_units[canonical] = unit

    catalog_strengths: dict[str, float] = {}
    catalog_units: dict[str, str] = {}
    if product_obj:
        for ing in product_obj.get("ingredients", []):
            cname = ing["name"]
            if "mgPerTablet" in ing:
                catalog_strengths[cname] = float(ing["mgPerTablet"])
                catalog_units[cname] = "tablet"
            elif "mgPerMl" in ing:
                catalog_strengths[cname] = float(ing["mgPerMl"])
                catalog_units[cname] = "ml"

    all_names: list[str] = list(dict.fromkeys([*printed_strengths.keys(), *catalog_strengths.keys()]))
    resolved_ingredients: list[dict[str, Any]] = []
    ingredients_by_name: dict[str, float] = {}
    conservative_overrides: list[dict[str, Any]] = []

    for cname in all_names:
        p_val = printed_strengths.get(cname)
        c_val = catalog_strengths.get(cname)
        unit = printed_units.get(cname) or catalog_units.get(cname) or (
            "tablet" if is_tablet else "ml"
        )

        if p_val is not None and c_val is not None:
            selected = max(p_val, c_val)
            if p_val != c_val:
                source = "conservative_max"
                conservative_overrides.append(
                    {
                        "name": cname,
                        "printedMgPerUnit": p_val,
                        "catalogMgPerUnit": c_val,
                        "selectedMgPerUnit": selected,
                    }
                )
            else:
                source = "printed"
        elif p_val is not None:
            selected = p_val
            source = "printed"
        else:
            assert c_val is not None
            selected = c_val
            source = "catalog"

        entry: dict[str, Any] = {
            "name": cname,
            "rawNames": raw_names_map.get(cname, [cname]),
            "mgPerUnit": selected,
            "unit": unit,
            "source": source,
        }
        if unit == "tablet":
            entry["mgPerTablet"] = selected
        else:
            entry["mgPerMl"] = selected

        resolved_ingredients.append(entry)
        ingredients_by_name[cname] = selected

    has_cpm = ingredients_by_name.get("chlorpheniramine", 0.0) > 0.0
    has_pe = ingredients_by_name.get("phenylephrine", 0.0) > 0.0
    contains_cpm_pe_fdc = (has_cpm and has_pe) or bool(
        product_obj and product_obj.get("containsCpmPeFdc", False)
    )

    if product_obj:
        adult_formulation = bool(product_obj.get("adultFormulation", False))
        is_non_splittable = bool(
            is_tablet and not product_obj.get("splittable", False)
        )
        restricted_under_months = product_obj.get("restrictedUnderMonths")
    else:
        adult_formulation = bool(
            is_tablet
            and (
                ingredients_by_name.get("paracetamol", 0.0) >= 500.0
                or ingredients_by_name.get("ibuprofen", 0.0) >= 400.0
            )
        )
        # Fail-closed for unknown tablets that are multi-salt FDCs or adult-strength
        is_non_splittable = bool(
            is_tablet and (len(ingredients_by_name) > 1 or adult_formulation)
        )
        restricted_under_months = None

    if contains_cpm_pe_fdc:
        restricted_under_months = max(restricted_under_months or 0, 48)
    if ingredients_by_name.get("ibuprofen", 0.0) > 0.0:
        restricted_under_months = max(restricted_under_months or 0, 6)

    if printed_strengths and product_obj:
        resolution_mode = "catalog_cross_check"
    elif printed_strengths:
        resolution_mode = "composition_first"
    elif product_obj:
        resolution_mode = "catalog_fallback"
    else:
        resolution_mode = "unresolved"

    return {
        "ingredients": resolved_ingredients,
        "ingredients_by_name": ingredients_by_name,
        "formulation": effective_formulation,
        "contains_cpm_pe_fdc": contains_cpm_pe_fdc,
        "is_non_splittable": is_non_splittable,
        "adult_formulation": adult_formulation,
        "restricted_under_months": restricted_under_months,
        "matched_product_id": product_obj["id"] if product_obj else None,
        "resolution_mode": resolution_mode,
        "conservative_overrides": conservative_overrides,
        "unknown_salts": unknown_salts,
    }
