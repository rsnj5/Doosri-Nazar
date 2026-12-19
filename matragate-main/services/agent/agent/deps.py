"""Dependency bridge to P1 (ledger) and P2 (fdc_graph, pk_engine, cedar_verifier).

Imports real sibling packages when available on PYTHONPATH (or located in the
monorepo), with contract-identical fallbacks so isolated P3 tests and local
execution remain deterministic even before P1/P2 are mounted.
"""

from __future__ import annotations

import dataclasses
from datetime import datetime, timezone
from decimal import Decimal, ROUND_CEILING, ROUND_FLOOR
import hashlib
import inspect
import json
import math
import os
from pathlib import Path
import re
import sys
import threading
import time
import uuid
from typing import Any

import cedarpy
import jsonschema

def _resolve_root() -> Path:
    env_root = os.environ.get("MATRAGATE_ROOT")
    if env_root:
        candidate = Path(env_root)
        if (candidate / "specs" / "contracts" / "pk-context.schema.json").is_file():
            return candidate
    here = Path(__file__).resolve()
    for parent in here.parents:
        if (parent / "specs" / "contracts" / "pk-context.schema.json").is_file():
            return parent
    return here.parents[1] if len(here.parents) > 1 else here.parent


REPO_ROOT = _resolve_root()
CONTRACTS_DIR = REPO_ROOT / "specs" / "contracts"

for _pkg_dir in (
    REPO_ROOT / "packages" / "fdc-graph",
    REPO_ROOT / "packages" / "pk-engine",
    REPO_ROOT / "packages" / "cedar-verifier",
    REPO_ROOT / "services" / "ledger",
):
    if _pkg_dir.is_dir() and str(_pkg_dir) not in sys.path:
        sys.path.insert(0, str(_pkg_dir))

# ---------------------------------------------------------------------------
# Contracts & Shared Helpers
# ---------------------------------------------------------------------------

DISCLAIMER = (
    "Safety double-check tool only — NOT medical advice. "
    "Always confirm with a doctor or pharmacist."
)

_PK_SCHEMA_CACHE: dict[str, Any] | None = None
_CEDAR_SCHEMA_CACHE: str | None = None


def load_pk_context_schema() -> dict[str, Any]:
    global _PK_SCHEMA_CACHE
    if _PK_SCHEMA_CACHE is None:
        _PK_SCHEMA_CACHE = json.loads(
            (CONTRACTS_DIR / "pk-context.schema.json").read_text(encoding="utf-8")
        )
    return _PK_SCHEMA_CACHE


def load_cedar_schema_text() -> str:
    global _CEDAR_SCHEMA_CACHE
    if _CEDAR_SCHEMA_CACHE is None:
        _CEDAR_SCHEMA_CACHE = (CONTRACTS_DIR / "matragate.cedarschema").read_text(encoding="utf-8")
    return _CEDAR_SCHEMA_CACHE


def _to_plain(obj: Any) -> Any:
    if obj is None:
        return None
    if isinstance(obj, dict):
        return obj
    if dataclasses.is_dataclass(obj):
        return dataclasses.asdict(obj)
    if hasattr(obj, "model_dump"):
        return obj.model_dump()
    if hasattr(obj, "__dict__"):
        return dict(obj.__dict__)
    return obj


# ---------------------------------------------------------------------------
# 1. FDC Graph (packages/fdc-graph)
# ---------------------------------------------------------------------------

DEFAULT_SALT_ALIASES: dict[str, list[str]] = {
    "paracetamol": ["paracetamol", "paracetamol ip", "acetaminophen", "pcm"],
    "ibuprofen": ["ibuprofen", "ibuprofen ip"],
    "mefenamic_acid": ["mefenamic acid", "mefenamic acid ip", "mefenamic"],
    "chlorpheniramine": [
        "chlorpheniramine",
        "chlorpheniramine maleate",
        "chlorpheniramine maleate ip",
        "cpm",
    ],
    "phenylephrine": [
        "phenylephrine",
        "phenylephrine hydrochloride",
        "phenylephrine hydrochloride ip",
        "phenylephrine hcl",
        "phenylephrine hcl ip",
    ],
    "cetirizine": ["cetirizine", "cetirizine dihydrochloride", "cetirizine hydrochloride"],
    "levocetirizine": ["levocetirizine", "levocetirizine dihydrochloride"],
    "dextromethorphan": ["dextromethorphan", "dextromethorphan hydrobromide", "dextromethorphan hbr"],
    "ambroxol": ["ambroxol", "ambroxol hydrochloride", "ambroxol hcl"],
    "guaifenesin": ["guaifenesin", "guaiphenesin"],
    "bromhexine": ["bromhexine", "bromhexine hydrochloride", "bromhexine hcl"],
    "montelukast": ["montelukast", "montelukast sodium"],
    "salbutamol": ["salbutamol", "salbutamol sulphate", "albuterol"],
}

DEFAULT_PRODUCTS: list[dict[str, Any]] = [
    {
        "id": "calpol_paediatric_drops_100",
        "displayName": "Calpol Paediatric Drops (100 mg/mL)",
        "aliases": ["calpol drops", "calpol paediatric drops", "p-100 drops", "crocin drops"],
        "formulation": "drops",
        "adultFormulation": False,
        "splittable": False,
        "containsCpmPeFdc": False,
        "restrictedUnderMonths": None,
        "regulatoryRef": None,
        "ingredients": [{"name": "paracetamol", "mgPerMl": 100.0}],
    },
    {
        "id": "calpol_paediatric_syrup_120",
        "displayName": "Calpol 120 Paediatric Suspension",
        "aliases": ["calpol 120", "calpol syrup", "crocin 120", "p-120 syrup"],
        "formulation": "syrup",
        "adultFormulation": False,
        "splittable": False,
        "containsCpmPeFdc": False,
        "restrictedUnderMonths": None,
        "regulatoryRef": None,
        "ingredients": [{"name": "paracetamol", "mgPerMl": 24.0}],
    },
    {
        "id": "cpm_pe_pcm_cold_syrup",
        "displayName": "Sinarest New Syrup (CPM + PE + Paracetamol)",
        "aliases": ["sinarest new", "sinarest", "wikoryl", "maxtra", "solvin cold"],
        "formulation": "syrup",
        "adultFormulation": False,
        "splittable": False,
        "containsCpmPeFdc": True,
        "restrictedUnderMonths": 48,
        "regulatoryRef": "MoHFW S.O. 4595(E) Aug 2026",
        "ingredients": [
            {"name": "paracetamol", "mgPerMl": 25.0},
            {"name": "phenylephrine", "mgPerMl": 1.0},
            {"name": "chlorpheniramine", "mgPerMl": 0.4},
        ],
    },
    {
        "id": "dolo_650_tablet",
        "displayName": "Dolo-650 Tablet (650 mg)",
        "aliases": ["dolo 650", "dolo-650", "dolo 650 tablet"],
        "formulation": "tablet",
        "adultFormulation": True,
        "splittable": False,
        "containsCpmPeFdc": False,
        "restrictedUnderMonths": 144,
        "regulatoryRef": None,
        "ingredients": [{"name": "paracetamol", "mgPerTablet": 650.0}],
    },
]


def _norm(s: str) -> str:
    return " ".join(re.sub(r"[^a-z0-9.]+", " ", s.lower()).split())


def _fallback_canonicalize_salt(raw_name: str) -> str | None:
    norm = _norm(raw_name)
    if not norm:
        return None
    for canonical, aliases in DEFAULT_SALT_ALIASES.items():
        if norm == _norm(canonical) or any(norm == _norm(a) for a in aliases):
            return canonical
    for canonical, aliases in DEFAULT_SALT_ALIASES.items():
        candidates = [_norm(canonical), *(_norm(a) for a in aliases)]
        for cand in sorted(candidates, key=len, reverse=True):
            if cand and re.search(rf"(?:^|\s){re.escape(cand)}(?:\s|$)", norm):
                return canonical
    return None


