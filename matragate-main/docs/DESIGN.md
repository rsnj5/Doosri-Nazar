# MATRAGATE — End-to-End Technical Design Document

**Event:** WeMakeDevs × AWS Winter Hacks (Bharat Builds Tour — Event 03)  
**Target Region:** `ap-south-1` (AWS Asia Pacific — Mumbai)  
**Team Size:** 3 Engineers (P1 Infra/Ledger, P2 PK/Cedar/Formal Proofs, P3 Agent/Web/Demo)  
**Submission Deadline:** Sunday, Dec 20, 2026, 23:59 IST *(Internal hard target: 21:00 IST)*  

> [!IMPORTANT]
> **Safety & Liability Framing:** MATRAGATE is strictly a **fail-closed safety double-check tool**, **not medical advice**. It never diagnoses, prescribes, or recommends a medicine or dosage. It only flags concentration mix-ups, hidden cumulative ingredient stacking, age-restricted FDC warnings, concurrent duplicate dosing, and unreadable labels—refusing to pass anything ambiguous and directing caregivers to a doctor or pharmacist.

---

## 1. Problem Statement & Winter Context

### Who & When
A tired parent in India at 2:00 AM in December with a feverish toddler and a home medicine cabinet containing half-used bottles from prior winter colds: pediatric paracetamol drops, pediatric paracetamol syrup, a combo cold syrup, and loose scissor-cut tablet strips.

### Four Real Household Failure Modes

| # | Household Failure Mode | Why It Happens in India | How MATRAGATE Catches It |
|---|---|---|---|
| **1** | **Drops vs. Syrup concentration mix-up** | Infant paracetamol drops are commonly **100 mg/mL**, whereas pediatric syrup is typically **120 mg/5 mL (24 mg/mL)**—roughly **4.17×** stronger. Pouring 5 mL of drops instead of syrup delivers **500 mg** (4.17× the intended syrup dose; ~2.6× a standard 15 mg/kg single dose for a 13 kg child). | Multimodal label read + deterministic mg/kg math → Cedar `DENY: SINGLE_DOSE_EXCEEDED`. |
| **2** | **Hidden paracetamol stacking across 24 hours** | Many Indian winter cold/flu combo syrups include paracetamol alongside antihistamines/decongestants. Repeated supratherapeutic dosing across a day quietly pushes cumulative intake past the **60 mg/kg/day** limit (the real driver of pediatric hepatotoxicity). | FDC ingredient graph expands every active ingredient + DynamoDB 24h ledger sums cumulative mg/kg across *all* bottles → Cedar `DENY: CUMULATIVE_24H_LIMIT`. |
| **3** | **Under-4 CPM + Phenylephrine FDC warning missed** | Under MoHFW/CDSCO **S.O. 4595(E)** (Aug 2026, extending S.O. 1717(E)), all chlorpheniramine maleate + phenylephrine FDC formulations remain legally sold on pharmacy shelves for adults/older children, but carry a mandatory label restriction: *"shall not be used in children below 4 years"*. The warning is small print and easily missed at night. | Ingredient graph detects CPM+PE FDC + child age `< 48 months` → Cedar `DENY: UNDER_4_RESTRICTED_FDC`. |
| **4** | **Scissor-cut blister strips & adult tablet splitting** | Indian chemists routinely cut 2–4 tablets off foil blister strips, snipping off brand names, mg strength, or expiry. Parents also split adult tablets (e.g., half a Dolo 650 = 325 mg → **27.1 mg/kg** for a 12 kg toddler), or risk splitting sustained-release / enteric-coated / combo tablets. | **Fail-closed OCR gate:** clipped/missing strength → Cedar `DENY: UNVERIFIABLE_LABEL` (never guesses). Split adult tablet → Cedar `DENY: SINGLE_DOSE_EXCEEDED` / `UNSAFE_TABLET_SPLIT`. |

Plus a 5th systems failure mode: **Two-caregiver race condition** (Mom and Dad both give a dose within minutes without realizing the other already did) → blocked atomically by **DynamoDB conditional writes**.

---

## 2. Core Engineering Principle: "AI Proposes, Formal Math Decides"

The central architectural thesis—and why this system is safe enough for senior systems engineers to respect—is a strict separation between **probabilistic perception** and **deterministic authorization**:

