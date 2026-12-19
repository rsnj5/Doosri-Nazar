"""Composition-first dual-extraction corroboration gate (REQ-07, ADR-0002).

Corroborates Amazon Bedrock Nova multimodal extraction against raw Amazon Textract
OCR lines so clipped/glared/hallucinated strengths always fail closed (labelVerified=False)
while unknown local Indian generic brands succeed when printed generic salt composition
and numeric strength are complete and corroborated.
"""

from __future__ import annotations

import math
import re
from typing import Any


def _normalize_text(value: str) -> str:
    """Normalize text to lowercase single-spaced alphanumeric/dot tokens."""
    cleaned = re.sub(r"[^a-z0-9.]+", " ", value.lower())
    return " ".join(cleaned.split())


def _canonicalize_with_aliases(raw_name: str, salt_aliases: dict[str, list[str]]) -> str | None:
    """Resolve raw ingredient text against fdc-catalog saltAliases."""
    norm = _normalize_text(raw_name)
    if not norm:
        return None

    # Exact canonical or alias match first
    for canonical, aliases in salt_aliases.items():
        if norm == _normalize_text(canonical):
            return canonical
        for alias in aliases:
            if norm == _normalize_text(alias):
                return canonical

    # Substring phrase match (e.g., "Paracetamol Paediatric Oral Drops IP" or "Phenylephrine HCl IP")
    for canonical, aliases in salt_aliases.items():
        candidates = [_normalize_text(canonical), *(_normalize_text(a) for a in aliases)]
        # Sort longest first so "levocetirizine" matches before "cetirizine"
        for cand in sorted(candidates, key=len, reverse=True):
            if cand and re.search(rf"(?:^|\s){re.escape(cand)}(?:\s|$)", norm):
                return canonical

    return None


def _extract_numeric_tokens(textract_lines: list[str]) -> list[float]:
    """Extract numeric values from raw Textract lines (handles '120mg/5ml', '0.4 mg', etc.)."""
    numbers: list[float] = []
    for line in textract_lines:
        for match in re.finditer(r"(?<![a-z0-9.])(\d+(?:\.\d+)?)(?![a-z0-9.])|(?<=\b)(\d+(?:\.\d+)?)(?=\s*(?:mg|ml|mcg|g|%))", line.lower()):
            num_str = match.group(1) or match.group(2)
            if num_str:
                try:
                    numbers.append(float(num_str))
                except ValueError:
                    continue
        # Also handle tokens like '120mg/5ml' or '100mg/ml' directly
        for match in re.finditer(r"(\d+(?:\.\d+)?)\s*(?:mg|ml)", line.lower()):
            try:
                numbers.append(float(match.group(1)))
            except ValueError:
                continue
    return numbers


def _has_5ml_context(textract_corpus_raw: str) -> bool:
    """Return True if raw Textract OCR mentions a 5 mL basis ('5 ml', '5ml', '/5ml', '/5 ml')."""
    return bool(re.search(r"(?:^|[^0-9.])5(?:\.0+)?\s*ml\b", textract_corpus_raw.lower()))


def _extract_mg_per_unit(ing: dict[str, Any]) -> float | None:
    """Extract per-unit mg (per 1 mL for liquids or per 1 tablet for tablets) from candidate dict."""
    for key in ("mgPerUnit", "mgPerMl", "mgPerTablet", "strengthMg"):
        val = ing.get(key)
        if isinstance(val, (int, float)) and math.isfinite(val) and val > 0:
            return float(val)
    return None


def _find_matching_salt_token(
    canonical_salt: str,
    raw_name: str,
    salt_aliases: dict[str, list[str]],
    textract_norm: str,
) -> str | None:
    """Check whether canonical salt or any of its aliases appears in normalized Textract OCR."""
    candidates: list[str] = [canonical_salt, *salt_aliases.get(canonical_salt, [])]
    if raw_name:
        candidates.append(raw_name)

    for cand in sorted({_normalize_text(c) for c in candidates if c}, key=len, reverse=True):
        if re.search(rf"(?:^|\s){re.escape(cand)}(?:\s|$)", textract_norm):
            return cand
    return None


def _find_matching_strength_token(
    mg_per_unit: float,
    formulation: str,
    textract_numbers: list[float],
    textract_corpus_raw: str,
) -> str | None:
    """Check if mg_per_unit (or mg/5mL equivalent when 5 ml is printed) is corroborated by Textract."""
    for num in textract_numbers:
        if math.isclose(num, mg_per_unit, rel_tol=1e-4, abs_tol=1e-3):
            return f"{num:g}"

    if formulation in ("drops", "syrup", "suspension") and _has_5ml_context(textract_corpus_raw):
        per_5ml = mg_per_unit * 5.0
        for num in textract_numbers:
            if math.isclose(num, per_5ml, rel_tol=1e-4, abs_tol=1e-3):
                return f"{num:g}mg/5ml"

    return None