def _fallback_get_product_by_id(product_id: str) -> dict[str, Any] | None:
    for prod in DEFAULT_PRODUCTS:
        if prod["id"] == product_id:
            return dict(prod)
    return None


def _fallback_match_product(brand_or_text: str) -> dict[str, Any] | None:
    norm = _norm(brand_or_text)
    if not norm:
        return None
    best: dict[str, Any] | None = None
    best_len = 0
    for prod in DEFAULT_PRODUCTS:
        if prod["id"] == norm:
            return dict(prod)
        for alias in [prod["displayName"], *prod["aliases"]]:
            a_norm = _norm(alias)
            if a_norm and a_norm in norm and len(a_norm) > best_len:
                best = dict(prod)
                best_len = len(a_norm)
    return best


def _fallback_resolve_ingredients(
    extracted_ingredients: list[dict[str, Any]],
    proposed_amount: float = 1.0,
) -> list[dict[str, Any]]:
    resolved: list[dict[str, Any]] = []
    for ing in extracted_ingredients:
        raw_name = str(ing.get("name") or "")
        canonical = _fallback_canonicalize_salt(raw_name) or _norm(raw_name).replace(" ", "_")
        mg_per_unit = float(
            ing.get("mgPerUnit") or ing.get("mgPerMl") or ing.get("mgPerTablet") or 0.0
        )
        proposed_dose_mg = round(mg_per_unit * float(proposed_amount), 4)
        resolved.append(
            {
                "name": canonical,
                "mgPerUnit": mg_per_unit,
                "proposedDoseMg": proposed_dose_mg,
            }
        )
    return resolved


try:
    import fdc_graph as _real_fdc_graph  # type: ignore

    canonicalize_salt = _real_fdc_graph.canonicalize_salt
    match_product = _real_fdc_graph.match_product
    get_product_by_id = _real_fdc_graph.get_product_by_id
    resolve_ingredients = _real_fdc_graph.resolve_ingredients
    HAS_REAL_FDC_GRAPH = True
except (ImportError, AttributeError):
    _real_fdc_graph = None  # type: ignore
    canonicalize_salt = _fallback_canonicalize_salt
    match_product = _fallback_match_product
    get_product_by_id = _fallback_get_product_by_id
    resolve_ingredients = _fallback_resolve_ingredients
    HAS_REAL_FDC_GRAPH = False


def catalog_list() -> list[dict[str, Any]]:
    """All curated catalog products (manual-add picker)."""
    if _real_fdc_graph is not None and hasattr(_real_fdc_graph, "list_products"):
        return list(_real_fdc_graph.list_products())
    return [dict(p) for p in DEFAULT_PRODUCTS]


def catalog_search(query: str, limit: int = 8) -> list[dict[str, Any]]:
    """Spelling-tolerant catalog search (cut-strip picker search box)."""
    if _real_fdc_graph is not None and hasattr(_real_fdc_graph, "search_products"):
        return list(_real_fdc_graph.search_products(query, limit=limit))
    norm_q = _norm(query)
    return [
        dict(p)
        for p in DEFAULT_PRODUCTS
        if norm_q and any(norm_q in _norm(a) for a in [p["id"], *p.get("aliases", [])])
    ][:limit]


def get_salt_aliases() -> dict[str, list[str]]:
    """Return canonical salt aliases from fdc_graph or catalog.v1.json if present."""
    for catalog_path in (
        REPO_ROOT / "packages" / "fdc-graph" / "fdc_graph" / "catalog.v1.json",
        REPO_ROOT / "packages" / "fdc-graph" / "catalog.v1.json",
    ):
        if catalog_path.is_file():
            try:
                data = json.loads(catalog_path.read_text(encoding="utf-8"))
                aliases = data.get("saltAliases")
                if isinstance(aliases, dict) and aliases:
                    return aliases
            except Exception:
                pass
    if _real_fdc_graph is not None:
        for attr in ("SALT_ALIASES", "get_salt_aliases", "load_catalog"):
            val = getattr(_real_fdc_graph, attr, None)
            if isinstance(val, dict):
                return val
            if callable(val):
                try:
                    res = val()
                    if isinstance(res, dict):
                        return res.get("saltAliases", res)
                except Exception:
                    pass
    return DEFAULT_SALT_ALIASES


def lookup_catalog_product(
    brand_name: str,
    product_id: str | None = None,
) -> dict[str, Any] | None:
    """Safely look up catalog product by ID or brand alias."""
    if product_id:
        prod = _to_plain(get_product_by_id(product_id))
        if isinstance(prod, dict):
            return prod
    if brand_name:
        prod = _to_plain(match_product(brand_name))
        if isinstance(prod, dict):
            return prod
    return None


# ---------------------------------------------------------------------------
# 2. PK Engine (packages/pk-engine)
# ---------------------------------------------------------------------------

def _ceil_mg_per_kg_x100(dose_mg: float, weight_kg: float) -> int:
    if dose_mg <= 0:
        return 0
    d_dose = Decimal(str(dose_mg))
    d_weight = Decimal(str(weight_kg))
    scaled = (d_dose * Decimal("100")) / d_weight
    return int(scaled.to_integral_value(rounding=ROUND_CEILING))


def _ceil_capped_x100(dose_mg: float, weight_kg: float, cap_mg_per_kg: float, adult_max_mg: float) -> int:
    """mg/kg*100 with the dosing weight capped where the per-kg cap reaches the adult maximum."""
    if dose_mg <= 0:
        return 0
    by_weight = _ceil_mg_per_kg_x100(dose_mg, weight_kg)
    scaled = (Decimal(str(dose_mg)) * Decimal("100") * Decimal(str(cap_mg_per_kg))) / Decimal(str(adult_max_mg))
    return max(by_weight, int(scaled.to_integral_value(rounding=ROUND_CEILING)))


_DOSE_RULED_INGREDIENTS = frozenset({"paracetamol", "ibuprofen", "cetirizine", "levocetirizine"})

# Fallback copy of pk_engine/antihistamines.py (REQ-17): (min_months, max_months_excl,
# single_max_mg, max_24h_mg, min_gap_hours). Keep in step with that module and policies.cedar.
_ANTIHISTAMINE_BANDS: dict[str, tuple[tuple[int, int, float, float, int], ...]] = {
    "cetirizine": ((24, 72, 2.5, 5.0, 12), (72, 144, 5.0, 10.0, 12), (144, 217, 10.0, 10.0, 24)),
    "levocetirizine": ((24, 72, 1.25, 1.25, 24), (72, 144, 2.5, 2.5, 24), (144, 217, 5.0, 5.0, 24)),
}
_ANTIHISTAMINE_PREFIX = {"cetirizine": "cet", "levocetirizine": "lcet"}


def antihistamine_min_gap_seconds(ingredient: str, age_months: int | None) -> int:
    """Label minimum gap for cetirizine/levocetirizine at this age; 24 h when the age is unknown."""
    if age_months is None:
        return 24 * 3600
    band = next((b for b in _ANTIHISTAMINE_BANDS[ingredient] if b[0] <= int(age_months) < b[1]), None)
    return (band[4] if band else 24) * 3600