| Layer | Probabilistic or Deterministic? | Responsibility | Failure Mode & Mitigation |
|---|---|---|---|
| **Vision + OCR** (Bedrock Nova + Textract) | Probabilistic | Reads bottle/strip photo into structured candidate fields | Glare, blur, or scissor-cut foil → **cross-check fails → `label_verified = false` → Fail-Closed DENY** |
| **FDC Ingredient Graph** (`packages/fdc-graph`) | Deterministic | Expands Indian OTC brand/composition into active ingredients and flags | Unknown product without legible composition → **Fail-Closed DENY** |
| **PK Engine** (`packages/pk-engine`) | Deterministic (pure math) | Computes integer-scaled `mg/kg` single dose, 24h cumulative total, and interval | 100% unit-tested; zero LLM arithmetic |
| **Policy Engine** (Cedar + `cedar-policy-symcc`) | **Formally Verified** | Evaluates `ALLOW` / `DENY` over typed integer/boolean context | SMT proofs in CI guarantee no policy bug can ever `ALLOW` an out-of-bounds input |
| **Family Ledger** (DynamoDB `TransactWriteItems`) | Strongly Consistent | Prevents concurrent double-dosing via optimistic locking + time-window guard | Second caregiver request receives `409 Conflict` |

> [!NOTE]
> **Honest Proof Boundary:** `cedar-policy-symcc` formally verifies that our Cedar policy logic *always* returns `DENY` whenever the computed inputs violate any safety invariant. It cannot mathematically prove camera/OCR accuracy—which is why MATRAGATE enforces dual-extraction corroboration (Textract + Nova) and fails closed whenever label evidence is incomplete.

---

## 3. System Architecture (AWS `ap-south-1`)

```mermaid
flowchart TD
    User["Parent Phone PWA (Camera + Voice)"] --> CF["Amazon CloudFront + S3 Static Hosting"]
    User --> APIGW["Amazon API Gateway (HTTP API)"]
    APIGW --> AgentLambda["ARM64 Lambda: Strands Agent + Powertools"]

    subgraph Perception ["Probabilistic Perception Layer"]
        AgentLambda --> Nova["Amazon Bedrock (Nova Pro / Lite)"]
        AgentLambda --> Textract["Amazon Textract (DetectDocumentText)"]
        AgentLambda --> S3Img["Amazon S3 (Temp Scan Bucket, 1h Lifecycle)"]
    end

    subgraph Verification ["Deterministic & Formally Verified Core"]
        AgentLambda --> FDC["Indian FDC Ingredient Graph (JSON)"]
        AgentLambda --> PK["Deterministic PK Engine (Fixed-Point Long Math)"]
        PK --> Cedar["Cedar Policy Engine (Strands CedarAuthorization)"]
        SSM["SSM Parameter Store (Emergency Kill Switch)"] --> Cedar
    end

    subgraph StateAndVoice ["State, Voice & Observability"]
        Cedar -->|"ALLOW only"| DDB["Amazon DynamoDB (Conditional-Write Family Ledger)"]
        Cedar --> Polly["Amazon Polly (hi-IN / en-IN Voice Explanation)"]
        AgentLambda --> XRay["AWS X-Ray + CloudWatch + EventBridge"]
    end

    subgraph CI ["Build-Time Formal Proof CI"]
        SymCC["Rust cedar-policy-symcc + Z3/CVC5"] -->|"Proves 5 Safety Theorems"| Cedar
    end
```

### Cost & Deployment Guardrails
- **100% Serverless, Zero Idle Cost:** No NAT Gateway, no RDS, no EKS, no OpenSearch Serverless.
- **Projected Hackathon Spend:** Under \$5 total across all AWS services (set a \$10 AWS Budgets alert on day 1).
- **Voice Service Choice:** Uses **Amazon Polly** (`Aditi` / `Kajal` neural voices for `hi-IN` and `en-IN`), because Nova Sonic is not in `ap-south-1` and would add cross-region latency risk.
- **Bedrock Cross-Region Profile:** Invoke Nova Lite / Nova Pro via APAC/global inference profile from `ap-south-1` (verified at deploy time via `aws bedrock list-inference-profiles --region ap-south-1`).

---

## 4. End-to-End Request Lifecycle

