"""Expiry and pack-size reading for cabinet items (REQ-13).

Expiry follows "AI proposes, formal math decides": Nova reads the expiry (robust to odd
layouts), and the value is kept only if that same month and year are literally printed in
the Textract text. A regex parser over Textract is the fallback when Nova returns nothing.
"""

from __future__ import annotations

import re
from typing import Any

_MONTHS = {
    "jan": 1, "feb": 2, "mar": 3, "apr": 4, "may": 5, "jun": 6,
    "jul": 7, "aug": 8, "sep": 9, "sept": 9, "oct": 10, "nov": 11, "dec": 12,
}
_EXP_MARKER_RE = re.compile(r"\b(?:exp(?:iry)?(?:\s*date)?|use\s+before|best\s+before)\b\.?\s*:?\s*", re.I)
_NUMERIC_DATE_RE = re.compile(r"^(\d{1,2})\s*[/\-.]\s*(\d{2}|\d{4})\b")
_TEXT_DATE_RE = re.compile(r"^([a-z]{3,4})\.?\s*[/\-.']?\s*(\d{2}|\d{4})\b", re.I)
_VOLUME_LINE_RE = re.compile(r"^\D{0,20}?(\d{1,3}(?:\.\d+)?)\s*ml\b\D*$", re.I)
_TABLET_COUNT_RE = re.compile(
    r"(?:\bstrip\s+of\s+(\d{1,3})\b|\b(\d{1,3})\s*(?:tablets|tabs)\b|\b10\s*x\s*(\d{1,2})\b)", re.I
)


def _year(raw: str) -> int:
    value = int(raw)
    return 2000 + value if value < 100 else value


def parse_expiry(lines: list[str]) -> str | None:
    """Return the printed expiry as "YYYY-MM", or None if no expiry is readable."""
    for line in lines:
        text = str(line)
        for marker in _EXP_MARKER_RE.finditer(text):
            rest = text[marker.end():].strip()
            num = _NUMERIC_DATE_RE.match(rest)
            if num:
                month, year = int(num.group(1)), _year(num.group(2))
                if 1 <= month <= 12 and 2000 <= year <= 2100:
                    return f"{year:04d}-{month:02d}"
            word = _TEXT_DATE_RE.match(rest)
            if word and word.group(1).lower() in _MONTHS:
                year = _year(word.group(2))
                if 2000 <= year <= 2100:
                    return f"{year:04d}-{_MONTHS[word.group(1).lower()]:02d}"
    return None


def parse_pack_size(lines: list[str], formulation: str) -> dict[str, Any] | None:
    """Return {"packSize": n, "quantityUnit": "ml"|"tablet"} from the printed pack size."""
    if formulation == "tablet":
        for line in lines:
            match = _TABLET_COUNT_RE.search(str(line))
            if match:
                count = next(int(g) for g in match.groups() if g)
                if 1 <= count <= 100:
                    return {"packSize": float(count), "quantityUnit": "tablet"}
        return None

    if formulation in ("drops", "syrup", "suspension"):
        best: float | None = None
        for line in lines:
            text = str(line).lower()
            # Skip composition and dosing lines: their "5 ml" is a measure, not the bottle.
            if any(word in text for word in ("each", "contain", "dose", "mg", "per ")):
                continue
            match = _VOLUME_LINE_RE.match(text.strip())
            if match:
                vol = float(match.group(1))
                if 5 <= vol <= 500 and (best is None or vol > best):
                    best = vol
        if best is not None:
            return {"packSize": best, "quantityUnit": "ml"}
    return None


_MONTH_ABBR = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"]
_NOVA_EXPIRY_RE = re.compile(r"^(\d{4})-(0[1-9]|1[0-2])$")


def _printed_forms(year: int, month: int) -> list[re.Pattern[str]]:
    """Ways a month/year is commonly printed on Indian labels (03/28, 3-2028, MAR.28, MAR 2028)."""
    yy, yyyy = f"{year % 100:02d}", f"{year:04d}"
    months = [f"{month:02d}", str(month)]
    names = [_MONTH_ABBR[month - 1]] + (["SEPT"] if month == 9 else [])
    patterns = []
    for m in months:
        for y in (yy, yyyy):
            patterns.append(re.compile(rf"(?<!\d){m}\s*[/\-.]\s*{y}(?!\d)"))
    for name in names:
        for y in (yy, yyyy):
            patterns.append(re.compile(rf"\b{name}[A-Z]*\.?\s*[/\-.']?\s*{y}(?!\d)"))
    return patterns


def expiry_printed_in(expiry: str, lines: list[str]) -> bool:
    match = _NOVA_EXPIRY_RE.match(expiry or "")
    if not match:
        return False
    text = " ".join(str(line) for line in lines).upper()
    return any(p.search(text) for p in _printed_forms(int(match.group(1)), int(match.group(2))))


def corroborate_expiry(nova_expiry: Any, lines: list[str]) -> str | None:
    """Expiry to store, or None so the parent enters it.

    - Nova's value is used only when the same month/year is printed in the Textract text and the
      regex parser does not read a different expiry.
    - Without a usable Nova value, the regex parser's value is used.
    - When they disagree, nothing is stored: a wrong expiry is worse than a blank one.
    """
    parsed = parse_expiry(lines)
    nova = nova_expiry.strip() if isinstance(nova_expiry, str) else None
    if nova and _NOVA_EXPIRY_RE.match(nova):
        if not expiry_printed_in(nova, lines):
            return parsed
        if parsed is None or parsed == nova:
            return nova
        return None
    return parsed