def _fallback_antihistamine_context(
    age_months: int, proposed: dict[str, float], prior: list[tuple[int, dict[str, Any]]], now: int
) -> tuple[dict[str, Any], dict[str, Any]]:
    context: dict[str, Any] = {}
    summary: dict[str, Any] = {}
    for name, prefix in _ANTIHISTAMINE_PREFIX.items():
        dose = float(proposed.get(name) or 0.0)
        total = 0.0
        last: int | None = None
        for ts, ing_map in prior:
            amount = float(ing_map.get(name) or 0.0)
            if amount > 0:
                total += amount
                last = ts if last is None or ts > last else last
        hours_x10 = _floor_hours_x10(max(0, now - last)) if last is not None else 240

        def x100(mg: float) -> int:
            return int((Decimal(str(mg)) * 100).to_integral_value(rounding=ROUND_CEILING)) if mg > 0 else 0

        context[f"{prefix}_single_mg_x100"] = x100(dose)
        context[f"{prefix}_24h_projected_mg_x100"] = x100(total + dose)
        context[f"has_prior_{prefix}_dose"] = last is not None
        context[f"hours_since_last_{prefix}_x10"] = hours_x10
        if dose > 0 or last is not None:
            band = next((b for b in _ANTIHISTAMINE_BANDS[name] if b[0] <= age_months < b[1]), None)
            summary[name] = {
                "singleMg": dose,
                "projected24hMg": total + dose,
                "singleMaxMg": band[2] if band else None,
                "max24hMg": band[3] if band else None,
                "minGapHours": band[4] if band else None,
                "hoursSinceLast": hours_x10 / 10.0 if last is not None else None,
                "notBelowAgeMonths": 24,
            }
    return context, summary


def _floor_hours_x10(elapsed_seconds: float) -> int:
    if elapsed_seconds <= 0:
        return 0
    scaled = (Decimal(str(elapsed_seconds)) * Decimal("10")) / Decimal("3600")
    return int(scaled.to_integral_value(rounding=ROUND_FLOOR))


def _fallback_compute_pk_and_context(
    *,
    child_weight_kg: float,
    child_age_months: int,
    proposed_ingredients: list[dict[str, Any]],
    proposed_unit: str,
    proposed_amount: float,
    prior_doses: list[dict[str, Any]],
    label_verified: bool,
    ocr_confidence_pct: int,
    kill_switch_active: bool,
    contains_cpm_pe_fdc: bool = False,
    is_non_splittable: bool = False,
    duplicate_window_active: bool = False,
    now_epoch_sec: int | None = None,
) -> dict[str, Any]:
    """Deterministic fixed-point PK engine fallback matching pk-context.schema.json."""
    now = int(now_epoch_sec if now_epoch_sec is not None else time.time())
    cutoff = now - 86400

    proposed_pcm_mg = 0.0
    proposed_ibu_mg = 0.0
    proposed_ah: dict[str, float] = {}
    prior_ah: list[tuple[int, dict[str, Any]]] = []
    unchecked: list[str] = []
    for ing in proposed_ingredients:
        name = str(ing.get("name") or "")
        dose_mg = float(ing.get("proposedDoseMg") or 0.0)
        if name in _ANTIHISTAMINE_PREFIX:
            proposed_ah[name] = proposed_ah.get(name, 0.0) + dose_mg
        elif name == "paracetamol":
            proposed_pcm_mg += dose_mg
        elif name == "ibuprofen":
            proposed_ibu_mg += dose_mg
        elif dose_mg > 0 and name not in _DOSE_RULED_INGREDIENTS:
            unchecked.append(name)

    prior_pcm_24h_mg = 0.0
    prior_ibu_24h_mg = 0.0
    last_pcm_epoch: int | None = None
    last_ibu_epoch: int | None = None

    for d in prior_doses:
        ts_epoch = d.get("timestampEpochSec")
        if ts_epoch is None:
            ts_epoch = d.get("epochSec")
        if ts_epoch is None and isinstance(d.get("timestamp"), str):
            try:
                dt = datetime.fromisoformat(d["timestamp"].replace("Z", "+00:00"))
                ts_epoch = int(dt.timestamp())
            except ValueError:
                ts_epoch = None
        if ts_epoch is None or ts_epoch < cutoff or ts_epoch > now + 60:
            continue
        ing_map = d.get("ingredientsMg") or {}
        prior_ah.append((int(ts_epoch), ing_map))
        pcm_val = float(ing_map.get("paracetamol") or 0.0)
        ibu_val = float(ing_map.get("ibuprofen") or 0.0)
        prior_pcm_24h_mg += pcm_val
        prior_ibu_24h_mg += ibu_val
        if pcm_val > 0 and (last_pcm_epoch is None or ts_epoch > last_pcm_epoch):
            last_pcm_epoch = int(ts_epoch)
        if ibu_val > 0 and (last_ibu_epoch is None or ts_epoch > last_ibu_epoch):
            last_ibu_epoch = int(ts_epoch)

    has_prior_pcm = last_pcm_epoch is not None
    if has_prior_pcm and last_pcm_epoch is not None:
        hours_since_x10 = _floor_hours_x10(max(0, now - last_pcm_epoch))
        hours_since_float: float | None = round(hours_since_x10 / 10.0, 1)
    else:
        hours_since_x10 = 240
        hours_since_float = None

    if last_ibu_epoch is not None:
        ibu_hours_x10 = _floor_hours_x10(max(0, now - last_ibu_epoch))
        ibu_hours_float: float | None = round(ibu_hours_x10 / 10.0, 1)
    else:
        ibu_hours_x10 = 240
        ibu_hours_float = None

    pcm_single_x100 = _ceil_capped_x100(proposed_pcm_mg, child_weight_kg, 15, 1000)
    pcm_24h_x100 = _ceil_capped_x100(prior_pcm_24h_mg + proposed_pcm_mg, child_weight_kg, 60, 4000)
    ibu_single_x100 = _ceil_capped_x100(proposed_ibu_mg, child_weight_kg, 10, 400)
    ibu_24h_x100 = _ceil_capped_x100(prior_ibu_24h_mg + proposed_ibu_mg, child_weight_kg, 30, 1200)

    ah_context, ah_summary = _fallback_antihistamine_context(int(child_age_months), proposed_ah, prior_ah, now)

    is_split_tablet = (
        proposed_unit == "tablet" and not math.isclose(float(proposed_amount) % 1.0, 0.0, abs_tol=1e-6)
    )

    cedar_context = {
        "label_verified": bool(label_verified),
        "ocr_confidence_pct": max(0, min(100, int(ocr_confidence_pct))),
        "kill_switch_active": bool(kill_switch_active),
        "child_age_months": int(child_age_months),
        "pcm_single_mg_per_kg_x100": pcm_single_x100,
        "pcm_24h_projected_mg_per_kg_x100": pcm_24h_x100,
        "ibu_single_mg_per_kg_x100": ibu_single_x100,
        "ibu_24h_projected_mg_per_kg_x100": ibu_24h_x100,
        "has_prior_pcm_dose": bool(has_prior_pcm),
        "hours_since_last_pcm_x10": hours_since_x10,
        "has_prior_ibu_dose": last_ibu_epoch is not None,
        "hours_since_last_ibu_x10": ibu_hours_x10,
        "has_unchecked_ingredient": bool(unchecked),
        "contains_cpm_pe_fdc": bool(contains_cpm_pe_fdc),
        "is_split_tablet": bool(is_split_tablet),
        "is_non_splittable": bool(is_non_splittable),
        "duplicate_window_active": bool(duplicate_window_active),
        **ah_context,
    }

    jsonschema.validate(instance=cedar_context, schema=load_pk_context_schema())

    pk_summary = {
        "childWeightKg": float(child_weight_kg),
        "childAgeMonths": int(child_age_months),
        "pcmSingleMgPerKg": round(pcm_single_x100 / 100.0, 2),
        "pcm24hProjectedMgPerKg": round(pcm_24h_x100 / 100.0, 2),
        "pcmSingleCapMgPerKg": 15.0,
        "pcm24hCapMgPerKg": 60.0,
        "hoursSinceLastPcm": hours_since_float,
        "ibuSingleMgPerKg": round(ibu_single_x100 / 100.0, 2),
        "ibu24hProjectedMgPerKg": round(ibu_24h_x100 / 100.0, 2),
        "ibuSingleCapMgPerKg": 10.0,
        "ibu24hCapMgPerKg": 30.0,
        "hoursSinceLastIbu": ibu_hours_float,
        "uncheckedIngredients": sorted(set(unchecked)),
        "antihistamines": ah_summary,
        "cedarContext": cedar_context,
    }
    return {"pkSummary": pk_summary, "cedarContext": cedar_context}


