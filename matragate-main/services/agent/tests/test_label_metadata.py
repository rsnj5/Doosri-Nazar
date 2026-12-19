"""Expiry is proposed by Nova and kept only when the same month/year is printed on the label."""

from agent.label_metadata import corroborate_expiry, expiry_printed_in, parse_expiry

LABEL = [
    "CALPOL 120 PAEDIATRIC SUSPENSION",
    "Each 5 ml contains: Paracetamol IP 120 mg",
    "B.No. CP4512   MFG. 04/2026",
    "EXP. 03/2028   M.R.P. Rs. 48.00",
    "60 ml",
]


def test_nova_expiry_confirmed_by_printed_text() -> None:
    assert corroborate_expiry("2028-03", LABEL) == "2028-03"


def test_nova_reading_the_mfg_date_is_rejected() -> None:
    # Nova picked the manufacturing date; the parser reads EXP 03/2028, so they disagree.
    assert corroborate_expiry("2026-04", LABEL) is None


def test_nova_value_not_printed_anywhere_falls_back_to_parser() -> None:
    assert corroborate_expiry("2029-11", LABEL) == "2028-03"


def test_nova_handles_layouts_the_regex_parser_misses() -> None:
    lines = ["Dolo-650", "Paracetamol IP 650 mg", "Expiry", "MAR.28"]
    assert parse_expiry(lines) is None  # marker and date on different lines
    assert corroborate_expiry("2028-03", lines) == "2028-03"


def test_month_name_and_two_digit_year_forms() -> None:
    assert expiry_printed_in("2027-09", ["USE BEFORE SEPT 2027"])
    assert expiry_printed_in("2027-09", ["Exp 9-27"])
    assert not expiry_printed_in("2027-09", ["Exp 19/27"])


def test_no_expiry_anywhere() -> None:
    assert corroborate_expiry(None, ["Paracetamol IP 120 mg"]) is None
    assert corroborate_expiry("not a date", ["Paracetamol IP 120 mg"]) is None
