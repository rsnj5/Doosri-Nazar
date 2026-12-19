"""Integration tests for all 7 OpenAPI endpoints, Strands CedarAuthorization, and Home Medicine Cabinet."""

from __future__ import annotations

import base64
from concurrent.futures import ThreadPoolExecutor
import io
import json
from pathlib import Path
from typing import Any

import jsonschema
import pytest
import yaml

from agent import deps, handler
from agent.tokens import issue_eval_token

OPENAPI_PATH = Path(__file__).resolve().parents[3] / "specs" / "contracts" / "openapi.yaml"
PK_SCHEMA_PATH = Path(__file__).resolve().parents[3] / "specs" / "contracts" / "pk-context.schema.json"


def _make_apigw_event(method: str, path: str, body: dict[str, Any] | None = None) -> dict[str, Any]:
    return {
        "rawPath": path,
        "headers": {"content-type": "application/json"},
        "requestContext": {
            "http": {
                "method": method,
                "path": path,
            }
        },
        "body": json.dumps(body) if body is not None else "",
        "isBase64Encoded": False,
    }


def _load_openapi_schemas() -> dict[str, Any]:
    spec = yaml.safe_load(OPENAPI_PATH.read_text(encoding="utf-8"))
    return spec["components"]["schemas"]


def _validate_openapi_response(schema_name: str, payload: dict[str, Any]) -> None:
    schemas = _load_openapi_schemas()
    # Build minimal JSON Schema resolver wrapping OpenAPI components
    wrapped = {
        "$schema": "https://json-schema.org/draft/2020-12/schema",
        "$ref": f"#/components/schemas/{schema_name}",
        "components": {"schemas": schemas},
    }
    jsonschema.validate(instance=payload, schema=wrapped)


@pytest.fixture()
def fresh_ledger() -> Any:
    return deps.InMemoryLedgerClient()


def test_health_and_child_profile_and_ledger_endpoints(fresh_ledger: Any) -> None:
    # 1. GET /v1/health
    health_resp = handler.handle_event(
        _make_apigw_event("GET", "/v1/health"),
        ledger_client=fresh_ledger,
    )
    assert health_resp["statusCode"] == 200
    health_body = json.loads(health_resp["body"])
    _validate_openapi_response("HealthResponse", health_body)
    assert health_body["region"] == "ap-south-1"
    assert health_body["killSwitchActive"] is False
    assert "NOT medical advice" in health_body["disclaimer"]

    # 2. PUT /v1/families/{familyId}/children/{childId}
    put_resp = handler.handle_event(
        _make_apigw_event(
            "PUT",
            "/v1/families/fam-1/children/aarav",
            {"name": "Aarav", "ageMonths": 28, "weightKg": 13.0},
        ),
        ledger_client=fresh_ledger,
    )
    assert put_resp["statusCode"] == 200
    child_body = json.loads(put_resp["body"])
    _validate_openapi_response("ChildProfile", child_body)
    assert child_body["name"] == "Aarav"
    assert child_body["ageMonths"] == 28
    assert child_body["weightKg"] == 13.0

    # 3. GET /v1/families/{familyId}/children/{childId}/ledger
    ledger_resp = handler.handle_event(
        _make_apigw_event("GET", "/v1/families/fam-1/children/aarav/ledger"),
        ledger_client=fresh_ledger,
    )
    assert ledger_resp["statusCode"] == 200
    ledger_body = json.loads(ledger_resp["body"])
    _validate_openapi_response("LedgerResponse", ledger_body)
    assert ledger_body["stateVersion"] == 0
    assert ledger_body["doses"] == []