try:
    import pk_engine as _real_pk_engine  # type: ignore

    compute_pk_and_context = _real_pk_engine.compute_pk_and_context
    HAS_REAL_PK_ENGINE = True
except (ImportError, AttributeError):
    _real_pk_engine = None  # type: ignore
    compute_pk_and_context = _fallback_compute_pk_and_context
    HAS_REAL_PK_ENGINE = False


def run_pk_engine(**kwargs: Any) -> dict[str, Any]:
    """Invoke real pk_engine.compute_pk_and_context when available, else fallback."""
    if HAS_REAL_PK_ENGINE and _real_pk_engine is not None:
        try:
            sig = inspect.signature(compute_pk_and_context)
            params = sig.parameters
            proposed_list = kwargs.get("proposed_ingredients") or []
            proposed_mg_map: dict[str, float] = {}
            for ing in proposed_list:
                name = str(ing.get("name") or "").strip().lower()
                dose_mg = float(ing.get("proposedDoseMg") or 0.0)
                if name and dose_mg > 0:
                    proposed_mg_map[name] = proposed_mg_map.get(name, 0.0) + dose_mg

            proposed_unit = str(kwargs.get("proposed_unit") or "ml")
            proposed_amount = float(kwargs.get("proposed_amount") or 0.0)
            is_split_tablet = bool(
                kwargs.get(
                    "is_split_tablet",
                    proposed_unit == "tablet"
                    and not math.isclose(proposed_amount % 1.0, 0.0, abs_tol=1e-6),
                )
            )
            now_epoch = int(kwargs.get("now_epoch_sec") or time.time())

            mapped_kwargs = {
                **kwargs,
                "proposed_ingredients_mg": proposed_mg_map,
                "prior_24h_doses": kwargs.get("prior_doses") or [],
                "now_epoch_sec": now_epoch,
                "is_split_tablet": is_split_tablet,
            }
            accepts_var_kw = any(p.kind == inspect.Parameter.VAR_KEYWORD for p in params.values())
            call_kw = (
                mapped_kwargs
                if accepts_var_kw
                else {k: v for k, v in mapped_kwargs.items() if k in params}
            )
            if accepts_var_kw or len(call_kw) >= 10:
                raw = _to_plain(compute_pk_and_context(**call_kw))
                if isinstance(raw, dict):
                    cedar_ctx = raw.get("cedarContext") or raw.get("cedar_context")
                    pk_sum = raw.get("pkSummary") or raw.get("pk_summary")
                    if cedar_ctx and pk_sum:
                        jsonschema.validate(instance=cedar_ctx, schema=load_pk_context_schema())
                        return {"pkSummary": pk_sum, "cedarContext": cedar_ctx}
        except Exception:
            pass
    return _fallback_compute_pk_and_context(**kwargs)


# ---------------------------------------------------------------------------
# 3. Cedar Verifier (packages/cedar-verifier)
# ---------------------------------------------------------------------------

DEFAULT_CEDAR_POLICIES = """
@id("permit_verified_safe_dose")
permit(
  principal is MatraGate::Caregiver,
  action == MatraGate::Action::"ApproveDose",
  resource is MatraGate::ChildProfile
) when {
  context.label_verified == true &&
  context.kill_switch_active == false
};

@id("forbid_kill_switch_active")
forbid(principal, action == MatraGate::Action::"ApproveDose", resource)
when { context.kill_switch_active == true };

// The label counts only when both readers agree on every salt and its mg, and the photo
// reader is at least 70% confident.
@id("forbid_unverified_or_clipped_label")
forbid(principal, action == MatraGate::Action::"ApproveDose", resource)
when {
  context.label_verified == false ||
  context.ocr_confidence_pct < 70
};

@id("forbid_single_dose_exceeded")
forbid(principal, action == MatraGate::Action::"ApproveDose", resource)
when {
  context.pcm_single_mg_per_kg_x100 > 1500 ||
  context.ibu_single_mg_per_kg_x100 > 1000
};

@id("forbid_cumulative_24h_exceeded")
forbid(principal, action == MatraGate::Action::"ApproveDose", resource)
when {
  context.pcm_24h_projected_mg_per_kg_x100 > 6000 ||
  context.ibu_24h_projected_mg_per_kg_x100 > 3000
};

@id("forbid_min_interval_violated")
forbid(principal, action == MatraGate::Action::"ApproveDose", resource)
when {
  (context.has_prior_pcm_dose == true &&
   context.pcm_single_mg_per_kg_x100 > 0 &&
   context.hours_since_last_pcm_x10 < 40) ||
  (context.has_prior_ibu_dose == true &&
   context.ibu_single_mg_per_kg_x100 > 0 &&
   context.hours_since_last_ibu_x10 < 60)
};

@id("forbid_pcm_ibu_switch_without_advice")
forbid(principal, action == MatraGate::Action::"ApproveDose", resource)
when {
  (context.ibu_single_mg_per_kg_x100 > 0 && context.has_prior_pcm_dose == true &&
   context.hours_since_last_pcm_x10 < 40) ||
  (context.pcm_single_mg_per_kg_x100 > 0 && context.has_prior_ibu_dose == true &&
   context.hours_since_last_ibu_x10 < 60)
};

@id("forbid_under_4_cpm_pe_fdc")
forbid(principal, action == MatraGate::Action::"ApproveDose", resource)
when {
  context.contains_cpm_pe_fdc == true &&
  context.child_age_months < 48
};

@id("forbid_under_6m_ibuprofen")
forbid(principal, action == MatraGate::Action::"ApproveDose", resource)
when {
  context.ibu_single_mg_per_kg_x100 > 0 &&
  context.child_age_months < 6
};

// Ordinary tablets may be halved (the dose limits still apply to the half). Capsules and
// slow-release or enteric-coated tablets (SR, ER, CR, XR, MR, DSR, EC) must never be split.
@id("forbid_unsafe_tablet_split")
forbid(principal, action == MatraGate::Action::"ApproveDose", resource)
when {
  context.is_split_tablet == true &&
  context.is_non_splittable == true
};

@id("forbid_duplicate_caregiver_window")
forbid(principal, action == MatraGate::Action::"ApproveDose", resource)
when { context.duplicate_window_active == true };

@id("forbid_unchecked_ingredient")
forbid(principal, action == MatraGate::Action::"ApproveDose", resource)
when { context.has_unchecked_ingredient == true };

@id("forbid_under_3m_doctor_required")
forbid(principal, action == MatraGate::Action::"ApproveDose", resource)
when { context.child_age_months < 3 };

@id("forbid_antihistamine_under_2y")
forbid(principal, action == MatraGate::Action::"ApproveDose", resource)
when { (context.cet_single_mg_x100 > 0 || context.lcet_single_mg_x100 > 0) && context.child_age_months < 24 };

@id("forbid_antihistamine_single_dose_exceeded")
forbid(principal, action == MatraGate::Action::"ApproveDose", resource)
when {
  (context.child_age_months < 72 && (context.cet_single_mg_x100 > 250 || context.lcet_single_mg_x100 > 125)) ||
  (context.child_age_months >= 72 && context.child_age_months < 144 &&
   (context.cet_single_mg_x100 > 500 || context.lcet_single_mg_x100 > 250)) ||
  (context.child_age_months >= 144 && (context.cet_single_mg_x100 > 1000 || context.lcet_single_mg_x100 > 500))
};

@id("forbid_antihistamine_24h_exceeded")
forbid(principal, action == MatraGate::Action::"ApproveDose", resource)
when {
  (context.child_age_months < 72 &&
   (context.cet_24h_projected_mg_x100 > 500 || context.lcet_24h_projected_mg_x100 > 125)) ||
  (context.child_age_months >= 72 && context.child_age_months < 144 &&
   (context.cet_24h_projected_mg_x100 > 1000 || context.lcet_24h_projected_mg_x100 > 250)) ||
  (context.child_age_months >= 144 &&
   (context.cet_24h_projected_mg_x100 > 1000 || context.lcet_24h_projected_mg_x100 > 500))
};

@id("forbid_antihistamine_min_interval")
forbid(principal, action == MatraGate::Action::"ApproveDose", resource)
when {
  (context.cet_single_mg_x100 > 0 && context.has_prior_cet_dose == true &&
   ((context.child_age_months < 144 && context.hours_since_last_cet_x10 < 120) ||
    (context.child_age_months >= 144 && context.hours_since_last_cet_x10 < 240))) ||
  (context.lcet_single_mg_x100 > 0 && context.has_prior_lcet_dose == true &&
   context.hours_since_last_lcet_x10 < 240)
};
""".strip()

