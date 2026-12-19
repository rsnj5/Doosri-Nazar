#!/usr/bin/env python3
"""Machine verifier for MATRAGATE Spec-Driven Development contracts.

Checks:
1. OpenAPI 3.1.0 YAML validity and required endpoint/error contracts.
2. JSON Schema Draft 2020-12 validity for pk-context and fdc-catalog schemas.
3. 1:1 field & type parity between pk-context.schema.json and matragate.cedarschema.
4. Real Cedar v4 schema validation using cedarpy.
5. REQ-01..REQ-12 traceability across requirements.md and tasks.md.
6. ADR index integrity in docs/adr/README.md.
"""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path

import jsonschema
import yaml

ROOT = Path(__file__).resolve().parent.parent
SPECS = ROOT / "specs"
CONTRACTS = SPECS / "contracts"


def fail(msg: str) -> None:
    print(f"[FAIL] {msg}", file=sys.stderr)
    sys.exit(1)


def ok(msg: str) -> None:
    print(f"[PASS] {msg}")


def check_openapi() -> None:
    openapi_path = CONTRACTS / "openapi.yaml"
    spec = yaml.safe_load(openapi_path.read_text(encoding="utf-8"))
    if not isinstance(spec, dict) or spec.get("openapi") != "3.1.0":
        fail("openapi.yaml must declare openapi: 3.1.0")

    required_paths = {
        "/v1/health",
        "/v1/families/{familyId}/children/{childId}",
        "/v1/families/{familyId}/children/{childId}/ledger",
        "/v1/families/{familyId}/cabinet",
        "/v1/families/{familyId}/cabinet/{productId}",
        "/v1/evaluate",
        "/v1/doses/commit",
        "/v1/me",
        "/v1/families",
        "/v1/families/{familyId}/invites",
        "/v1/invites/{code}/accept",
        "/v1/families/{familyId}/push-subscriptions",
    }
    paths = set(spec.get("paths", {}).keys())
    missing = required_paths - paths
    if missing:
        fail(f"openapi.yaml missing required paths: {sorted(missing)}")

    commit_responses = spec["paths"]["/v1/doses/commit"]["post"]["responses"]
    if "409" not in commit_responses or "201" not in commit_responses:
        fail("/v1/doses/commit must define both 201 and 409 responses (REQ-09)")

    schemes = spec.get("components", {}).get("securitySchemes", {})
    if "parentJwt" not in schemes or {"parentJwt": []} not in spec.get("security", []):
        fail("openapi.yaml must require the parentJwt bearer scheme by default (REQ-15)")
    for public in ("/v1/health", "/v1/catalog"):
        op = next(iter(spec["paths"][public].values()))
        if op.get("security") != []:
            fail(f"{public} must be explicitly public (security: [])")

    ok(f"OpenAPI 3.1.0 valid ({len(paths)} endpoints verified)")


def check_json_schemas() -> dict:
    pk_schema_path = CONTRACTS / "pk-context.schema.json"
    fdc_schema_path = CONTRACTS / "fdc-catalog.schema.json"

    pk_schema = json.loads(pk_schema_path.read_text(encoding="utf-8"))
    fdc_schema = json.loads(fdc_schema_path.read_text(encoding="utf-8"))

    jsonschema.Draft202012Validator.check_schema(pk_schema)
    jsonschema.Draft202012Validator.check_schema(fdc_schema)

    if pk_schema.get("additionalProperties") is not False:
        fail("pk-context.schema.json must set additionalProperties: false")

    req_fields = set(pk_schema.get("required", []))
    prop_fields = set(pk_schema.get("properties", {}).keys())
    if req_fields != prop_fields:
        fail(f"pk-context.schema.json required != properties: diff={req_fields ^ prop_fields}")

    if "saltAliases" not in fdc_schema.get("required", []):
        fail("fdc-catalog.schema.json must require saltAliases (Composition-First REQ-07.2)")

    ok(f"JSON Schemas Draft 2020-12 valid ({len(prop_fields)} PK context fields, Composition-First saltAliases enforced)")
    return pk_schema


