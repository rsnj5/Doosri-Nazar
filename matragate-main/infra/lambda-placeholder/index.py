"""Lightweight placeholder handler used during CDK synth when dist/lambda is not yet built."""

from __future__ import annotations

import json


def handler(event: dict, context: object) -> dict:
    return {
        "statusCode": 200,
        "headers": {"Content-Type": "application/json"},
        "body": json.dumps({"status": "placeholder"}),
    }
