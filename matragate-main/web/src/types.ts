export type DemoScenarioId =
  | "drops_mixup_5ml"
  | "cpm_pe_stacking_under4"
  | "cut_blister_dolo650"
  | "safe_syrup_5ml";

export type ProposedUnit = "ml" | "tablet";
export type LanguageCode = "en" | "hi";
export type CaregiverId = "Mom" | "Dad";

export type ReasonCode =
  | "SAFE_WITHIN_LIMITS"
  | "SINGLE_DOSE_EXCEEDED"
  | "CUMULATIVE_24H_LIMIT"
  | "MIN_INTERVAL_VIOLATED"
  | "PCM_IBU_SWITCH_NEEDS_ADVICE"
  | "UNDER_4_RESTRICTED_FDC"
  | "UNDER_6M_IBUPROFEN"
  | "UNDER_3M_DOCTOR_REQUIRED"
  | "UNVERIFIABLE_LABEL"
  | "UNSAFE_TABLET_SPLIT"
  | "KILL_SWITCH_ACTIVE"
  | "DUPLICATE_CAREGIVER_WINDOW"
  | "NO_DOSE_RULE"
  | "ANTIHISTAMINE_UNDER_2Y"
  | "ANTIHISTAMINE_SINGLE_DOSE_EXCEEDED"
  | "ANTIHISTAMINE_24H_LIMIT"
  | "ANTIHISTAMINE_MIN_INTERVAL";

export type HazardCode =
  | "CONCENTRATION_MIXUP_RISK"
  | "HIDDEN_PARACETAMOL_STACKING_RISK"
  | "UNDER_4_RESTRICTED_ITEM_ON_SHELF"
  | "EXPIRED_ON_SHELF"
  | "EXPIRING_SOON"
  | "LOW_STOCK";

export type IdentificationSource = "label" | "cabinet" | "parent_confirmed" | "unidentified";
export type CabinetSource = "label" | "manual";
export type Formulation = "drops" | "syrup" | "suspension" | "tablet";

export interface HealthResponse {
  status: "ok" | "degraded";
  region: string;
  killSwitchActive: boolean;
  policySha256: string;
  symccVerified: boolean;
  disclaimer: string;
}

export interface ChildProfileInput {
  name: string;
  ageMonths: number;
  weightKg: number;
}

export interface ChildProfile extends ChildProfileInput {
  familyId: string;
  childId: string;
  stateVersion: number;
  updatedAt: string;
  /** False until a parent saves the child's details. */
  profileSet?: boolean;
}

export interface DoseRecord {
  doseId: string;
  timestamp: string;
  productId: string;
  displayName: string;
  proposedAmount: number;
  proposedUnit: ProposedUnit;
  caregiverId: string;
  ingredientsMg: Record<string, number>;
  cabinetProductId?: string;
}

export interface Reminder {
  reminderId: string;
  dueAt: string;
  dueEpochSec: number;
  displayName: string;
  proposedAmount: number;
  proposedUnit: ProposedUnit;
  createdBy: string;
  createdAt: string;
  status: "pending" | "given" | "skipped";
  cabinetProductId?: string;
  note?: string;
  resolvedBy?: string;
  resolvedAt?: string;
  doseId?: string;
  /** Planned mg of each ingredient (used to check the child's other reminders). */
  ingredientsMg?: Record<string, number>;
}

/** One child in the family (a family can have several). */
export interface ChildSummary {
  childId: string;
  name: string;
  ageMonths: number;
  weightKg: number;
  profileSet: boolean;
}

/** What a reminder for a checked medicine can use (reminders need a saved medicine). */
export type ReminderSource =
  | { cabinetProductId: string }
  | { cabinetToken: string }
  | { catalogProductId: string };

export interface ReminderInput {
  dueAt: string;
  proposedAmount: number;
  proposedUnit: ProposedUnit;
  createdBy: string;
  cabinetProductId?: string;
  displayName?: string;
  note?: string;
}

export interface LedgerResponse {
  child: ChildProfile;
  stateVersion: number;
  rolling24hMg: Record<string, number>;
  rolling24hMgPerKg: Record<string, number>;
  doses: DoseRecord[];
  reminders: Reminder[];
  nextEligibleAt: Record<string, string | null>;
}

export interface EvaluateRequest {
  familyId: string;
  childId: string;
  caregiverId: string;
  imageBase64?: string;
  demoScenarioId?: DemoScenarioId;
  cabinetProductId?: string;
  confirmedProductId?: string;
  proposedAmount: number;
  proposedUnit: ProposedUnit;
  language: LanguageCode;
}

export interface ExtractedIngredient {
  name: string;
  mgPerUnit?: number;
  proposedDoseMg: number;
}

export interface ExtractionResult {
  brandName: string;
  productId: string | null;
  formulation: "drops" | "syrup" | "suspension" | "tablet" | "cut_blister" | "unknown";
  labelCompleteness: "complete" | "clipped" | "unreadable";
  confidencePct: number;
  labelVerified: boolean;
  textractTokensMatched: string[];
  ingredients: ExtractedIngredient[];
  identificationSource: IdentificationSource;
  identificationLabel: string;
  cabinetItemSource?: CabinetSource;
}