def corroborate_extraction(
    nova_extraction: dict[str, Any],
    textract_lines: list[str],
    salt_aliases: dict[str, list[str]],
    catalog_product: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Deterministically verify Nova extraction against raw Textract OCR tokens.

    Implements ADR-0002 & REQ-07:
    - labelVerified = True ONLY IF:
      1. labelCompleteness == "complete" AND confidencePct >= 85 AND formulation not cut_blister/unknown
      2. Every extracted ingredient has BOTH canonical salt/synonym AND numeric strength
         (matching mg/unit or mg/5mL equivalent) corroborated in Textract lines.
    - Never infers missing strength from catalog or LLM memory on cut/clipped strips.
    - Applies conservative max concentration selection when label is verified and catalog_product exists.
    """
    brand_name = str(nova_extraction.get("brandName") or "Unknown Medicine").strip()
    formulation = str(nova_extraction.get("formulation") or "unknown").strip().lower()
    if formulation not in {"drops", "syrup", "suspension", "tablet", "cut_blister", "unknown"}:
        formulation = "unknown"

    label_completeness = str(nova_extraction.get("labelCompleteness") or "unreadable").strip().lower()
    if label_completeness not in {"complete", "clipped", "unreadable"}:
        label_completeness = "unreadable"

    raw_conf = nova_extraction.get("confidencePct", 0)
    try:
        confidence_pct = max(0, min(100, int(round(float(raw_conf)))))
    except (TypeError, ValueError):
        confidence_pct = 0

    raw_ingredients = nova_extraction.get("ingredients") or []
    if not isinstance(raw_ingredients, list):
        raw_ingredients = []

    textract_corpus_raw = "\n".join(str(line) for line in (textract_lines or []))
    textract_norm = _normalize_text(textract_corpus_raw)
    textract_numbers = _extract_numeric_tokens(textract_lines or [])

    matched_tokens: list[str] = []
    normalized_ingredients: list[dict[str, Any]] = []
    all_corroborated = True

    if not raw_ingredients:
        all_corroborated = False

    for ing in raw_ingredients:
        if not isinstance(ing, dict):
            all_corroborated = False
            continue
        raw_name = str(ing.get("name") or "").strip()
        canonical = _canonicalize_with_aliases(raw_name, salt_aliases)
        mg_per_unit = _extract_mg_per_unit(ing)

        if canonical is None:
            all_corroborated = False
            if raw_name:
                normalized_ingredients.append(
                    {
                        "name": _normalize_text(raw_name).replace(" ", "_") or "unknown",
                        **({"mgPerUnit": mg_per_unit} if mg_per_unit is not None else {}),
                    }
                )
            continue

        salt_token = _find_matching_salt_token(canonical, raw_name, salt_aliases, textract_norm)
        if salt_token:
            matched_tokens.append(salt_token)
        else:
            all_corroborated = False

        strength_token: str | None = None
        if mg_per_unit is not None:
            strength_token = _find_matching_strength_token(
                mg_per_unit, formulation, textract_numbers, textract_corpus_raw
            )
            if strength_token:
                matched_tokens.append(strength_token)
            else:
                all_corroborated = False
        else:
            all_corroborated = False

        entry: dict[str, Any] = {"name": canonical}
        if mg_per_unit is not None:
            entry["mgPerUnit"] = round(mg_per_unit, 4)
        normalized_ingredients.append(entry)

    # Gate 1 + Gate 2: Fail closed unless complete, confident >= 85, and all salts+strengths corroborated
    label_verified = (
        label_completeness == "complete"
        and confidence_pct >= 85
        and formulation not in {"cut_blister", "unknown"}
        and len(normalized_ingredients) > 0
        and all_corroborated
    )

    product_id: str | None = None
    contains_cpm_pe_fdc = False
    adult_formulation = False
    splittable = False

    # Check if extracted ingredients themselves contain CPM + PE FDC (Composition-First REQ-07.2)
    extracted_names = {ing["name"] for ing in normalized_ingredients}
    if "chlorpheniramine" in extracted_names and "phenylephrine" in extracted_names:
        contains_cpm_pe_fdc = True

    if catalog_product is not None:
        if label_verified:
            product_id = catalog_product.get("id")
        contains_cpm_pe_fdc = contains_cpm_pe_fdc or bool(catalog_product.get("containsCpmPeFdc", False))
        adult_formulation = bool(catalog_product.get("adultFormulation", False))
        splittable = bool(catalog_product.get("splittable", False))

        # REQ-07.5: Conservative max concentration selection ONLY when label is verified!
        if label_verified:
            cat_by_name: dict[str, float] = {}
            for cat_ing in catalog_product.get("ingredients", []):
                cat_name = cat_ing.get("name")
                cat_val = cat_ing.get("mgPerMl") or cat_ing.get("mgPerTablet")
                if cat_name and isinstance(cat_val, (int, float)) and cat_val > 0:
                    cat_by_name[str(cat_name)] = float(cat_val)

            for ing in normalized_ingredients:
                cat_val = cat_by_name.get(ing["name"])
                if cat_val is not None:
                    ext_val = float(ing.get("mgPerUnit", 0.0))
                    ing["mgPerUnit"] = round(max(ext_val, cat_val), 4)

    # Deduplicate matched tokens preserving order
    dedup_tokens = list(dict.fromkeys(matched_tokens))

    return {
        "brandName": brand_name,
        "productId": product_id,
        "formulation": formulation,
        "labelCompleteness": label_completeness,
        "confidencePct": confidence_pct,
        "labelVerified": label_verified,
        "textractTokensMatched": dedup_tokens,
        "ingredients": normalized_ingredients,
        "containsCpmPeFdc": contains_cpm_pe_fdc,
        "adultFormulation": adult_formulation,
        "splittable": splittable,
    }
