"""Cedar v4 Policy Evaluator wrapping cedarpy & verifying SymCC proof digests (REQ-01..REQ-06, REQ-10)."""

from __future__ import annotations

import hashlib
import json
import os
import time
from pathlib import Path
from typing import Any

import cedarpy


def _resolve_repo_or_bundle_root() -> Path:
    env_root = os.environ.get("MATRAGATE_ROOT")
    if env_root:
        candidate = Path(env_root)
        if (candidate / "specs" / "contracts" / "matragate.cedarschema").is_file():
            return candidate
    here = Path(__file__).resolve()
    for parent in here.parents:
        if (parent / "specs" / "contracts" / "matragate.cedarschema").is_file():
            return parent
    return here.parents[1] if len(here.parents) > 1 else here.parent


def _resolve_proof_report_path() -> Path:
    here = Path(__file__).resolve()
    candidates = [here.with_name("proof-report.json")]
    if len(here.parents) > 1:
        candidates.append(here.parents[1] / "proof-report.json")
    candidates.append(_resolve_repo_or_bundle_root() / "packages" / "cedar-verifier" / "proof-report.json")
    for c in candidates:
        if c.is_file():
            return c
    return candidates[0]


POLICIES_PATH = Path(__file__).with_name("policies.cedar")
REPO_ROOT = _resolve_repo_or_bundle_root()
SCHEMA_PATH = REPO_ROOT / "specs" / "contracts" / "matragate.cedarschema"
PROOF_REPORT_PATH = _resolve_proof_report_path()

VALID_ACTIONS = frozenset({"ApproveDose", "CommitDose"})

POLICY_TO_REASON_CODE: dict[str, str] = {
    "permit_verified_safe_dose": "SAFE_WITHIN_LIMITS",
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


def _sha256_text(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _load_bundle() -> tuple[str, str, str, str, str]:
    schema_text = SCHEMA_PATH.read_text(encoding="utf-8")
    policies_text = POLICIES_PATH.read_text(encoding="utf-8")
    schema_sha256 = _sha256_text(schema_text)
    policy_file_sha256 = _sha256_text(policies_text)
    bundle_sha256 = _sha256_text(f"{schema_text}\n{policies_text}")
    return schema_text, policies_text, schema_sha256, policy_file_sha256, bundle_sha256


def get_policy_metadata(proof_report_path: Path | None = None) -> dict[str, Any]:
    """Return SHA-256 digests and whether proof-report.json matches live schema & policies."""
    _, _, schema_sha256, policy_file_sha256, bundle_sha256 = _load_bundle()
    report_path = proof_report_path or PROOF_REPORT_PATH

    symcc_verified = False
    solver = None
    theorems_proved = 0

    if report_path.is_file():
        try:
            report = json.loads(report_path.read_text(encoding="utf-8"))
            if (
                isinstance(report, dict)
                and report.get("verified") is True
                and report.get("policySha256") == policy_file_sha256
                and report.get("schemaSha256") == schema_sha256
            ):
                theorems = report.get("theorems") or []
                if isinstance(theorems, list) and len(theorems) >= 9 and all(
                    isinstance(t, dict)
                    and t.get("proved") is True
                    and t.get("counterexamples") == 0
                    for t in theorems
                ):
                    symcc_verified = True
                    solver = report.get("solver")
                    theorems_proved = len(theorems)
        except (OSError, json.JSONDecodeError):
            symcc_verified = False

    return {
        "policySha256": bundle_sha256,
        "policyFileSha256": policy_file_sha256,
        "schemaSha256": schema_sha256,
        "symccVerified": symcc_verified,
        "solver": solver,
        "theoremsProved": theorems_proved,
    }


def _policy_sort_key(internal_id: str) -> tuple[int, str]:
    if internal_id.startswith("policy") and internal_id[6:].isdigit():
        return (0, f"{int(internal_id[6:]):06d}")
    return (1, internal_id)


def evaluate_dose(
    caregiver_id: str,
    family_id: str,
    child_id: str,
    child_age_months: int,
    child_weight_kg: float,
    cedar_context: dict[str, Any],
    action: str = "ApproveDose",
) -> dict[str, Any]:
    """Evaluate a DoseCheckContext against MATRAGATE Cedar policies (default-deny + forbid dominance)."""
    if action not in VALID_ACTIONS:
        raise ValueError(f"Unsupported Cedar action {action!r}; expected one of {sorted(VALID_ACTIONS)}")

    schema_text, policies_text, _, _, _ = _load_bundle()
    meta = get_policy_metadata()

    weight_grams = int(round(float(child_weight_kg) * 1000))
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
                "weight_grams": weight_grams,
            },
            "parents": [],
        },
    ]

    request = {
        "principal": f"MatraGate::Caregiver::{json.dumps(str(caregiver_id))}",
        "action": f'MatraGate::Action::"{action}"',
        "resource": f"MatraGate::ChildProfile::{json.dumps(str(child_id))}",
        "context": cedar_context,
    }

    t0 = time.perf_counter()
    res = cedarpy.is_authorized(
        request=request,
        policies=policies_text,
        entities=entities,
        schema=schema_text,
    )
    latency_ms = round((time.perf_counter() - t0) * 1000.0, 3)

    diag = res.diagnostics
    id_map = getattr(diag, "id_annotations_by_reason", {}) or {}
    raw_reasons = sorted(list(getattr(diag, "reasons", []) or []), key=_policy_sort_key)
    errors = list(getattr(diag, "errors", []) or [])

    triggered_policies: list[str] = []
    for raw_pid in raw_reasons:
        policy_name = id_map.get(raw_pid, raw_pid)
        if policy_name not in triggered_policies:
            triggered_policies.append(policy_name)

    reason_codes: list[str] = []
    for policy_name in triggered_policies:
        code = POLICY_TO_REASON_CODE.get(policy_name)
        if code and code not in reason_codes:
            reason_codes.append(code)

    allowed = bool(res.allowed) and len(errors) == 0
    if allowed:
        if not reason_codes:
            reason_codes = ["SAFE_WITHIN_LIMITS"]
    else:
        if not reason_codes:
            reason_codes = ["UNVERIFIABLE_LABEL"]

    return {
        "verdict": "ALLOW" if allowed else "DENY",
        "allowed": allowed,
        "action": action,
        "reasonCodes": reason_codes,
        "cedarPoliciesTriggered": triggered_policies,
        "cedarLatencyMs": latency_ms,
        "policySha256": meta["policySha256"],
        "schemaSha256": meta["schemaSha256"],
        "symccVerified": meta["symccVerified"],
        "errors": [str(e) for e in errors],
    }