def test_req13_home_medicine_cabinet_crud_and_all_three_hazards(fresh_ledger: Any) -> None:
    fam = "fam-cabinet"
    # Empty cabinet
    r0 = handler.handle_event(
        _make_apigw_event("GET", f"/v1/families/{fam}/cabinet"),
        ledger_client=fresh_ledger,
    )
    assert r0["statusCode"] == 200
    b0 = json.loads(r0["body"])
    _validate_openapi_response("CabinetResponse", b0)
    assert b0["hazards"] == []

    # Add Calpol Drops (paracetamol drops)
    r1 = handler.handle_event(
        _make_apigw_event(
            "POST",
            f"/v1/families/{fam}/cabinet",
            {
                "productId": "calpol_paediatric_drops_100",
                "displayName": "Calpol Paediatric Drops (100 mg/mL)",
                "formulation": "drops",
                "containsCpmPeFdc": False,
                "restrictedUnderMonths": None,
                "ingredients": [{"name": "paracetamol", "mgPerMl": 100}],
                "addedBy": "Mom",
            },
        ),
        ledger_client=fresh_ledger,
    )
    assert r1["statusCode"] == 200

    # Add Calpol Syrup -> triggers CONCENTRATION_MIXUP_RISK + HIDDEN_PARACETAMOL_STACKING_RISK
    r2 = handler.handle_event(
        _make_apigw_event(
            "POST",
            f"/v1/families/{fam}/cabinet",
            {
                "productId": "calpol_paediatric_syrup_120",
                "displayName": "Calpol 120 Syrup",
                "formulation": "syrup",
                "containsCpmPeFdc": False,
                "restrictedUnderMonths": None,
                "ingredients": [{"name": "paracetamol", "mgPerMl": 24}],
                "addedBy": "Dad",
            },
        ),
        ledger_client=fresh_ledger,
    )
    assert r2["statusCode"] == 200
    b2 = json.loads(r2["body"])
    _validate_openapi_response("CabinetResponse", b2)
    codes2 = {h["code"] for h in b2["hazards"]}
    assert "CONCENTRATION_MIXUP_RISK" in codes2
    assert "HIDDEN_PARACETAMOL_STACKING_RISK" in codes2

    # Add Sinarest CPM+PE cold syrup -> triggers UNDER_4_RESTRICTED_ITEM_ON_SHELF too
    r3 = handler.handle_event(
        _make_apigw_event(
            "POST",
            f"/v1/families/{fam}/cabinet",
            {
                "productId": "cpm_pe_pcm_cold_syrup",
                "displayName": "Sinarest New Syrup",
                "formulation": "syrup",
                "containsCpmPeFdc": True,
                "restrictedUnderMonths": 48,
                "ingredients": [
                    {"name": "paracetamol", "mgPerMl": 25},
                    {"name": "phenylephrine", "mgPerMl": 1},
                    {"name": "chlorpheniramine", "mgPerMl": 0.4},
                ],
                "addedBy": "Mom",
            },
        ),
        ledger_client=fresh_ledger,
    )
    assert r3["statusCode"] == 200
    b3 = json.loads(r3["body"])
    _validate_openapi_response("CabinetResponse", b3)
    codes3 = {h["code"] for h in b3["hazards"]}
    assert codes3 == {
        "CONCENTRATION_MIXUP_RISK",
        "HIDDEN_PARACETAMOL_STACKING_RISK",
        "UNDER_4_RESTRICTED_ITEM_ON_SHELF",
    }

    # Remove Sinarest and Drops -> only 1 syrup left -> zero hazards
    handler.handle_event(
        _make_apigw_event("DELETE", f"/v1/families/{fam}/cabinet/cpm_pe_pcm_cold_syrup"),
        ledger_client=fresh_ledger,
    )
    r4 = handler.handle_event(
        _make_apigw_event("DELETE", f"/v1/families/{fam}/cabinet/calpol_paediatric_drops_100"),
        ledger_client=fresh_ledger,
    )
    assert r4["statusCode"] == 200
    b4 = json.loads(r4["body"])
    _validate_openapi_response("CabinetResponse", b4)
    assert len(b4["items"]) == 1
    assert b4["hazards"] == []


