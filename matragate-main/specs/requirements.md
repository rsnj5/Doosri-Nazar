# MATRAGATE — System Requirements Specification (EARS)

**Spec Version:** `1.0.0`  
**Status:** Frozen for Implementation  
**Methodology:** Spec-Driven Development (EARS notation + Executable Contracts + SMT Formal Proofs)  
**Target Environment:** AWS `ap-south-1` (Mumbai)

> **System Scope & Safety Boundary:** MATRAGATE is strictly a **fail-closed household safety double-check tool**, **not medical advice**. It never diagnoses, prescribes, or recommends drugs or doses. When uncertain, unreadable, or out of safe bounds, it refuses (`DENY`) and instructs the caregiver to consult a doctor or pharmacist.

---

## 1. Safety Invariants (Formally Verified via Cedar + `cedar-policy-symcc`)

### REQ-01 — Single-Dose Toxicity Ceiling
- **REQ-01.1:** WHEN a caregiver requests `ApproveDose` with `context.pcm_single_mg_per_kg_x100 > 1500` (> 15.00 mg/kg paracetamol), THE SYSTEM SHALL return `DENY` with reason code `SINGLE_DOSE_EXCEEDED` and matched Cedar policy `forbid_single_dose_exceeded`.
- **REQ-01.2:** WHEN a caregiver requests `ApproveDose` with `context.ibu_single_mg_per_kg_x100 > 1000` (> 10.00 mg/kg ibuprofen), THE SYSTEM SHALL return `DENY` with reason code `SINGLE_DOSE_EXCEEDED` and matched Cedar policy `forbid_single_dose_exceeded`.
- **Clinical Rationale:** Catches infant paracetamol drops (typically 100 mg/mL) poured using a 5 mL syrup cap (500 mg = 38.47 mg/kg for a 13 kg child, ~4.17× the intended 120 mg/5 mL syrup dose and ~2.6× a standard 15 mg/kg single dose).
- **Verification:** Rust `cedar-policy-symcc` Theorem `T1_single_dose_cap_never_permitted` + `pytest` boundary tests (`1500` allowed, `1501` denied).

### REQ-02 — 24-Hour Cumulative Ingredient Stacking Ceiling
- **REQ-02.1:** WHEN `context.pcm_24h_projected_mg_per_kg_x100 > 6000` (> 60.00 mg/kg paracetamol in rolling 24 hours across *all* products), THE SYSTEM SHALL return `DENY` with reason code `CUMULATIVE_24H_LIMIT` and matched Cedar policy `forbid_cumulative_24h_exceeded`.
- **REQ-02.2:** WHEN `context.ibu_24h_projected_mg_per_kg_x100 > 3000` (> 30.00 mg/kg ibuprofen in rolling 24 hours across *all* products), THE SYSTEM SHALL return `DENY` with reason code `CUMULATIVE_24H_LIMIT` and matched Cedar policy `forbid_cumulative_24h_exceeded`.
- **Clinical Rationale:** Repeated supratherapeutic dosing across a day—especially from hidden paracetamol inside Indian winter combo cold syrups—is the primary driver of pediatric hepatotoxicity.
- **Verification:** Rust `cedar-policy-symcc` Theorem `T2_cumulative_24h_cap_never_permitted` + `pytest` multi-bottle stacking tests.

