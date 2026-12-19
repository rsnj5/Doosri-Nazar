# MATRAGATE — Spec-Driven Task Graph

**Rule:** Every task implements one or more `REQ-*` IDs from `specs/requirements.md` and conforms strictly to the frozen contracts in `specs/contracts/`. No agent may alter a contract file without updating all dependent tests.

---

## Phase 0 — Frozen Specifications (Foundation)
- [x] **T0.1 `[ALL]`** Freeze `specs/requirements.md`, `specs/contracts/openapi.yaml`, `specs/contracts/pk-context.schema.json`, `specs/contracts/fdc-catalog.schema.json`, and `specs/contracts/matragate.cedarschema`.
- [x] **T0.2 `[ALL]`** Run `specs/validate_specs.py` (YAML parse, JSON Schema Draft 2020-12 check, Cedar syntax check, REQ traceability check) and commit as Commit #1.

---

## Phase 1 — Parallel Core Packages (Zero AWS Account Required)

### Track P2 — Domain Math, FDC Graph & Formally Verified Cedar (`packages/`)
- [x] **T1.1 `[P2]`** Build `packages/fdc-graph/` (`catalog.v1.json` + Python loader/matcher) matching `specs/contracts/fdc-catalog.schema.json` (`REQ-04`, `REQ-07`, `REQ-08`).
  - *Acceptance:* `pytest packages/fdc-graph` validates catalog against schema and resolves all 4 demo medicine families + unknown product fallback.
- [x] **T1.2 `[P2]`** Build `packages/pk-engine/` deterministic fixed-point PK calculator producing payloads strictly valid against `specs/contracts/pk-context.schema.json` (`REQ-01`, `REQ-02`, `REQ-03`, `REQ-04`, `REQ-06`, `REQ-08`).
  - *Acceptance:* `pytest packages/pk-engine` passes boundary tests (`14.99` vs `15.01` mg/kg, `59.99` vs `60.01` mg/kg/24h, `3.9h` vs `4.0h`, ceiling/floor rounding, multi-bottle stacking).
- [x] **T1.3 `[P2]`** Build `packages/cedar-verifier/` with `policies.cedar` (matching `specs/contracts/matragate.cedarschema`), Python `cedarpy` evaluator wrapper + unit tests, AND Rust `cedar-policy-symcc` SMT proof harness proving `T1`–`T8` (`REQ-01`, `REQ-02`, `REQ-03`, `REQ-04`, `REQ-05`, `REQ-06`).
  - *Acceptance:* `pytest packages/cedar-verifier` passes AND `cargo test --release` in `packages/cedar-verifier/symcc-proofs` proves all theorems with `0` counterexamples and emits `proof-report.json`.

### Track P1 — Distributed Ledger & AWS CDK v2 Stack (`services/ledger/`, `infra/`)
- [x] **T1.4 `[P1]`** Build `services/ledger/` DynamoDB single-table client (`ChildProfile`, `STATE#LATEST`, `DOSE#`, `IDEM#`, `CABINET#`) with `TransactWriteItems` optimistic lock + time-window guard + Home Medicine Cabinet CRUD (`REQ-09`, `REQ-13`).
  - *Acceptance:* `pytest services/ledger` passes unit tests + 5-way parallel concurrency race test (`1 × 201`, `4 × 409 DUPLICATE_CAREGIVER_RACE`) + cabinet persistence tests using Moto.
- [x] **T1.5 `[P1]`** Build `infra/` single-stack AWS CDK v2 TypeScript app targeting `ap-south-1`: HTTP API Gateway (including `/v1/families/{familyId}/cabinet`), ARM64 Python Lambda, DynamoDB table (PAY_PER_REQUEST + PITR), S3 temp scan bucket (1h lifecycle, private), S3 + CloudFront PWA hosting, SSM kill switch, EventBridge rule, X-Ray, CloudWatch Alarm (`TreatMissingData: BREACHING`), and `cdk-nag` (`REQ-12`, `REQ-13`).
  - *Acceptance:* `npm test` in `infra/` passes Jest `Template` assertions + `cdk-nag` with 0 unsuppressed errors; `npx cdk synth` succeeds cleanly.

### Track P3 — Strands Multimodal Agent & Mobile PWA (`services/agent/`, `web/`)
- [x] **T1.6 `[P3]`** Build `services/agent/` Python 3.12 Lambda handler implementing every endpoint in `specs/contracts/openapi.yaml` (including Home Medicine Cabinet + deterministic shelf hazard detection): Strands agent + Bedrock Nova Pro/Lite + Textract parallel dual-extraction, deterministic OCR corroboration gate, PK engine + Cedar `CedarAuthorization` hook, signed HMAC `evalToken`, Amazon Polly `hi-IN`/`en-IN` synthesis, Powertools X-Ray tracing, and local/demo fallback mode (`REQ-07`, `REQ-10`, `REQ-11`, `REQ-13`).
  - *Acceptance:* `pytest services/agent` validates all 4 demo scenarios + cabinet hazard detection (`CONCENTRATION_MIXUP_RISK`, `HIDDEN_PARACETAMOL_STACKING_RISK`, `UNDER_4_RESTRICTED_ITEM_ON_SHELF`) against `specs/contracts/openapi.yaml`.