export interface DoseCheckContext {
  label_verified: boolean;
  ocr_confidence_pct: number;
  kill_switch_active: boolean;
  child_age_months: number;
  pcm_single_mg_per_kg_x100: number;
  pcm_24h_projected_mg_per_kg_x100: number;
  ibu_single_mg_per_kg_x100: number;
  ibu_24h_projected_mg_per_kg_x100: number;
  has_prior_pcm_dose: boolean;
  hours_since_last_pcm_x10: number;
  has_prior_ibu_dose: boolean;
  hours_since_last_ibu_x10: number;
  has_unchecked_ingredient: boolean;
  contains_cpm_pe_fdc: boolean;
  is_split_tablet: boolean;
  is_non_splittable: boolean;
  duplicate_window_active: boolean;
  cet_single_mg_x100: number;
  cet_24h_projected_mg_x100: number;
  has_prior_cet_dose: boolean;
  hours_since_last_cet_x10: number;
  lcet_single_mg_x100: number;
  lcet_24h_projected_mg_x100: number;
  has_prior_lcet_dose: boolean;
  hours_since_last_lcet_x10: number;
}

/** Cetirizine/levocetirizine check by age band from product labels (REQ-17). Null limits: under 2 years. */
export interface AntihistamineSummary {
  singleMg: number;
  projected24hMg: number;
  singleMaxMg: number | null;
  max24hMg: number | null;
  minGapHours: number | null;
  hoursSinceLast: number | null;
  notBelowAgeMonths: number;
}

export interface PkSummary {
  childWeightKg: number;
  childAgeMonths: number;
  pcmSingleMgPerKg: number;
  pcm24hProjectedMgPerKg: number;
  pcmSingleCapMgPerKg: number;
  pcm24hCapMgPerKg: number;
  hoursSinceLastPcm: number | null;
  ibuSingleMgPerKg: number;
  ibu24hProjectedMgPerKg: number;
  ibuSingleCapMgPerKg: number;
  ibu24hCapMgPerKg: number;
  hoursSinceLastIbu: number | null;
  uncheckedIngredients: string[];
  antihistamines?: Record<string, AntihistamineSummary>;
  cedarContext: DoseCheckContext;
}

export interface AwsProof {
  region: string;
  xrayTraceId: string;
  bedrockModelId: string;
  textractBlockCount: number;
  cedarLatencyMs: number;
  policySha256: string;
  symccVerified: boolean;
  killSwitchActive: boolean;
}

export interface EvaluateResponse {
  verdict: "ALLOW" | "DENY";
  reasonCodes: ReasonCode[];
  cedarPoliciesTriggered: string[];
  extraction: ExtractionResult;
  pkSummary: PkSummary;
  explanationText: string;
  language: LanguageCode;
  audioBase64: string | null;
  evalToken: string | null;
  expectedVersion: number;
  identificationCandidates: IdentificationCandidate[];
  cabinetOffer: CabinetOffer | null;
  reminderSource?: ReminderSource | null;
  disclaimer: string;
  awsProof: AwsProof;
}

export interface IdentificationCandidate {
  productId: string;
  displayName: string;
  formulation: Formulation;
  composition: string;
  source: "cabinet" | "catalog";
}

export interface CatalogProduct {
  productId: string;
  displayName: string;
  formulation: Formulation;
  composition: string;
  ingredients: CabinetIngredient[];
  containsCpmPeFdc: boolean;
  restrictedUnderMonths: number | null;
}

export interface CabinetOffer {
  candidate: CabinetItemInput & { composition: string };
  cabinetToken: string;
}

export interface CommitDoseRequest {
  familyId: string;
  childId: string;
  caregiverId: string;
  evalToken: string;
  expectedVersion: number;
  idempotencyKey: string;
}

export interface CommitDoseResponse {
  doseId: string;
  newVersion: number;
  committedAt: string;
  dynamodbConditionalWrite: "COMMITTED";
}

export interface ConflictResponse {
  code: "DUPLICATE_CAREGIVER_RACE" | "DUPLICATE_IDEMPOTENCY_KEY";
  message: string;
  currentVersion: number;
}

export interface CabinetIngredient {
  name: string;
  mgPerMl?: number;
  mgPerTablet?: number;
}

export interface CabinetItemInput {
  productId: string;
  displayName: string;
  formulation: Formulation;
  containsCpmPeFdc: boolean;
  restrictedUnderMonths: number | null;
  ingredients: CabinetIngredient[];
  addedBy?: string;
  source?: CabinetSource;
  adultFormulation?: boolean;
  splittable?: boolean;
  expiry?: string;
  packSize?: number;
  quantityRemaining?: number;
  quantityUnit?: ProposedUnit;
  lowStockThreshold?: number;
}

export interface CabinetStockEdit {
  expiry?: string;
  quantityRemaining?: number;
  packSize?: number;
  lowStockThreshold?: number;
}

/** POST /cabinet: a signed verified scan, a catalog pick (manual), or a legacy full item. */
export type CabinetAddRequest =
  | ({ cabinetToken: string; addedBy: string } & CabinetStockEdit)
  | ({ catalogProductId: string; addedBy: string } & CabinetStockEdit)
  | (CabinetItemInput & { addedBy: string });

export interface CabinetItem extends CabinetItemInput {
  addedBy: string;
  source: CabinetSource;
  addedAt: string;
}

export interface CabinetHazard {
  code: HazardCode;
  severity: "HIGH" | "MEDIUM";
  message: string;
  productIds: string[];
}

export interface CabinetResponse {
  familyId: string;
  items: CabinetItem[];
  hazards: CabinetHazard[];
  addedItem?: CabinetItem;
}

export interface RacePhoneOutcome {
  label: "Phone A" | "Phone B";
  caregiverId: string;
  statusCode: 201 | 409 | 403;
  summary: string;
  detail: string;
}

export interface RaceSimulationResult {
  phoneA: RacePhoneOutcome;
  phoneB: RacePhoneOutcome;
  executedAt: string;
}
