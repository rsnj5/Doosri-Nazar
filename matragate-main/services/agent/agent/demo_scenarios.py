"""Realistic simulated Nova + Textract outputs for the 4 OpenAPI demo scenarios."""

from __future__ import annotations

import copy
from typing import Any

DEMO_SCENARIOS: dict[str, dict[str, Any]] = {
    "drops_mixup_5ml": {
        "novaExtraction": {
            "brandName": "Calpol Paediatric Drops (100 mg/mL)",
            "productId": "calpol_paediatric_drops_100",
            "formulation": "drops",
            "labelCompleteness": "complete",
            "confidencePct": 97,
            "ingredients": [
                {"name": "Paracetamol IP", "mgPerUnit": 100.0},
            ],
        },
        "textractLines": [
            "CALPOL",
            "PAEDIATRIC DROPS",
            "Paracetamol Paediatric Oral Drops IP",
            "Each ml contains:",
            "Paracetamol IP 100 mg",
            "100 mg/ml",
            "Flavoured base q.s.",
            "GSK Consumer Healthcare",
            "Batch B2608 Exp 11/2027",
        ],
        "textractBlockCount": 42,
    },
    "cpm_pe_stacking_under4": {
        "novaExtraction": {
            "brandName": "Sinarest New Syrup",
            "productId": "cpm_pe_pcm_cold_syrup",
            "formulation": "syrup",
            "labelCompleteness": "complete",
            "confidencePct": 95,
            "ingredients": [
                {"name": "Paracetamol IP", "mgPerUnit": 25.0},
                {"name": "Phenylephrine Hydrochloride IP", "mgPerUnit": 1.0},
                {"name": "Chlorpheniramine Maleate IP", "mgPerUnit": 0.4},
            ],
        },
        "textractLines": [
            "Sinarest NEW SYRUP",
            "Each 5 ml contains:",
            "Paracetamol IP 125 mg",
            "Phenylephrine Hydrochloride IP 5 mg",
            "Chlorpheniramine Maleate IP 2 mg",
            "Not to be used in children below 4 years of age",
            "MoHFW S.O. 4595(E)",
            "Centaur Pharmaceuticals",
            "Batch S2604 Exp 09/2027",
        ],
        "textractBlockCount": 54,
    },
    "cut_blister_dolo650": {
        "novaExtraction": {
            "brandName": "Dolo-650 (Scissor-Cut Blister Strip)",
            "productId": None,
            "formulation": "cut_blister",
            "labelCompleteness": "clipped",
            "confidencePct": 58,
            "ingredients": [
                {"name": "Paracetamol IP", "mgPerUnit": 0.0},
            ],
        },
        "textractLines": [
            "Dolo-",
            "MICRO LABS",
            "Paracetamol Tab",
            "IP",
            "KEEP OUT OF REACH OF CHILDREN",
        ],
        "textractBlockCount": 19,
    },
    "safe_syrup_5ml": {
        "novaExtraction": {
            "brandName": "Calpol 120 Paediatric Suspension",
            "productId": "calpol_paediatric_syrup_120",
            "formulation": "syrup",
            "labelCompleteness": "complete",
            "confidencePct": 96,
            "ingredients": [
                {"name": "Paracetamol IP", "mgPerUnit": 24.0},
            ],
        },
        "textractLines": [
            "CALPOL 120",
            "Paracetamol Paediatric Oral Suspension IP",
            "Each 5 ml contains:",
            "Paracetamol IP 120 mg",
            "For children 1 to 5 years",
            "GSK Consumer Healthcare",
            "Batch C2611 Exp 12/2027",
        ],
        "textractBlockCount": 46,
    },
}


def get_demo_scenario(demo_scenario_id: str) -> dict[str, Any]:
    """Return a deep copy of a simulated scenario payload."""
    if demo_scenario_id not in DEMO_SCENARIOS:
        raise KeyError(f"Unknown demoScenarioId: {demo_scenario_id}")
    return copy.deepcopy(DEMO_SCENARIOS[demo_scenario_id])