```mermaid
sequenceDiagram
    participant Parent as Parent PWA
    participant API as API Gateway + Lambda
    participant Vision as Bedrock Nova + Textract
    participant PK as FDC Graph + PK Engine
    participant Cedar as Cedar Policy Engine
    participant DDB as DynamoDB Ledger
    participant Polly as Amazon Polly

    Parent->>API: POST /v1/evaluate (photo, childId, proposedDose)
    API->>DDB: Query rolling 24h doses + STATE#LATEST
    API->>Vision: Run Textract OCR + Nova multimodal extraction in parallel
    Vision-->>API: Extracted product, mg/mL, ingredients, raw OCR blocks, completeness
    API->>API: Cross-verify OCR numbers against Nova output (set label_verified)
    API->>PK: Expand FDC ingredients + compute scaled Long mg/kg & 24h totals
    PK-->>API: Typed Cedar context (all Long / Bool)
    API->>Cedar: Evaluate action CheckDose (default-deny + forbid rules)
    Cedar-->>API: ALLOW or DENY + matched policy IDs
    API->>Polly: Synthesize calm Hindi/English explanation
    Polly-->>API: Base64 MP3 or presigned S3 audio URL
    API-->>Parent: Verdict + PK chart + Cedar rule IDs + Audio + AWS Live Proof HUD

    opt User taps "Confirm & Log Dose" (only enabled on ALLOW)
        Parent->>API: POST /v1/doses/commit (evalToken, expectedVersion, idempotencyKey)
        API->>Cedar: Re-verify CommitDose authorization via Strands hook
        API->>DDB: TransactWriteItems (Condition: version match & lock window clear)
        alt First caregiver
            DDB-->>API: Committed (version + 1)
            API-->>Parent: 201 Created
        else Concurrent second caregiver
            DDB-->>API: ConditionalCheckFailedException
            API-->>Parent: 409 Conflict (DUPLICATE_CAREGIVER_RACE blocked)
        end
    end
```

---

## 5. Component-by-Component Specifications

### 5.1 Frontend PWA (`web/`)
- **Stack:** Vite + React + TypeScript + Tailwind CSS, deployed to S3 behind CloudFront.
- **Core Screens (keep to 1 main flow, zero bloat):**
  1. **Child Bar:** Switch between the family's children, add a child, or edit one (name, age, weight).
  2. **Capture / Demo Picker:** Live mobile camera capture + **4 one-click real-photo demo scenarios** (using genuine photos of Indian OTC bottles/strips we capture during testing, so judges can test even without holding a bottle).
  3. **Proposed Dose Input:** Amount (`mL` or `tablets`, including `0.5 tablet`) + unit selector.
  4. **Verdict Card:**
     - High-contrast banner: **`ALLOW` (Green)**, **`DENY — SAFETY BLOCK` (Red)**, or **`REFUSED — UNVERIFIABLE LABEL` (Amber/Red)**.
     - Visual single-dose & 24-hour cumulative `mg/kg` progress bars per active ingredient (e.g., Paracetamol `38.5 / 15.0 mg/kg`).
     - Triggered Cedar Policy IDs + plain-language rationale.
     - **Play Voice Explanation** button (`Hindi` / `English` via Amazon Polly).
     - **Confirm & Log Dose** button (strictly disabled on any `DENY`; includes a *"Simulate Concurrent Parent Tap"* button in Demo Mode to show the DynamoDB `409 Conflict` race block live).
  5. **AWS Live Proof HUD (Collapsible Footer/Drawer):** Displays live `region: ap-south-1`, `X-Ray Trace ID`, `Bedrock Model ID`, `Textract Blocks Count`, `Cedar Decision Latency (ms)`, `SymCC Proof SHA-256`, and `DynamoDB Conditional Write Status`—proving real AWS execution directly on camera.

### 5.2 Multimodal Agent & Dual-Extraction Gate (`services/agent/`)
- **Runtime:** Python 3.12 on ARM64 AWS Lambda (with AWS Lambda Powertools for structured logs, metrics, and X-Ray subsegments).
- **Orchestration:** `strands-agents` with `CedarAuthorization` (using `cedarpy` and `cedar-policy-mcp-schema`) enforcing that the `commit_dose_to_ledger` tool cannot execute without a Cedar `ALLOW`.
- **Dual-Extraction Anti-Hallucination Rule:**
  1. Run **Amazon Textract (`DetectDocumentText`)** to extract literal printed tokens (`"100 mg/ml"`, `"Paracetamol"`, `"650 mg"`, `"Chlorpheniramine"`, `"Phenylephrine"`).
  2. Run **Amazon Bedrock Nova Pro / Lite** with a strict JSON schema prompt to identify formulation (`drops`, `syrup`, `tablet`, `cut_blister`, `unknown`), brand, active ingredients, strength, and whether the foil/label appears cut or obscured.
  3. **Corroboration Check (deterministic Python code):**
     - At least one numeric strength token from Nova must appear in Textract's raw OCR tokens (or match a verified FDC catalog entry whose full brand+variant string appears verbatim in Textract).
     - If the strip is scissor-cut and the strength or active ingredient is missing, or confidence `< 70%`, set `label_verified = false`.
     - **Never allow the LLM to "fill in from memory" when foil text is physically clipped.**