@pytest.mark.parametrize(
    ("scenario_id", "amount", "unit", "expected_verdict", "expected_reason"),
    [
        ("drops_mixup_5ml", 5, "ml", "DENY", "SINGLE_DOSE_EXCEEDED"),
        ("cpm_pe_stacking_under4", 5, "ml", "DENY", "UNDER_4_RESTRICTED_FDC"),
        ("cut_blister_dolo650", 0.5, "tablet", "DENY", "UNVERIFIABLE_LABEL"),
        ("safe_syrup_5ml", 5, "ml", "ALLOW", "SAFE_WITHIN_LIMITS"),
    ],
)
def test_all_four_demo_scenarios_and_openapi_contracts(
    fresh_ledger: Any,
    scenario_id: str,
    amount: float,
    unit: str,
    expected_verdict: str,
    expected_reason: str,
) -> None:
    pk_schema = json.loads(PK_SCHEMA_PATH.read_text(encoding="utf-8"))
    handler.handle_event(
        _make_apigw_event(
            "PUT",
            "/v1/families/fam-demo/children/aarav",
            {"name": "Aarav", "ageMonths": 28, "weightKg": 13.0},
        ),
        ledger_client=fresh_ledger,
    )
    resp = handler.handle_event(
        _make_apigw_event(
            "POST",
            "/v1/evaluate",
            {
                "familyId": "fam-demo",
                "childId": "aarav",
                "caregiverId": "mom",
                "demoScenarioId": scenario_id,
                "proposedAmount": amount,
                "proposedUnit": unit,
                "language": "hi" if scenario_id == "drops_mixup_5ml" else "en",
            },
        ),
        ledger_client=fresh_ledger,
    )
    assert resp["statusCode"] == 200
    body = json.loads(resp["body"])
    _validate_openapi_response("EvaluateResponse", body)
    jsonschema.validate(instance=body["pkSummary"]["cedarContext"], schema=pk_schema)

    assert body["verdict"] == expected_verdict
    assert expected_reason in body["reasonCodes"]
    assert body["awsProof"]["region"] == "ap-south-1"
    assert body["awsProof"]["symccVerified"] is True
    assert "NOT medical advice" in body["disclaimer"]

    if expected_verdict == "ALLOW":
        assert isinstance(body["evalToken"], str) and len(body["evalToken"]) > 20
    else:
        assert body["evalToken"] is None


def test_req09_req10_safe_commit_and_concurrent_caregiver_race_409(fresh_ledger: Any) -> None:
    handler.handle_event(
        _make_apigw_event(
            "PUT",
            "/v1/families/fam-race/children/aarav",
            {"name": "Aarav", "ageMonths": 28, "weightKg": 13.0},
        ),
        ledger_client=fresh_ledger,
    )
    eval_resp = handler.handle_event(
        _make_apigw_event(
            "POST",
            "/v1/evaluate",
            {
                "familyId": "fam-race",
                "childId": "aarav",
                "caregiverId": "mom",
                "demoScenarioId": "safe_syrup_5ml",
                "proposedAmount": 5,
                "proposedUnit": "ml",
                "language": "en",
            },
        ),
        ledger_client=fresh_ledger,
    )
    eval_body = json.loads(eval_resp["body"])
    assert eval_body["verdict"] == "ALLOW"
    token = eval_body["evalToken"]
    expected_version = eval_body["expectedVersion"]
    assert token is not None

    def _do_commit(caregiver: str, idem: str) -> dict[str, Any]:
        return handler.handle_event(
            _make_apigw_event(
                "POST",
                "/v1/doses/commit",
                {
                    "familyId": "fam-race",
                    "childId": "aarav",
                    "caregiverId": caregiver,
                    "evalToken": token,
                    "expectedVersion": expected_version,
                    "idempotencyKey": idem,
                },
            ),
            ledger_client=fresh_ledger,
        )

    with ThreadPoolExecutor(max_workers=2) as pool:
        fut_a = pool.submit(_do_commit, "mom", "idem-phone-a-12345")
        fut_b = pool.submit(_do_commit, "dad", "idem-phone-b-67890")
        results = [fut_a.result(), fut_b.result()]

    statuses = sorted(r["statusCode"] for r in results)
    assert statuses == [201, 409]

    winner = next(r for r in results if r["statusCode"] == 201)
    loser = next(r for r in results if r["statusCode"] == 409)
    winner_body = json.loads(winner["body"])
    loser_body = json.loads(loser["body"])
    _validate_openapi_response("CommitDoseResponse", winner_body)
    _validate_openapi_response("ConflictResponse", loser_body)
    assert winner_body["dynamodbConditionalWrite"] == "COMMITTED"
    assert winner_body["newVersion"] == expected_version + 1
    assert loser_body["code"] == "DUPLICATE_CAREGIVER_RACE"