### REQ-03 — Minimum Inter-Dose Interval Enforcement
- **REQ-03.1:** WHEN `context.has_prior_pcm_dose == true` AND `context.pcm_single_mg_per_kg_x100 > 0` (the new dose contains paracetamol) AND `context.hours_since_last_pcm_x10 < 40` (< 4.0 hours since the last paracetamol-containing dose), THE SYSTEM SHALL return `DENY` with reason code `MIN_INTERVAL_VIOLATED` and matched Cedar policy `forbid_min_interval_violated`.
- **REQ-03.2:** WHEN `context.has_prior_ibu_dose == true` AND `context.ibu_single_mg_per_kg_x100 > 0` AND `context.hours_since_last_ibu_x10 < 60` (< 6.0 hours since the last ibuprofen-containing dose), THE SYSTEM SHALL return `DENY` with reason code `MIN_INTERVAL_VIOLATED` and matched Cedar policy `forbid_min_interval_violated`.
- **REQ-03.3:** THE PK engine SHALL convert each dose to mg/kg as the larger of the weight-based value and the value implied by the adult maximum (paracetamol 1000 mg/dose and 4000 mg/day; ibuprofen 400 mg/dose and 1200 mg/day), so a heavy child is never allowed more than the adult maximum.
- **REQ-03.4:** WHEN (`context.ibu_single_mg_per_kg_x100 > 0` AND `context.has_prior_pcm_dose == true` AND `context.hours_since_last_pcm_x10 < 40`) OR (`context.pcm_single_mg_per_kg_x100 > 0` AND `context.has_prior_ibu_dose == true` AND `context.hours_since_last_ibu_x10 < 60`), THE SYSTEM SHALL return `DENY` with reason code `PCM_IBU_SWITCH_NEEDS_ADVICE` and matched Cedar policy `forbid_pcm_ibu_switch_without_advice`. Source: NHS guidance that paracetamol and ibuprofen should not be given at the same time to a child and only alternated if a doctor or nurse advises it (also NICE NG143, fever in under 5s). A dose with no paracetamol and no ibuprofen (for example cetirizine alone) is not blocked by either gap.
- **Verification:** Rust `cedar-policy-symcc` Theorems `T3_min_interval_never_violated`, `T3b_ibuprofen_min_interval_never_violated` + `pytest` interval boundary tests (`39` denied, `40` allowed; ibuprofen `59` denied, `60` allowed) + PK adult-cap tests.

### REQ-04 — Pediatric Regulatory Age Restrictions (Indian FDC & Infant Safety)
- **REQ-04.1:** WHEN `context.contains_cpm_pe_fdc == true` AND `context.child_age_months < 48` (child under 4 years), THE SYSTEM SHALL return `DENY` with reason code `UNDER_4_RESTRICTED_FDC` and matched Cedar policy `forbid_under_4_cpm_pe_fdc`, citing MoHFW/CDSCO S.O. 4595(E) (Aug 2026) label restriction.
- **REQ-04.2:** WHEN `context.ibu_single_mg_per_kg_x100 > 0` AND `context.child_age_months < 6` (infant under 6 months), THE SYSTEM SHALL return `DENY` with reason code `UNDER_6M_IBUPROFEN` and matched Cedar policy `forbid_under_6m_ibuprofen`.
- **REQ-04.3:** WHEN `context.child_age_months < 3`, THE SYSTEM SHALL return `DENY` with reason code `UNDER_3M_DOCTOR_REQUIRED` and matched Cedar policy `forbid_under_3m_doctor_required`, for every medicine. Basis: UK paracetamol infant labels ("do not give to babies under 2 months"; 2–3 months only after vaccination or when over 4 kg and born after 37 weeks, conditions the app cannot verify) and NICE NG143 (fever ≥ 38 °C under 3 months is high risk for serious illness).
- **Verification:** Rust `cedar-policy-symcc` Theorem `T4_under_4_cpm_pe_never_permitted` + `pytest` age boundary tests (`47` denied, `48` allowed).

### REQ-05 — Fail-Closed Label Integrity & Emergency Kill Switch Dominance
- **REQ-05.1:** IF `context.label_verified == false` OR `context.ocr_confidence_pct < 70`, THEN THE SYSTEM SHALL return `DENY` with reason code `UNVERIFIABLE_LABEL` and matched Cedar policy `forbid_unverified_or_clipped_label`.
- **REQ-05.2:** WHILE the SSM Parameter Store emergency kill switch (`/matragate/prod/kill-switch`) is `"true"` (`context.kill_switch_active == true`), THE SYSTEM SHALL return `DENY` for every evaluation with reason code `KILL_SWITCH_ACTIVE` and matched Cedar policy `forbid_kill_switch_active`.
- **REQ-05.3 (Non-Vacuity):** THE POLICY SET SHALL admit at least one valid safe request where `ApproveDose` evaluates to `ALLOW` (preventing accidental always-deny regressions).
- **Verification:** Rust `cedar-policy-symcc` Theorems `T5_unverified_label_never_permitted`, `T6_kill_switch_dominance`, and `T7_policy_non_vacuous`.

