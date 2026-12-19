"""Full-stack integration test wiring real P1 Ledger (Moto DynamoDB), real P2 (fdc_graph,
pk_engine, cedar_verifier + Rust symcc proof-report), and P3 handler + Strands CedarAuthorization.
"""

from __future__ import annotations

import base64
from concurrent.futures import ThreadPoolExecutor
import io
import json
import os
from pathlib import Path
from typing import Any

import boto3
import jsonschema
from moto import mock_aws
import pytest
import yaml

from agent import deps, handler

REPO_ROOT = Path(__file__).resolve().parents[3]
OPENAPI_PATH = REPO_ROOT / "specs" / "contracts" / "openapi.yaml"
PK_SCHEMA_PATH = REPO_ROOT / "specs" / "contracts" / "pk-context.schema.json"


def _apigw(method: str, path: str, body: dict[str, Any] | None = None) -> dict[str, Any]:
    return {
        "rawPath": path,
        "headers": {"content-type": "application/json"},
        "requestContext": {"http": {"method": method, "path": path}},
        "body": json.dumps(body) if body is not None else "",
        "isBase64Encoded": False,
    }


def _create_ddb_table(region: str = "ap-south-1", table_name: str = "MatraGateLedger") -> None:
    ddb = boto3.client("dynamodb", region_name=region)
    ddb.create_table(
        TableName=table_name,
        KeySchema=[
            {"AttributeName": "PK", "KeyType": "HASH"},
            {"AttributeName": "SK", "KeyType": "RANGE"},
        ],
        AttributeDefinitions=[
            {"AttributeName": "PK", "AttributeType": "S"},
            {"AttributeName": "SK", "AttributeType": "S"},
        ],
        BillingMode="PAY_PER_REQUEST",
    )


class _FakeTextract:
    def __init__(self, lines: list[str]) -> None:
        self._lines = lines

    def detect_document_text(self, **_: Any) -> dict[str, Any]:
        return {
            "Blocks": [{"BlockType": "LINE", "Text": line} for line in self._lines],
        }


class _FakeBedrockNova:
    def __init__(self, payload: dict[str, Any]) -> None:
        self._payload = payload

    def converse(self, **_: Any) -> dict[str, Any]:
        return {
            "output": {
                "message": {
                    "content": [{"text": json.dumps(self._payload)}],
                }
            }
        }


class _FakePolly:
    def synthesize_speech(self, **_: Any) -> dict[str, Any]:
        return {"AudioStream": io.BytesIO(b"ID3-FAKE-MP3-AUDIO")}


class _CapturingEvents:
    def __init__(self) -> None:
        self.entries: list[dict[str, Any]] = []

    def put_events(self, Entries: list[dict[str, Any]], **_: Any) -> dict[str, Any]:
        self.entries.extend(Entries)
        return {"FailedEntryCount": 0, "Entries": [{"EventId": "evt-1"}]}


def test_real_sibling_packages_are_loaded() -> None:
    """Confirm Wave 2 runs against ALL real P1 and P2 packages, zero fallback stubs."""
    assert deps.HAS_REAL_FDC_GRAPH is True
    assert deps.HAS_REAL_PK_ENGINE is True
    assert deps.HAS_REAL_CEDAR_VERIFIER is True
    assert deps.HAS_REAL_LEDGER is True