def test_req10_tampered_and_deny_tokens_rejected_with_403(fresh_ledger: Any) -> None:
    # Tampered token -> 403
    bad_resp = handler.handle_event(
        _make_apigw_event(
            "POST",
            "/v1/doses/commit",
            {
                "familyId": "fam-auth",
                "childId": "aarav",
                "caregiverId": "mom",
                "evalToken": "tampered.payload.signature",
                "expectedVersion": 0,
                "idempotencyKey": "idem-tamper-12345",
            },
        ),
        ledger_client=fresh_ledger,
    )
    assert bad_resp["statusCode"] == 403
    _validate_openapi_response("ErrorResponse", json.loads(bad_resp["body"]))

    # Wrong expectedVersion bound inside valid token -> 403
    valid_token = issue_eval_token(
        family_id="fam-auth",
        child_id="aarav",
        expected_version=0,
        verdict="ALLOW",
        dose_summary={"productId": "calpol_paediatric_syrup_120", "displayName": "Calpol 120", "proposedAmount": 5, "proposedUnit": "ml", "ingredientsMg": {"paracetamol": 120}},
    )
    assert valid_token is not None
    mismatch_resp = handler.handle_event(
        _make_apigw_event(
            "POST",
            "/v1/doses/commit",
            {
                "familyId": "fam-auth",
                "childId": "aarav",
                "caregiverId": "mom",
                "evalToken": valid_token,
                "expectedVersion": 1,
                "idempotencyKey": "idem-mismatch-12345",
            },
        ),
        ledger_client=fresh_ledger,
    )
    assert mismatch_resp["statusCode"] == 403

    # issue_eval_token refuses to emit a token for DENY verdict
    assert (
        issue_eval_token(
            family_id="fam-auth",
            child_id="aarav",
            expected_version=0,
            verdict="DENY",
            dose_summary={},
        )
        is None
    )


