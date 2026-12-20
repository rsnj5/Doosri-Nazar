# Doosri Nazar (code name MATRAGATE) — A Winter Medicine Double-Check for Parents

> The app's name, everywhere a parent sees it (screens, phone app, notifications), is **Doosri Nazar** (दूसरी नज़र). `MatraGate` stays as the name of the code, the AWS stack and the repository.
>
> **One language at a time.** In Hindi mode every screen, message, error and notification is Hindi; in English mode, English. Only medicine names stay as printed on the bottle, so the parent can compare them with the label.

**Built for WeMakeDevs × AWS Winter Hacks (`ap-south-1`, Mumbai)**

> **Safety Disclaimer:** MATRAGATE is strictly a **fail-closed household safety double-check tool**, **NOT medical advice**. It never diagnoses, prescribes, or recommends a medicine or dosage. Whenever labels are ambiguous, clipped, or out of safe bounds, it refuses (`DENY`) and instructs caregivers to consult a doctor or pharmacist.

---

## Why MATRAGATE (And Why a General Chatbot Fails Here)

December in India means late-night pediatric fevers and half-used winter bottles sitting together on a shelf. A plain chatbot fails in three fatal ways where MATRAGATE's AWS architecture holds:

1. **Shared Multi-Caregiver Ledger (`REQ-09`):** Two parents on different night shifts share a rolling 24-hour family dosing log in **Amazon DynamoDB**, with atomic `TransactWriteItems` optimistic locking that blocks concurrent duplicate doses (`409 DUPLICATE_CAREGIVER_RACE`).
2. **Shared Home Medicine Cabinet (`REQ-13`):** Tracks which bottles are already in the house and proactively flags shelf hazards—including having paracetamol drops (`100 mg/mL`) next to paracetamol syrup (`24 mg/mL`), multiple paracetamol-containing cold bottles, or under-4 restricted combo syrups.
3. **Composition-First Indian Label Gate (`REQ-01`–`REQ-07`):** Because India has 100,000+ local generic brands, MATRAGATE prioritizes the printed Indian Pharmacopoeia (IP) generic salt composition (`"Each ml / 5 ml contains..."`) over brand-name lookup, corroborates **Amazon Bedrock Nova** against raw **Amazon Textract** OCR tokens, and **fails closed** on scissor-cut blister strips (`DENY: UNVERIFIABLE_LABEL`) or MoHFW **S.O. 4595(E)** under-4 chlorpheniramine + phenylephrine warnings.

---

## Core Principle: "AI Proposes, Formal Math Decides"

| Layer | Technology | Guarantee |
| --- | --- | --- |
| **Multimodal Perception** | Amazon Bedrock Nova + Amazon Textract (parallel) | Proposes label fields; deterministic Python gate sets `label_verified = false` if clipped, glared, or uncorroborated. |
| **Composition-First FDC Graph** | `packages/fdc-graph` (13 canonical winter salts + curated OTC catalog) | Works on unseen local generic brands; selects conservative max strength when label and catalog differ. |
| **Deterministic PK Math** | `packages/pk-engine` (`Decimal` fixed-point scaling) | Computes `mg/kg * 100` (fail-safe ceiling) and hours elapsed (`floor`); zero LLM arithmetic. |
| **Formally Verified Policy** | AWS Cedar (`strands-agents[cedar]`) + Rust **`cedar-policy-symcc`** (`cvc5`) | **19 SMT theorems proved (`0` counterexamples)** across `ApproveDose` & `CommitDose` + Strands `CedarAuthorization` tool gate. |
| **Atomic State & Bilingual Voice** | DynamoDB `TransactWriteItems` + Amazon Polly (`hi-IN` / `en-IN`) | Prevents two-parent race conditions and explains verdicts calmly in Hindi or English. |
| **Production AWS Guardrails** | Single-stack CDK v2 (`ap-south-1`), `cdk-nag`, X-Ray, SSM kill switch, EventBridge | Zero idle-cost infra (no NAT/RDS/EKS); CloudWatch Alarm with `TreatMissingData: BREACHING`. |