### 5.3 Curated Indian FDC Ingredient Graph (`packages/fdc-graph/`)
Stored as a versioned, deterministic JSON catalog (`catalog.v1.json`) loaded in-memory by Lambda (zero DB latency):

```json
{
  "products": [
    {
      "id": "calpol_paediatric_drops_100",
      "aliases": ["calpol drops", "p-100 drops", "crocin drops"],
      "formulation": "drops",
      "splittable": false,
      "ingredients": [
        { "name": "paracetamol", "mgPerMl": 100 }
      ],
      "restrictedUnderMonths": null
    },
    {
      "id": "calpol_paediatric_syrup_120",
      "aliases": ["calpol 120", "crocin 120", "p-120 syrup"],
      "formulation": "syrup",
      "splittable": false,
      "ingredients": [
        { "name": "paracetamol", "mgPerMl": 24 }
      ],
      "restrictedUnderMonths": null
    },
    {
      "id": "cpm_pe_pcm_cold_syrup",
      "aliases": ["sinarest new", "wikoryl", "maxtra", "solvin cold"],
      "formulation": "syrup",
      "splittable": false,
      "ingredients": [
        { "name": "paracetamol", "mgPerMl": 25 },
        { "name": "phenylephrine", "mgPerMl": 1 },
        { "name": "chlorpheniramine", "mgPerMl": 0.4 }
      ],
      "restrictedUnderMonths": 48,
      "regulatoryRef": "MoHFW S.O. 4595(E) Aug 2026"
    },
    {
      "id": "dolo_650_tablet",
      "aliases": ["dolo 650", "dolo-650"],
      "formulation": "tablet",
      "adultFormulation": true,
      "splittable": false,
      "ingredients": [
        { "name": "paracetamol", "mgPerTablet": 650 }
      ],
      "restrictedUnderMonths": 144
    }
  ]
}
```

> [!WARNING]
> **Physical Bottle Verification Rule:** Indian OTC concentrations vary by sub-variant (e.g., Sinarest drops vs. syrup vs. AF; Calpol 120 vs. 250). When we buy our demo bottles, we MUST verify every printed concentration on the physical labels and update `catalog.v1.json` to match exact printed values. At runtime, if a printed concentration on the label is *higher* than the catalog default, always use the **higher (more conservative)** value.

### 5.4 Deterministic Pharmacokinetic Engine (`packages/pk-engine/`)
Because Cedar supports 64-bit signed integers (`Long`) rather than IEEE floats, the PK engine computes **fixed-point scaled integers** (zero floating-point drift, deterministic across Python/TS/Rust):

- **Scaling Convention:**
  - `mg_per_kg_x100 = ceil((dose_mg * 100) / child_weight_kg)` (always round **up**—fail-safe!).
  - `hours_since_last_x10 = floor(elapsed_seconds * 10 / 3600)` (always round **down**—fail-safe!).
- **Safety Ceilings (v1):**
  - Paracetamol max single dose: **15.00 mg/kg** → `1500`
  - Paracetamol max 24h cumulative dose: **60.00 mg/kg/day** → `6000`
  - Paracetamol min inter-dose interval: **4.0 hours** → `40`
  - Ibuprofen max single dose: **10.00 mg/kg** → `1000`, max 24h: **30.00 mg/kg/day** → `3000`, blocked under **6 months** (`child_age_months < 6`)
  - CPM + Phenylephrine FDC: blocked under **48 months** (`child_age_months < 48`)
  - Adult tablet splitting for young children: blocked for capsules and modified-release or enteric-coated tablets (`is_non_splittable == true`); ordinary tablets may be halved, and the mg/kg limits apply to the half

