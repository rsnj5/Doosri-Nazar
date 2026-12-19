"""Deterministic Fixed-Point Pharmacokinetic Engine (REQ-01, REQ-02, REQ-03, REQ-08)."""

from __future__ import annotations

from datetime import datetime
from decimal import Decimal, ROUND_CEILING, localcontext
from typing import Any

PCM_SINGLE_CAP_MG_PER_KG = 15.0
PCM_24H_CAP_MG_PER_KG = 60.0
ROLLING_WINDOW_SECONDS = 86400
DEFAULT_NO_PRIOR_PCM_HOURS_X10 = 240


def _to_decimal(value: float | int | str | Decimal) -> Decimal:
    if isinstance(value, Decimal):
        return value
    return Decimal(str(value))


def ceil_mg_per_kg_x100(
    dose_mg: float | int | Decimal,
    weight_kg: float | int | Decimal,
) -> int:
    """Compute ceil((dose_mg * 100) / weight_kg) using Decimal ROUND_CEILING (no IEEE float drift)."""
    dose_d = _to_decimal(dose_mg)
    weight_d = _to_decimal(weight_kg)
    if weight_d <= 0:
        raise ValueError(f"child_weight_kg must be > 0, got {weight_kg!r}")
    if dose_d < 0:
        raise ValueError(f"dose_mg must be >= 0, got {dose_mg!r}")
    if dose_d == 0:
        return 0
    with localcontext() as ctx:
        ctx.prec = 50
        ctx.rounding = ROUND_CEILING
        scaled = (dose_d * Decimal("100")) / weight_d
        return int(scaled.to_integral_value(rounding=ROUND_CEILING))


def floor_hours_x10(elapsed_seconds: int | float) -> int:
    """Compute fail-safe floor((elapsed_seconds * 10) / 3600) as integer."""
    sec = int(elapsed_seconds)
    if sec < 0:
        raise ValueError(f"elapsed_seconds must be >= 0, got {elapsed_seconds!r}")
    return (sec * 10) // 3600


def _parse_dose_epoch_sec(dose: dict[str, Any]) -> int:
    if "timestampEpochSec" in dose and dose["timestampEpochSec"] is not None:
        return int(dose["timestampEpochSec"])
    if "timestamp" in dose and dose["timestamp"]:
        ts = str(dose["timestamp"]).replace("Z", "+00:00")
        return int(datetime.fromisoformat(ts).timestamp())
    raise KeyError("Dose record missing timestampEpochSec")


def _extract_ingredient_mg(ingredients_mg: dict[str, Any], target: str) -> Decimal:
    for key, val in ingredients_mg.items():
        if str(key).strip().lower() == target:
            dec = _to_decimal(val)
            if dec < 0:
                raise ValueError(f"Ingredient {target} amount cannot be negative: {val!r}")
            return dec
    return Decimal("0")


def compute_pk_and_context(
    child_age_months: int,
    child_weight_kg: float,
    proposed_ingredients_mg: dict[str, float],
    prior_24h_doses: list[dict[str, Any]],
    now_epoch_sec: int,
    *,
    label_verified: bool,
    ocr_confidence_pct: int,
    kill_switch_active: bool,
    contains_cpm_pe_fdc: bool,
    is_split_tablet: bool,
    is_non_splittable: bool,
    duplicate_window_active: bool,
) -> dict[str, Any]:
    """Compute deterministic fixed-point PK metrics and Cedar DoseCheckContext."""
    age_months = int(child_age_months)
    if not (0 <= age_months <= 216):
        raise ValueError(f"child_age_months must be in [0, 216], got {age_months}")

    weight_d = _to_decimal(child_weight_kg)
    if weight_d <= 0:
        raise ValueError(f"child_weight_kg must be > 0, got {child_weight_kg}")

    confidence = int(ocr_confidence_pct)
    if not (0 <= confidence <= 100):
        raise ValueError(f"ocr_confidence_pct must be in [0, 100], got {confidence}")

    now_sec = int(now_epoch_sec)
    window_start = now_sec - ROLLING_WINDOW_SECONDS

    proposed_pcm_mg = _extract_ingredient_mg(proposed_ingredients_mg or {}, "paracetamol")
    proposed_ibu_mg = _extract_ingredient_mg(proposed_ingredients_mg or {}, "ibuprofen")

    prior_pcm_mg = Decimal("0")
    prior_ibu_mg = Decimal("0")
    last_pcm_epoch: int | None = None

    for dose in prior_24h_doses or []:
        ts = _parse_dose_epoch_sec(dose)
        if not (window_start <= ts <= now_sec):
            continue
        ing_map = dose.get("ingredientsMg") or {}
        dose_pcm = _extract_ingredient_mg(ing_map, "paracetamol")
        dose_ibu = _extract_ingredient_mg(ing_map, "ibuprofen")

        prior_pcm_mg += dose_pcm
        prior_ibu_mg += dose_ibu

        if dose_pcm > 0:
            if last_pcm_epoch is None or ts > last_pcm_epoch:
                last_pcm_epoch = ts

    pcm_single_x100 = ceil_mg_per_kg_x100(proposed_pcm_mg, weight_d)
    pcm_24h_x100 = ceil_mg_per_kg_x100(prior_pcm_mg + proposed_pcm_mg, weight_d)
    ibu_single_x100 = ceil_mg_per_kg_x100(proposed_ibu_mg, weight_d)
    ibu_24h_x100 = ceil_mg_per_kg_x100(prior_ibu_mg + proposed_ibu_mg, weight_d)

    has_prior_pcm_dose = last_pcm_epoch is not None
    if has_prior_pcm_dose:
        assert last_pcm_epoch is not None
        hours_since_last_pcm_x10 = floor_hours_x10(now_sec - last_pcm_epoch)
        hours_since_last_pcm: float | None = hours_since_last_pcm_x10 / 10.0
    else:
        hours_since_last_pcm_x10 = DEFAULT_NO_PRIOR_PCM_HOURS_X10
        hours_since_last_pcm = None

    cedar_context: dict[str, Any] = {
        "label_verified": bool(label_verified),
        "ocr_confidence_pct": confidence,
        "kill_switch_active": bool(kill_switch_active),
        "child_age_months": age_months,
        "pcm_single_mg_per_kg_x100": pcm_single_x100,
        "pcm_24h_projected_mg_per_kg_x100": pcm_24h_x100,
        "ibu_single_mg_per_kg_x100": ibu_single_x100,
        "ibu_24h_projected_mg_per_kg_x100": ibu_24h_x100,
        "has_prior_pcm_dose": has_prior_pcm_dose,
        "hours_since_last_pcm_x10": hours_since_last_pcm_x10,
        "contains_cpm_pe_fdc": bool(contains_cpm_pe_fdc),
        "is_split_tablet": bool(is_split_tablet),
        "is_non_splittable": bool(is_non_splittable),
        "duplicate_window_active": bool(duplicate_window_active),
    }

    pk_summary: dict[str, Any] = {
        "childWeightKg": float(child_weight_kg),
        "childAgeMonths": age_months,
        "pcmSingleMgPerKg": pcm_single_x100 / 100.0,
        "pcm24hProjectedMgPerKg": pcm_24h_x100 / 100.0,
        "pcmSingleCapMgPerKg": PCM_SINGLE_CAP_MG_PER_KG,
        "pcm24hCapMgPerKg": PCM_24H_CAP_MG_PER_KG,
        "hoursSinceLastPcm": hours_since_last_pcm,
        "cedarContext": cedar_context,
    }

    return {
        "pkSummary": pk_summary,
        "cedarContext": cedar_context,
    }
