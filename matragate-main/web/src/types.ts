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
  | "UNDER_4_RESTRICTED_FDC"
  | "UNDER_6M_IBUPROFEN"
  | "UNVERIFIABLE_LABEL"
  | "UNSAFE_TABLET_SPLIT"
  | "KILL_SWITCH_ACTIVE"
  | "DUPLICATE_CAREGIVER_WINDOW";

export type HazardCode =
  | "CONCENTRATION_MIXUP_RISK"
  | "HIDDEN_PARACETAMOL_STACKING_RISK"
  | "UNDER_4_RESTRICTED_ITEM_ON_SHELF";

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
}

export interface LedgerResponse {
  child: ChildProfile;
  stateVersion: number;
  rolling24hMg: Record<string, number>;
  rolling24hMgPerKg: Record<string, number>;
  doses: DoseRecord[];
}

export interface EvaluateRequest {
  familyId: string;
  childId: string;
  caregiverId: string;
  imageBase64?: string;
  demoScenarioId?: DemoScenarioId;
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
  contains_cpm_pe_fdc: boolean;
  is_split_tablet: boolean;
  is_non_splittable: boolean;
  duplicate_window_active: boolean;
}

export interface PkSummary {
  childWeightKg: number;
  childAgeMonths: number;
  pcmSingleMgPerKg: number;
  pcm24hProjectedMgPerKg: number;
  pcmSingleCapMgPerKg: number;
  pcm24hCapMgPerKg: number;
  hoursSinceLastPcm: number | null;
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
  disclaimer: string;
  awsProof: AwsProof;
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
  formulation: "drops" | "syrup" | "suspension" | "tablet";
  containsCpmPeFdc: boolean;
  restrictedUnderMonths: number | null;
  ingredients: CabinetIngredient[];
  addedBy: string;
}

export interface CabinetItem extends CabinetItemInput {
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
