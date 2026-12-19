#!/usr/bin/env bash
# Package MATRAGATE Lambda bundle into dist/lambda/ for AWS CDK deployment in ap-south-1.
# Pass --install-deps on build host to vendor Linux aarch64 Python dependencies.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DIST_DIR="$ROOT_DIR/dist/lambda"

rm -rf "$DIST_DIR"
mkdir -p "$DIST_DIR/specs/contracts"

cp -R "$ROOT_DIR/services/agent/agent" "$DIST_DIR/"
cp -R "$ROOT_DIR/services/ledger/ledger" "$DIST_DIR/"
cp -R "$ROOT_DIR/packages/fdc-graph/fdc_graph" "$DIST_DIR/"
cp -R "$ROOT_DIR/packages/pk-engine/pk_engine" "$DIST_DIR/"
cp -R "$ROOT_DIR/packages/cedar-verifier/cedar_verifier" "$DIST_DIR/"

cp "$ROOT_DIR/specs/contracts/matragate.cedarschema" "$DIST_DIR/specs/contracts/"
cp "$ROOT_DIR/specs/contracts/pk-context.schema.json" "$DIST_DIR/specs/contracts/"
cp "$ROOT_DIR/specs/contracts/fdc-catalog.schema.json" "$DIST_DIR/specs/contracts/"

if [ -f "$ROOT_DIR/packages/cedar-verifier/proof-report.json" ]; then
  cp "$ROOT_DIR/packages/cedar-verifier/proof-report.json" "$DIST_DIR/cedar_verifier/proof-report.json"
  cp "$ROOT_DIR/packages/cedar-verifier/proof-report.json" "$DIST_DIR/proof-report.json"
fi

cat > "$DIST_DIR/app.py" <<'PY'
"""AWS Lambda deployment entrypoint exposing `handler` for MatraGateStack."""

from __future__ import annotations

import os
from pathlib import Path

os.environ.setdefault("MATRAGATE_ROOT", str(Path(__file__).resolve().parent))

from agent.handler import lambda_handler as handler  # noqa: E402

__all__ = ["handler"]
PY

cat > "$DIST_DIR/push_app.py" <<'PY'
"""AWS Lambda entrypoint for the reminder push sender (invoked by EventBridge Scheduler)."""

from __future__ import annotations

import os
from pathlib import Path

os.environ.setdefault("MATRAGATE_ROOT", str(Path(__file__).resolve().parent))

from agent.push import sender_handler as handler  # noqa: E402

__all__ = ["handler"]
PY

if [ "${1:-}" = "--install-deps" ]; then
  echo ">>> Installing ARM64 Python 3.12 dependencies into $DIST_DIR"
  uv pip install \
    --target "$DIST_DIR" \
    --python-platform aarch64-unknown-linux-gnu \
    --python-version 3.12 \
    --only-binary :all: \
    -r "$ROOT_DIR/services/agent/requirements.txt" || \
  pip install \
    --target "$DIST_DIR" \
    --platform manylinux2014_aarch64 \
    --implementation cp \
    --python-version 3.12 \
    --only-binary=:all: \
    -r "$ROOT_DIR/services/agent/requirements.txt"
fi

echo "Packaged Lambda bundle at: $DIST_DIR"