### REQ-06 — Unsafe Adult & Non-Splittable Tablet Splitting Prevention
- **REQ-06.1:** WHEN `context.is_split_tablet == true` AND `context.is_non_splittable == true`, THE SYSTEM SHALL return `DENY` with reason code `UNSAFE_TABLET_SPLIT` and matched Cedar policy `forbid_unsafe_tablet_split`.
- **REQ-06.2:** `is_non_splittable` SHALL be true for capsules, for modified-release or enteric-coated tablets (name carries SR, ER, CR, XR, XL, MR, DR, DSR, EC, retard, sustained, extended, controlled, modified, delayed, prolonged or enteric), and for cut strips (`services/agent/agent/splitting.py`).
- **Clinical Rationale:** Halving a capsule or a slow-release/enteric-coated tablet can release the whole dose at once or destroy it. Halving an ordinary tablet is allowed at any age; the single-dose and 24 h mg/kg limits still apply to the half, so half an adult tablet stays refused for a small child.
- **Verification:** Cedar policy unit tests + `symcc` assertion `T8_unsafe_tablet_split_never_permitted`.

---

## 2. Perception Integrity & Deterministic Computation

### REQ-07 — Composition-First Dual-Extraction & Generic Salt Canonicalization
- **REQ-07.1:** WHEN an image is submitted to `POST /v1/evaluate`, THE SYSTEM SHALL run Amazon Textract (`DetectDocumentText`) and Amazon Bedrock Nova multimodal extraction in parallel, prioritizing the printed generic salt composition panel (`"Each ml / Each 5 ml / Each tablet contains..."`) over brand-name lookup.
- **REQ-07.2:** THE SYSTEM SHALL normalize extracted generic salt names deterministically via `saltAliases` (defined in `specs/contracts/fdc-catalog.schema.json`) into canonical active ingredients (`paracetamol`, `ibuprofen`, `mefenamic_acid`, `chlorpheniramine`, `phenylephrine`, etc.), enabling safety evaluation for any Indian local or national generic brand even when the brand name is absent from the curated top-20 catalog.
- **REQ-07.3:** THE SYSTEM SHALL set `label_verified = true` ONLY IF:
  1. Nova reports `label_completeness` of `"complete"` or `"clipped"` AND `confidence_pct >= 70`, AND
  2. Both the canonical active salt(s) and numeric strength(s) extracted by Nova are corroborated by raw Textract OCR tokens.
- **REQ-07.4:** A partly cut or glared photo counts only when every salt and its strength are still printed and read by both readers. IF a scissor-cut blister strip, foil glare, or blur hides active ingredient or strength text, THEN THE SYSTEM SHALL NOT infer missing strength from brand name or LLM memory and SHALL set `label_verified = false`.
- **REQ-07.5:** The curated top-20 Indian OTC catalog (`catalog.v1.json`) SHALL act strictly as a secondary cross-check and cabinet helper; IF a verified printed concentration differs from a catalog default, THE SYSTEM SHALL use the higher (more conservative) concentration.
- **Verification:** `pytest` unit tests covering unknown local-brand generic salt extraction, corroboration pass, mismatch fail-closed, scissor-cut foil fail-closed, and conservative max selection.

