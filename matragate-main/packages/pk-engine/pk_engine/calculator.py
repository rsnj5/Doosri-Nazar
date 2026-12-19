"""Deterministic Fixed-Point Pharmacokinetic Engine (REQ-01, REQ-02, REQ-03, REQ-08)."""

from __future__ import annotations

from datetime import datetime
from decimal import Decimal, ROUND_CEILING, localcontext
from typing import Any

from .antihistamines import ANTIHISTAMINES, antihistamine_context

PCM_SINGLE_CAP_MG_PER_KG = 15.0
PCM_24H_CAP_MG_PER_KG = 60.0
IBU_SINGLE_CAP_MG_PER_KG = 10.0
IBU_24H_CAP_MG_PER_KG = 30.0
PCM_MIN_INTERVAL_HOURS = 4.0
IBU_MIN_INTERVAL_HOURS = 6.0
ROLLING_WINDOW_SECONDS = 86400
DEFAULT_NO_PRIOR_PCM_HOURS_X10 = 240
DEFAULT_NO_PRIOR_DOSE_HOURS_X10 = 240

# Weight-based limits stop scaling at the adult maximum, so a heavy child is never allowed
# more than an adult: paracetamol 1000 mg/dose and 4000 mg/day (15 and 60 mg/kg reach these
# at 66.7 kg), ibuprofen 400 mg/dose and 1200 mg/day (10 and 30 mg/kg reach these at 40 kg).
PCM_ADULT_MAX_SINGLE_MG = 1000
PCM_ADULT_MAX_24H_MG = 4000
IBU_ADULT_MAX_SINGLE_MG = 400
IBU_ADULT_MAX_24H_MG = 1200

# Only these ingredients have dose rules. Any other active ingredient in a proposed dose is
# reported as "not checked" and the dose is refused (never passed silently).
DOSE_RULED_INGREDIENTS = frozenset({"paracetamol", "ibuprofen"}) | ANTIHISTAMINES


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


