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


# Numbers printed after these markers are prices, batch codes or dates, never strengths.
_NOISE_MARKER_RE = re.compile(
    r"(?:\bm\.?\s*r\.?\s*p\b|\brs\b\.?|\u20b9|\binr\b|\bprice\b|\bbatch\b|\bb\.?\s*no\b"
    r"|\bmfg\b|\bmfd\b|\bmanufactured\b|\bexp\b|\bexpiry\b|\buse\s+before\b|\blic\b)",
    re.IGNORECASE,
)
# "Each ml contains", "Each 5 ml contains", "Each 5ml of suspension contains"
_COMPOSITION_HEADER_RE = re.compile(
    r"\beach\s+(?:(\d+(?:\.\d+)?)\s*)?ml\b.*?\bcontains?\b", re.IGNORECASE
)
# "Each tablet contains", "Each film coated tablet contains", "Each hard gelatin capsule contains"
_SOLID_HEADER_RE = re.compile(
    r"\beach\s+(?:[a-z-]+\s+){0,3}(?:tablet|capsule)s?\b.*?\bcontains?\b", re.IGNORECASE
)
# Pharmacopoeia suffixes and salt-form words that are not part of an ingredient's identity.
_NAME_NOISE_RE = re.compile(r"\b(?:i\.?\s*p|b\.?\s*p|u\.?\s*s\.?\s*p|ph\.?\s*eur)\b\.?", re.IGNORECASE)
# A strength is a number immediately followed by "mg", optionally "/ml" or "/5 ml".
# Bare volumes ("15 ml") and bare numbers never count as strengths.
_STRENGTH_RE = re.compile(
    r"(?<![\d.])(\d+(?:\.\d+)?)\s*mg\b(?:\s*(?:/|per)\s*(\d+(?:\.\d+)?)?\s*ml\b)?",
    re.IGNORECASE,
)


def _strip_noise(line: str) -> str:
    """Cut a raw OCR line at the first price/batch/date marker."""
    match = _NOISE_MARKER_RE.search(line)
    return line[: match.start()] if match else line


def _strength_tokens(line: str) -> list[tuple[int, float, float | None]]:
    """Return (position, mg value, inline mL basis or None) for each mg strength on a line."""
    tokens: list[tuple[int, float, float | None]] = []
    for match in _STRENGTH_RE.finditer(line):
        try:
            value = float(match.group(1))
        except ValueError:
            continue
        basis: float | None = None
        if match.group(0).lower().rstrip().endswith("ml"):
            basis = float(match.group(2)) if match.group(2) else 1.0
        tokens.append((match.start(), value, basis))
    return tokens


def _salt_positions(line_norm: str, candidates: list[str]) -> list[int]:
    positions: list[int] = []
    for cand in candidates:
        for m in re.finditer(rf"(?:^|\s){re.escape(cand)}(?=\s|$)", line_norm):
            positions.append(m.start())
    return sorted(positions)