### REQ-08 — Fail-Safe Fixed-Point Pharmacokinetic Arithmetic
- **REQ-08.1:** THE SYSTEM SHALL compute all dosing arithmetic deterministically in `packages/pk-engine` without invoking any LLM for arithmetic.
- **REQ-08.2:** THE SYSTEM SHALL convert `mg/kg` values using fail-safe ceiling rounding (`ceil(dose_mg * 100 / weight_kg)`) and elapsed intervals using fail-safe floor rounding (`floor(elapsed_sec * 10 / 3600)`), validating outputs against `specs/contracts/pk-context.schema.json`.
- **REQ-08.3:** THE SYSTEM SHALL aggregate all recorded doses for the child within the rolling 24-hour window (`now - 86400s`) per active ingredient (`paracetamol`, `ibuprofen`, `chlorpheniramine`, `phenylephrine`).
- **Verification:** `pytest` unit & property tests across boundary weights (4 kg – 60 kg), mixed-unit histories (drops + syrup + tablet), and schema validation against `pk-context.schema.json`.

---

## 3. Distributed Consistency & Agent Authorization

### REQ-09 — Atomic Concurrent Caregiver Race Prevention
- **REQ-09.1:** WHEN `POST /v1/doses/commit` is invoked, THE SYSTEM SHALL execute a single DynamoDB `TransactWriteItems` operation containing:
  1. An idempotency lock `Put` (`attribute_not_exists(PK)`),
  2. A conditional update on `STATE#LATEST` asserting `attribute_not_exists(PK) OR (#v = :expectedVersion AND :nowEpoch - lastDoseEpochSec >= :minLockSeconds)`,
  3. The immutable `DOSE#` event `Put`.
  `minLockSeconds` is 60 in the deployed stack (`MIN_LOCK_SECONDS`): a second dose for the same child within 60 seconds of the last one is refused.
- **REQ-09.2:** IF two caregivers submit commits concurrently for the same child, THEN DynamoDB SHALL commit exactly one (`201 Created`) and reject the second with HTTP `409 Conflict` (`code: "DUPLICATE_CAREGIVER_RACE"`).
- **Verification:** Automated parallel concurrency test firing 5 simultaneous commits against `services/ledger` and asserting `1 × 201` + `4 × 409`.

### REQ-10 — Strands Agent Tool-Level Authorization & Evaluation Binding
- **REQ-10.1:** THE Strands agent's `commit_dose_to_ledger` tool SHALL be guarded by Cedar authorization (`CedarAuthorization`) and SHALL refuse execution unless the signed evaluation token corresponds to an unexpired `ALLOW` verdict for the exact `(familyId, childId, expectedVersion)`.
- **REQ-10.2:** THE frontend PWA SHALL disable the "Confirm & Log Dose" action whenever `verdict != "ALLOW"`.
- **Verification:** Unit tests attempting to invoke commit with a `DENY` token, tampered token, or stale version.

---

## 4. Bilingual Voice, Proof HUD & AWS Operability

### REQ-11 — Calm Bilingual Voice Explanation & Live AWS Proof HUD
- **REQ-11.1:** WHEN `POST /v1/evaluate` completes, THE SYSTEM SHALL synthesize a concise, calm explanation in Hindi (`hi-IN`, Amazon Polly `Aditi`/`Kajal`) or English (`en-IN`) stating the verdict, exact `mg/kg` figures, and next action.
- **REQ-11.2:** EVERY `POST /v1/evaluate` response SHALL include an `awsProof` telemetry block (`region`, `xrayTraceId`, `bedrockModelId`, `textractBlockCount`, `cedarLatencyMs`, `policySha256`, `symccVerified`) rendered in the PWA's AWS Live Proof HUD.
- **REQ-11.3:** THE PWA, API response, and README SHALL display the non-medical-advice safety disclaimer.
- **Verification:** API schema contract tests against `specs/contracts/openapi.yaml` + PWA render tests.

### REQ-12 — Production AWS Infrastructure, Security & Cost Guardrails
- **REQ-12.1:** THE entire AWS footprint SHALL be defined in a single AWS CDK v2 TypeScript stack (`infra/`) targeting `ap-south-1` and passing `cdk-nag` (`AwsSolutionsChecks`) with zero unsuppressed errors.
- **REQ-12.2:** THE stack SHALL provision zero idle-cost infrastructure (no NAT Gateway, no RDS, no EKS, no OpenSearch Serverless).
- **REQ-12.3:** THE stack SHALL configure active AWS X-Ray tracing, an SSM Parameter Store kill switch (`/matragate/prod/kill-switch`), an EventBridge audit rule for high-severity `DENY` events, an S3 temporary scan bucket with `blockPublicAccess: BLOCK_ALL` and 1-hour lifecycle expiry, and a CloudWatch Alarm with `TreatMissingData: BREACHING`.
- **Verification:** `jest` CDK `Template` assertions + `cdk-nag` synthesis check in CI.