### 5.5 Cedar Policies & Rust `cedar-policy-symcc` Formal Proofs (`packages/cedar-verifier/`)

Cedar uses **default-deny**, and any matching `forbid` unconditionally overrides `permit`.

#### Core Cedar Policies (`policies.cedar`)

```cedar
// Base permit: only possible if no forbid rule fires
@id("permit_verified_safe_dose")
permit(
  principal is MatraGate::Caregiver,
  action == MatraGate::Action::"ApproveDose",
  resource is MatraGate::ChildProfile
) when {
  context.label_verified == true &&
  context.kill_switch_active == false
};

@id("forbid_kill_switch_active")
forbid(principal, action == MatraGate::Action::"ApproveDose", resource)
when { context.kill_switch_active == true };

@id("forbid_unverified_or_clipped_label")
forbid(principal, action == MatraGate::Action::"ApproveDose", resource)
when {
  context.label_verified == false ||
  context.ocr_confidence_pct < 70
};

@id("forbid_single_dose_exceeded")
forbid(principal, action == MatraGate::Action::"ApproveDose", resource)
when {
  context.pcm_single_mg_per_kg_x100 > 1500 ||
  context.ibu_single_mg_per_kg_x100 > 1000
};

@id("forbid_cumulative_24h_exceeded")
forbid(principal, action == MatraGate::Action::"ApproveDose", resource)
when {
  context.pcm_24h_projected_mg_per_kg_x100 > 6000 ||
  context.ibu_24h_projected_mg_per_kg_x100 > 3000
};

@id("forbid_min_interval_violated")
forbid(principal, action == MatraGate::Action::"ApproveDose", resource)
when {
  context.has_prior_pcm_dose == true &&
  context.hours_since_last_pcm_x10 < 40
};

@id("forbid_under_4_cpm_pe_fdc")
forbid(principal, action == MatraGate::Action::"ApproveDose", resource)
when {
  context.contains_cpm_pe_fdc == true &&
  context.child_age_months < 48
};

@id("forbid_under_6m_ibuprofen")
forbid(principal, action == MatraGate::Action::"ApproveDose", resource)
when {
  context.ibu_single_mg_per_kg_x100 > 0 &&
  context.child_age_months < 6
};

@id("forbid_unsafe_tablet_split")
forbid(principal, action == MatraGate::Action::"ApproveDose", resource)
when {
  context.is_split_tablet == true &&
  context.is_non_splittable == true
};

@id("forbid_duplicate_caregiver_window")
forbid(principal, action == MatraGate::Action::"ApproveDose", resource)
when { context.duplicate_window_active == true };
```

