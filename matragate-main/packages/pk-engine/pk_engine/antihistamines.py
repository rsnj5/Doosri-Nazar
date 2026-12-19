"""Age-banded label limits for cetirizine and levocetirizine (REQ-17).

These antihistamines are dosed by age band, not by weight. Every number below is
taken from a published product label. Where the US and UK/EU labels differ, the
STRICTER value is used (fail closed), so no dose is passed that any of the
labels below would not allow:

Cetirizine (oral solution 1 mg/mL, 10 mg tablets)
  - US OTC Children's Zyrtec (FDA label NDA 022155): under 2 years ask a doctor;
    2 to under 6 years 2.5 mg, up to 5 mg once daily or 2.5 mg every 12 hours,
    no more than 5 mg in 24 hours; 6 years and over 5-10 mg once daily, no more
    than 10 mg in 24 hours.
  - UK SmPC (eMC, cetirizine 1 mg/mL oral solution): 2-6 years 2.5 mg twice
    daily; 6-12 years 5 mg twice daily; 12 years and over 10 mg once daily.
  Used: under 24 months refused (ask a doctor); 24-71 months 2.5 mg per dose,
  5 mg per 24 h, 12 h gap; 72-143 months 5 mg per dose, 10 mg per 24 h, 12 h gap;
  144 months and over 10 mg per dose, 10 mg per 24 h, 24 h gap (once daily).

Levocetirizine (oral solution 0.5 mg/mL, 5 mg tablets)
  - UK SmPC (Xyzal 0.5 mg/mL): not supported under 2 years; 2-6 years 1.25 mg
    twice daily; 6-12 years 5 mg once daily; 12 years and over 5 mg once daily.
  - US prescribing information (DailyMed): 6 months-5 years 1.25 mg once daily;
    6-11 years 2.5 mg once daily; 12 years and over 5 mg once daily.
  Used: under 24 months refused (ask a doctor); 24-71 months 1.25 mg per dose and
  per 24 h; 72-143 months 2.5 mg per dose and per 24 h; 144 months and over 5 mg
  per dose and per 24 h; 24 h gap (once daily) at every age.

The same thresholds are written in policies.cedar and proved by SymCC (T12-T15).
"""

from __future__ import annotations

from dataclasses import dataclass
from decimal import Decimal, ROUND_CEILING
from typing import Any, Iterable

ANTIHISTAMINE_MIN_AGE_MONTHS = 24
DEFAULT_NO_PRIOR_HOURS_X10 = 240


@dataclass(frozen=True)
class AgeBand:
    min_months: int
    max_months_exclusive: int
    single_max_mg: Decimal
    max_24h_mg: Decimal
    min_gap_hours: int


ANTIHISTAMINE_BANDS: dict[str, tuple[AgeBand, ...]] = {
    "cetirizine": (
        AgeBand(24, 72, Decimal("2.5"), Decimal("5"), 12),
        AgeBand(72, 144, Decimal("5"), Decimal("10"), 12),
        AgeBand(144, 217, Decimal("10"), Decimal("10"), 24),
    ),
    "levocetirizine": (
        AgeBand(24, 72, Decimal("1.25"), Decimal("1.25"), 24),
        AgeBand(72, 144, Decimal("2.5"), Decimal("2.5"), 24),
        AgeBand(144, 217, Decimal("5"), Decimal("5"), 24),
    ),
}

# Cedar context field prefix per ingredient.
CONTEXT_PREFIX = {"cetirizine": "cet", "levocetirizine": "lcet"}

ANTIHISTAMINES = frozenset(ANTIHISTAMINE_BANDS)


def band_for(ingredient: str, age_months: int) -> AgeBand | None:
    for band in ANTIHISTAMINE_BANDS[ingredient]:
        if band.min_months <= int(age_months) < band.max_months_exclusive:
            return band
    return None


def min_gap_seconds(ingredient: str, age_months: int | None) -> int:
    """Minimum gap for reminders and 'next eligible' times; 24 h when the age is unknown."""
    if age_months is None:
        return 24 * 3600
    band = band_for(ingredient, age_months)
    return (band.min_gap_hours if band else 24) * 3600


def _mg_x100(mg: Decimal) -> int:
    if mg <= 0:
        return 0
    return int((mg * Decimal("100")).to_integral_value(rounding=ROUND_CEILING))


def antihistamine_context(
    age_months: int,
    proposed_mg: dict[str, Decimal],
    prior_doses: Iterable[tuple[int, dict[str, Decimal]]],
    now_epoch_sec: int,
) -> tuple[dict[str, Any], dict[str, Any]]:
    """Return (Cedar context fields, pkSummary['antihistamines']).

    prior_doses holds (epoch seconds, {ingredient: mg}) for doses already inside the
    rolling 24 h window.
    """
    prior = list(prior_doses)
    context: dict[str, Any] = {}
    summary: dict[str, Any] = {}
    for ingredient, prefix in CONTEXT_PREFIX.items():
        proposed = proposed_mg.get(ingredient, Decimal("0"))
        prior_total = Decimal("0")
        last: int | None = None
        for ts, ing_map in prior:
            amount = ing_map.get(ingredient, Decimal("0"))
            if amount > 0:
                prior_total += amount
                last = ts if last is None or ts > last else last
        hours_x10 = (
            (max(0, int(now_epoch_sec) - last) * 10) // 3600 if last is not None else DEFAULT_NO_PRIOR_HOURS_X10
        )
        context[f"{prefix}_single_mg_x100"] = _mg_x100(proposed)
        context[f"{prefix}_24h_projected_mg_x100"] = _mg_x100(prior_total + proposed)
        context[f"has_prior_{prefix}_dose"] = last is not None
        context[f"hours_since_last_{prefix}_x10"] = hours_x10
        if proposed > 0 or last is not None:
            band = band_for(ingredient, age_months)
            summary[ingredient] = {
                "singleMg": float(proposed),
                "projected24hMg": float(prior_total + proposed),
                "singleMaxMg": float(band.single_max_mg) if band else None,
                "max24hMg": float(band.max_24h_mg) if band else None,
                "minGapHours": band.min_gap_hours if band else None,
                "hoursSinceLast": hours_x10 / 10.0 if last is not None else None,
                "notBelowAgeMonths": ANTIHISTAMINE_MIN_AGE_MONTHS,
            }
    return context, summary