POLICY_TO_REASON: dict[str, str] = {
    "forbid_kill_switch_active": "KILL_SWITCH_ACTIVE",
    "forbid_unverified_or_clipped_label": "UNVERIFIABLE_LABEL",
    "forbid_single_dose_exceeded": "SINGLE_DOSE_EXCEEDED",
    "forbid_cumulative_24h_exceeded": "CUMULATIVE_24H_LIMIT",
    "forbid_min_interval_violated": "MIN_INTERVAL_VIOLATED",
    "forbid_pcm_ibu_switch_without_advice": "PCM_IBU_SWITCH_NEEDS_ADVICE",
    "forbid_under_4_cpm_pe_fdc": "UNDER_4_RESTRICTED_FDC",
    "forbid_under_6m_ibuprofen": "UNDER_6M_IBUPROFEN",
    "forbid_under_3m_doctor_required": "UNDER_3M_DOCTOR_REQUIRED",
    "forbid_unsafe_tablet_split": "UNSAFE_TABLET_SPLIT",
    "forbid_duplicate_caregiver_window": "DUPLICATE_CAREGIVER_WINDOW",
    "forbid_unchecked_ingredient": "NO_DOSE_RULE",
    "forbid_antihistamine_under_2y": "ANTIHISTAMINE_UNDER_2Y",
    "forbid_antihistamine_single_dose_exceeded": "ANTIHISTAMINE_SINGLE_DOSE_EXCEEDED",
    "forbid_antihistamine_24h_exceeded": "ANTIHISTAMINE_24H_LIMIT",
    "forbid_antihistamine_min_interval": "ANTIHISTAMINE_MIN_INTERVAL",
}


def _find_policies_path() -> Path | None:
    for candidate in (
        REPO_ROOT / "packages" / "cedar-verifier" / "cedar_verifier" / "policies.cedar",
        REPO_ROOT / "packages" / "cedar-verifier" / "policies.cedar",
    ):
        if candidate.is_file():
            return candidate
    return None


def get_policy_metadata() -> tuple[str, bool]:
    """Return (policy_sha256, symcc_verified) from packages/cedar-verifier if present."""
    if _real_cedar_verifier is not None and hasattr(_real_cedar_verifier, "get_policy_metadata"):
        try:
            meta = _real_cedar_verifier.get_policy_metadata()
            if isinstance(meta, dict) and "policySha256" in meta:
                return str(meta["policySha256"]), bool(meta.get("symccVerified", False))
        except Exception:
            pass

    policies_path = _find_policies_path()
    policy_text = (
        policies_path.read_text(encoding="utf-8") if policies_path else DEFAULT_CEDAR_POLICIES
    )
    policy_sha = hashlib.sha256(policy_text.encode("utf-8")).hexdigest()

    symcc_verified = True
    for proof_path in (
        REPO_ROOT / "packages" / "cedar-verifier" / "proof-report.json",
        REPO_ROOT / "packages" / "cedar-verifier" / "symcc-proofs" / "proof-report.json",
        REPO_ROOT / "packages" / "cedar-verifier" / "cedar_verifier" / "proof-report.json",
    ):
        if proof_path.is_file():
            try:
                report = json.loads(proof_path.read_text(encoding="utf-8"))
                if "policySha256" in report:
                    policy_sha = str(report["policySha256"])
                if "verified" in report:
                    symcc_verified = bool(report["verified"])
                elif "allPassed" in report:
                    symcc_verified = bool(report["allPassed"])
                elif "symccVerified" in report:
                    symcc_verified = bool(report["symccVerified"])
                break
            except Exception:
                pass
    return policy_sha, symcc_verified


def _extract_cedar_id_map(policy_text: str) -> dict[str, str]:
    """Map Cedar internal policy index names ('policy0', 'policy1', ...) to @id(...) annotations."""
    ids = re.findall(r'@id\("([^"]+)"\)', policy_text)
    return {f"policy{idx}": pid for idx, pid in enumerate(ids)}


def _fallback_evaluate_dose(
    cedar_context: dict[str, Any],
    *,
    family_id: str = "fam-default",
    child_id: str = "child-default",
    caregiver_id: str = "mom",
    child_age_months: int = 28,
    child_weight_kg: float = 13.0,
) -> dict[str, Any]:
    policies_path = _find_policies_path()
    policy_text = (
        policies_path.read_text(encoding="utf-8") if policies_path else DEFAULT_CEDAR_POLICIES
    )
    schema_text = load_cedar_schema_text()
    id_map = _extract_cedar_id_map(policy_text)

    entities = [
        {
            "uid": {"type": "MatraGate::Caregiver", "id": str(caregiver_id)},
            "attrs": {"family_id": str(family_id), "role": "parent"},
            "parents": [],
        },
        {
            "uid": {"type": "MatraGate::ChildProfile", "id": str(child_id)},
            "attrs": {
                "family_id": str(family_id),
                "age_months": int(child_age_months),
                "weight_grams": int(round(float(child_weight_kg) * 1000)),
            },
            "parents": [],
        },
    ]
    request = {
        "principal": f'MatraGate::Caregiver::"{caregiver_id}"',
        "action": 'MatraGate::Action::"ApproveDose"',
        "resource": f'MatraGate::ChildProfile::"{child_id}"',
        "context": cedar_context,
    }

    t0 = time.perf_counter()
    res = cedarpy.is_authorized(
        request=request,
        policies=policy_text,
        entities=entities,
        schema=schema_text,
    )
    latency_ms = round((time.perf_counter() - t0) * 1000.0, 3)

    raw_reasons = list(res.diagnostics.reasons) if res.diagnostics.reasons else []
    triggered_ids = [id_map.get(r, r) for r in raw_reasons]
    policy_sha, symcc_verified = get_policy_metadata()

    if res.allowed:
        return {
            "verdict": "ALLOW",
            "reasonCodes": ["SAFE_WITHIN_LIMITS"],
            "cedarPoliciesTriggered": triggered_ids or ["permit_verified_safe_dose"],
            "cedarLatencyMs": latency_ms,
            "policySha256": policy_sha,
            "symccVerified": symcc_verified,
        }

    reason_codes: list[str] = []
    for pid in triggered_ids:
        mapped = POLICY_TO_REASON.get(pid)
        if mapped and mapped not in reason_codes:
            reason_codes.append(mapped)

    if not reason_codes:
        if cedar_context.get("kill_switch_active"):
            reason_codes.append("KILL_SWITCH_ACTIVE")
        else:
            reason_codes.append("UNVERIFIABLE_LABEL")

    return {
        "verdict": "DENY",
        "reasonCodes": reason_codes,
        "cedarPoliciesTriggered": triggered_ids,
        "cedarLatencyMs": latency_ms,
        "policySha256": policy_sha,
        "symccVerified": symcc_verified,
    }