- [x] **T1.7 `[P3]`** Build `web/` Vite + React + TypeScript + Tailwind mobile-first PWA: Child Profile bar, Home Medicine Cabinet strip with proactive shelf hazard banner, Camera capture + 4 1-click real-bottle demo cards, Verdict banner, mg/kg bars, Cedar rule badges, Hindi/English Polly audio player, "Simulate Concurrent Parent Tap" demo button, safety disclaimer, and collapsible **AWS Live Proof HUD** (`REQ-10`, `REQ-11`, `REQ-13`).
  - *Acceptance:* `npm run build` succeeds with 0 TypeScript errors; Vitest component tests verify disabled Commit button on DENY and HUD rendering.

---

## Phase 2 — Live AWS Deployment & Integration (`ap-south-1`)
- [ ] **T2.1 `[P1]`** Install AWS CLI, configure IAM credentials (via secure credential card), verify Bedrock Nova inference profile in `ap-south-1`, bootstrap CDK, and deploy `MatraGateStack` to `ap-south-1`.
- [ ] **T2.2 `[P1+P3]`** Run live integration tests against the deployed API Gateway URL: `/v1/health`, `/v1/evaluate`, `/v1/doses/commit`, live DynamoDB 5-way race test, SSM kill-switch flip test (`"true"` → `DENY: KILL_SWITCH_ACTIVE` → `"false"`), and verify X-Ray traces in AWS Console.
- [ ] **T2.3 `[P3]`** Buy physical Indian OTC medicines (~₹100), verify exact printed concentrations against `packages/fdc-graph/catalog.v1.json`, capture real phone photos (including scissor-cut Dolo strip), tune OCR corroboration on foil glare, and bundle verified demo photos.

---

## Phase 3 — CI, Polish & Submission (Hard Freeze Sat 22:00 IST)
- [x] **T3.1 `[P1+P2]`** Add `.github/workflows/ci.yml` running `validate_specs.py`, `pytest` across all Python packages, Rust `symcc` proofs, `infra` CDK tests + `cdk-nag`, and `web` build.
- [ ] **T3.2 `[P3+ALL]`** Stranger test on mobile phone, record & verify `< 2:50` YouTube video (check in Incognito, AWS Console + Live Proof HUD visible), finalize `README.md` (architecture, disclaimer, AI-tool disclosure, MIT license) and Builder Center post.
- [ ] **T3.3 `[ALL]`** Confirm SheerID verification for all 3 teammates + WeMakeDevs check-in + submit before **Sunday Dec 20, 21:00 IST**.

## Phase 4 — Review Improvements (Dec 19, 2026)
- [x] **T4.1 `[P3]`** Line-local label strength check: ignore MRP/Rs/₹/Batch/Mfg/Exp numbers and bottle volumes; strength must sit on the salt's line or the next line of an "Each 5 ml contains" block (`REQ-07`).
- [x] **T4.2 `[P2]`** No pass without a dose rule: `has_unchecked_ingredient` + `forbid_unchecked_ingredient` + SymCC T11 (`REQ-14`); ibuprofen 6 h gap + SymCC T3b; adult-maximum caps in the PK engine (`REQ-03`).
- [x] **T4.3 `[P1]`** Cabinet source (label/manual), expiry, stock, restock, low-stock and expiry hazards; stock lowered after each logged dose (`REQ-13`).
- [x] **T4.4 `[P3]`** Next-dose reminders with Given / Not given; cut-strip picker with cabinet-first candidates, spelling-tolerant search and confirmation (`REQ-13`, ADR-0006).
- [x] **T4.5 `[P3]`** PWA: family ID from the link (`?family=`), "Share with your partner", 5 s polling plus refresh on focus.
- [x] **T4.6 `[P1]`** Parent sign-in (Cognito) + family membership + one-time invites; API checks membership on every family route (`REQ-15`).
- [x] **T4.7 `[P1]`** Reminder push notifications: one-time EventBridge Scheduler schedule per reminder, push sender Lambda (Web Push/VAPID), service worker and "Turn on phone notifications" (`REQ-16`).
- [x] **T4.8 `[P2]`** Cetirizine and levocetirizine age-band label limits: PK engine fields, 4 Cedar forbids, SymCC T12–T15, catalog syrups/tablets (`REQ-17`).

