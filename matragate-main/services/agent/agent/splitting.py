"""Which solid medicines must never be split (REQ-06)."""

from __future__ import annotations

import re

# Capsules and modified-release or enteric-coated tablets release the drug over time or protect
# it from stomach acid; halving them can dump the whole dose at once or destroy it.
_MUST_NOT_SPLIT_RE = re.compile(
    r"\b(?:capsules?|caps?|sr|er|cr|xr|xl|mr|dr|dsr|ec|retard|sustained|extended|controlled|"
    r"modified|delayed|prolonged|enteric)\b",
    re.IGNORECASE,
)


def must_not_split(brand_name: str, formulation: str) -> bool:
    """True for capsules and slow-release or enteric-coated tablets, and for cut strips."""
    if formulation == "cut_blister":
        return True
    return bool(_MUST_NOT_SPLIT_RE.search(brand_name or ""))
