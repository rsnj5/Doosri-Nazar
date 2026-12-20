# Doosri Nazar (दूसरी नज़र)

**A second look before every dose.** Doosri Nazar checks a child's medicine dose before a parent gives it. The parent photographs the medicine they have already picked and enters the amount; the app answers **OK to give** or **Don't give this dose**, in Hindi or English.

Built for **WeMakeDevs × AWS Winter Hacks**. Runs serverless on AWS in Mumbai (`ap-south-1`). `MatraGate` is the code name used for the repository, the AWS stack and the code; parents only ever see **Doosri Nazar**.

> **Not medical advice.** Doosri Nazar is a fail-closed household double-check. It never diagnoses, prescribes or suggests a medicine or an amount. When a label is unclear or a dose is out of bounds, it refuses and tells the parent to ask a doctor or pharmacist.

---

## Features

- **Three tabs:** **Check** (child, dose check and result), **Reminders** and **Medicines**. A result gets the screen to itself; Invite and Log out sit in the ⋯ menu.
- **Dose check:** photograph the label, enter the amount (ml, drops, tablets or half a tablet) and get **OK to give** or **Don't give this dose** with the reason in plain words.
- **How was this checked?** Every overdose or too-soon refusal has a panel showing the child's weight and age, the calculation (for example `15 mg × 13 kg = 195 mg`), the last dose and minimum gap, and links to the published source of each limit.
- **When the photo can't be verified:** a cut strip or blurry photo often doesn't show the salt and mg, so the app doesn't guess. A "Which medicine is this?" list pops up with the closest matches, the parent's saved medicines first. If the parent is sure a match is the same as their box, they pick it and the dose is checked as usual. The result is marked "picked from the list" (ADR-0006).
- **One family, two phones:** parents sign in with email or Google (Amazon Cognito). The first parent starts the family and sends a one-time invite link (valid 48 hours). Both phones share one record of doses given; when one parent logs a dose, the other parent's phone gets a "Dose logged" notification.
- **Several children:** each child has their own record and reminders; the medicines at home are shared.
- **Reminders:** right under a result, one tap sets a reminder for when the next dose is allowed. The reminder is checked when it is set, so it can never be an unsafe dose. It rings on Android and arrives as a push notification on both parents' phones, even with the app closed. **Given** logs the dose after a last check; **Not given** closes it.
- **Medicines at home:** a shared cabinet with expiry, stock (it goes down with each logged dose) and warnings for risky combinations, such as paracetamol drops (100 mg/ml) next to paracetamol syrup (24 mg/ml).
- **Hindi or English, never mixed:** in Hindi mode every screen, error and notification is in Hindi; only medicine names stay as printed on the label. **Read aloud** speaks the result (Amazon Polly).
- **Web and Android:** a PWA served from CloudFront, and an Android app built from the same code with Capacitor (`web/android`).

## How it decides: AI proposes, rules decide

| Layer | Technology | What it guarantees |
| --- | --- | --- |
| Label reading | Amazon Textract + Amazon Bedrock Nova Lite (APAC inference profile), in parallel | A label counts only when both read every salt and its mg and Nova is at least 70% confident; otherwise it is unverified. |
| Composition catalog | `packages/fdc-graph` | Matches by salt and strength, not brand, so unseen local generics still work. |
| Dose maths | `packages/pk-engine` (fixed-point `Decimal`) | mg/kg, 24-hour totals and hours since the last dose, computed deterministically. No LLM does arithmetic. |
| Decision | AWS Cedar policies + Rust `cedar-policy-symcc` (cvc5) | 19 SMT theorems proved, 0 counterexamples, across `ApproveDose` and `CommitDose`. The Strands agent can only log a dose through a Cedar-guarded tool. |
| Shared record | Amazon DynamoDB `TransactWriteItems` | Two parents logging at once can't both succeed; stock updates with the dose. |

Formal proofs cover the policy logic, not the camera: that is why label reading fails closed when the two readers disagree.

### Dose limits

| Medicine | Single dose | 24 h total | Minimum gap | Other |
| --- | --- | --- | --- | --- |
| Paracetamol | 15 mg/kg, max 1000 mg | 60 mg/kg, max 4000 mg | 4 h | Not within 6 h of ibuprofen |
| Ibuprofen | 10 mg/kg, max 400 mg | 30 mg/kg, max 1200 mg | 6 h | Blocked under 6 months; not within 4 h of paracetamol |
| Cetirizine, 2–5 years | 2.5 mg | 5 mg | 12 h | Under 2 years: ask a doctor |
| Cetirizine, 6–11 years | 5 mg | 10 mg | 12 h | |
| Cetirizine, 12 years and over | 10 mg | 10 mg | 24 h | |
| Levocetirizine, 2–5 years | 1.25 mg | 1.25 mg | 24 h | Under 2 years: ask a doctor |
| Levocetirizine, 6–11 years | 2.5 mg | 2.5 mg | 24 h | |
| Levocetirizine, 12 years and over | 5 mg | 5 mg | 24 h | |
| Anything else (mefenamic acid, CPM, PE, …) | — | — | — | **Not checked, ask a pharmacist** (`NO_DOSE_RULE`, never a pass) |