@mock_aws
def test_e2e_moto_dynamodb_ssm_polly_and_real_pk_cedar(monkeypatch: pytest.MonkeyPatch) -> None:
    region = "ap-south-1"
    monkeypatch.setenv("AWS_REGION", region)
    monkeypatch.setenv("KILL_SWITCH_CACHE_TTL_SEC", "0")
    monkeypatch.setenv("USE_AWS_SSM", "true")
    monkeypatch.setenv("USE_AWS_POLLY", "true")
    monkeypatch.setenv("USE_AWS_EVENTBRIDGE", "true")
    monkeypatch.setenv("EVENT_SOURCE", "matragate.safety")
    monkeypatch.setenv("SSM_KILL_SWITCH_PARAM", "/matragate/prod/kill-switch")

    _create_ddb_table(region=region, table_name="MatraGateLedger")
    ssm = boto3.client("ssm", region_name=region)
    ssm.put_parameter(
        Name="/matragate/prod/kill-switch",
        Value="false",
        Type="String",
        Overwrite=True,
    )

    real_ledger = deps.LedgerClient(
        table_name="MatraGateLedger",
        dynamodb_client=boto3.client("dynamodb", region_name=region),
        min_lock_seconds=300,
    )
    events_spy = _CapturingEvents()
    polly_fake = _FakePolly()

    openapi = yaml.safe_load(OPENAPI_PATH.read_text(encoding="utf-8"))
    schemas = openapi["components"]["schemas"]
    pk_schema = json.loads(PK_SCHEMA_PATH.read_text(encoding="utf-8"))

    def validate_openapi(schema_name: str, data: dict[str, Any]) -> None:
        jsonschema.validate(
            instance=data,
            schema={
                "$schema": "https://json-schema.org/draft/2020-12/schema",
                "$ref": f"#/components/schemas/{schema_name}",
                "components": {"schemas": schemas},
            },
        )

    # 1. Health shows real Rust symccVerified == True
    h_resp = handler.handle_event(_apigw("GET", "/v1/health"), ledger_client=real_ledger, ssm_client=ssm)
    assert h_resp["statusCode"] == 200
    h_body = json.loads(h_resp["body"])
    validate_openapi("HealthResponse", h_body)
    assert h_body["symccVerified"] is True
    assert h_body["killSwitchActive"] is False

    # 2. Upsert child Aarav (28 months, 13 kg)
    c_resp = handler.handle_event(
        _apigw("PUT", "/v1/families/fam-e2e/children/aarav", {"name": "Aarav", "ageMonths": 28, "weightKg": 13.0}),
        ledger_client=real_ledger,
    )
    assert c_resp["statusCode"] == 200
    validate_openapi("ChildProfile", json.loads(c_resp["body"]))

    # 3. Unseen Indian local generic bottle (Composition-First REQ-07.2) + Polly + EventBridge
    fake_img_b64 = base64.b64encode(b"fake-jpeg-bytes").decode("ascii")
    unknown_brand_nova = {
        "brandName": "Janseva Bal Fever Relief Drops",
        "formulation": "drops",
        "labelCompleteness": "complete",
        "confidencePct": 94,
        "ingredients": [{"name": "Paracetamol IP", "mgPerUnit": 100.0}],
    }
    unknown_brand_lines = [
        "JANSEVA BAL FEVER RELIEF DROPS",
        "Composition: Each ml contains",
        "Paracetamol IP 100 mg",
    ]
    eval_unknown = handler.handle_event(
        _apigw(
            "POST",
            "/v1/evaluate",
            {
                "familyId": "fam-e2e",
                "childId": "aarav",
                "caregiverId": "mom",
                "imageBase64": fake_img_b64,
                "proposedAmount": 5.0,
                "proposedUnit": "ml",
                "language": "hi",
            },
        ),
        ledger_client=real_ledger,
        ssm_client=ssm,
        textract_client=_FakeTextract(unknown_brand_lines),
        bedrock_client=_FakeBedrockNova(unknown_brand_nova),
        polly_client=polly_fake,
        events_client=events_spy,
        now_epoch_sec=1700000000,
    )
    assert eval_unknown["statusCode"] == 200
    body_unknown = json.loads(eval_unknown["body"])
    validate_openapi("EvaluateResponse", body_unknown)
    jsonschema.validate(instance=body_unknown["pkSummary"]["cedarContext"], schema=pk_schema)
    assert body_unknown["extraction"]["labelVerified"] is True
    assert body_unknown["extraction"]["productId"] is None  # not in curated catalog!
    assert body_unknown["verdict"] == "DENY"
    assert "SINGLE_DOSE_EXCEEDED" in body_unknown["reasonCodes"]
    assert body_unknown["evalToken"] is None
    assert body_unknown["audioBase64"] is not None
    assert body_unknown["awsProof"]["symccVerified"] is True
    assert len(events_spy.entries) == 1
    assert events_spy.entries[0]["Source"] == "matragate.safety"
    assert events_spy.entries[0]["DetailType"] == "HighSeverityDoseDenied"

    # 4. Safe syrup ALLOW + 5-way concurrent caregiver race against real Moto DynamoDB LedgerClient
    safe_eval = handler.handle_event(
        _apigw(
            "POST",
            "/v1/evaluate",
            {
                "familyId": "fam-e2e",
                "childId": "aarav",
                "caregiverId": "mom",
                "demoScenarioId": "safe_syrup_5ml",
                "proposedAmount": 5.0,
                "proposedUnit": "ml",
                "language": "en",
            },
        ),
        ledger_client=real_ledger,
        ssm_client=ssm,
        polly_client=polly_fake,
        now_epoch_sec=1700001000,
    )
    safe_body = json.loads(safe_eval["body"])
    assert safe_body["verdict"] == "ALLOW"
    assert safe_body["evalToken"] is not None

    def try_commit(idx: int) -> dict[str, Any]:
        return handler.handle_event(
            _apigw(
                "POST",
                "/v1/doses/commit",
                {
                    "familyId": "fam-e2e",
                    "childId": "aarav",
                    "caregiverId": f"parent-{idx}",
                    "evalToken": safe_body["evalToken"],
                    "expectedVersion": safe_body["expectedVersion"],
                    "idempotencyKey": f"idem-e2e-race-{idx}",
                },
            ),
            ledger_client=real_ledger,
            ssm_client=ssm,
            now_epoch_sec=1700001005,
        )

    with ThreadPoolExecutor(max_workers=5) as pool:
        results = list(pool.map(try_commit, range(5)))

    statuses = [r["statusCode"] for r in results]
    assert statuses.count(201) == 1
    assert statuses.count(409) == 4
    for r in results:
        if r["statusCode"] == 409:
            cbody = json.loads(r["body"])
            validate_openapi("ConflictResponse", cbody)
            assert cbody["code"] == "DUPLICATE_CAREGIVER_RACE"

    # 5. Home Medicine Cabinet persisted in real DynamoDB
    cab_resp = handler.handle_event(
        _apigw(
            "POST",
            "/v1/families/fam-e2e/cabinet",
            {
                "productId": "calpol_paediatric_drops_100",
                "displayName": "Calpol Paediatric Drops",
                "formulation": "drops",
                "containsCpmPeFdc": False,
                "restrictedUnderMonths": None,
                "ingredients": [{"name": "paracetamol", "mgPerMl": 100}],
                "addedBy": "Mom",
            },
        ),
        ledger_client=real_ledger,
    )
    assert cab_resp["statusCode"] == 200
    cab_resp2 = handler.handle_event(
        _apigw(
            "POST",
            "/v1/families/fam-e2e/cabinet",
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
                "addedBy": "Dad",
            },
        ),
        ledger_client=real_ledger,
    )
    cab_body2 = json.loads(cab_resp2["body"])
    validate_openapi("CabinetResponse", cab_body2)
    assert {h["code"] for h in cab_body2["hazards"]} == {
        "CONCENTRATION_MIXUP_RISK",
        "HIDDEN_PARACETAMOL_STACKING_RISK",
        "UNDER_4_RESTRICTED_ITEM_ON_SHELF",
    }

    # 6. SSM kill switch flip blocks both evaluation AND commit immediately
    ssm.put_parameter(
        Name="/matragate/prod/kill-switch",
        Value="true",
        Type="String",
        Overwrite=True,
    )
    eval_after_ks = handler.handle_event(
        _apigw(
            "POST",
            "/v1/evaluate",
            {
                "familyId": "fam-e2e",
                "childId": "aarav",
                "caregiverId": "mom",
                "demoScenarioId": "safe_syrup_5ml",
                "proposedAmount": 5.0,
                "proposedUnit": "ml",
                "language": "en",
            },
        ),
        ledger_client=real_ledger,
        ssm_client=ssm,
        now_epoch_sec=1700020000,
    )
    ks_body = json.loads(eval_after_ks["body"])
    assert ks_body["verdict"] == "DENY"
    assert "KILL_SWITCH_ACTIVE" in ks_body["reasonCodes"]

    # Commit with previously issued valid token is blocked 403 when kill switch is active
    blocked_commit = handler.handle_event(
        _apigw(
            "POST",
            "/v1/doses/commit",
            {
                "familyId": "fam-e2e",
                "childId": "aarav",
                "caregiverId": "mom",
                "evalToken": safe_body["evalToken"],
                "expectedVersion": safe_body["expectedVersion"],
                "idempotencyKey": "idem-e2e-killswitch-1",
            },
        ),
        ledger_client=real_ledger,
        ssm_client=ssm,
        now_epoch_sec=1700001010,
    )
    assert blocked_commit["statusCode"] == 403
    assert json.loads(blocked_commit["body"])["code"] == "KILL_SWITCH_ACTIVE"

    # Flip kill switch back off
    ssm.put_parameter(
        Name="/matragate/prod/kill-switch",
        Value="false",
        Type="String",
        Overwrite=True,
    )
    h_restored = handler.handle_event(_apigw("GET", "/v1/health"), ledger_client=real_ledger, ssm_client=ssm)
    assert json.loads(h_restored["body"])["killSwitchActive"] is False
