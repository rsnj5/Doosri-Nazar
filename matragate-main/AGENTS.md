# AGENTS.md — MATRAGATE Engineering & Verifier Contract

This repository follows **Spec-Driven Development (SDD)** paired with **Closed-Loop Machine Verification**. Every human contributor and AI coding agent working in this repository MUST follow these rules.

---

## 1. Source of Truth (Read Before Writing Code)
1. **Requirements (EARS):** `specs/requirements.md` (`REQ-01` .. `REQ-12`)
2. **Frozen Contracts:**
   - `specs/contracts/openapi.yaml` — REST API surface
   - `specs/contracts/pk-context.schema.json` — PK Engine → Cedar typed JSON boundary
   - `specs/contracts/matragate.cedarschema` — Cedar v4 entity/action/context schema
   - `specs/contracts/fdc-catalog.schema.json` — Indian OTC FDC ingredient graph schema
3. **Architecture & ADRs:** `docs/DESIGN.md` and `docs/adr/`
4. **Task Graph:** `specs/tasks.md` (every PR/commit maps to an explicit `T*.*` task and `REQ-*` IDs)

> **Contract Freeze Rule:** Do NOT change field names, types, or status codes in `specs/contracts/` without updating all dependent tests and passing `./scripts/verify.sh` cleanly.

---

## 2. The Closed-Loop Verifier Rule (Non-Negotiable)

**"No claim without a passing machine verifier."**

An agent or engineer MUST NOT consider a task complete until the full verifier loop passes locally with zero errors:

```bash
./scripts/verify.sh
```

What the Verifier Loop enforces automatically:
1. **Spec & Schema Parity (`specs/validate_specs.py`):** OpenAPI 3.1 syntax, JSON Schema Draft 2020-12 validity, **1:1 field & type parity** between `pk-context.schema.json` and `matragate.cedarschema`, Cedar schema compilation, and `REQ-01..REQ-12` traceability.
2. **Deterministic Math (`pytest packages/pk-engine packages/fdc-graph`):** Boundary & fail-safe rounding tests (`ceil` for mg/kg, `floor` for hours).
3. **Formal Policy Proofs (`cargo test --release` in `packages/cedar-verifier/symcc-proofs`):** Rust `cedar-policy-symcc` SMT proofs verifying `T1..T8` (`0` counterexamples) + non-vacuity check.
4. **Concurrency Safety (`pytest services/ledger`):** 5-way parallel caregiver commit test asserting `1 × 201` + `4 × 409 DUPLICATE_CAREGIVER_RACE`.
5. **Agent & Authz (`pytest services/agent`):** Dual-extraction OCR corroboration (including scissor-cut blister fail-closed) + Cedar tool-gate tests.
6. **Infrastructure & Security (`npm test` in `infra/`):** AWS CDK `Template` assertions + `cdk-nag` (`AwsSolutionsChecks`) with zero unsuppressed errors.
7. **Frontend Type Safety (`npm run build` in `web/`):** Strict TypeScript compile + Vite production bundle.

If a verifier fails, **fix the root cause and re-run the loop**—never bypass, skip, or weaken assertions to make CI green.

---

## 3. Architectural Invariants ("AI Proposes, Formal Math Decides")

1. **Zero LLM Arithmetic:** Never ask Bedrock/LLMs to compute `mg/kg`, 24-hour totals, or safe dosage limits. All math lives strictly in `packages/pk-engine` using fixed-point `Long` scaling.
2. **Fail-Closed Perception:** If Textract cannot corroborate Nova's extracted strength/product (e.g., scissor-cut blister strip or foil glare), set `label_verified = false`. Never infer missing foil strength from LLM memory.
3. **Forbid Dominance:** Never weaken, comment out, or add bypass flags to any `forbid` rule in `packages/cedar-verifier/policies.cedar`.
4. **Safety Disclaimer:** Every UI view, API response, and README MUST preserve the non-medical-advice framing (*"Safety double-check tool, not medical advice"*). Never prescribe or recommend a drug or dose.
5. **AWS Cost & Region Guardrails:** Target `ap-south-1` only. Zero idle-cost services (strictly NO NAT Gateway, RDS, EKS, or OpenSearch Serverless).
6. **Secret Hygiene:** Never commit AWS keys, tokens, `.env` files, or credentials. Use IAM least privilege and SSM Parameter Store for runtime config.

---

## 4. Parallel Ownership Boundaries (Multi-Agent & 3-Person Split)

To prevent merge conflicts and maintain clean, verifiable per-engineer ownership:

| Track | Owned Paths | Responsibilities |
| --- | --- | --- |
| **`[P1]` Infra & State** | `infra/`, `services/ledger/`, `.github/workflows/` | Single-stack CDK v2 (`ap-south-1`), `cdk-nag`, X-Ray/CloudWatch (`TreatMissingData=BREACHING`), SSM kill switch, DynamoDB `TransactWriteItems` lock |
| **`[P2]` Formal Safety** | `packages/pk-engine/`, `packages/fdc-graph/`, `packages/cedar-verifier/` | Indian FDC graph, fixed-point PK math, Cedar policies, Rust `cedar-policy-symcc` SMT proofs |
| **`[P3]` Agent & Product** | `services/agent/`, `web/` | Strands agent, Bedrock Nova + Textract corroboration, Polly `hi-IN`/`en-IN`, React PWA + AWS Live Proof HUD |

Shared files (`specs/`, `docs/`, `AGENTS.md`, `scripts/verify.sh`) require cross-track verification before merging.

---

## 5. How Agents & Humans Should Contribute

1. **Pick one atomic task** from `specs/tasks.md` (e.g., `T1.2`).
2. **Check relevant ADRs** in `docs/adr/` before changing design decisions. If you introduce a new architectural trade-off (e.g., changing a model, storage schema, or safety threshold), add a new numbered ADR (`docs/adr/000N-short-title.md`).
3. **Write tests first or alongside code**, referencing `REQ-*` IDs in docstrings/test names (e.g., `test_req01_drops_mixup_denied`).
4. **Run `./scripts/verify.sh`** and inspect the actual output—never assume a pass.
5. **Commit cleanly** with Conventional Commits including task & requirement tags:
   - Example: `feat(pk-engine): implement fixed-point 24h stacking math [T1.2 REQ-02 REQ-08]`
6. **AI Transparency:** Document AI coding assistance honestly in `README.md` per WeMakeDevs × AWS Winter Hacks submission rules.