### Dose limits the engine enforces

| Medicine | Single dose | 24 h total | Minimum gap | Other |
| --- | --- | --- | --- | --- |
| Paracetamol | 15 mg/kg, never above 1000 mg | 60 mg/kg, never above 4000 mg | 4 h between paracetamol doses | Not within 6 h of ibuprofen |
| Ibuprofen | 10 mg/kg, never above 400 mg | 30 mg/kg, never above 1200 mg | 6 h | Blocked under 6 months; not within 4 h of paracetamol |
| Cetirizine, 2–5 years | 2.5 mg | 5 mg | 12 h | Under 2 years: ask a doctor |
| Cetirizine, 6–11 years | 5 mg | 10 mg | 12 h | |
| Cetirizine, 12 years and over | 10 mg | 10 mg | 24 h | |
| Levocetirizine, 2–5 years | 1.25 mg | 1.25 mg | 24 h | Under 2 years: ask a doctor |
| Levocetirizine, 6–11 years | 2.5 mg | 2.5 mg | 24 h | |
| Levocetirizine, 12 years and over | 5 mg | 5 mg | 24 h | |
| Anything else (mefenamic acid, CPM, PE, …) | — | — | — | **Not checked — ask a pharmacist** (`NO_DOSE_RULE`, never a pass) |

Other checks on every dose:
- **Label:** the photo counts only when Nova and Textract both read every salt and its mg, and Nova is at least 70% confident. A partly cut photo is fine if the salt and mg are still visible.
- **Halving tablets:** ordinary tablets may be halved; the limits above apply to the half. Capsules and slow-release or enteric-coated tablets (SR, ER, CR, XR, MR, DSR, EC…) are never split.
- **Same dose twice:** a second dose logged within 60 seconds of the last one is blocked, so two parents tapping at once can't double-dose.

Paracetamol and ibuprofen use the usual pediatric weight-based limits in standard references (e.g. BNF for Children, IAP). Cetirizine and levocetirizine use age-band limits from product labels (US FDA Drug Facts / prescribing information and UK SmPCs); where those labels differ, the stricter value is used (REQ-17). Each minimum gap applies to the next dose of that same medicine: the 4 h paracetamol gap, for example, does not block a cetirizine-only dose (Calpol leaflet and NHS: gap between paracetamol doses; Drugs.com and Patient.info list no cetirizine–paracetamol interaction). Switching between paracetamol and ibuprofen is blocked inside the other medicine's gap, because the NHS advises not giving them together and only alternating them if a doctor or nurse says to (REQ-03.4, `PCM_IBU_SWITCH_NEEDS_ADVICE`). Combination products such as Ibugesic Plus or Combiflam are checked against both limits; ask a pharmacist before using them in a child. The limits are encoded as written; the app itself has not been clinically validated.

### Family sharing, cabinet and reminders

- **Sign-in and one family, two phones:** in the deployed app each parent signs in with email and password (Amazon Cognito). Parents can also tap **Continue with Google** (docs/DEPLOY.md section 10). The first parent taps **Start our family**; **Invite** then makes a one-time invite link (`?invite=…`, valid 48 hours). **Log out** is in the header. The API checks on every request that the caller is a parent in that family, so families' records and logs never mix (REQ-15). Both phones refresh every 5 seconds and on focus. The offline demo (no API configured) has no sign-in and uses an unprotected `?family=` link.
- **Cabinet:** add from a verified scan ("Verified from label"), with **Scan my cabinet**, or pick from the catalog ("Added manually, not verified from label"). Expiry, stock, restock and low-stock alerts; stock goes down with each logged dose.
- **Several children:** a family can add as many children as it has and switch between them; each has its own log and reminders, and the medicines at home are shared.
- **Reminders:** after a dose is checked, the app offers a reminder right under the verdict (for the next dose, or for when a too-soon dose will be OK). The reminder is the safety check: the dose and time are checked when it is set, counting doses already given and the child's other reminders, so a wrong dose or a too-short gap is refused then. **Given** logs the dose (with a last look in case the other parent gave something since); **Not given** closes it. Either way the app offers the next reminder. In the Android app, reminders ring on the phone at their time. In the deployed app, tap **Turn on phone notifications** and both parents' phones get a notification when the reminder is due, even with the app closed (Web Push through EventBridge Scheduler, REQ-16). On iPhone, add the app to the Home Screen first. If a parent already marked the reminder, no notification is sent. When one parent logs a dose, the other parent's phone gets a "Dose logged" notification too, so nobody gives a second dose by mistake.
- **Cut strips:** when the label can't be read, pick the medicine (your cabinet first, spelling-tolerant search) and confirm its composition. Each verdict says how the medicine was identified (ADR-0006).