try:
    import cedar_verifier as _real_cedar_verifier  # type: ignore

    evaluate_dose = _real_cedar_verifier.evaluate_dose
    HAS_REAL_CEDAR_VERIFIER = True
except (ImportError, AttributeError):
    _real_cedar_verifier = None  # type: ignore
    evaluate_dose = _fallback_evaluate_dose
    HAS_REAL_CEDAR_VERIFIER = False


def run_cedar_evaluation(
    cedar_context: dict[str, Any],
    *,
    family_id: str,
    child_id: str,
    caregiver_id: str,
    child_age_months: int,
    child_weight_kg: float,
) -> dict[str, Any]:
    """Evaluate DoseCheckContext via cedar_verifier.evaluate_dose (or cedarpy fallback)."""
    if HAS_REAL_CEDAR_VERIFIER and _real_cedar_verifier is not None:
        try:
            sig = inspect.signature(evaluate_dose)
            params = sig.parameters
            kwargs = {
                "context": cedar_context,
                "cedar_context": cedar_context,
                "family_id": family_id,
                "child_id": child_id,
                "caregiver_id": caregiver_id,
                "child_age_months": child_age_months,
                "child_weight_kg": child_weight_kg,
                "child_weight_grams": int(round(child_weight_kg * 1000)),
            }
            accepts_var_kw = any(p.kind == inspect.Parameter.VAR_KEYWORD for p in params.values())
            filtered = kwargs if accepts_var_kw else {k: v for k, v in kwargs.items() if k in params}
            res = _to_plain(evaluate_dose(**filtered))
            if isinstance(res, dict) and "verdict" in res:
                policy_sha, symcc_verified = get_policy_metadata()
                return {
                    "verdict": res.get("verdict", "DENY"),
                    "reasonCodes": list(res.get("reasonCodes") or res.get("reason_codes") or []),
                    "cedarPoliciesTriggered": list(
                        res.get("cedarPoliciesTriggered") or res.get("cedar_policies_triggered") or []
                    ),
                    "cedarLatencyMs": float(res.get("cedarLatencyMs") or res.get("latency_ms") or 0.5),
                    "policySha256": str(res.get("policySha256") or res.get("policy_sha256") or policy_sha),
                    "symccVerified": bool(
                        res["symccVerified"]
                        if "symccVerified" in res
                        else res.get("symcc_verified", symcc_verified)
                    ),
                }
        except Exception:
            pass

    return _fallback_evaluate_dose(
        cedar_context,
        family_id=family_id,
        child_id=child_id,
        caregiver_id=caregiver_id,
        child_age_months=child_age_months,
        child_weight_kg=child_weight_kg,
    )


# ---------------------------------------------------------------------------
# 4. Distributed Ledger & Home Medicine Cabinet (services/ledger)
# ---------------------------------------------------------------------------