### REQ-13 — Home Medicine Cabinet & Proactive Shelf Hazard Detection
- **REQ-13.1:** THE SYSTEM SHALL allow caregivers to store verified household medicines in a shared family cabinet (`GET / POST / DELETE /v1/families/{familyId}/cabinet`) backed by DynamoDB (`PK = FAMILY#{familyId}`, `SK = CABINET#{productId}`).
- **REQ-13.2:** WHEN the family cabinet is retrieved or updated, THE SYSTEM SHALL deterministically compute shelf-level hazards:
  - `CONCENTRATION_MIXUP_RISK` if the cabinet simultaneously contains paracetamol drops and paracetamol syrup;
  - `HIDDEN_PARACETAMOL_STACKING_RISK` if 2 or more distinct products on the shelf contain paracetamol;
  - `UNDER_4_RESTRICTED_ITEM_ON_SHELF` if any cabinet product carries `containsCpmPeFdc == true` (MoHFW S.O. 4595(E)).
  - `EXPIRED_ON_SHELF` (HIGH) / `EXPIRING_SOON` (MEDIUM, 30 days) from the printed `YYYY-MM` expiry;
  - `LOW_STOCK` (MEDIUM) when `quantityRemaining` falls to the item's threshold (default 20 mL or 4 tablets, capped at a quarter of the pack).
- **REQ-13.3:** THE PWA SHALL render the shared Home Medicine Cabinet with proactive hazard warnings and allow 1-tap selection of a saved bottle for 2 AM dose evaluation.
- **REQ-13.4:** A cabinet item SHALL carry `source = "label"` only when added through a server-signed `cabinetToken` from a verified label scan (or `POST /cabinet/scan`); every other add SHALL be stored as `source = "manual"` and shown as "Added manually, not verified from label".
- **REQ-13.5:** WHEN a dose is committed for a cabinet item, THE SYSTEM SHALL lower that item's `quantityRemaining` in the same `TransactWriteItems` as the dose (shown never below 0). A bottle without a stock count never blocks the dose.
- **REQ-13.6:** THE SYSTEM SHALL support dose reminders shared by both caregivers. A reminder is a checked dose: it names a saved medicine, is due within 48 h, and WHEN it is set THE SYSTEM SHALL run the full dose check for its due time, counting the doses already given and the child's other pending reminders (planned doses), and refuse it with `TOO_EARLY` (plus `earliestAt`) for a gap, `REMINDER_NOT_SAFE` (plus `reasonCodes`) otherwise, or `REMINDER_CLASH` WHEN it would make a later pending reminder unsafe. Reminders that are already overdue and unmarked do not count as planned doses.
- **REQ-13.7:** WHEN a caregiver taps "Given", THE SYSTEM SHALL log the reminder's dose through the normal Cedar-authorized commit (one dose per reminder, idempotency key per reminder) after re-checking it against the ledger as it is at that moment, and SHALL refuse with `409 NOT_SAFE_NOW` (plus `reasonCodes`, and `earliestAt` for a gap) WHEN something changed since it was set (for example, the other parent gave a dose). A reminder is resolved once (`409 ALREADY_RESOLVED` for the second caregiver). "Given" with the `doseId` of a dose already logged by a scan is still accepted.
- **REQ-13.8:** THE PWA SHALL offer a reminder inline under the verdict, never covering it: after "I gave this dose" (for the next dose), WHEN the only reasons are timing ones (for when it will be OK), and on request WHEN a dose is OK but not given yet; and again after a reminder is marked Given or Not given. A medicine checked from a label or the list is saved to the cabinet when a reminder is set for it.
- **REQ-13.9:** A family SHALL be able to have several children (`GET /v1/families/{familyId}/children`). Each child has its own profile, ledger and reminders; the cabinet is shared by the family.
- **REQ-13.7:** WHEN the label cannot be verified, THE SYSTEM SHALL offer identification candidates (family cabinet first, then a spelling-tolerant catalog search whose typed numbers must match exactly). A dose SHALL be evaluated only after the caregiver confirms the composition, and each verdict SHALL state how the medicine was identified ("Verified from label", "Matched to your cabinet", "Confirmed by you"). See ADR-0006.
- **Verification:** `pytest services/ledger` cabinet persistence tests + `pytest services/agent` cabinet hazard API tests + PWA render build.