def test_req05_ssm_kill_switch_forces_deny_and_blocks_commit(
    fresh_ledger: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Issue a valid ALLOW token while kill switch is off
    valid_token = issue_eval_token(
        family_id="fam-kill",
        child_id="aarav",
        expected_version=0,
        verdict="ALLOW",
        dose_summary={
            "productId": "calpol_paediatric_syrup_120",
            "displayName": "Calpol 120",
            "proposedAmount": 5,
            "proposedUnit": "ml",
            "ingredientsMg": {"paracetamol": 120},
        },
    )
    assert valid_token is not None

    monkeypatch.setenv("KILL_SWITCH_OVERRIDE", "true")

    health_resp = handler.handle_event(
        _make_apigw_event("GET", "/v1/health"),
        ledger_client=fresh_ledger,
    )
    assert json.loads(health_resp["body"])["killSwitchActive"] is True

    eval_resp = handler.handle_event(
        _make_apigw_event(
            "POST",
            "/v1/evaluate",
            {
                "familyId": "fam-kill",
                "childId": "aarav",
                "caregiverId": "mom",
                "demoScenarioId": "safe_syrup_5ml",
                "proposedAmount": 5,
                "proposedUnit": "ml",
                "language": "en",
            },
        ),
        ledger_client=fresh_ledger,
    )
    eval_body = json.loads(eval_resp["body"])
    assert eval_body["verdict"] == "DENY"
    assert "KILL_SWITCH_ACTIVE" in eval_body["reasonCodes"]
    assert eval_body["awsProof"]["killSwitchActive"] is True
    assert eval_body["evalToken"] is None

    commit_resp = handler.handle_event(
        _make_apigw_event(
            "POST",
            "/v1/doses/commit",
            {
                "familyId": "fam-kill",
                "childId": "aarav",
                "caregiverId": "mom",
                "evalToken": valid_token,
                "expectedVersion": 0,
                "idempotencyKey": "idem-kill-12345",
            },
        ),
        ledger_client=fresh_ledger,
    )
    assert commit_resp["statusCode"] == 403


def test_parallel_image_extraction_polly_and_eventbridge_with_mock_aws(
    fresh_ledger: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    class MockTextract:
        def detect_document_text(self, **kwargs: Any) -> dict[str, Any]:
            return {
                "Blocks": [
                    {"BlockType": "PAGE"},
                    {"BlockType": "LINE", "Text": "CALPOL PAEDIATRIC DROPS"},
                    {"BlockType": "LINE", "Text": "Paracetamol IP 100 mg"},
                    {"BlockType": "LINE", "Text": "100 mg/ml"},
                ]
            }

    class MockBedrock:
        def converse(self, **kwargs: Any) -> dict[str, Any]:
            payload = {
                "brandName": "Calpol Paediatric Drops",
                "formulation": "drops",
                "labelCompleteness": "complete",
                "confidencePct": 96,
                "ingredients": [{"name": "Paracetamol IP", "mgPerUnit": 100}],
            }
            return {"output": {"message": {"content": [{"text": json.dumps(payload)}]}}}

    class MockPolly:
        def synthesize_speech(self, **kwargs: Any) -> dict[str, Any]:
            return {"AudioStream": io.BytesIO(b"ID3-fake-mp3-audio")}

    events_sent: list[dict[str, Any]] = []

    class MockEvents:
        def put_events(self, Entries: list[dict[str, Any]]) -> dict[str, Any]:
            events_sent.extend(Entries)
            return {"FailedEntryCount": 0}

    monkeypatch.setenv("USE_AWS_POLLY", "true")
    monkeypatch.setenv("USE_AWS_EVENTBRIDGE", "true")

    img_b64 = base64.b64encode(b"\xff\xd8\xff\xe0fake-jpeg").decode("ascii")
    resp = handler.handle_event(
        _make_apigw_event(
            "POST",
            "/v1/evaluate",
            {
                "familyId": "fam-aws",
                "childId": "aarav",
                "caregiverId": "mom",
                "imageBase64": img_b64,
                "proposedAmount": 5,
                "proposedUnit": "ml",
                "language": "hi",
            },
        ),
        ledger_client=fresh_ledger,
        textract_client=MockTextract(),
        bedrock_client=MockBedrock(),
        polly_client=MockPolly(),
        events_client=MockEvents(),
    )
    assert resp["statusCode"] == 200
    body = json.loads(resp["body"])
    _validate_openapi_response("EvaluateResponse", body)
    assert body["verdict"] == "DENY"
    assert "SINGLE_DOSE_EXCEEDED" in body["reasonCodes"]
    assert body["awsProof"]["textractBlockCount"] == 4
    assert body["audioBase64"] == base64.b64encode(b"ID3-fake-mp3-audio").decode("ascii")
    assert len(events_sent) == 1
    assert events_sent[0]["DetailType"] == "HighSeverityDoseDenied"


def test_expired_token_rejected_and_unknown_generic_bottle_allowed_end_to_end(
    fresh_ledger: Any,
) -> None:
    expired_token = issue_eval_token(
        family_id="fam-exp",
        child_id="aarav",
        expected_version=0,
        verdict="ALLOW",
        dose_summary={"productId": "safe", "displayName": "Safe", "proposedAmount": 5, "proposedUnit": "ml", "ingredientsMg": {"paracetamol": 120}},
        now_epoch_sec=1_000_000,
        ttl_seconds=60,
    )
    assert expired_token is not None
    exp_resp = handler.handle_event(
        _make_apigw_event(
            "POST",
            "/v1/doses/commit",
            {
                "familyId": "fam-exp",
                "childId": "aarav",
                "caregiverId": "mom",
                "evalToken": expired_token,
                "expectedVersion": 0,
                "idempotencyKey": "idem-expired-12345",
            },
        ),
        ledger_client=fresh_ledger,
        now_epoch_sec=1_000_500,
    )
    assert exp_resp["statusCode"] == 403

    class GenericTextract:
        def detect_document_text(self, **kwargs: Any) -> dict[str, Any]:
            return {
                "Blocks": [
                    {"BlockType": "LINE", "Text": "JANSEVA GENERIC SYRUP"},
                    {"BlockType": "LINE", "Text": "Each 5 ml contains:"},
                    {"BlockType": "LINE", "Text": "Paracetamol IP 120 mg"},
                ]
            }

    class GenericBedrock:
        def converse(self, **kwargs: Any) -> dict[str, Any]:
            return {
                "output": {
                    "message": {
                        "content": [
                            {
                                "text": json.dumps(
                                    {
                                        "brandName": "Janseva Paracetamol IP 120mg/5ml",
                                        "formulation": "syrup",
                                        "labelCompleteness": "complete",
                                        "confidencePct": 93,
                                        "ingredients": [{"name": "Paracetamol IP", "mgPerUnit": 24}],
                                    }
                                )
                            }
                        ]
                    }
                }
            }

    img_b64 = base64.b64encode(b"\xff\xd8\xff\xe0generic").decode("ascii")
    eval_resp = handler.handle_event(
        _make_apigw_event(
            "POST",
            "/v1/evaluate",
            {
                "familyId": "fam-exp",
                "childId": "aarav",
                "caregiverId": "mom",
                "imageBase64": img_b64,
                "proposedAmount": 5,
                "proposedUnit": "ml",
                "language": "en",
            },
        ),
        ledger_client=fresh_ledger,
        textract_client=GenericTextract(),
        bedrock_client=GenericBedrock(),
    )
    assert eval_resp["statusCode"] == 200
    body = json.loads(eval_resp["body"])
    _validate_openapi_response("EvaluateResponse", body)
    assert body["verdict"] == "ALLOW"
    assert body["extraction"]["labelVerified"] is True
    assert body["extraction"]["productId"] is None
    assert body["pkSummary"]["pcmSingleMgPerKg"] == 9.24

