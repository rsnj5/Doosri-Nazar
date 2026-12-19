#!/usr/bin/env bash
# MATRAGATE Closed-Loop Machine Verifier
# Run before every commit and after every agent task.
set -euo pipefail

export PATH="/opt/cargo/bin:${PATH}"
export CVC5="${CVC5:-/usr/bin/cvc5}"

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

echo ">>> [1/5] Spec & Contract Parity Verifier"
uv run --quiet --with pyyaml --with jsonschema --with cedarpy python3 specs/validate_specs.py

echo ">>> [2/5] Python Domain, Ledger, Strands & E2E Suites"
PY_TEST_DIRS=()
for dir in packages/fdc-graph packages/pk-engine packages/cedar-verifier services/ledger services/agent; do
  if [ -d "$dir/tests" ]; then
    PY_TEST_DIRS+=("$dir/tests")
  fi
done
PYTHONPATH="packages/fdc-graph:packages/pk-engine:packages/cedar-verifier:services/ledger:services/agent" \
  uv run --quiet \
    --with pytest \
    --with jsonschema \
    --with pyyaml \
    --with cedarpy \
    --with boto3 \
    --with moto \
    --with 'strands-agents[cedar]' \
    pytest -q "${PY_TEST_DIRS[@]}"

echo ">>> [3/5] Rust cedar-policy-symcc Formal SMT Proofs ($($CVC5 --version | head -n 1))"
(cd packages/cedar-verifier/symcc-proofs && cargo test --release)

echo ">>> [4/5] AWS CDK v2 Assertions, cdk-nag & Synth"
(cd infra && npm test && npx cdk synth > /dev/null)

echo ">>> [5/5] Frontend PWA Vitest, TypeScript & Vite Build"
(cd web && npm test && npm run build)

echo "=== VERIFIER LOOP GREEN ==="