### REQ-14 — No Pass Without a Dose Rule
- **REQ-14.1:** WHEN a proposed dose contains any ingredient with a non-zero amount that has no dose rule in the PK engine (anything other than paracetamol, ibuprofen, cetirizine and levocetirizine, e.g. mefenamic acid, chlorpheniramine, phenylephrine), THE PK engine SHALL set `context.has_unchecked_ingredient = true` and list it in `pkSummary.uncheckedIngredients`.
- **REQ-14.2:** WHEN `context.has_unchecked_ingredient == true`, THE SYSTEM SHALL return `DENY` with reason code `NO_DOSE_RULE` and matched Cedar policy `forbid_unchecked_ingredient`, and the PWA SHALL show "Not checked — ask a pharmacist", never a pass.
- **Verification:** Rust `cedar-policy-symcc` Theorem `T11_unchecked_ingredient_never_permitted` + `pytest` (Meftal-P, chlorpheniramine, CPM+PE at 60 months) + `web/` test.

### REQ-15 — Parent Sign-In and Family Separation
- **REQ-15.1:** WHEN the stack is deployed, THE API SHALL require a Cognito-signed ID token (`Authorization: Bearer`) on every route except `GET /v1/health` and `GET /v1/catalog`, and SHALL return `401 UNAUTHENTICATED` without one.
- **REQ-15.2:** WHEN a signed-in parent calls a family-scoped route (`/v1/families/{familyId}/…`, or `/v1/evaluate` and `/v1/doses/commit` with a `familyId` in the body), THE SYSTEM SHALL check the `FAMILY#…/MEMBER#…` record and return `403 NOT_A_FAMILY_MEMBER` if the caller is not a parent in that family. Family ids are server-generated (`POST /v1/families`), not typed in.
- **REQ-15.3:** WHEN a parent shares the app with the other parent, THE SYSTEM SHALL issue a random invite code that expires after 48 hours and can be accepted only once (the invite is deleted in the same DynamoDB transaction that adds the member).
- **REQ-15.4:** WHEN the PWA runs without an API (offline demo), THE PWA SHALL keep the local simulator and SHALL say that the `?family=` link is not protected.
- **Verification:** `pytest` `test_auth_membership.py` (401, 403, single-use invite on moto) + CDK jest (authorizer on every private route) + `web/` `AuthGate.test.tsx`.