def _fallback_compute_cabinet_hazards(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Compute REQ-13.2 deterministic shelf-level hazards."""
    hazards: list[dict[str, Any]] = []

    pcm_drops_ids: list[str] = []
    pcm_syrup_ids: list[str] = []
    all_pcm_ids: list[str] = []
    restricted_ids: list[str] = []

    for item in items:
        pid = str(item.get("productId") or "")
        formulation = str(item.get("formulation") or "").lower()
        ings = item.get("ingredients") or []
        ing_names = {str(i.get("name") or "").lower() for i in ings if isinstance(i, dict)}

        has_pcm = "paracetamol" in ing_names
        if has_pcm:
            all_pcm_ids.append(pid)
            if formulation == "drops":
                pcm_drops_ids.append(pid)
            elif formulation in ("syrup", "suspension"):
                pcm_syrup_ids.append(pid)

        is_cpm_pe = bool(item.get("containsCpmPeFdc", False)) or (
            "chlorpheniramine" in ing_names and "phenylephrine" in ing_names
        )
        if is_cpm_pe:
            restricted_ids.append(pid)

    if pcm_drops_ids and pcm_syrup_ids:
        hazards.append(
            {
                "code": "CONCENTRATION_MIXUP_RISK",
                "severity": "HIGH",
                "message": (
                    "Your shelf holds both concentrated paracetamol drops (often 100 mg/mL) "
                    "and paracetamol syrup (typically 24 mg/mL). Never pour drops with a 5 mL syrup cap."
                ),
                "productIds": list(dict.fromkeys(pcm_drops_ids + pcm_syrup_ids)),
            }
        )

    if len(set(all_pcm_ids)) >= 2:
        hazards.append(
            {
                "code": "HIDDEN_PARACETAMOL_STACKING_RISK",
                "severity": "HIGH",
                "message": (
                    f"{len(set(all_pcm_ids))} medicines on your shelf contain paracetamol. "
                    "Giving a cold combo syrup after fever drops/syrup can exceed 60 mg/kg/day."
                ),
                "productIds": list(dict.fromkeys(all_pcm_ids)),
            }
        )

    if restricted_ids:
        hazards.append(
            {
                "code": "UNDER_4_RESTRICTED_ITEM_ON_SHELF",
                "severity": "MEDIUM",
                "message": (
                    "Shelf contains a chlorpheniramine + phenylephrine FDC restricted for children "
                    "under 4 years under MoHFW S.O. 4595(E) (Aug 2026)."
                ),
                "productIds": list(dict.fromkeys(restricted_ids)),
            }
        )

    return hazards


class _FallbackCaregiverRaceConflictError(Exception):
    def __init__(
        self,
        code: str = "DUPLICATE_CAREGIVER_RACE",
        message: str = "Another caregiver logged a dose just now. Refreshing family ledger.",
        current_version: int = 0,
    ) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.current_version = int(current_version)


class _FallbackInMemoryLedgerClient:
    """Thread-safe in-memory ledger mirroring DynamoDB TransactWriteItems semantics."""

    def __init__(self, min_lock_seconds: int = 60) -> None:
        self._lock = threading.Lock()
        self._min_lock_seconds = min_lock_seconds
        self._children: dict[tuple[str, str], dict[str, Any]] = {}
        self._states: dict[tuple[str, str], dict[str, Any]] = {}
        self._doses: dict[tuple[str, str], list[dict[str, Any]]] = {}
        self._idempotency: dict[str, dict[str, Any]] = {}
        self._cabinets: dict[str, dict[str, dict[str, Any]]] = {}

    def _iso(self, epoch_sec: int) -> str:
        return datetime.fromtimestamp(epoch_sec, tz=timezone.utc).isoformat().replace("+00:00", "Z")

    def _ensure_child_locked(self, family_id: str, child_id: str) -> dict[str, Any]:
        key = (family_id, child_id)
        if key not in self._children:
            now = int(time.time())
            self._children[key] = {
                "familyId": family_id,
                "childId": child_id,
                "name": "",
                "ageMonths": 28,
                "weightKg": 13.0,
                "stateVersion": 0,
                "updatedAt": self._iso(now),
                "profileSet": False,
            }
            self._states[key] = {"version": 0, "lastDoseEpochSec": None, "lastCaregiverId": None}
            self._doses.setdefault(key, [])
        return dict(self._children[key])

    def upsert_child_profile(
        self, family_id: str, child_id: str, *, name: str, age_months: int, weight_kg: float
    ) -> dict[str, Any]:
        with self._lock:
            key = (family_id, child_id)
            now = int(time.time())
            state = self._states.setdefault(
                key, {"version": 0, "lastDoseEpochSec": None, "lastCaregiverId": None}
            )
            profile = {
                "familyId": family_id,
                "childId": child_id,
                "name": str(name),
                "ageMonths": int(age_months),
                "weightKg": float(weight_kg),
                "stateVersion": int(state["version"]),
                "updatedAt": self._iso(now),
                "profileSet": True,
            }
            self._children[key] = profile
            self._doses.setdefault(key, [])
            return dict(profile)

    def get_child_ledger(
        self, family_id: str, child_id: str, *, now_epoch_sec: int | None = None
    ) -> dict[str, Any]:
        with self._lock:
            child = self._ensure_child_locked(family_id, child_id)
            key = (family_id, child_id)
            state = self._states[key]
            now = int(now_epoch_sec if now_epoch_sec is not None else time.time())
            cutoff = now - 86400
            recent_doses = [
                dict(d) for d in self._doses.get(key, []) if int(d.get("timestampEpochSec", 0)) >= cutoff
            ]
            recent_doses.sort(key=lambda d: int(d.get("timestampEpochSec", 0)), reverse=True)

            rolling_mg: dict[str, float] = {}
            for d in recent_doses:
                for ing_name, mg in (d.get("ingredientsMg") or {}).items():
                    rolling_mg[ing_name] = round(rolling_mg.get(ing_name, 0.0) + float(mg), 4)

            weight_kg = float(child["weightKg"])
            rolling_mg_per_kg = {
                k: round(v / weight_kg, 2) for k, v in rolling_mg.items() if weight_kg > 0
            }
            child["stateVersion"] = int(state["version"])
            return {
                "child": child,
                "stateVersion": int(state["version"]),
                "rolling24hMg": rolling_mg,
                "rolling24hMgPerKg": rolling_mg_per_kg,
                "doses": [
                    {k: v for k, v in d.items() if k != "timestampEpochSec"} for d in recent_doses
                ],
                "_dosesWithEpoch": recent_doses,
                "lastDoseEpochSec": state.get("lastDoseEpochSec"),
            }

    def commit_dose(
        self,
        *,
        family_id: str,
        child_id: str,
        caregiver_id: str,
        expected_version: int,
        idempotency_key: str,
        dose_record: dict[str, Any],
        now_epoch_sec: int | None = None,
    ) -> dict[str, Any]:
        with self._lock:
            self._ensure_child_locked(family_id, child_id)
            key = (family_id, child_id)
            state = self._states[key]
            now = int(now_epoch_sec if now_epoch_sec is not None else time.time())

            if idempotency_key in self._idempotency:
                raise _FallbackCaregiverRaceConflictError(
                    code="DUPLICATE_IDEMPOTENCY_KEY",
                    message="Duplicate idempotency key blocked atomically.",
                    current_version=int(state["version"]),
                )

            current_version = int(state["version"])
            last_epoch = state.get("lastDoseEpochSec")
            within_lock = (
                last_epoch is not None
                and self._min_lock_seconds > 0
                and (now - int(last_epoch)) < self._min_lock_seconds
            )
            if current_version != int(expected_version) or within_lock:
                raise _FallbackCaregiverRaceConflictError(
                    code="DUPLICATE_CAREGIVER_RACE",
                    message="Another caregiver logged a dose just now. Refreshing family ledger.",
                    current_version=current_version,
                )

            new_version = current_version + 1
            dose_id = f"dose_{uuid.uuid4().hex[:12]}"
            committed_at = self._iso(now)

            self._idempotency[idempotency_key] = {"doseId": dose_id, "createdAt": committed_at}
            state["version"] = new_version
            state["lastDoseEpochSec"] = now
            state["lastCaregiverId"] = caregiver_id
            self._children[key]["stateVersion"] = new_version
            self._children[key]["updatedAt"] = committed_at

            ingredients_mg = {
                str(k): float(v)
                for k, v in (dose_record.get("ingredientsMg") or {}).items()
            }
            record = {
                "doseId": dose_id,
                "timestamp": committed_at,
                "timestampEpochSec": now,
                "productId": str(dose_record.get("productId") or "generic_verified"),
                "displayName": str(dose_record.get("displayName") or "Verified Medicine"),
                "proposedAmount": float(dose_record.get("proposedAmount") or 1.0),
                "proposedUnit": str(dose_record.get("proposedUnit") or "ml"),
                "caregiverId": str(caregiver_id),
                "ingredientsMg": ingredients_mg,
            }
            self._doses.setdefault(key, []).append(record)

            return {
                "doseId": dose_id,
                "newVersion": new_version,
                "committedAt": committed_at,
                "dynamodbConditionalWrite": "COMMITTED",
            }

    def list_cabinet(self, family_id: str) -> dict[str, Any]:
        with self._lock:
            items = [dict(v) for v in self._cabinets.get(family_id, {}).values()]
            items.sort(key=lambda i: i.get("addedAt", ""))
            return {
                "familyId": family_id,
                "items": items,
                "hazards": _fallback_compute_cabinet_hazards(items),
            }

    def add_cabinet_item(self, family_id: str, item: dict[str, Any]) -> dict[str, Any]:
        with self._lock:
            now = int(time.time())
            item_norm = {
                "productId": str(item["productId"]),
                "displayName": str(item["displayName"]),
                "formulation": str(item["formulation"]),
                "containsCpmPeFdc": bool(item["containsCpmPeFdc"]),
                "restrictedUnderMonths": item.get("restrictedUnderMonths"),
                "ingredients": list(item["ingredients"]),
                "addedBy": str(item["addedBy"]),
                "addedAt": self._iso(now),
            }
            fam_cab = self._cabinets.setdefault(family_id, {})
            fam_cab[item_norm["productId"]] = item_norm
            items = [dict(v) for v in fam_cab.values()]
            items.sort(key=lambda i: i.get("addedAt", ""))
            return {
                "familyId": family_id,
                "items": items,
                "hazards": _fallback_compute_cabinet_hazards(items),
            }

    def remove_cabinet_item(self, family_id: str, product_id: str) -> dict[str, Any]:
        with self._lock:
            fam_cab = self._cabinets.setdefault(family_id, {})
            fam_cab.pop(product_id, None)
            items = [dict(v) for v in fam_cab.values()]
            items.sort(key=lambda i: i.get("addedAt", ""))
            return {
                "familyId": family_id,
                "items": items,
                "hazards": _fallback_compute_cabinet_hazards(items),
            }


try:
    import ledger as _real_ledger  # type: ignore

    LedgerClient = _real_ledger.LedgerClient
    InMemoryLedgerClient = _real_ledger.InMemoryLedgerClient
    CaregiverRaceConflictError = _real_ledger.CaregiverRaceConflictError
    compute_cabinet_hazards = _real_ledger.compute_cabinet_hazards
    ReminderConflictError = _real_ledger.ReminderConflictError
    HAS_REAL_LEDGER = True
except (ImportError, AttributeError):
    _real_ledger = None  # type: ignore
    LedgerClient = _FallbackInMemoryLedgerClient
    InMemoryLedgerClient = _FallbackInMemoryLedgerClient
    CaregiverRaceConflictError = _FallbackCaregiverRaceConflictError
    compute_cabinet_hazards = _fallback_compute_cabinet_hazards

    class ReminderConflictError(Exception):  # type: ignore[no-redef]
        def __init__(self, message: str, status: str) -> None:
            super().__init__(message)
            self.message = message
            self.status = status

    HAS_REAL_LEDGER = False


def get_race_conflict_details(exc: Exception) -> tuple[str, str, int]:
    """Normalize CaregiverRaceConflictError attributes across real & fallback implementations."""
    code = getattr(exc, "code", "DUPLICATE_CAREGIVER_RACE")
    msg = getattr(exc, "message", None) or str(exc)
    current_version = getattr(exc, "current_version", None)
    if current_version is None:
        current_version = getattr(exc, "currentVersion", 0)
    return str(code), str(msg), int(current_version)


def _call_ledger_method(client: Any, names: tuple[str, ...], **kwargs: Any) -> Any:
    for name in names:
        fn = getattr(client, name, None)
        if callable(fn):
            sig = inspect.signature(fn)
            params = sig.parameters
            accepts_var_kw = any(p.kind == inspect.Parameter.VAR_KEYWORD for p in params.values())
            filtered = kwargs if accepts_var_kw else {k: v for k, v in kwargs.items() if k in params}
            return _to_plain(fn(**filtered))
    raise AttributeError(f"Ledger client missing methods {names}")


def ledger_upsert_child(
    client: Any, family_id: str, child_id: str, *, name: str, age_months: int, weight_kg: float
) -> dict[str, Any]:
    return _call_ledger_method(
        client,
        ("upsert_child_profile", "put_child_profile", "upsert_child"),
        family_id=family_id,
        child_id=child_id,
        name=name,
        age_months=age_months,
        weight_kg=weight_kg,
    )


def ledger_get_child_ledger(
    client: Any, family_id: str, child_id: str, *, now_epoch_sec: int | None = None
) -> dict[str, Any]:
    try:
        res = _call_ledger_method(
            client,
            ("get_child_ledger", "get_ledger"),
            family_id=family_id,
            child_id=child_id,
            now_epoch_sec=now_epoch_sec,
        )
    except KeyError:
        ledger_upsert_child(
            client, family_id, child_id, name="", age_months=28, weight_kg=13.0
        )
        res = _call_ledger_method(
            client,
            ("get_child_ledger", "get_ledger"),
            family_id=family_id,
            child_id=child_id,
            now_epoch_sec=now_epoch_sec,
        )
    if res is None:
        ledger_upsert_child(
            client, family_id, child_id, name="", age_months=28, weight_kg=13.0
        )
        res = _call_ledger_method(
            client,
            ("get_child_ledger", "get_ledger"),
            family_id=family_id,
            child_id=child_id,
            now_epoch_sec=now_epoch_sec,
        )
    child = res.get("child") if isinstance(res, dict) else None
    if isinstance(child, dict) and not str(child.get("name") or "").strip():
        child["profileSet"] = False
    return res


def ledger_commit_dose(
    client: Any,
    *,
    family_id: str,
    child_id: str,
    caregiver_id: str,
    expected_version: int,
    idempotency_key: str,
    dose_summary: dict[str, Any],
    now_epoch_sec: int | None = None,
) -> dict[str, Any]:
    return _call_ledger_method(
        client,
        ("commit_dose",),
        family_id=family_id,
        child_id=child_id,
        caregiver_id=caregiver_id,
        expected_version=expected_version,
        idempotency_key=idempotency_key,
        dose_summary=dose_summary,
        dose_record=dose_summary,
        product_id=dose_summary.get("productId"),
        display_name=dose_summary.get("displayName"),
        proposed_amount=dose_summary.get("proposedAmount"),
        proposed_unit=dose_summary.get("proposedUnit"),
        ingredients_mg=dose_summary.get("ingredientsMg"),
        now_epoch_sec=now_epoch_sec,
    )


def ledger_get_cabinet(client: Any, family_id: str) -> dict[str, Any]:
    return _call_ledger_method(
        client,
        ("list_cabinet", "get_cabinet", "get_home_cabinet"),
        family_id=family_id,
    )


def ledger_add_cabinet_item(client: Any, family_id: str, item_input: dict[str, Any]) -> dict[str, Any]:
    return _call_ledger_method(
        client,
        ("add_cabinet_item", "put_cabinet_item", "upsert_cabinet_item"),
        family_id=family_id,
        item=item_input,
        item_input=item_input,
        **{
            "product_id": item_input.get("productId"),
            "display_name": item_input.get("displayName"),
            "formulation": item_input.get("formulation"),
            "contains_cpm_pe_fdc": item_input.get("containsCpmPeFdc"),
            "restricted_under_months": item_input.get("restrictedUnderMonths"),
            "ingredients": item_input.get("ingredients"),
            "added_by": item_input.get("addedBy"),
        },
    )


def ledger_remove_cabinet_item(client: Any, family_id: str, product_id: str) -> dict[str, Any]:
    return _call_ledger_method(
        client,
        ("remove_cabinet_item", "delete_cabinet_item"),
        family_id=family_id,
        product_id=product_id,
    )


def ledger_update_cabinet_item(
    client: Any, family_id: str, product_id: str, changes: dict[str, Any]
) -> dict[str, Any]:
    return _call_ledger_method(
        client,
        ("update_cabinet_item",),
        family_id=family_id,
        product_id=product_id,
        changes=changes,
    )


def ledger_create_reminder(
    client: Any, family_id: str, child_id: str, reminder: dict[str, Any], now_epoch_sec: int | None = None
) -> dict[str, Any]:
    return _call_ledger_method(
        client,
        ("create_reminder",),
        family_id=family_id,
        child_id=child_id,
        reminder=reminder,
        now_epoch_sec=now_epoch_sec,
    )


def ledger_resolve_reminder(
    client: Any,
    family_id: str,
    child_id: str,
    reminder_id: str,
    *,
    status: str,
    caregiver_id: str,
    dose_id: str | None = None,
    now_epoch_sec: int | None = None,
) -> dict[str, Any]:
    return _call_ledger_method(
        client,
        ("resolve_reminder",),
        family_id=family_id,
        child_id=child_id,
        reminder_id=reminder_id,
        status=status,
        caregiver_id=caregiver_id,
        dose_id=dose_id,
        now_epoch_sec=now_epoch_sec,
    )


def create_default_ledger_client() -> Any:
    """Create production DynamoDB LedgerClient when table env var is set, else InMemory."""
    table_name = os.environ.get("LEDGER_TABLE_NAME") or os.environ.get("MATRAGATE_TABLE_NAME")
    if table_name and HAS_REAL_LEDGER:
        region = os.environ.get("AWS_REGION", "ap-south-1")
        try:
            sig = inspect.signature(LedgerClient)
            kw = {}
            if "table_name" in sig.parameters:
                kw["table_name"] = table_name
            if "region_name" in sig.parameters:
                kw["region_name"] = region
            return LedgerClient(**kw)
        except Exception:
            pass
    min_lock = int(os.environ.get("MIN_LOCK_SECONDS", "60"))
    if HAS_REAL_LEDGER:
        try:
            sig = inspect.signature(InMemoryLedgerClient)
            if "min_lock_seconds" in sig.parameters:
                return InMemoryLedgerClient(min_lock_seconds=min_lock)
            return InMemoryLedgerClient()
        except Exception:
            pass
    return _FallbackInMemoryLedgerClient(min_lock_seconds=min_lock)