> **Honest Proof Boundary:** `cedar-policy-symcc` formally proves that the Cedar policy logic *always* returns `DENY` whenever computed inputs exceed safety invariants. Formal policy proofs cannot verify physical camera focus or lighting—which is why dual-OCR corroboration fails closed whenever label evidence is incomplete.

---

## Repository Structure & Team Ownership

| Track | Path | Scope |
| --- | --- | --- |
| **P1 (Infra & Distributed State)** | `infra/`, `services/ledger/`, `.github/workflows/` | CDK v2 (`ap-south-1`), `cdk-nag`, X-Ray/SSM/EventBridge, DynamoDB transactional ledger & cabinet |
| **P2 (Formal Safety & Domain Math)** | `packages/fdc-graph/`, `packages/pk-engine/`, `packages/cedar-verifier/` | Indian generic salt graph, fixed-point PK engine, Cedar policies, Rust `symcc-proofs` (`cvc5`) |
| **P3 (Multimodal Agent & PWA)** | `services/agent/`, `web/` | Strands agent + Nova/Textract/Polly + plain-language PWA and Android app (Capacitor, `web/android`) |
| **SDD Specs & Contracts** | `specs/`, `docs/adr/`, `AGENTS.md` | EARS requirements (`REQ-01..REQ-16`), OpenAPI 3.1, JSON Schema, Cedar v4 schema, 7 ADRs |

---

## Verification & Local Development

Run the full closed-loop verifier across all 5 stages (Spec Parity, Python + Moto + Strands suites, Rust `cedar-policy-symcc` SMT proofs, CDK + `cdk-nag` + synth, Vite build + Vitest):

```bash
./scripts/verify.sh
```

Step-by-step first deploy from Windows, including AWS account setup: [`docs/DEPLOY.md`](docs/DEPLOY.md).

Package the ARM64 Lambda deployment bundle for AWS `ap-south-1`:

```bash
./scripts/package_lambda.sh --install-deps
(cd infra && npx cdk deploy)
```

For reminder notifications, generate a VAPID key pair once. Store the private key only in SSM (never in git), and pass a contact address for push services with `-c vapidSubject=mailto:<you>` on `cdk deploy`:

```bash
python3 scripts/generate_vapid_keys.py
```

```bash
aws ssm put-parameter --region ap-south-1 --type SecureString --name /matragate/prod/vapid-private-key --value '<private key>'
```

Then build the PWA against the deployed stack, using the `HttpApiEndpoint` and `UserPoolClientId` outputs from `cdk deploy` and the public VAPID key:

```bash
cd web && VITE_API_BASE_URL=<HttpApiEndpoint> VITE_COGNITO_CLIENT_ID=<UserPoolClientId> VITE_COGNITO_REGION=ap-south-1 VITE_VAPID_PUBLIC_KEY=<public key> npm run build
```

Without `VITE_API_BASE_URL` the PWA runs the offline simulator with no sign-in.

---

## AI Tooling Disclosure & License

Built using Spec-Driven Development (`AGENTS.md`, `specs/`) with Antigravity AI coding agents assisting module scaffolding, test generation, and AWS CDK synthesis, verified deterministically via `./scripts/verify.sh`, Rust `cedar-policy-symcc` SMT proofs, `cdk-nag`, and automated unit/concurrency tests.

Released under the [MIT License](LICENSE).