### REQ-16 — Reminder Notifications on the Phone
- **REQ-16.1:** WHEN a parent creates a next-dose reminder, THE SYSTEM SHALL create a one-time EventBridge Scheduler schedule at `dueAt` that invokes only the push sender Lambda, and SHALL report `pushScheduled`. If scheduling fails, the reminder SHALL still be saved and shown in the app.
- **REQ-16.2:** WHEN the schedule fires, THE push sender SHALL re-read the reminder and SHALL send nothing if it is no longer `pending`. Otherwise it SHALL send an encrypted Web Push (VAPID, `aes128gcm`, 30-minute TTL) to every phone subscribed for that family, and SHALL delete subscriptions the push service reports as gone (404/410).
- **REQ-16.3:** WHEN a reminder is marked Given or Not given, THE SYSTEM SHALL delete its schedule (best effort; REQ-16.2 covers a race).
- **REQ-16.4:** THE notification SHALL only say that the reminder is due and ask the parent to open the app first. It SHALL NOT tell the parent to give the dose. It SHALL be written in the language the phone chose (saved with its subscription, `en` or `hi`). The VAPID private key SHALL live only in an SSM SecureString created by the operator, never in code or the template.
- **REQ-16.5:** THE PWA SHALL offer "Turn on phone notifications" only when signed in to the live API. On iPhone it SHALL explain that the app must be added to the Home Screen first. The service worker SHALL NOT cache pages or API answers.
- **REQ-16.7:** IN the Android app (where web push does not reach the web view), THE APP SHALL schedule an on-phone notification for every pending reminder of every child in the family at its due time, re-sync them at least every minute while open, and cancel the ones that were given, skipped or removed. Both parents' phones do this after they open the app.
- **REQ-16.6:** WHEN a signed-in parent logs a dose, THE SYSTEM SHALL asynchronously ask the push sender to tell the family's OTHER subscribed phones ("Mom just logged … Check MatraGate before giving any other medicine"), never the phones of the parent who logged it. The sender SHALL re-read the dose from the ledger. A failed notification SHALL NOT affect the logged dose.
- **REQ-16.8:** THE app's visible name SHALL be "Doosri Nazar" (screens, Android app, page title, notifications). In Hindi mode every visible text SHALL be Hindi and in English mode English; only medicine names printed on the label are kept as written. The app SHALL NOT show limit percentages or "not before" times; it states plainly whether a dose is OK and, when it is too early, from what time it can be given.
- **REQ-16.9:** WHEN a dose is refused because it is too much (`SINGLE_DOSE_EXCEEDED`, `CUMULATIVE_24H_LIMIT`, `ANTIHISTAMINE_SINGLE_DOSE_EXCEEDED`, `ANTIHISTAMINE_24H_LIMIT`), THE PWA SHALL offer a collapsed "How was this checked?" panel showing the child's weight and age, the medicine in this dose, the limit and how it was worked out, and the published source of the limit. Paracetamol 15 mg/kg per dose and 60 mg/kg (max 4 g) per day: bpac NZ and Sydney Children's Hospitals Network. Ibuprofen 10 mg/kg per dose and 30 mg/kg per day: MSF Essential Drugs. Antihistamines: the product labels in REQ-17. WHEN a dose is refused as too soon (`MIN_INTERVAL_VIOLATED`, `ANTIHISTAMINE_MIN_INTERVAL`), the same panel SHALL show when the last dose with that ingredient was given, the minimum gap, the time it can be given from, a one-line reason for the gap, and the source: paracetamol 4 h and ibuprofen 6 h are the shortest gaps in the American Academy of Pediatrics fever report (every 4–6 h and 6–8 h); antihistamine gaps come from the labels in REQ-17. Other refusals do not show it.
- **Verification:** `pytest` `test_push_reminders.py` (dose-logged push skips the logger, failed commits send nothing; schedule on moto, skip when resolved, dead phones removed, real `aes128gcm` round trip) + CDK jest (schedule group, invoke-only role, no key in template) + `web/` `push.test.ts`.