Always refused:
- **Under 3 months:** every dose needs a doctor.
- **Under 4 years:** chlorpheniramine + phenylephrine combinations (MoHFW S.O. 4595(E)).
- **Unsafe splitting:** ordinary tablets may be halved (the limits apply to the half); capsules and SR, ER, CR, XR, MR, DSR or EC tablets are never split.
- **Same dose twice:** a second log of the same dose within 60 seconds.

Switching between paracetamol and ibuprofen is blocked inside the other medicine's gap, because the NHS advises alternating them only on a doctor's or nurse's advice. Combination products (Ibugesic Plus, Combiflam) are checked against both limits.

**Sources:** paracetamol: [bpac NZ](https://bpac.org.nz/2018/paracetamol.aspx), [Sydney Children's Hospitals Network](https://resources.schn.health.nsw.gov.au/policies/policies/pdf/2008-8006.pdf); ibuprofen: [MSF Medical Guidelines](https://medicalguidelines.msf.org/viewport/EssDr/english/ibuprofen-oral-16683877.html); dosing gaps: [American Family Physician, 2012](https://www.aafp.org/pubs/afp/issues/2012/0301/p518.html); cetirizine and levocetirizine: product labels (US FDA, UK SmPC), stricter value where they differ. The limits are encoded as published; the app has not been clinically validated.

## AWS architecture

One CDK v2 stack in `ap-south-1` (`infra/lib/matragate-stack.ts`), checked with `cdk-nag`. No NAT, RDS or always-on compute.

- **Amazon CloudFront + private S3:** serves the PWA.
- **Amazon Cognito:** email and Google sign-in, families, one-time invites. The API checks family membership on every request.
- **Amazon API Gateway (HTTP API) → AWS Lambda:** two Python 3.12 functions on ARM64 (the API, and the push sender for reminders), traced with **AWS X-Ray**.
- **Private scan bucket:** label photos are deleted after 1 day.
- **Amazon Textract + Amazon Bedrock Nova Lite:** read the label; **Strands Agents** with a Cedar-guarded commit tool.
- **Amazon DynamoDB:** family record, children, doses, cabinet, reminders and push subscriptions.
- **Amazon EventBridge Scheduler:** fires reminders as Web Push (VAPID); "Dose logged" pushes go to the other parent.
- **Amazon Polly:** reads results aloud in Hindi or English.
- **AWS Systems Manager:** kill switch that stops every check at once, and the VAPID private key (SecureString).
- **Amazon EventBridge + Amazon CloudWatch:** audit rule for high-severity refusals, and an alarm with `TreatMissingData: BREACHING`.

## Repository layout

| Path | What's there |
| --- | --- |
| `infra/` | CDK stack, cdk-nag, infrastructure tests |
| `services/agent/` | Label reading, dose check, Strands agent, Polly, push messages |
| `services/ledger/` | Families, children, dose record, cabinet, reminders, push subscriptions |
| `packages/fdc-graph/` | Salt and product catalog (`catalog.v1.json`) |
| `packages/pk-engine/` | Dose maths and antihistamine age bands |
| `packages/cedar-verifier/` | Cedar policies, evaluator, Rust SymCC proofs (`symcc-proofs/`) |
| `web/` | React + TypeScript + Vite + Tailwind PWA; Android app in `web/android` |
| `specs/`, `docs/adr/`, `AGENTS.md` | Requirements (EARS, REQ-01 to REQ-17), OpenAPI 3.1 contract, design decisions |

## Build, test and deploy

Run every check (spec parity, Python tests, SymCC proofs, CDK synth with cdk-nag, web build and tests):

```bash
./scripts/verify.sh
```

First deploy from Windows, including AWS account setup and Google sign-in: [`docs/DEPLOY.md`](docs/DEPLOY.md).

Package the Lambda bundle and deploy:

```bash
./scripts/package_lambda.sh --install-deps
```

```bash
(cd infra && npx cdk deploy -c vapidSubject=mailto:<you>)
```

For push notifications, generate a VAPID key pair once and store the private key only in SSM, never in git:

```bash
python3 scripts/generate_vapid_keys.py
```

```bash
aws ssm put-parameter --region ap-south-1 --type SecureString --name /matragate/prod/vapid-private-key --value '<private key>'
```

Build the web app against the deployed stack, using the `HttpApiEndpoint` and `UserPoolClientId` stack outputs and the public VAPID key:

```bash
cd web && VITE_API_BASE_URL=<HttpApiEndpoint> VITE_COGNITO_CLIENT_ID=<UserPoolClientId> VITE_COGNITO_REGION=ap-south-1 VITE_VAPID_PUBLIC_KEY=<public key> npm run build
```

Without `VITE_API_BASE_URL`, the web app runs an offline simulator with no sign-in.

## AI tooling and license

Built with Spec-Driven Development (`AGENTS.md`, `specs/`), with AI coding agents (Antigravity and Claude Code) helping with scaffolding, tests and CDK code. Everything is checked by `./scripts/verify.sh`, the SymCC proofs, cdk-nag and automated tests.

Released under the [MIT License](LICENSE).