def check_cedar_schema_and_parity(pk_schema: dict) -> None:
    cedar_path = CONTRACTS / "matragate.cedarschema"
    cedar_text = cedar_path.read_text(encoding="utf-8")

    # Extract DoseCheckContext block from Cedar schema
    match = re.search(r"type\s+DoseCheckContext\s*=\s*\{(.*?)\};", cedar_text, re.S)
    if not match:
        fail("matragate.cedarschema missing `type DoseCheckContext = { ... };`")

    cedar_fields: dict[str, str] = {}
    for raw_line in match.group(1).splitlines():
        line = raw_line.split("//", 1)[0].strip().rstrip(",")
        if not line:
            continue
        field_match = re.match(r"^([a-zA-Z0-9_]+)\s*:\s*(Long|Bool|String)$", line)
        if not field_match:
            fail(f"Unexpected line in DoseCheckContext: {raw_line!r}")
        cedar_fields[field_match.group(1)] = field_match.group(2)

    type_map = {"integer": "Long", "boolean": "Bool", "string": "String"}
    json_fields = {
        k: type_map.get(v["type"], v["type"])
        for k, v in pk_schema["properties"].items()
    }

    if cedar_fields != json_fields:
        only_cedar = set(cedar_fields) - set(json_fields)
        only_json = set(json_fields) - set(cedar_fields)
        mismatched = {
            k: (cedar_fields[k], json_fields[k])
            for k in set(cedar_fields) & set(json_fields)
            if cedar_fields[k] != json_fields[k]
        }
        fail(
            f"Schema parity mismatch! only_cedar={only_cedar}, only_json={only_json}, mismatched={mismatched}"
        )

    ok(f"1:1 field & type parity verified between pk-context.schema.json and matragate.cedarschema ({len(cedar_fields)} fields)")

    # Validate real Cedar parsing + schema-backed authorization using cedarpy
    try:
        import cedarpy
    except ImportError:
        fail("cedarpy not installed in validator environment")

    sample_policy = """
permit(
  principal is MatraGate::Caregiver,
  action == MatraGate::Action::"ApproveDose",
  resource is MatraGate::ChildProfile
) when {
  context.label_verified == true &&
  context.kill_switch_active == false
};
"""
    sample_entities = [
        {
            "uid": {"type": "MatraGate::Caregiver", "id": "parent-1"},
            "attrs": {"family_id": "fam-1", "role": "parent"},
            "parents": [],
        },
        {
            "uid": {"type": "MatraGate::ChildProfile", "id": "child-1"},
            "attrs": {"family_id": "fam-1", "age_months": 28, "weight_grams": 13000},
            "parents": [],
        },
    ]
    sample_request = {
        "principal": 'MatraGate::Caregiver::"parent-1"',
        "action": 'MatraGate::Action::"ApproveDose"',
        "resource": 'MatraGate::ChildProfile::"child-1"',
        "context": {
            "label_verified": True,
            "ocr_confidence_pct": 95,
            "kill_switch_active": False,
            "child_age_months": 28,
            "pcm_single_mg_per_kg_x100": 924,
            "pcm_24h_projected_mg_per_kg_x100": 924,
            "ibu_single_mg_per_kg_x100": 0,
            "ibu_24h_projected_mg_per_kg_x100": 0,
            "has_prior_pcm_dose": False,
            "hours_since_last_pcm_x10": 240,
            "has_prior_ibu_dose": False,
            "hours_since_last_ibu_x10": 240,
            "has_unchecked_ingredient": False,
            "contains_cpm_pe_fdc": False,
            "is_split_tablet": False,
            "is_non_splittable": False,
            "duplicate_window_active": False,
            "cet_single_mg_x100": 0,
            "cet_24h_projected_mg_x100": 0,
            "has_prior_cet_dose": False,
            "hours_since_last_cet_x10": 240,
            "lcet_single_mg_x100": 0,
            "lcet_24h_projected_mg_x100": 0,
            "has_prior_lcet_dose": False,
            "hours_since_last_lcet_x10": 240,
        },
    }
    # Validate sample context against JSON Schema too
    jsonschema.validate(instance=sample_request["context"], schema=pk_schema)

    res = cedarpy.is_authorized(
        request=sample_request,
        policies=sample_policy,
        entities=sample_entities,
        schema=cedar_text,
    )
    if not res.allowed:
        fail(f"cedarpy schema-validated smoke check failed: diagnostics={res.diagnostics}")

    ok("Cedar v4 schema parsed & validated live via cedarpy")


def check_traceability_and_adrs() -> None:
    reqs_text = (SPECS / "requirements.md").read_text(encoding="utf-8")
    tasks_text = (SPECS / "tasks.md").read_text(encoding="utf-8")
    agents_text = (ROOT / "AGENTS.md").read_text(encoding="utf-8")

    expected_reqs = [f"REQ-{i:02d}" for i in range(1, 18)]
    for req in expected_reqs:
        if f"### {req}" not in reqs_text:
            fail(f"{req} missing heading in specs/requirements.md")
        if f"| `{req}` |" not in reqs_text:
            fail(f"{req} missing from Traceability Matrix in specs/requirements.md")
        if req not in tasks_text:
            fail(f"{req} not mapped to any task in specs/tasks.md")

    if "./scripts/verify.sh" not in agents_text:
        fail("AGENTS.md must document ./scripts/verify.sh verifier loop")

    adr_readme = (ROOT / "docs" / "adr" / "README.md").read_text(encoding="utf-8")
    adr_links = re.findall(r"\((\d{4}-[a-z0-9-]+\.md)\)", adr_readme)
    if len(adr_links) < 4:
        fail(f"Expected >= 4 ADRs in docs/adr/README.md, found {len(adr_links)}")
    for fname in adr_links:
        if not (ROOT / "docs" / "adr" / fname).is_file():
            fail(f"Broken ADR link in docs/adr/README.md: {fname}")

    ok(f"Traceability verified (REQ-01..REQ-17 mapped) & {len(adr_links)} ADRs intact")


def main() -> None:
    print("=== MATRAGATE Spec-Driven Contract Verifier ===")
    check_openapi()
    pk_schema = check_json_schemas()
    check_cedar_schema_and_parity(pk_schema)
    check_traceability_and_adrs()
    print("=== ALL SPEC CHECKS PASSED ===")


if __name__ == "__main__":
    main()