def _plain_ingredient_name(raw_name: str) -> str:
    """'Caffeine (Anhydrous) IP' -> 'caffeine'; keeps multi-word names such as 'mefenamic acid'."""
    no_parens = re.sub(r"\([^)]*\)", " ", raw_name)
    no_suffix = _NAME_NOISE_RE.sub(" ", no_parens)
    return _normalize_text(no_suffix).strip(" .")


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
    textract_lines: list[str],
    salt_candidates: list[str],
    other_salt_candidates: list[str],
) -> str | None:
    """Find the printed strength that belongs to this salt and matches Nova's mg per unit.

    A strength only counts when the number and "mg" sit on the same OCR line as the salt
    name, or on the line directly after the salt name inside an "Each ... ml contains"
    composition block. Text after MRP / Rs / Batch / Mfg / Exp is ignored, and bare
    volumes such as "15 ml" are never strengths. This stops a price ("M.R.P. Rs. 120")
    or a bottle size ("15 ml") from corroborating a misread concentration.
    """
    is_liquid = formulation in ("drops", "syrup", "suspension")
    cleaned = [_strip_noise(str(line)) for line in textract_lines]
    normalized = [_normalize_text(line) for line in cleaned]
    cands = sorted({c for c in salt_candidates if c}, key=len, reverse=True)
    others = sorted({c for c in other_salt_candidates if c}, key=len, reverse=True)

    block_basis: float | None = None
    in_block = False
    for idx, raw in enumerate(cleaned):
        header = _COMPOSITION_HEADER_RE.search(raw)
        if header:
            block_basis = float(header.group(1)) if header.group(1) else 1.0
            in_block = True
        elif _SOLID_HEADER_RE.search(raw):
            in_block = True

        name_positions = _salt_positions(normalized[idx], cands)
        if not name_positions:
            continue

        tokens = _strength_tokens(raw)
        chosen: tuple[int, float, float | None] | None = None
        if tokens:
            # Map the salt's position in normalized text back onto the raw line roughly by
            # preferring the first strength after the name, else the last one before it.
            raw_lower = raw.lower()
            hits = [
                m.start()
                for c in cands
                for m in [re.search(rf"\b{re.escape(c.split(' ')[0])}\b", raw_lower)]
                if m
            ]
            name_raw_pos = min(hits, default=0)
            after = [t for t in tokens if t[0] >= name_raw_pos]
            chosen = after[0] if after else tokens[-1]
        elif in_block and idx + 1 < len(cleaned):
            nxt_tokens = _strength_tokens(cleaned[idx + 1])
            if nxt_tokens and not _salt_positions(normalized[idx + 1], others + cands):
                chosen = nxt_tokens[0]

        if chosen is None:
            continue

        _, value, inline_basis = chosen
        if not is_liquid:
            if inline_basis is None and math.isclose(value, mg_per_unit, rel_tol=1e-4, abs_tol=1e-3):
                return f"{value:g}"
            continue

        basis = inline_basis if inline_basis is not None else block_basis
        if basis is None:
            # Unknown basis: only a per-mL reading is acceptable, because reading it per mL
            # can only overstate the concentration (fail-safe), never understate it.
            if math.isclose(value, mg_per_unit, rel_tol=1e-4, abs_tol=1e-3):
                return f"{value:g}"
            continue
        if basis <= 0:
            continue
        if math.isclose(value / basis, mg_per_unit, rel_tol=1e-4, abs_tol=1e-3):
            return f"{value:g}" if basis == 1.0 else f"{value:g}mg/{basis:g}ml"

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
      1. labelCompleteness is "complete" or "clipped" AND confidencePct >= 70 AND formulation not cut_blister/unknown
         (a partly cut photo still counts when every salt and strength below was found on it)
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
            # An ingredient the app has no dose rule for. It still has to be read correctly
            # (name and mg both printed on the label) for the label to count as verified; the
            # dose engine then refuses it with NO_DOSE_RULE instead of "unverifiable label".
            plain = _plain_ingredient_name(raw_name)
            if not plain:
                all_corroborated = False
                continue
            if _find_matching_salt_token(plain, raw_name, {}, textract_norm):
                matched_tokens.append(plain)
            else:
                all_corroborated = False
            strength_token = None
            if mg_per_unit is not None:
                others = [
                    alias
                    for other, aliases in salt_aliases.items()
                    for alias in (other, *aliases)
                ]
                strength_token = _find_matching_strength_token(
                    mg_per_unit,
                    formulation,
                    list(textract_lines or []),
                    [_normalize_text(c) for c in (plain, raw_name) if c],
                    [_normalize_text(c) for c in others if c],
                )
            if strength_token:
                matched_tokens.append(strength_token)
            else:
                all_corroborated = False
            normalized_ingredients.append(
                {
                    "name": plain.replace(" ", "_"),
                    **({"mgPerUnit": round(mg_per_unit, 4)} if mg_per_unit is not None else {}),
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
            own = [canonical, *salt_aliases.get(canonical, []), raw_name]
            others = [
                alias
                for other, aliases in salt_aliases.items()
                if other != canonical
                for alias in (other, *aliases)
            ]
            strength_token = _find_matching_strength_token(
                mg_per_unit,
                formulation,
                list(textract_lines or []),
                [_normalize_text(c) for c in own if c],
                [_normalize_text(c) for c in others if c],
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

    # Gate 1 + Gate 2: fail closed unless readable, confident >= 70, and every salt and strength corroborated
    label_verified = (
        label_completeness in {"complete", "clipped"}
        and confidence_pct >= 70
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