def ceil_mg_per_kg_x100_capped(
    dose_mg: float | int | Decimal,
    weight_kg: float | int | Decimal,
    *,
    cap_mg_per_kg: float | int | Decimal,
    adult_max_mg: float | int | Decimal,
) -> int:
    """mg/kg * 100 using a dosing weight capped where cap_mg_per_kg reaches the adult maximum.

    Equivalent to ceil(max(dose*100/weight, dose*100*cap/adult_max)): the second term is the
    dose expressed against the heaviest weight the per-kg rule applies to.
    """
    by_weight = ceil_mg_per_kg_x100(dose_mg, weight_kg)
    dose_d = _to_decimal(dose_mg)
    if dose_d == 0:
        return by_weight
    with localcontext() as ctx:
        ctx.prec = 50
        ctx.rounding = ROUND_CEILING
        scaled = (dose_d * Decimal("100") * _to_decimal(cap_mg_per_kg)) / _to_decimal(adult_max_mg)
        by_adult_max = int(scaled.to_integral_value(rounding=ROUND_CEILING))
    return max(by_weight, by_adult_max)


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
    last_ibu_epoch: int | None = None
    antihistamine_prior: list[tuple[int, dict[str, Decimal]]] = []

    for dose in prior_24h_doses or []:
        ts = _parse_dose_epoch_sec(dose)
        if not (window_start <= ts <= now_sec):
            continue
        ing_map = dose.get("ingredientsMg") or {}
        antihistamine_prior.append(
            (ts, {name: _extract_ingredient_mg(ing_map, name) for name in ANTIHISTAMINES})
        )
        dose_pcm = _extract_ingredient_mg(ing_map, "paracetamol")
        dose_ibu = _extract_ingredient_mg(ing_map, "ibuprofen")

        prior_pcm_mg += dose_pcm
        prior_ibu_mg += dose_ibu

        if dose_pcm > 0:
            if last_pcm_epoch is None or ts > last_pcm_epoch:
                last_pcm_epoch = ts
        if dose_ibu > 0:
            if last_ibu_epoch is None or ts > last_ibu_epoch:
                last_ibu_epoch = ts

    pcm_single_x100 = ceil_mg_per_kg_x100_capped(
        proposed_pcm_mg, weight_d,
        cap_mg_per_kg=PCM_SINGLE_CAP_MG_PER_KG, adult_max_mg=PCM_ADULT_MAX_SINGLE_MG,
    )
    pcm_24h_x100 = ceil_mg_per_kg_x100_capped(
        prior_pcm_mg + proposed_pcm_mg, weight_d,
        cap_mg_per_kg=PCM_24H_CAP_MG_PER_KG, adult_max_mg=PCM_ADULT_MAX_24H_MG,
    )
    ibu_single_x100 = ceil_mg_per_kg_x100_capped(
        proposed_ibu_mg, weight_d,
        cap_mg_per_kg=IBU_SINGLE_CAP_MG_PER_KG, adult_max_mg=IBU_ADULT_MAX_SINGLE_MG,
    )
    ibu_24h_x100 = ceil_mg_per_kg_x100_capped(
        prior_ibu_mg + proposed_ibu_mg, weight_d,
        cap_mg_per_kg=IBU_24H_CAP_MG_PER_KG, adult_max_mg=IBU_ADULT_MAX_24H_MG,
    )

    unchecked_ingredients = sorted(
        str(name).strip().lower()
        for name, amount in (proposed_ingredients_mg or {}).items()
        if _to_decimal(amount) > 0 and str(name).strip().lower() not in DOSE_RULED_INGREDIENTS
    )

    ah_context, ah_summary = antihistamine_context(
        age_months,
        {name: _extract_ingredient_mg(proposed_ingredients_mg or {}, name) for name in ANTIHISTAMINES},
        antihistamine_prior,
        now_sec,
    )

    has_prior_pcm_dose = last_pcm_epoch is not None
    if has_prior_pcm_dose:
        assert last_pcm_epoch is not None
        hours_since_last_pcm_x10 = floor_hours_x10(now_sec - last_pcm_epoch)
        hours_since_last_pcm: float | None = hours_since_last_pcm_x10 / 10.0
    else:
        hours_since_last_pcm_x10 = DEFAULT_NO_PRIOR_PCM_HOURS_X10
        hours_since_last_pcm = None

    has_prior_ibu_dose = last_ibu_epoch is not None
    if last_ibu_epoch is not None:
        hours_since_last_ibu_x10 = floor_hours_x10(now_sec - last_ibu_epoch)
        hours_since_last_ibu: float | None = hours_since_last_ibu_x10 / 10.0
    else:
        hours_since_last_ibu_x10 = DEFAULT_NO_PRIOR_DOSE_HOURS_X10
        hours_since_last_ibu = None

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
        "has_prior_ibu_dose": has_prior_ibu_dose,
        "hours_since_last_ibu_x10": hours_since_last_ibu_x10,
        "has_unchecked_ingredient": bool(unchecked_ingredients),
        "contains_cpm_pe_fdc": bool(contains_cpm_pe_fdc),
        "is_split_tablet": bool(is_split_tablet),
        "is_non_splittable": bool(is_non_splittable),
        "duplicate_window_active": bool(duplicate_window_active),
        **ah_context,
    }

    pk_summary: dict[str, Any] = {
        "childWeightKg": float(child_weight_kg),
        "childAgeMonths": age_months,
        "pcmSingleMgPerKg": pcm_single_x100 / 100.0,
        "pcm24hProjectedMgPerKg": pcm_24h_x100 / 100.0,
        "pcmSingleCapMgPerKg": PCM_SINGLE_CAP_MG_PER_KG,
        "pcm24hCapMgPerKg": PCM_24H_CAP_MG_PER_KG,
        "hoursSinceLastPcm": hours_since_last_pcm,
        "ibuSingleMgPerKg": ibu_single_x100 / 100.0,
        "ibu24hProjectedMgPerKg": ibu_24h_x100 / 100.0,
        "ibuSingleCapMgPerKg": IBU_SINGLE_CAP_MG_PER_KG,
        "ibu24hCapMgPerKg": IBU_24H_CAP_MG_PER_KG,
        "hoursSinceLastIbu": hours_since_last_ibu,
        "uncheckedIngredients": unchecked_ingredients,
        "antihistamines": ah_summary,
        "cedarContext": cedar_context,
    }

    return {
        "pkSummary": pk_summary,
        "cedarContext": cedar_context,
    }