### REQ-17 — Cetirizine and Levocetirizine Label Limits
Antihistamines are dosed by age band, not weight. Limits come only from product labels; where the US and UK/EU labels differ, the stricter value is used. Sources: US Children's Zyrtec Drug Facts (FDA NDA 022155); UK SmPC cetirizine 1 mg/mL oral solution (eMC); UK SmPC Xyzal 0.5 mg/mL oral solution (eMC); US levocetirizine prescribing information (DailyMed).
- **REQ-17.1:** WHEN a dose contains cetirizine or levocetirizine AND `child_age_months < 24`, THE SYSTEM SHALL return `DENY` with `ANTIHISTAMINE_UNDER_2Y` ("ask a doctor"); both labels say not under 2 years without a doctor.
- **REQ-17.2:** THE SYSTEM SHALL return `DENY` with `ANTIHISTAMINE_SINGLE_DOSE_EXCEEDED` WHEN a single dose is above: cetirizine 2.5 mg (24–71 months), 5 mg (72–143 months), 10 mg (144+ months); levocetirizine 1.25 mg, 2.5 mg, 5 mg for the same bands.
- **REQ-17.3:** THE SYSTEM SHALL return `DENY` with `ANTIHISTAMINE_24H_LIMIT` WHEN the rolling 24 h total would be above: cetirizine 5 mg (24–71 months), 10 mg (72+ months); levocetirizine 1.25 mg, 2.5 mg, 5 mg by band.
- **REQ-17.4:** THE SYSTEM SHALL return `DENY` with `ANTIHISTAMINE_MIN_INTERVAL` WHEN a cetirizine dose is less than 12 h after the last one under 144 months (24 h from 144 months, once daily), or a levocetirizine dose is less than 24 h after the last one. Reminders and "next eligible" times use the same gaps.
- **Verification:** Rust `cedar-policy-symcc` Theorems `T12`–`T15` + `pytest` `test_antihistamine_rules.py` (every band edge, twice-daily cetirizine, once-daily levocetirizine) + `web/` simulator test.

---

## 5. End-to-End Traceability Matrix

| Requirement | Contract / Policy Artifact | Formal Proof / Automated Test | Owner |
| --- | --- | --- | --- |
| `REQ-01` | `forbid_single_dose_exceeded` | `symcc::T1` + `pytest` | P2 |
| `REQ-02` | `forbid_cumulative_24h_exceeded` | `symcc::T2` + `pytest` | P2 |
| `REQ-03` | `forbid_min_interval_violated`, `forbid_pcm_ibu_switch_without_advice` | `symcc::T3`, `symcc::T16` + `pytest` | P2 |
| `REQ-04` | `forbid_under_4_cpm_pe_fdc`, `forbid_under_6m_ibuprofen`, `forbid_under_3m_doctor_required` | `symcc::T4`, `T4b`, `T4c` + `pytest` | P2 |
| `REQ-05` | `forbid_unverified_or_clipped_label`, `forbid_kill_switch_active` | `symcc::T5`, `T6`, `T7` | P2 |
| `REQ-06` | `forbid_unsafe_tablet_split` | `symcc::T8` + `pytest` | P2 |
| `REQ-07` | `openapi.yaml` (`/v1/evaluate`) | `services/agent/tests/test_corroboration.py` | P3 |
| `REQ-08` | `pk-context.schema.json`, `fdc-catalog.schema.json` | `packages/pk-engine/tests/` | P2 |
| `REQ-09` | `openapi.yaml` (`/v1/doses/commit`) | `services/ledger/tests/test_race.py` | P1 |
| `REQ-10` | `matragate.cedarschema` (`ApproveDose`, `CommitDose`) | `services/agent/tests/test_authz.py` | P3 |
| `REQ-11` | `openapi.yaml` (`AwsProof`, `EvaluateResponse`) | `web/` tests + API contract test | P3 |
| `REQ-12` | `infra/lib/matragate-stack.ts` | `infra/test/matragate-stack.test.ts` (`cdk-nag`) | P1 |
| `REQ-13` | `openapi.yaml` (`/v1/families/{familyId}/cabinet`, `/cabinet/scan`, `/reminders`, `/v1/catalog`) | `services/ledger` + `services/agent/tests/test_cabinet_reminders_identification.py` + `web/` | P1, P3 |
| `REQ-14` | `forbid_unchecked_ingredient` | `symcc::T11` + `pytest` | P2 |
| `REQ-15` | `parentJwt` security scheme + `HttpUserPoolAuthorizer` + `FAMILY#/MEMBER#` items | `pytest` + CDK jest + `vitest` | P1 |
| `REQ-16` | EventBridge Scheduler `matragate-reminders` + `MatraGatePushSenderFunction` + `PUSHSUB#` items + `public/sw.js` | `pytest` + CDK jest + `vitest` | P1/P3 |
| `REQ-17` | `forbid_antihistamine_*` (4 policies) + `pk_engine/antihistamines.py` | `symcc::T12`–`T15` + `pytest` + `vitest` | P2 |