#### Formal Proofs (`packages/cedar-verifier/symcc-proofs/`)
A Rust crate using `cedar-policy-symcc` compiles `matragate.cedarschema` + `policies.cedar` to SMT and runs **5 formal assertions** in CI (`cargo test --release`):
1. **Unverified Label Never Permitted:** `∀ req: (!req.label_verified || req.ocr_confidence_pct < 70) ⇒ DENY`
2. **Single-Dose Cap Invariant:** `∀ req: (req.pcm_single_mg_per_kg_x100 > 1500) ⇒ DENY`
3. **24h Cumulative Cap Invariant:** `∀ req: (req.pcm_24h_projected_mg_per_kg_x100 > 6000) ⇒ DENY`
4. **Under-4 CPM+PE Invariant:** `∀ req: (req.contains_cpm_pe_fdc && req.child_age_months < 48) ⇒ DENY`
5. **Kill Switch Dominance:** `∀ req: (req.kill_switch_active) ⇒ DENY`
6. **Non-Vacuity Check (Sanity):** `∃ req: ALLOW` (proves we didn't accidentally write an always-deny policy!).

On CI pass, the verifier outputs `proof-report.json` with SHA-256 hashes of the schema and policy bundle, displayed in the AWS Live Proof HUD.

### 5.6 DynamoDB Concurrency-Safe Family Ledger (`services/ledger/`)

Single-table design (`MatraGateLedger`, billing mode `PAY_PER_REQUEST`, PITR enabled):

| Entity | Partition Key (`PK`) | Sort Key (`SK`) | Key Attributes |
|---|---|---|---|
| **Child Profile** | `FAMILY#<familyId>` | `CHILD#<childId>` | `name`, `ageMonths`, `weightKg`, `updatedAt` |
| **Concurrency Lock State** | `FAMILY#<familyId>#CHILD#<childId>` | `STATE#LATEST` | `version` (int), `lastDoseEpochSec`, `lastCaregiverId`, `lastIngredient` |
| **Dose Event** | `FAMILY#<familyId>#CHILD#<childId>` | `DOSE#<epochMs>#<doseId>` | `productId`, `ingredients[]`, `doseMlOrTabs`, `caregiverId`, `cedarDecision`, `evalHash`, `ttl` (30d) |
| **Home Cabinet Item** | `FAMILY#<familyId>` | `CABINET#<productId>` | `displayName`, `formulation`, `ingredients[]`, `containsCpmPeFdc`, `restrictedUnderMonths`, `addedBy`, `addedAt` |
| **Idempotency Record** | `IDEM#<idempotencyKey>` | `LOCK` | `doseId`, `createdAt`, `ttl` (24h) |

**Atomic Commit (`TransactWriteItems`):**
1. `Put` on `IDEM#<idempotencyKey>` with `ConditionExpression: "attribute_not_exists(PK)"` (prevents double-tap retries).
2. `Update` on `STATE#LATEST` incrementing `version = version + 1`, with:
   `ConditionExpression: "attribute_not_exists(PK) OR (#v = :expectedVersion AND :nowEpoch - lastDoseEpochSec >= :minLockSeconds)"`
3. `Put` on `DOSE#<epochMs>#<doseId>` recording the verified dose.

If two caregivers submit concurrently, DynamoDB atomically rejects the second transaction with `TransactionCanceledException` → API returns `409 Conflict` with `"Another caregiver logged a dose just now. Refreshing family ledger."`

### 5.7 Infrastructure as Code & Ops Guardrails (`infra/`)
- **Single-Stack AWS CDK v2 (TypeScript)** targeting `ap-south-1`.
- **Security & Compliance:** `cdk-nag` (AwsSolutionsChecks) + CDK `Template` assertions in unit tests; least-privilege IAM per Lambda; S3 scan bucket blocks all public access with 1-hour lifecycle expiry (no PII/photos retained).
- **Observability & Safety Ops:**
  - AWS X-Ray active tracing on API Gateway and Lambda.
  - CloudWatch Alarm on `PolicyEvaluationError` / heartbeat metric with **`TreatMissingData: BREACHING`** (so silent failures trigger alerts).
  - EventBridge rule capturing high-severity `DENY` / kill-switch events for audit logging.
  - SSM Parameter Store `/matragate/prod/kill-switch` (`"false"` / `"true"`) checked on every evaluation—flipping it immediately fails closed across the entire fleet without redeploying.

---

## 6. REST API Contract

Base URL: `https://<api-id>.execute-api.ap-south-1.amazonaws.com`

| Method & Path | Request Body | Response (`200` / `201` / `409`) |
|---|---|---|
| `GET /v1/health` | — | `{ status, region, killSwitchActive, policySha256 }` |
| `PUT /v1/families/{familyId}/children/{childId}` | `{ name, ageMonths, weightKg }` | `{ childId, version, updatedAt }` |
| `GET /v1/families/{familyId}/children/{childId}/ledger` | — | `{ child, stateVersion, rolling24hTotals, doses[] }` |
| `POST /v1/evaluate` | `{ familyId, childId, caregiverId, imageBase64 \| demoScenarioId, proposedAmount, proposedUnit, language: "hi" \| "en" }` | `{ verdict: "ALLOW" \| "DENY", reasonCodes[], extraction, pkSummary, cedarPoliciesTriggered[], explanationText, audioBase64, evalToken, expectedVersion, awsProof }` |
| `POST /v1/doses/commit` | `{ familyId, childId, caregiverId, evalToken, expectedVersion, idempotencyKey }` | `201 Created { doseId, newVersion }` or `409 Conflict { code: "DUPLICATE_CAREGIVER_RACE" }` |

---

## 7. Monorepo Layout & 3-Person Ownership Split

Designed so all **3 teammates own distinct, verifiable production modules** (strong commit history for Amazon Fast-Track):

```text
/home/antigravity/matragate/
├── infra/                        # [P1] CDK v2 TypeScript stack, cdk-nag, CloudWatch/X-Ray/SSM
├── services/
│   ├── ledger/                   # [P1] DynamoDB single-table client, conditional-write Txn + race tests
│   └── agent/                    # [P3] Python 3.12 Strands agent, Bedrock Nova + Textract + Polly + Cedar hook
├── packages/
│   ├── fdc-graph/                # [P2] Curated Indian OTC FDC ingredient graph (JSON + loader)
│   ├── pk-engine/                # [P2] Deterministic fixed-point mg/kg & 24h PK calculator + unit tests
│   └── cedar-verifier/           # [P2] Cedar schema, policies, cedarpy tests + Rust symcc formal proofs
├── web/                          # [P3] Mobile-first React/Vite PWA, Camera, 4 Demo Scenarios, AWS Live Proof HUD
├── docs/
│   ├── DESIGN.md                 # End-to-end technical design doc
│   └── adr/                      # Architecture Decision Records (Fail-Closed OCR, Polly vs Sonic, Fixed-Point Cedar)
└── .github/workflows/ci.yml      # Runs PK tests, Cedar tests, Rust symcc proofs, CDK assertions & cdk-nag
```

### Ownership Matrix

| Teammate | Primary Ownership | Fast-Track Interview Story |
|---|---|---|
| **P1 (Infra + Distributed State)** | `infra/`, `services/ledger/`, CI/CD, X-Ray/CloudWatch/SSM | *"I built the single-stack CDK infra with `cdk-nag`, `TreatMissingData=BREACHING` alarms, SSM kill switch, and DynamoDB transactional optimistic locking to eliminate concurrent caregiver double-dosing."* |
| **P2 (Formal Safety + Domain Math)** | `packages/pk-engine/`, `packages/fdc-graph/`, `packages/cedar-verifier/` (Rust `symcc`) | *"I designed fixed-point PK math and formally verified our Cedar authorization policies with `cedar-policy-symcc` SMT proofs so policy bugs can never permit a toxic dose or under-4 FDC."* |
| **P3 (Multimodal Agent + Product)** | `services/agent/`, `web/`, Demo Photography & 2:45 Video | *"I built the Strands + Bedrock Nova + Textract dual-extraction pipeline with fail-closed OCR corroboration, Polly Hindi/English voice explanations, and the PWA with the live AWS telemetry HUD."* |

---

## 8. The 4 Physical Demo Scenarios & 2:45 Video Shot List

### Shopping List (~₹100 at any Indian pharmacy)
1. **Paracetamol Pediatric Drops** (check label, typically 100 mg/mL) + a 5 mL cap/syringe
2. **Paracetamol Pediatric Syrup** (check label, typically 120 mg/5 mL)
3. **CPM + Phenylephrine Cold Syrup** (e.g., Sinarest / Wikoryl — confirm printed under-4 warning)
4. **Dolo 650 Blister Strip** — **cut with scissors** so the mg strength / expiry on half the foil back is clipped off!

### 2:45 Video Shot List (Strict < 3:00 Limit)

| Timestamp | Visual on Screen | Message / Proof Point |
|---|---|---|
| **0:00–0:20** | Cold open on real table at night: feverish winter medicine shelf (drops, syrup, cold syrup, scissor-cut foil strip). | *"December, 2 AM, feverish toddler. Four real Indian household risks—and why a normal chatbot is dangerous here."* |
| **0:20–0:55** | **Demo 1 (Drops Mix-up):** Snap photo of drops, enter 5 mL for 13 kg toddler → instant red **`DENY: SINGLE_DOSE_EXCEEDED`** (38.5 mg/kg vs 15 mg/kg cap) + **Polly Hindi voice warning** plays aloud. | Shows end-to-end live AWS call + instant emotional payoff. |
| **0:55–1:25** | **Demo 2 (Hidden Stacking + Under-4 FDC):** Log a safe syrup dose (`ALLOW`), then scan CPM+PE cold syrup → red **`DENY: UNDER_4_RESTRICTED_FDC` + `CUMULATIVE_24H_LIMIT`**. | Shows 24h cross-product ledger + Aug 2026 restriction warning. |
| **1:25–1:50** | **Demo 3 (Scissor-Cut Blister Strip):** Snap cut Dolo strip with missing mg foil → amber-red **`DENY: UNVERIFIABLE_LABEL`**. | *"Instead of hallucinating like an LLM, MATRAGATE fails closed."* |
| **1:50–2:15** | **Demo 4 (Concurrent Caregiver Race) + Live AWS Proof:** Tap "Simulate Concurrent Parent" → `409 Conflict` from DynamoDB. Expand **AWS Live Proof HUD** + quick cut to AWS Console (`ap-south-1` X-Ray trace, DynamoDB table, CloudWatch alarm, and `cargo test` Rust `symcc` SMT proof green pass). | Directly satisfies **Built on AWS** & **Execution** criteria + Amazon Fast-Track depth. |
| **2:15–2:45** | Architecture slide ("AI Proposes, Formal Math Decides"), safety disclaimer ("not medical advice"), 3-person split, GitHub repo link. | Clean, memorable close under 2:50. |

---

## 9. Testing & Verification Matrix

| Suite | Tooling | Pass Criterion |
|---|---|---|
| **PK Engine Unit & Boundary Tests** | `pytest` | 100% pass on 14.99 vs 15.01 mg/kg, 59.99 vs 60.01 mg/kg/24h, 3.9h vs 4.0h interval, rounding-up safety |
| **Cedar Runtime Policy Tests** | `cedarpy` + `pytest` | Every `forbid` rule verified individually and in combination; verified safe dose returns `ALLOW` |
| **Formal SMT Verification** | Rust `cedar-policy-symcc` | All 5 safety theorems + 1 non-vacuity check pass (`0 counterexamples`) |
| **Ledger Concurrency Race Test** | `pytest` + live DynamoDB (or LocalStack/Moto + live `ap-south-1`) | 5 parallel commit requests → exactly **1** succeeds (`201`), **4** fail (`409`) |
| **Infrastructure Compliance** | Jest + `aws-cdk-lib/assertions` + `cdk-nag` | Zero unsuppressed `AwsSolutions` errors; `TreatMissingData=BREACHING` asserted |
| **Real-Photo Glare & Cut-Strip Test** | Live `/v1/evaluate` against phone photos | 4/4 physical demo scenarios return exact expected verdict + Hindi/English audio |

---

## 10. 48-Hour Execution Schedule (IST)

| Window | Milestone | Owners |
|---|---|---|
| **Fri Dec 18, 18:30–22:00** | Admin setup (AWS IAM user, \$10 budget alert, Bedrock Nova access in `ap-south-1`, public GitHub repo, SheerID). Scaffold monorepo + deploy hello-world CDK stack to `ap-south-1`. | All + Agents |
| **Fri Dec 18, 22:00–02:00** | Build vertical slice: `pk-engine` + `fdc-graph` + `cedar-verifier` (P2), `ledger` + CDK stack (P1), `agent` Nova+Textract+Polly endpoint (P3). | P1, P2, P3 |
| **Sat Dec 19, 10:00–15:00** | Wire full E2E pipeline on live `ap-south-1`. Build React PWA + AWS Live Proof HUD. Buy ₹100 pharmacy bottles & capture real test photos. | P1, P2, P3 |
| **Sat Dec 19, 15:00–20:00** | Complete Rust `cedar-policy-symcc` formal proofs + CI workflow + concurrent DynamoDB race test + real-photo OCR tuning (foil glare & cut strip). | P1, P2, P3 |
| **Sat Dec 19, 22:00** | **HARD FEATURE FREEZE.** End-to-end smoke test on mobile phone over cellular/Wi-Fi. | All |
| **Sun Dec 20, 10:00–15:00** | Stranger test (hand URL to a friend outside the team). Record, edit, and verify < 2:50 YouTube demo video (check playback in Incognito). | P3 + All |
| **Sun Dec 20, 15:00–19:00** | Polish README (architecture diagram, live URL, AI tool disclosure, disclaimer, licenses), write AWS Builder Center post, verify all commits fall within Dec 17–20. | All |
| **Sun Dec 20, 21:00** | **SUBMIT** (3-hour safety margin before midnight IST). | All |

### Mandatory Pre-Submission Checklist
- [ ] All 3 teammates completed **SheerID student verification** on AWS Builder Center (required for Fast-Track eligibility, graduating 2027/2028) and checked in on WeMakeDevs.
- [ ] Public GitHub repo with all commits dated within Dec 17–20, 2026, and distinct contributions from all 3 teammates.
- [ ] YouTube video `< 3:00` (unlisted or public), verified in Incognito, visibly showing live AWS execution.
- [ ] Writeup explicitly discloses AI tools used during development.
- [ ] Disclaimer *"Safety double-check, not medical advice"* visible in UI, README, and video.
