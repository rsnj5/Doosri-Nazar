import catalogJson from "../../packages/fdc-graph/fdc_graph/catalog.v1.json";
import type {
  AntihistamineSummary,
  CabinetAddRequest,
  CabinetHazard,
  CabinetItem,
  CabinetItemInput,
  CabinetOffer,
  CabinetIngredient,
  CabinetResponse,
  CabinetSource,
  CabinetStockEdit,
  CatalogProduct,
  IdentificationCandidate,
  IdentificationSource,
  Reminder,
  ReminderInput,
  ChildProfile,
  ChildProfileInput,
  ChildSummary,
  ProposedUnit,
  CommitDoseRequest,
  CommitDoseResponse,
  ConflictResponse,
  DemoScenarioId,
  DoseCheckContext,
  DoseRecord,
  EvaluateRequest,
  EvaluateResponse,
  ExtractionResult,
  Formulation,
  HealthResponse,
  LedgerResponse,
  ReasonCode,
} from "./types";

export const SAFETY_DISCLAIMER =
  "Safety double-check tool only — NOT medical advice. Always confirm with a doctor or pharmacist.";

const SIM_POLICY_SHA256 =
  "8e4c2a19f47b3d1e6c90b2a5d17f08c4e3219ab7d5f01a8c2d6e4f9031b7c5e2";

/** Capsules and slow-release or enteric-coated tablets must never be split (same list as the backend). */
const MUST_NOT_SPLIT_RE =
  /\b(?:capsules?|caps?|sr|er|cr|xr|xl|mr|dr|dsr|ec|retard|sustained|extended|controlled|modified|delayed|prolonged|enteric)\b/i;

export function mustNotSplit(name: string): boolean {
  return MUST_NOT_SPLIT_RE.test(name);
}

interface ScenarioTemplate {
  brandName: string;
  productId: string | null;
  formulation: ExtractionResult["formulation"];
  labelCompleteness: ExtractionResult["labelCompleteness"];
  confidencePct: number;
  labelVerified: boolean;
  textractTokensMatched: string[];
  textractBlockCount: number;
  containsCpmPeFdc: boolean;
  isNonSplittable: boolean;
  ingredients: { name: string; mgPerUnit?: number }[];
  /** Printed expiry (YYYY-MM) and pack size the label scan would read. */
  expiry?: string;
  packSize?: number;
}

const SCENARIO_TEMPLATES: Record<DemoScenarioId, ScenarioTemplate> = {
  drops_mixup_5ml: {
    brandName: "Calpol Paediatric Drops (100 mg/mL)",
    productId: "calpol_paediatric_drops_100",
    formulation: "drops",
    labelCompleteness: "complete",
    confidencePct: 97,
    labelVerified: true,
    textractTokensMatched: ["paracetamol ip", "100"],
    textractBlockCount: 42,
    containsCpmPeFdc: false,
    isNonSplittable: true,
    ingredients: [{ name: "paracetamol", mgPerUnit: 100 }],
    expiry: "2028-03",
    packSize: 15,
  },
  cpm_pe_stacking_under4: {
    brandName: "Sinarest New Syrup",
    productId: "cpm_pe_pcm_cold_syrup",
    formulation: "syrup",
    labelCompleteness: "complete",
    confidencePct: 95,
    labelVerified: true,
    textractTokensMatched: ["paracetamol ip", "125mg/5ml", "phenylephrine", "5mg/5ml", "chlorpheniramine", "2mg/5ml"],
    textractBlockCount: 54,
    containsCpmPeFdc: true,
    isNonSplittable: true,
    ingredients: [
      { name: "paracetamol", mgPerUnit: 25 },
      { name: "phenylephrine", mgPerUnit: 1 },
      { name: "chlorpheniramine", mgPerUnit: 0.4 },
    ],
    expiry: "2027-11",
    packSize: 60,
  },
  cut_blister_dolo650: {
    brandName: "Dolo-650 (Scissor-Cut Blister Strip)",
    productId: null,
    formulation: "cut_blister",
    labelCompleteness: "clipped",
    confidencePct: 58,
    labelVerified: false,
    textractTokensMatched: ["paracetamol"],
    textractBlockCount: 19,
    containsCpmPeFdc: false,
    isNonSplittable: true,
    ingredients: [{ name: "paracetamol", mgPerUnit: 0 }],
  },
  safe_syrup_5ml: {
    brandName: "Calpol 120 Paediatric Suspension",
    productId: "calpol_paediatric_syrup_120",
    formulation: "syrup",
    labelCompleteness: "complete",
    confidencePct: 96,
    labelVerified: true,
    textractTokensMatched: ["paracetamol ip", "120mg/5ml"],
    textractBlockCount: 46,
    containsCpmPeFdc: false,
    isNonSplittable: true,
    ingredients: [{ name: "paracetamol", mgPerUnit: 24 }],
    expiry: "2028-01",
    packSize: 60,
  },
};

// ---------------------------------------------------------------------------
// Catalog (the same curated JSON the backend's fdc-graph package loads)
// ---------------------------------------------------------------------------

interface RawCatalogIngredient {
  name: string;
  mgPerMl?: number;
  mgPerTablet?: number;
}

interface RawCatalogProduct {
  id: string;
  displayName: string;
  aliases: string[];
  formulation: string;
  adultFormulation?: boolean;
  splittable?: boolean;
  containsCpmPeFdc?: boolean;
  restrictedUnderMonths?: number | null;
  ingredients: RawCatalogIngredient[];
}

const CATALOG: RawCatalogProduct[] = (catalogJson as unknown as { products: RawCatalogProduct[] }).products;

/** Ingredients the PK engine has dose rules for; anything else is "Not checked". */
// Cetirizine/levocetirizine label limits by age band (REQ-17). Mirrors
// packages/pk-engine/pk_engine/antihistamines.py and policies.cedar; stricter of US and UK/EU labels.
// [minMonths, maxMonthsExclusive, singleMaxMg, max24hMg, minGapHours]
const ANTIHISTAMINE_BANDS: Record<string, [number, number, number, number, number][]> = {
  cetirizine: [
    [24, 72, 2.5, 5, 12],
    [72, 144, 5, 10, 12],
    [144, 217, 10, 10, 24],
  ],
  levocetirizine: [
    [24, 72, 1.25, 1.25, 24],
    [72, 144, 2.5, 2.5, 24],
    [144, 217, 5, 5, 24],
  ],
};
const antihistamineBand = (name: string, ageMonths: number) =>
  ANTIHISTAMINE_BANDS[name]?.find(([lo, hi]) => lo <= ageMonths && ageMonths < hi) ?? null;
const antihistamineGapHours = (name: string, ageMonths: number) => antihistamineBand(name, ageMonths)?.[4] ?? 24;
const mgX100 = (mg: number) => (mg > 0 ? Math.ceil(Math.round(mg * 1e6) / 1e4) : 0);
const DOSE_RULED_INGREDIENTS = new Set(["paracetamol", "ibuprofen", "cetirizine", "levocetirizine"]);
const MIN_INTERVAL_HOURS: Record<string, number> = { paracetamol: 4, ibuprofen: 6 };
const ADULT_MAX_SINGLE_MG: Record<string, number> = { paracetamol: 1000, ibuprofen: 400 };
const ADULT_MAX_DAILY_MG: Record<string, number> = { paracetamol: 4000, ibuprofen: 1200 };
const PCM_SINGLE_CAP = 15;
const PCM_DAILY_CAP = 60;
const IBU_SINGLE_CAP = 10;
const IBU_DAILY_CAP = 30;
const REMINDER_HORIZON_MS = 48 * 3600 * 1000;
const EXPIRING_SOON_DAYS = 30;
const DEFAULT_LOW_STOCK: Record<string, number> = { ml: 20, tablet: 4 };
const LIQUIDS = new Set(["drops", "syrup", "suspension"]);

export const IDENTIFICATION_LABELS: Record<IdentificationSource, string> = {
  label: "Verified from label",
  cabinet: "Matched to your cabinet",
  parent_confirmed: "Confirmed by you",
  unidentified: "Not identified",
};

export function compositionText(ingredients: CabinetIngredient[], formulation: string): string {
  return ingredients
    .map((ing) => {
      const name = ing.name.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
      if (ing.mgPerTablet !== undefined) return `${name} ${ing.mgPerTablet} mg per tablet`;
      if (ing.mgPerMl !== undefined) {
        if (formulation === "syrup" || formulation === "suspension") {
          return `${name} ${Number((ing.mgPerMl * 5).toFixed(2))} mg per 5 mL`;
        }
        return `${name} ${ing.mgPerMl} mg per mL`;
      }
      return name;
    })
    .join(" + ");
}

function catalogPublic(p: RawCatalogProduct): CatalogProduct {
  return {
    productId: p.id,
    displayName: p.displayName,
    formulation: p.formulation as Formulation,
    composition: compositionText(p.ingredients, p.formulation),
    ingredients: p.ingredients.map((i) => ({ ...i })),
    containsCpmPeFdc: Boolean(p.containsCpmPeFdc),
    restrictedUnderMonths: p.restrictedUnderMonths ?? null,
  };
}

function normalizeText(text: string): string {
  return text
    .toLowerCase()
    .replace(/\./g, "")
    .replace(/[-_/,()[\]:;]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Ratcliff/Obershelp similarity (the same measure as Python's difflib ratio). */
function similarity(a: string, b: string): number {
  if (!a.length && !b.length) return 1;
  const matches = (x: string, y: string): number => {
    if (!x.length || !y.length) return 0;
    let bestLen = 0;
    let bestI = 0;
    let bestJ = 0;
    for (let i = 0; i < x.length; i++) {
      for (let j = 0; j < y.length; j++) {
        let k = 0;
        while (i + k < x.length && j + k < y.length && x[i + k] === y[j + k]) k++;
        if (k > bestLen) {
          bestLen = k;
          bestI = i;
          bestJ = j;
        }
      }
    }
    if (bestLen === 0) return 0;
    return (
      bestLen +
      matches(x.slice(0, bestI), y.slice(0, bestJ)) +
      matches(x.slice(bestI + bestLen), y.slice(bestJ + bestLen))
    );
  };
  return (2 * matches(a, b)) / (a.length + b.length);
}

function searchScore(normQuery: string, candidate: string): number {
  const normCand = normalizeText(candidate);
  if (!normCand) return 0;
  if (normQuery === normCand) return 1;
  if (normCand.startsWith(normQuery) || ` ${normCand}`.includes(` ${normQuery}`)) return 0.95;
  const whole = similarity(normQuery, normCand);
  const candWords = normCand.split(" ");
  const qWords = normQuery.split(" ");
  const wordScores = qWords.map((w) => Math.max(...candWords.map((cw) => similarity(w, cw))));
  const words = wordScores.reduce((a, b) => a + b, 0) / wordScores.length;
  return Math.max(whole, words);
}

/** Spelling-tolerant search; typed numbers must match exactly ("dolo 650" never returns Dolo 500). */
function searchRawProducts(query: string, limit = 8, minScore = 0.72): RawCatalogProduct[] {
  const normQuery = normalizeText(query ?? "");
  if (!normQuery) return [];
  const queryNumbers = normQuery.match(/\d+(?:\.\d+)?/g) ?? [];
  const scored: { score: number; idx: number; p: RawCatalogProduct }[] = [];
  CATALOG.forEach((p, idx) => {
    const names = [p.displayName, ...p.aliases];
    if (queryNumbers.length) {
      const nameNumbers = new Set(names.flatMap((n) => normalizeText(n).match(/\d+(?:\.\d+)?/g) ?? []));
      if (!queryNumbers.every((n) => nameNumbers.has(n))) return;
    }
    const best = Math.max(...names.map((n) => searchScore(normQuery, n)));
    if (best >= minScore) scored.push({ score: best, idx, p });
  });
  scored.sort((a, b) => b.score - a.score || a.idx - b.idx);
  return scored.slice(0, Math.max(1, limit)).map((s) => s.p);
}

function brandQuery(brandName: string): string {
  return brandName
    .replace(/\([^)]*\)/g, " ")
    .replace(/\b(scissor|cut|blister|strip|tablet|tab|tablets|syrup|suspension|drops)\b/gi, " ")
    .replace(/-/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .join(" ");
}

function cabinetItemFromProduct(p: RawCatalogProduct): Omit<CabinetItem, "addedAt" | "addedBy" | "source"> {
  return {
    productId: p.id,
    displayName: p.displayName,
    formulation: p.formulation as Formulation,
    containsCpmPeFdc: Boolean(p.containsCpmPeFdc),
    restrictedUnderMonths: p.restrictedUnderMonths ?? null,
    ingredients: p.ingredients.map((i) => ({ ...i })),
    adultFormulation: Boolean(p.adultFormulation),
    splittable: Boolean(p.splittable),
  };
}

function catalogById(productId: string): RawCatalogProduct | undefined {
  return CATALOG.find((p) => p.id === productId);
}

// ---------------------------------------------------------------------------
// Cabinet hazards (mirrors ledger.compute_cabinet_hazards)
// ---------------------------------------------------------------------------

function expiryEndMs(expiry: string): number | null {
  const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(expiry);
  if (!m) return null;
  return Date.UTC(Number(m[1]), Number(m[2]), 1); // first instant of the following month
}

export function computeHazards(items: CabinetItem[], nowMs = Date.now()): CabinetHazard[] {
  const hazards: CabinetHazard[] = [];
  const dropsIds: string[] = [];
  const syrupIds: string[] = [];
  const pcmIds: string[] = [];
  const cpmIds: string[] = [];

  for (const item of items) {
    const hasPcm = item.ingredients.some((i) => i.name === "paracetamol");
    if (hasPcm) {
      pcmIds.push(item.productId);
      if (item.formulation === "drops") dropsIds.push(item.productId);
      if (item.formulation === "syrup" || item.formulation === "suspension") syrupIds.push(item.productId);
    }
    if (item.containsCpmPeFdc) cpmIds.push(item.productId);
  }

  if (dropsIds.length > 0 && syrupIds.length > 0) {
    hazards.push({
      code: "CONCENTRATION_MIXUP_RISK",
      severity: "HIGH",
      message:
        "Shelf has both concentrated paracetamol drops and paracetamol syrup. Never pour drops with a 5 mL syrup cap.",
      productIds: Array.from(new Set([...dropsIds, ...syrupIds])),
    });
  }
  if (new Set(pcmIds).size >= 2) {
    hazards.push({
      code: "HIDDEN_PARACETAMOL_STACKING_RISK",
      severity: "HIGH",
      message: `${new Set(pcmIds).size} medicines on your shelf contain paracetamol. Stacking cold syrups with fever drops risks crossing 60 mg/kg/day.`,
      productIds: Array.from(new Set(pcmIds)),
    });
  }
  if (cpmIds.length > 0) {
    hazards.push({
      code: "UNDER_4_RESTRICTED_ITEM_ON_SHELF",
      severity: "MEDIUM",
      message:
        "Shelf holds a chlorpheniramine + phenylephrine (CPM+PE) FDC restricted for children under 4 years under MoHFW S.O. 4595(E).",
      productIds: Array.from(new Set(cpmIds)),
    });
  }

  const expired: string[] = [];
  const expiring: string[] = [];
  const low: CabinetItem[] = [];
  for (const item of items) {
    const end = item.expiry ? expiryEndMs(item.expiry) : null;
    if (end !== null) {
      if (nowMs >= end) expired.push(item.productId);
      else if (end - nowMs <= EXPIRING_SOON_DAYS * 86400 * 1000) expiring.push(item.productId);
    }
    if (typeof item.quantityRemaining === "number") {
      let threshold = item.lowStockThreshold;
      if (threshold === undefined) {
        threshold = DEFAULT_LOW_STOCK[item.quantityUnit ?? "ml"] ?? 0;
        // A full 15 mL drops bottle is not "low": cap the default at a quarter of the pack.
        if (item.packSize && item.packSize > 0) threshold = Math.min(threshold, item.packSize * 0.25);
      }
      if (item.quantityRemaining <= threshold) low.push(item);
    }
  }
  if (expired.length) {
    hazards.push({
      code: "EXPIRED_ON_SHELF",
      severity: "HIGH",
      message: "A medicine on the shelf is past its printed expiry date. Do not use it; ask a pharmacist how to dispose of it.",
      productIds: expired,
    });
  }
  if (expiring.length) {
    hazards.push({
      code: "EXPIRING_SOON",
      severity: "MEDIUM",
      message: `A medicine on the shelf expires within ${EXPIRING_SOON_DAYS} days.`,
      productIds: expiring,
    });
  }
  if (low.length) {
    hazards.push({
      code: "LOW_STOCK",
      severity: "MEDIUM",
      message: `Running low: ${low.map((i) => i.displayName).join(", ")}. Restock before the next fever night.`,
      productIds: low.map((i) => i.productId),
    });
  }
  return hazards;
}

// ---------------------------------------------------------------------------
// Simulator
// ---------------------------------------------------------------------------

export type SimError = { code: string; message: string } & Record<string, unknown>;
export type SimResult<T> = { ok: true; data: T } | { ok: false; status: number; error: SimError };

function fail(status: number, code: string, message: string, extra: Record<string, unknown> = {}): SimResult<never> {
  return { ok: false, status, error: { code, message, ...extra } };
}

interface SimDoseSummary {
  productId: string;
  displayName: string;
  proposedAmount: number;
  proposedUnit: "ml" | "tablet";
  ingredientsMg: Record<string, number>;
  cabinetProductId?: string;
}

interface KnownComposition {
  extraction: ExtractionResult;
  containsCpmPeFdc: boolean;
  isNonSplittable: boolean;
  textractBlockCount: number;
}

function knownComposition(
  item: Pick<CabinetItemInput, "productId" | "displayName" | "formulation" | "ingredients" | "containsCpmPeFdc" | "adultFormulation" | "splittable">,
  source: IdentificationSource,
  proposedAmount: number
): KnownComposition {
  const ingredients = item.ingredients.map((ing) => {
    const mg = ing.mgPerTablet ?? ing.mgPerMl;
    return {
      name: ing.name,
      ...(mg && mg > 0 ? { mgPerUnit: mg } : {}),
      proposedDoseMg: Number(((mg ?? 0) * proposedAmount).toFixed(2)),
    };
  });
  const complete = ingredients.length > 0 && ingredients.every((i) => i.mgPerUnit !== undefined);
  const names = new Set(ingredients.map((i) => i.name));
  return {
    extraction: {
      brandName: item.displayName,
      productId: item.productId,
      formulation: item.formulation,
      labelCompleteness: complete ? "complete" : "unreadable",
      confidencePct: complete ? 100 : 0,
      labelVerified: complete,
      textractTokensMatched: [],
      ingredients,
      identificationSource: source,
      identificationLabel: IDENTIFICATION_LABELS[source],
    },
    containsCpmPeFdc: Boolean(item.containsCpmPeFdc || (names.has("chlorpheniramine") && names.has("phenylephrine"))),
    isNonSplittable: mustNotSplit(item.displayName),
    textractBlockCount: 0,
  };
}

function ingredientsMgFor(item: CabinetItem, amount: number): Record<string, number> {
  const out: Record<string, number> = {};
  for (const ing of item.ingredients) {
    const perUnit = ing.mgPerTablet ?? ing.mgPerMl ?? 0;
    if (perUnit > 0) out[ing.name] = Number((perUnit * amount).toFixed(4));
  }
  return out;
}

function cappedX100(doseMg: number, weightKg: number, capMgPerKg: number, adultMaxMg: number): number {
  if (doseMg <= 0) return 0;
  return Math.ceil(Math.max((doseMg * 100) / weightKg, (doseMg * 100 * capMgPerKg) / adultMaxMg));
}

export class LocalMatraGateSimulator {
  private children = new Map<string, ChildProfile>();
  private stateVersions = new Map<string, number>();
  private doses = new Map<string, (DoseRecord & { epochMs: number })[]>();
  private reminders = new Map<string, Reminder[]>();
  private idempotencyKeys = new Set<string>();
  private tokens = new Map<
    string,
    { familyId: string; childId: string; expectedVersion: number; verdict: "ALLOW" | "DENY"; doseSummary: SimDoseSummary }
  >();
  private cabinetTokens = new Map<string, { familyId: string; item: CabinetItemInput }>();
  private cabinets = new Map<string, CabinetItem[]>();
  private killSwitchActive = false;

  constructor() {
    this.seedDefaults("fam-home", "child-1");
  }

  private childKey(familyId: string, childId: string): string {
    return `${familyId}::${childId}`;
  }

  private seedDefaults(familyId: string, childId: string): void {
    const key = this.childKey(familyId, childId);
    if (!this.children.has(key)) {
      this.children.set(key, {
        familyId,
        childId,
        name: "",
        ageMonths: 28,
        weightKg: 13.0,
        stateVersion: 0,
        updatedAt: new Date().toISOString(),
        profileSet: false,
      });
      this.stateVersions.set(key, 0);
      this.doses.set(key, []);
      this.reminders.set(key, []);
    }
    if (!this.cabinets.has(familyId)) this.cabinets.set(familyId, []);
  }

  reset(familyId = "fam-home", childId = "child-1"): void {
    // Every child of the family (a test may have added a second one).
    for (const map of [this.children, this.stateVersions, this.doses, this.reminders] as Map<string, unknown>[]) {
      for (const key of [...map.keys()]) if (key.startsWith(`${familyId}::`)) map.delete(key);
    }
    this.cabinets.delete(familyId);
    this.idempotencyKeys.clear();
    this.tokens.clear();
    this.cabinetTokens.clear();
    this.killSwitchActive = false;
    this.seedDefaults(familyId, childId);
  }

  async getHealth(): Promise<HealthResponse> {
    return {
      status: "ok",
      region: "ap-south-1",
      killSwitchActive: this.killSwitchActive,
      policySha256: SIM_POLICY_SHA256,
      symccVerified: true,
      disclaimer: SAFETY_DISCLAIMER,
    };
  }

  async upsertChildProfile(familyId: string, childId: string, input: ChildProfileInput): Promise<ChildProfile> {
    this.seedDefaults(familyId, childId);
    const key = this.childKey(familyId, childId);
    const ver = this.stateVersions.get(key) ?? 0;
    const updated: ChildProfile = {
      familyId,
      childId,
      name: input.name,
      ageMonths: input.ageMonths,
      weightKg: input.weightKg,
      stateVersion: ver,
      updatedAt: new Date().toISOString(),
      profileSet: true,
    };
    this.children.set(key, updated);
    return { ...updated };
  }

  private nextEligibleAt(doses: DoseRecord[], ageMonths: number): Record<string, string | null> {
    const out: Record<string, string | null> = {};
    const gaps: Record<string, number> = {
      ...MIN_INTERVAL_HOURS,
      cetirizine: antihistamineGapHours("cetirizine", ageMonths),
      levocetirizine: antihistamineGapHours("levocetirizine", ageMonths),
    };
    for (const [ingredient, hours] of Object.entries(gaps)) {
      const last = doses
        .filter((d) => (d.ingredientsMg[ingredient] ?? 0) > 0)
        .map((d) => Date.parse(d.timestamp))
        .reduce<number | null>((acc, t) => (acc === null || t > acc ? t : acc), null);
      out[ingredient] = last === null ? null : new Date(last + hours * 3600 * 1000).toISOString();
    }
    // No switching between paracetamol and ibuprofen inside the other's gap (REQ-03.4).
    const later = (a: string | null, b: string | null) => (a === null ? b : b === null ? a : a > b ? a : b);
    const pcm = out.paracetamol ?? null;
    const ibu = out.ibuprofen ?? null;
    out.paracetamol = later(pcm, ibu);
    out.ibuprofen = later(ibu, pcm);
    return out;
  }

  async getChildLedger(familyId: string, childId: string): Promise<LedgerResponse> {
    this.seedDefaults(familyId, childId);
    const key = this.childKey(familyId, childId);
    const child = this.children.get(key)!;
    const stateVersion = this.stateVersions.get(key) ?? 0;
    const nowMs = Date.now();
    const cutoff = nowMs - 86400 * 1000;
    const recent = (this.doses.get(key) ?? []).filter((d) => d.epochMs >= cutoff);

    const rolling24hMg: Record<string, number> = {};
    for (const d of recent) {
      for (const [k, v] of Object.entries(d.ingredientsMg)) {
        rolling24hMg[k] = Number(((rolling24hMg[k] ?? 0) + v).toFixed(2));
      }
    }
    const rolling24hMgPerKg: Record<string, number> = {};
    for (const [k, v] of Object.entries(rolling24hMg)) {
      rolling24hMgPerKg[k] = Number((v / child.weightKg).toFixed(2));
    }
    const doses = recent
      .slice()
      .sort((a, b) => b.epochMs - a.epochMs)
      .map(({ epochMs: _omit, ...rest }) => rest);

    // Pending reminders, plus resolved ones from the last 24 h, soonest first.
    const reminders = (this.reminders.get(key) ?? [])
      .filter((r) => r.status === "pending" || r.dueEpochSec * 1000 >= cutoff)
      .slice()
      .sort((a, b) => a.dueEpochSec - b.dueEpochSec)
      .map((r) => ({ ...r }));

    return {
      child: { ...child, stateVersion },
      stateVersion,
      rolling24hMg,
      rolling24hMgPerKg,
      doses,
      reminders,
      nextEligibleAt: this.nextEligibleAt(doses, child.ageMonths),
    };
  }

  private cabinetResponse(familyId: string, addedItem?: CabinetItem): CabinetResponse {
    const items = (this.cabinets.get(familyId) ?? []).map((i) => ({ ...i }));
    return { familyId, items, hazards: computeHazards(items), ...(addedItem ? { addedItem: { ...addedItem } } : {}) };
  }

  async getCabinet(familyId: string): Promise<CabinetResponse> {
    this.seedDefaults(familyId, "child-1");
    return this.cabinetResponse(familyId);
  }

  private storeCabinetItem(
    familyId: string,
    base: CabinetItemInput,
    addedBy: string,
    source: CabinetSource,
    edits: CabinetStockEdit
  ): CabinetItem {
    const isTablet = base.formulation === "tablet";
    const packSize = edits.packSize ?? base.packSize;
    const item: CabinetItem = {
      ...base,
      addedBy,
      source,
      addedAt: new Date().toISOString(),
      quantityUnit: isTablet ? "tablet" : "ml",
      ...(edits.expiry ?? base.expiry ? { expiry: edits.expiry ?? base.expiry } : {}),
      ...(packSize !== undefined ? { packSize } : {}),
    };
    const remaining = edits.quantityRemaining ?? base.quantityRemaining ?? packSize;
    if (remaining !== undefined) item.quantityRemaining = remaining;
    if (edits.lowStockThreshold !== undefined) item.lowStockThreshold = edits.lowStockThreshold;
    const items = (this.cabinets.get(familyId) ?? []).filter((i) => i.productId !== item.productId);
    this.cabinets.set(familyId, [...items, item]);
    return item;
  }

  private validateEdits(edits: CabinetStockEdit): SimResult<never> | null {
    if (edits.expiry !== undefined && !/^\d{4}-(0[1-9]|1[0-2])$/.test(edits.expiry)) {
      return fail(400, "INVALID_EXPIRY", "Expiry must look like 2027-08 (year-month)");
    }
    for (const field of ["quantityRemaining", "packSize", "lowStockThreshold"] as const) {
      const v = edits[field];
      if (v !== undefined && (!Number.isFinite(v) || v < 0 || v > 10000)) {
        return fail(400, "INVALID_STOCK", `${field} must be between 0 and 10000`);
      }
    }
    return null;
  }

  /**
   * POST /cabinet. A cabinetToken (from a verified scan) stores the item as "label".
   * A catalogProductId, or a hand-typed item, is stored as "manual": the app never
   * claims a hand-entered composition was verified from the label.
   */
  async addCabinetItem(familyId: string, input: CabinetAddRequest): Promise<SimResult<CabinetResponse>> {
    this.seedDefaults(familyId, "child-1");
    const edits: CabinetStockEdit = {
      expiry: (input as CabinetStockEdit).expiry,
      quantityRemaining: (input as CabinetStockEdit).quantityRemaining,
      packSize: (input as CabinetStockEdit).packSize,
      lowStockThreshold: (input as CabinetStockEdit).lowStockThreshold,
    };
    const invalid = this.validateEdits(edits);
    if (invalid) return invalid;

    if ("cabinetToken" in input) {
      const entry = this.cabinetTokens.get(input.cabinetToken);
      if (!entry || entry.familyId !== familyId) {
        return fail(403, "INVALID_CABINET_TOKEN", "This scan can no longer be added. Scan the label again.");
      }
      const added = this.storeCabinetItem(familyId, entry.item, input.addedBy, "label", edits);
      return { ok: true, data: this.cabinetResponse(familyId, added) };
    }
    if ("catalogProductId" in input) {
      const product = catalogById(input.catalogProductId);
      if (!product) return fail(404, "NOT_FOUND", "Unknown catalog product");
      const added = this.storeCabinetItem(familyId, cabinetItemFromProduct(product), input.addedBy, "manual", edits);
      return { ok: true, data: this.cabinetResponse(familyId, added) };
    }
    const added = this.storeCabinetItem(familyId, { ...input }, input.addedBy, "manual", edits);
    return { ok: true, data: this.cabinetResponse(familyId, added) };
  }

  async updateCabinetItem(
    familyId: string,
    productId: string,
    changes: CabinetStockEdit
  ): Promise<SimResult<CabinetResponse>> {
    this.seedDefaults(familyId, "child-1");
    const invalid = this.validateEdits(changes);
    if (invalid) return invalid;
    const items = this.cabinets.get(familyId) ?? [];
    const item = items.find((i) => i.productId === productId);
    if (!item) return fail(404, "NOT_FOUND", "That medicine is not in this family's cabinet");
    for (const [k, v] of Object.entries(changes)) {
      if (v !== undefined) (item as unknown as Record<string, unknown>)[k] = v;
    }
    return { ok: true, data: this.cabinetResponse(familyId) };
  }

  async removeCabinetItem(familyId: string, productId: string): Promise<CabinetResponse> {
    this.seedDefaults(familyId, "child-1");
    const items = (this.cabinets.get(familyId) ?? []).filter((i) => i.productId !== productId);
    this.cabinets.set(familyId, items);
    return this.cabinetResponse(familyId);
  }

  private candidateFromTemplate(tpl: ScenarioTemplate): CabinetItemInput | null {
    if (!tpl.labelVerified || !tpl.productId) return null;
    const product = catalogById(tpl.productId);
    const isTablet = tpl.formulation === "tablet";
    return {
      productId: tpl.productId,
      displayName: product?.displayName ?? tpl.brandName,
      formulation: tpl.formulation as Formulation,
      containsCpmPeFdc: tpl.containsCpmPeFdc,
      restrictedUnderMonths: product?.restrictedUnderMonths ?? null,
      ingredients: tpl.ingredients.map((i) => ({
        name: i.name,
        ...(isTablet ? { mgPerTablet: i.mgPerUnit } : { mgPerMl: i.mgPerUnit }),
      })),
      adultFormulation: Boolean(product?.adultFormulation),
      splittable: Boolean(product?.splittable),
      ...(tpl.expiry ? { expiry: tpl.expiry } : {}),
      ...(tpl.packSize ? { packSize: tpl.packSize } : {}),
    };
  }

  private issueCabinetToken(familyId: string, item: CabinetItemInput): string {
    const token = `simcab.${btoa(JSON.stringify({ f: familyId, p: item.productId, n: Math.random() }))}`;
    this.cabinetTokens.set(token, { familyId, item: { ...item } });
    return token;
  }

  /** Short list for the cut-strip picker: the family's own cabinet first, then the catalog. */
  identificationCandidates(brandName: string, cabinet: CabinetItem[], limit = 6): IdentificationCandidate[] {
    const query = brandQuery(brandName);
    if (!query) return [];
    const hits = searchRawProducts(query, limit);
    const hitIds = new Set(hits.map((p) => p.id));
    const firstWord = query.split(" ")[0].toLowerCase();
    const out: IdentificationCandidate[] = [];
    for (const item of cabinet) {
      const words = item.displayName.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").split(/\s+/);
      if (hitIds.has(item.productId) || (firstWord.length >= 3 && words.includes(firstWord))) {
        out.push({
          productId: item.productId,
          displayName: item.displayName,
          formulation: item.formulation,
          composition: compositionText(item.ingredients, item.formulation),
          source: "cabinet",
        });
      }
    }
    const inCabinet = new Set(out.map((c) => c.productId));
    for (const p of hits) {
      if (!inCabinet.has(p.id)) {
        const pub = catalogPublic(p);
        out.push({
          productId: pub.productId,
          displayName: pub.displayName,
          formulation: pub.formulation,
          composition: pub.composition,
          source: "catalog",
        });
      }
    }
    return out.slice(0, limit);
  }

  async searchCatalog(query: string): Promise<CatalogProduct[]> {
    const q = query.trim();
    return (q ? searchRawProducts(q, 8) : CATALOG).map(catalogPublic);
  }

  /** "Scan my cabinet": verify a label with no dose and add it straight to the cabinet. */
  async scanToCabinet(
    familyId: string,
    input: { imageBase64?: string; demoScenarioId?: string; addedBy: string }
  ): Promise<SimResult<CabinetResponse>> {
    this.seedDefaults(familyId, "child-1");
    const tpl = input.demoScenarioId ? SCENARIO_TEMPLATES[input.demoScenarioId as DemoScenarioId] : undefined;
    const candidate = tpl ? this.candidateFromTemplate(tpl) : null;
    if (!candidate) {
      const cabinet = this.cabinets.get(familyId) ?? [];
      return fail(
        422,
        "UNVERIFIABLE_LABEL",
        "The label could not be verified. Photograph the full back of the strip or box, or pick the medicine from the list.",
        { candidates: tpl ? this.identificationCandidates(tpl.brandName, cabinet) : [] }
      );
    }
    const added = this.storeCabinetItem(familyId, candidate, input.addedBy, "label", {});
    return { ok: true, data: this.cabinetResponse(familyId, added) };
  }

  async listChildren(familyId: string): Promise<ChildSummary[]> {
    return [...this.children.values()]
      .filter((c) => c.familyId === familyId && c.profileSet)
      .map((c) => ({ childId: c.childId, name: c.name, ageMonths: c.ageMonths, weightKg: c.weightKg, profileSet: true }))
      .sort((a, b) => a.childId.localeCompare(b.childId));
  }

  private plannedDose(r: Reminder, cabinet: CabinetItem[]): DoseRecord | null {
    let mg = r.ingredientsMg;
    if (!mg) {
      const item = cabinet.find((i) => i.productId === r.cabinetProductId);
      if (!item) return null;
      mg = ingredientsMgFor(item, r.proposedAmount);
    }
    return {
      doseId: `planned-${r.reminderId}`,
      timestamp: r.dueAt,
      productId: r.cabinetProductId ?? "planned",
      displayName: r.displayName,
      proposedAmount: r.proposedAmount,
      proposedUnit: r.proposedUnit,
      caregiverId: r.createdBy,
      ingredientsMg: mg,
    };
  }

  private checkRequest(familyId: string, childId: string, caregiverId: string, cabinetProductId: string, amount: number, unit: ProposedUnit): EvaluateRequest {
    return { familyId, childId, caregiverId, cabinetProductId, proposedAmount: amount, proposedUnit: unit, language: "en" };
  }

  /** A reminder is a checked dose: the planned dose is checked for its due time when it is set. */
  async createReminder(familyId: string, childId: string, input: ReminderInput): Promise<SimResult<Reminder>> {
    this.seedDefaults(familyId, childId);
    const key = this.childKey(familyId, childId);
    const dueMs = Date.parse(input.dueAt);
    const nowMs = Date.now();
    if (!Number.isFinite(dueMs) || dueMs < nowMs - 5 * 60 * 1000 || dueMs > nowMs + REMINDER_HORIZON_MS) {
      return fail(400, "INVALID_DUE_AT", "A reminder must be due within the next 48 hours");
    }
    if (!(input.proposedAmount > 0)) return fail(400, "INVALID_AMOUNT", "Amount must be greater than 0");
    if (!input.cabinetProductId) return fail(400, "MEDICINE_REQUIRED", "Choose a saved medicine for the reminder");
    const cabinet = this.cabinets.get(familyId) ?? [];
    const item = cabinet.find((i) => i.productId === input.cabinetProductId);
    if (!item) return fail(404, "NOT_FOUND", "That medicine is not in this family's cabinet");
    if (!this.children.get(key)?.profileSet) return fail(400, "PROFILE_NOT_SET", "Add the child's age and weight first");

    const pending = (this.reminders.get(key) ?? []).filter((r) => r.status === "pending" && r.dueEpochSec * 1000 >= nowMs);
    const planned = new Map(pending.map((r) => [r.reminderId, this.plannedDose(r, cabinet)]));
    const before = pending
      .filter((r) => r.dueEpochSec * 1000 <= dueMs)
      .map((r) => planned.get(r.reminderId))
      .filter((d): d is DoseRecord => d !== null && d !== undefined);
    const res = await this.evaluateAt(
      this.checkRequest(familyId, childId, input.createdBy, item.productId, input.proposedAmount, input.proposedUnit),
      dueMs,
      before,
      false
    );
    if (!res.ok) return res;
    if (res.data.verdict !== "ALLOW") {
      const reasonCodes = res.data.reasonCodes;
      const ledger = await this.getChildLedger(familyId, childId);
      const eligible = this.nextEligibleAt([...ledger.doses, ...before], ledger.child.ageMonths);
      const earliest = Math.max(0, ...item.ingredients.map((i) => (eligible[i.name] ? Date.parse(eligible[i.name]!) : 0)));
      if (earliest > dueMs) {
        return fail(400, "TOO_EARLY", "That is sooner than the minimum gap since the last dose.", {
          earliestAt: new Date(earliest).toISOString(),
          reasonCodes,
        });
      }
      return fail(400, "REMINDER_NOT_SAFE", "That dose would not be safe at that time.", { reasonCodes });
    }
    const newMg = ingredientsMgFor(item, input.proposedAmount);
    const newDose: DoseRecord = {
      doseId: "planned-new",
      timestamp: new Date(dueMs).toISOString(),
      productId: item.productId,
      displayName: item.displayName,
      proposedAmount: input.proposedAmount,
      proposedUnit: input.proposedUnit,
      caregiverId: input.createdBy,
      ingredientsMg: newMg,
    };
    for (const later of pending.slice().sort((a, b) => a.dueEpochSec - b.dueEpochSec)) {
      const laterMs = later.dueEpochSec * 1000;
      const laterItem = cabinet.find((i) => i.productId === later.cabinetProductId);
      if (laterMs <= dueMs || laterMs - dueMs >= 86400 * 1000 || !laterItem) continue;
      const prior = [
        newDose,
        ...pending
          .filter((r) => r.reminderId !== later.reminderId && r.dueEpochSec * 1000 <= laterMs)
          .map((r) => planned.get(r.reminderId))
          .filter((d): d is DoseRecord => d !== null && d !== undefined),
      ];
      const check = await this.evaluateAt(
        this.checkRequest(familyId, childId, input.createdBy, laterItem.productId, later.proposedAmount, later.proposedUnit),
        laterMs,
        prior,
        false
      );
      if (check.ok && check.data.verdict !== "ALLOW") {
        return fail(400, "REMINDER_CLASH", "This would make a later reminder unsafe.", {
          reasonCodes: check.data.reasonCodes,
          clashWith: { displayName: later.displayName, dueAt: later.dueAt },
        });
      }
    }
    const reminder: Reminder = {
      reminderId: `rem_${Math.random().toString(16).slice(2, 10)}`,
      dueAt: new Date(dueMs).toISOString(),
      dueEpochSec: Math.floor(dueMs / 1000),
      displayName: item.displayName,
      proposedAmount: input.proposedAmount,
      proposedUnit: input.proposedUnit,
      createdBy: input.createdBy,
      createdAt: new Date(nowMs).toISOString(),
      status: "pending",
      cabinetProductId: item.productId,
      ingredientsMg: newMg,
      ...(input.note ? { note: input.note } : {}),
    };
    this.reminders.set(key, [...(this.reminders.get(key) ?? []), reminder]);
    return { ok: true, data: { ...reminder } };
  }

  /** "Given" logs the planned dose (after a last look at the ledger); "Not given" just closes it. */
  async resolveReminder(
    familyId: string,
    childId: string,
    reminderId: string,
    input: { status: "given" | "skipped"; caregiverId: string; doseId?: string }
  ): Promise<SimResult<Reminder>> {
    this.seedDefaults(familyId, childId);
    const key = this.childKey(familyId, childId);
    const reminder = (this.reminders.get(key) ?? []).find((r) => r.reminderId === reminderId);
    if (!reminder) return fail(404, "NOT_FOUND", "Reminder not found");
    if (reminder.status !== "pending") {
      return fail(409, "ALREADY_RESOLVED", `The other parent already marked this reminder as ${reminder.status}.`, {
        reminder: { ...reminder },
      });
    }
    if (input.status === "given" && input.doseId) {
      const logged = (this.doses.get(key) ?? []).some((d) => d.doseId === input.doseId);
      if (!logged) {
        return fail(400, "DOSE_NOT_LOGGED", "Run the safety check and log the dose before marking it given.");
      }
      reminder.doseId = input.doseId;
    } else if (input.status === "given") {
      const cabinet = this.cabinets.get(familyId) ?? [];
      const item = cabinet.find((i) => i.productId === reminder.cabinetProductId);
      if (!item) return fail(409, "MEDICINE_REMOVED", "This medicine is no longer saved");
      const check = await this.evaluateAt(
        this.checkRequest(familyId, childId, input.caregiverId, item.productId, reminder.proposedAmount, reminder.proposedUnit),
        Date.now(),
        [],
        true
      );
      if (!check.ok) return check;
      if (check.data.verdict !== "ALLOW" || !check.data.evalToken) {
        const ledger = await this.getChildLedger(familyId, childId);
        const eligible = this.nextEligibleAt(ledger.doses, ledger.child.ageMonths);
        const earliest = Math.max(0, ...item.ingredients.map((i) => (eligible[i.name] ? Date.parse(eligible[i.name]!) : 0)));
        return fail(409, "NOT_SAFE_NOW", "Something changed since the reminder was set. Don't give this dose now.", {
          reasonCodes: check.data.reasonCodes,
          ...(earliest > Date.now() ? { earliestAt: new Date(earliest).toISOString() } : {}),
        });
      }
      const committed = await this.commitDose({
        familyId,
        childId,
        caregiverId: input.caregiverId,
        evalToken: check.data.evalToken,
        expectedVersion: check.data.expectedVersion,
        idempotencyKey: `reminder-${familyId}-${reminderId}`,
      });
      if (!committed.ok) return fail(committed.status, committed.error.code, committed.error.message);
      reminder.doseId = committed.data.doseId;
    }
    reminder.status = input.status;
    reminder.resolvedBy = input.caregiverId;
    reminder.resolvedAt = new Date().toISOString();
    return { ok: true, data: { ...reminder } };
  }

  async evaluateDose(req: EvaluateRequest): Promise<SimResult<EvaluateResponse>> {
    return this.evaluateAt(req, Date.now(), [], true);
  }

  /**
   * The dose check at a chosen time. `planned` are doses not yet given (pending reminders);
   * only doses at or before `atMs` and within the 24 h before it count.
   */
  private async evaluateAt(
    req: EvaluateRequest,
    atMs: number,
    planned: DoseRecord[],
    checkDuplicate: boolean
  ): Promise<SimResult<EvaluateResponse>> {
    this.seedDefaults(req.familyId, req.childId);
    const fullLedger = await this.getChildLedger(req.familyId, req.childId);
    const timeline = [...fullLedger.doses, ...planned]
      .filter((d) => {
        const t = Date.parse(d.timestamp);
        return t <= atMs && t >= atMs - 86400 * 1000;
      })
      .sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp));
    const rollingAt: Record<string, number> = {};
    for (const d of timeline) {
      for (const [k, v] of Object.entries(d.ingredientsMg)) rollingAt[k] = (rollingAt[k] ?? 0) + v;
    }
    const ledger = { ...fullLedger, doses: timeline, rolling24hMg: rollingAt };
    const child = ledger.child;
    const expectedVersion = ledger.stateVersion;
    const cabinet = this.cabinets.get(req.familyId) ?? [];
    const cabinetIds = new Set(cabinet.map((i) => i.productId));

    let known: KnownComposition;
    let identificationCandidates: IdentificationCandidate[] = [];
    let cabinetOffer: CabinetOffer | null = null;
    let cabinetItemSource: CabinetSource | undefined;

    const tpl = req.demoScenarioId ? SCENARIO_TEMPLATES[req.demoScenarioId] : null;
    if (tpl) {
      const source: IdentificationSource = tpl.labelVerified ? "label" : "unidentified";
      known = {
        extraction: {
          brandName: tpl.brandName,
          productId: tpl.productId,
          formulation: tpl.formulation,
          labelCompleteness: tpl.labelCompleteness,
          confidencePct: tpl.confidencePct,
          labelVerified: tpl.labelVerified,
          textractTokensMatched: tpl.textractTokensMatched,
          ingredients: tpl.ingredients.map((ing) => ({
            name: ing.name,
            ...(ing.mgPerUnit && ing.mgPerUnit > 0 ? { mgPerUnit: ing.mgPerUnit } : {}),
            proposedDoseMg: Number(((ing.mgPerUnit ?? 0) * req.proposedAmount).toFixed(2)),
          })),
          identificationSource: source,
          identificationLabel: IDENTIFICATION_LABELS[source],
        },
        containsCpmPeFdc: tpl.containsCpmPeFdc,
        isNonSplittable: tpl.isNonSplittable,
        textractBlockCount: tpl.textractBlockCount,
      };
      if (!tpl.labelVerified) {
        identificationCandidates = this.identificationCandidates(tpl.brandName, cabinet);
      } else {
        const candidate = this.candidateFromTemplate(tpl);
        if (candidate && !cabinetIds.has(candidate.productId)) {
          cabinetOffer = {
            candidate: { ...candidate, composition: compositionText(candidate.ingredients, candidate.formulation) },
            cabinetToken: this.issueCabinetToken(req.familyId, candidate),
          };
        }
      }
    } else if (req.cabinetProductId) {
      const item = cabinet.find((i) => i.productId === req.cabinetProductId);
      if (!item) return fail(404, "NOT_FOUND", "That medicine is not in this family's cabinet");
      known = knownComposition(item, "cabinet", req.proposedAmount);
      cabinetItemSource = item.source;
    } else if (req.confirmedProductId) {
      const product = catalogById(req.confirmedProductId);
      if (!product) return fail(404, "NOT_FOUND", "Unknown catalog product");
      known = knownComposition(cabinetItemFromProduct(product), "parent_confirmed", req.proposedAmount);
    } else {
      known = {
        extraction: {
          brandName: "Uploaded Photo (Offline Simulator — Fail Closed)",
          productId: null,
          formulation: "unknown",
          labelCompleteness: "unreadable",
          confidencePct: 0,
          labelVerified: false,
          textractTokensMatched: [],
          ingredients: [],
          identificationSource: "unidentified",
          identificationLabel: IDENTIFICATION_LABELS.unidentified,
        },
        containsCpmPeFdc: false,
        isNonSplittable: true,
        textractBlockCount: 0,
      };
    }
    const extraction = known.extraction;
    if (cabinetItemSource) extraction.cabinetItemSource = cabinetItemSource;

    if (LIQUIDS.has(extraction.formulation) && req.proposedUnit !== "ml") {
      return fail(400, "UNIT_MISMATCH", `${extraction.formulation} is measured in mL, not tablets`);
    }
    if ((extraction.formulation === "tablet" || extraction.formulation === "cut_blister") && req.proposedUnit !== "tablet") {
      return fail(400, "UNIT_MISMATCH", "tablets are counted in tablets, not mL");
    }

    const doseOf = (name: string) => extraction.ingredients.find((i) => i.name === name)?.proposedDoseMg ?? 0;
    const proposedPcmMg = doseOf("paracetamol");
    const proposedIbuMg = doseOf("ibuprofen");
    const priorPcmMg = ledger.rolling24hMg.paracetamol ?? 0;
    const priorIbuMg = ledger.rolling24hMg.ibuprofen ?? 0;
    const w = child.weightKg;

    const pcmSingleX100 = cappedX100(proposedPcmMg, w, PCM_SINGLE_CAP, ADULT_MAX_SINGLE_MG.paracetamol);
    const pcm24hX100 = cappedX100(priorPcmMg + proposedPcmMg, w, PCM_DAILY_CAP, ADULT_MAX_DAILY_MG.paracetamol);
    const ibuSingleX100 = cappedX100(proposedIbuMg, w, IBU_SINGLE_CAP, ADULT_MAX_SINGLE_MG.ibuprofen);
    const ibu24hX100 = cappedX100(priorIbuMg + proposedIbuMg, w, IBU_DAILY_CAP, ADULT_MAX_DAILY_MG.ibuprofen);

    const hoursSince = (name: string): number | null => {
      const last = ledger.doses.find((d) => (d.ingredientsMg[name] ?? 0) > 0);
      if (!last) return null;
      const elapsedSec = Math.max(0, (atMs - Date.parse(last.timestamp)) / 1000);
      return Math.floor((elapsedSec * 10) / 3600);
    };
    const pcmHoursX10 = hoursSince("paracetamol");
    const ibuHoursX10 = hoursSince("ibuprofen");

    const age = child.ageMonths;
    const ahContext = {} as Record<string, number | boolean>;
    const antihistamines: Record<string, AntihistamineSummary> = {};
    for (const [name, prefix] of [
      ["cetirizine", "cet"],
      ["levocetirizine", "lcet"],
    ] as const) {
      const proposed = doseOf(name);
      const prior = ledger.rolling24hMg[name] ?? 0;
      const hoursX10 = hoursSince(name);
      ahContext[`${prefix}_single_mg_x100`] = mgX100(proposed);
      ahContext[`${prefix}_24h_projected_mg_x100`] = mgX100(prior + proposed);
      ahContext[`has_prior_${prefix}_dose`] = hoursX10 !== null;
      ahContext[`hours_since_last_${prefix}_x10`] = hoursX10 ?? 240;
      if (proposed > 0 || hoursX10 !== null) {
        const band = antihistamineBand(name, age);
        antihistamines[name] = {
          singleMg: proposed,
          projected24hMg: Number((prior + proposed).toFixed(2)),
          singleMaxMg: band ? band[2] : null,
          max24hMg: band ? band[3] : null,
          minGapHours: band ? band[4] : null,
          hoursSinceLast: hoursX10 === null ? null : hoursX10 / 10,
          notBelowAgeMonths: 24,
        };
      }
    }

    const uncheckedIngredients = extraction.ingredients
      .filter((i) => i.proposedDoseMg > 0 && !DOSE_RULED_INGREDIENTS.has(i.name))
      .map((i) => i.name);

    const isSplitTablet = req.proposedUnit === "tablet" && Math.abs(req.proposedAmount % 1) > 1e-6;
    const duplicateWindow =
      checkDuplicate && ledger.doses.length > 0 && atMs - Date.parse(ledger.doses[0].timestamp) < 60_000;

    const cedarContext: DoseCheckContext = {
      label_verified: extraction.labelVerified,
      ocr_confidence_pct: extraction.confidencePct,
      kill_switch_active: this.killSwitchActive,
      child_age_months: child.ageMonths,
      pcm_single_mg_per_kg_x100: pcmSingleX100,
      pcm_24h_projected_mg_per_kg_x100: pcm24hX100,
      ibu_single_mg_per_kg_x100: ibuSingleX100,
      ibu_24h_projected_mg_per_kg_x100: ibu24hX100,
      has_prior_pcm_dose: pcmHoursX10 !== null,
      hours_since_last_pcm_x10: pcmHoursX10 ?? 240,
      has_prior_ibu_dose: ibuHoursX10 !== null,
      hours_since_last_ibu_x10: ibuHoursX10 ?? 240,
      has_unchecked_ingredient: uncheckedIngredients.length > 0,
      contains_cpm_pe_fdc: known.containsCpmPeFdc,
      is_split_tablet: isSplitTablet,
      is_non_splittable: known.isNonSplittable,
      duplicate_window_active: duplicateWindow,
      ...(ahContext as Pick<
        DoseCheckContext,
        | "cet_single_mg_x100"
        | "cet_24h_projected_mg_x100"
        | "has_prior_cet_dose"
        | "hours_since_last_cet_x10"
        | "lcet_single_mg_x100"
        | "lcet_24h_projected_mg_x100"
        | "has_prior_lcet_dose"
        | "hours_since_last_lcet_x10"
      >),
    };

    const reasonCodes: ReasonCode[] = [];
    const cedarPoliciesTriggered: string[] = [];
    const deny = (code: ReasonCode, policy: string) => {
      reasonCodes.push(code);
      cedarPoliciesTriggered.push(policy);
    };
    const c = cedarContext;

    if (c.kill_switch_active) deny("KILL_SWITCH_ACTIVE", "forbid_kill_switch_active");
    if (!c.label_verified || c.ocr_confidence_pct < 70) deny("UNVERIFIABLE_LABEL", "forbid_unverified_or_clipped_label");
    if (c.pcm_single_mg_per_kg_x100 > 1500 || c.ibu_single_mg_per_kg_x100 > 1000) {
      deny("SINGLE_DOSE_EXCEEDED", "forbid_single_dose_exceeded");
    }
    if (c.pcm_24h_projected_mg_per_kg_x100 > 6000 || c.ibu_24h_projected_mg_per_kg_x100 > 3000) {
      deny("CUMULATIVE_24H_LIMIT", "forbid_cumulative_24h_exceeded");
    }
    if (
      (c.has_prior_pcm_dose && c.pcm_single_mg_per_kg_x100 > 0 && c.hours_since_last_pcm_x10 < 40) ||
      (c.has_prior_ibu_dose && c.ibu_single_mg_per_kg_x100 > 0 && c.hours_since_last_ibu_x10 < 60)
    ) {
      deny("MIN_INTERVAL_VIOLATED", "forbid_min_interval_violated");
    }
    if (
      (c.ibu_single_mg_per_kg_x100 > 0 && c.has_prior_pcm_dose && c.hours_since_last_pcm_x10 < 40) ||
      (c.pcm_single_mg_per_kg_x100 > 0 && c.has_prior_ibu_dose && c.hours_since_last_ibu_x10 < 60)
    ) {
      deny("PCM_IBU_SWITCH_NEEDS_ADVICE", "forbid_pcm_ibu_switch_without_advice");
    }
    if (c.contains_cpm_pe_fdc && c.child_age_months < 48) deny("UNDER_4_RESTRICTED_FDC", "forbid_under_4_cpm_pe_fdc");
    if (c.ibu_single_mg_per_kg_x100 > 0 && c.child_age_months < 6) deny("UNDER_6M_IBUPROFEN", "forbid_under_6m_ibuprofen");
    if (c.child_age_months < 3) deny("UNDER_3M_DOCTOR_REQUIRED", "forbid_under_3m_doctor_required");
    if (c.is_split_tablet && c.is_non_splittable) {
      deny("UNSAFE_TABLET_SPLIT", "forbid_unsafe_tablet_split");
    }
    if (c.duplicate_window_active) deny("DUPLICATE_CAREGIVER_WINDOW", "forbid_duplicate_caregiver_window");
    if (c.has_unchecked_ingredient) deny("NO_DOSE_RULE", "forbid_unchecked_ingredient");
    const ageM = c.child_age_months;
    if ((c.cet_single_mg_x100 > 0 || c.lcet_single_mg_x100 > 0) && ageM < 24) {
      deny("ANTIHISTAMINE_UNDER_2Y", "forbid_antihistamine_under_2y");
    }
    const [cetSingle, lcetSingle, cet24, lcet24] =
      ageM < 72 ? [250, 125, 500, 125] : ageM < 144 ? [500, 250, 1000, 250] : [1000, 500, 1000, 500];
    if (c.cet_single_mg_x100 > cetSingle || c.lcet_single_mg_x100 > lcetSingle) {
      deny("ANTIHISTAMINE_SINGLE_DOSE_EXCEEDED", "forbid_antihistamine_single_dose_exceeded");
    }
    if (c.cet_24h_projected_mg_x100 > cet24 || c.lcet_24h_projected_mg_x100 > lcet24) {
      deny("ANTIHISTAMINE_24H_LIMIT", "forbid_antihistamine_24h_exceeded");
    }
    if (
      (c.cet_single_mg_x100 > 0 && c.has_prior_cet_dose && c.hours_since_last_cet_x10 < (ageM < 144 ? 120 : 240)) ||
      (c.lcet_single_mg_x100 > 0 && c.has_prior_lcet_dose && c.hours_since_last_lcet_x10 < 240)
    ) {
      deny("ANTIHISTAMINE_MIN_INTERVAL", "forbid_antihistamine_min_interval");
    }

    const verdict: "ALLOW" | "DENY" = reasonCodes.length === 0 ? "ALLOW" : "DENY";
    if (verdict === "ALLOW") {
      reasonCodes.push("SAFE_WITHIN_LIMITS");
      cedarPoliciesTriggered.push("permit_verified_safe_dose");
    }

    const pcmSingle = Number((pcmSingleX100 / 100).toFixed(2));
    const pcm24h = Number((pcm24hX100 / 100).toFixed(2));
    const ibuSingle = Number((ibuSingleX100 / 100).toFixed(2));
    const ibu24h = Number((ibu24hX100 / 100).toFixed(2));

    let evalToken: string | null = null;
    if (verdict === "ALLOW") {
      evalToken = `sim.${btoa(JSON.stringify({ f: req.familyId, c: req.childId, v: expectedVersion, n: Date.now() }))}`;
      const ingredientsMg: Record<string, number> = {};
      for (const ing of extraction.ingredients) {
        if (ing.proposedDoseMg > 0) ingredientsMg[ing.name] = ing.proposedDoseMg;
      }
      this.tokens.set(evalToken, {
        familyId: req.familyId,
        childId: req.childId,
        expectedVersion,
        verdict: "ALLOW",
        doseSummary: {
          productId: extraction.productId ?? "generic_verified",
          displayName: extraction.brandName,
          proposedAmount: req.proposedAmount,
          proposedUnit: req.proposedUnit,
          ingredientsMg,
          ...(extraction.productId && cabinetIds.has(extraction.productId)
            ? { cabinetProductId: extraction.productId }
            : {}),
        },
      });
    }

    const explanationText = buildSimExplanation(verdict, reasonCodes, req.language, {
      brandName: extraction.brandName,
      weightKg: w,
      ageMonths: child.ageMonths,
      pcmSingle,
      pcm24h,
      ibuSingle,
      ibu24h,
      unchecked: uncheckedIngredients,
      antihistamines,
    });

    return {
      ok: true,
      data: {
        verdict,
        reasonCodes,
        cedarPoliciesTriggered,
        extraction,
        pkSummary: {
          childWeightKg: w,
          childAgeMonths: child.ageMonths,
          pcmSingleMgPerKg: pcmSingle,
          pcm24hProjectedMgPerKg: pcm24h,
          pcmSingleCapMgPerKg: PCM_SINGLE_CAP,
          pcm24hCapMgPerKg: PCM_DAILY_CAP,
          hoursSinceLastPcm: pcmHoursX10 === null ? null : Number((pcmHoursX10 / 10).toFixed(1)),
          ibuSingleMgPerKg: ibuSingle,
          ibu24hProjectedMgPerKg: ibu24h,
          ibuSingleCapMgPerKg: IBU_SINGLE_CAP,
          ibu24hCapMgPerKg: IBU_DAILY_CAP,
          hoursSinceLastIbu: ibuHoursX10 === null ? null : Number((ibuHoursX10 / 10).toFixed(1)),
          uncheckedIngredients,
          antihistamines,
          cedarContext,
        },
        explanationText,
        language: req.language,
        audioBase64: null,
        evalToken,
        expectedVersion,
        identificationCandidates,
        cabinetOffer,
        reminderSource:
          extraction.identificationSource === "cabinet" && req.cabinetProductId
            ? { cabinetProductId: req.cabinetProductId }
            : cabinetOffer
              ? { cabinetToken: cabinetOffer.cabinetToken }
              : extraction.identificationSource === "parent_confirmed" && req.confirmedProductId
                ? cabinetIds.has(req.confirmedProductId)
                  ? { cabinetProductId: req.confirmedProductId }
                  : { catalogProductId: req.confirmedProductId }
                : extraction.labelVerified && extraction.productId && cabinetIds.has(extraction.productId)
                  ? { cabinetProductId: extraction.productId }
                  : null,
        disclaimer: SAFETY_DISCLAIMER,
        awsProof: {
          region: "ap-south-1",
          xrayTraceId: `Root=1-sim-${Math.random().toString(16).slice(2, 14)}`,
          bedrockModelId: "apac.amazon.nova-lite-v1:0",
          textractBlockCount: known.textractBlockCount,
          cedarLatencyMs: 0.42,
          policySha256: SIM_POLICY_SHA256,
          symccVerified: true,
          killSwitchActive: this.killSwitchActive,
        },
      },
    };
  }

  async commitDose(
    req: CommitDoseRequest
  ): Promise<{ ok: true; status: 201; data: CommitDoseResponse } | { ok: false; status: 403 | 409; error: ConflictResponse | { code: string; message: string } }> {
    const tokenEntry = this.tokens.get(req.evalToken);
    if (
      !tokenEntry ||
      tokenEntry.verdict !== "ALLOW" ||
      tokenEntry.familyId !== req.familyId ||
      tokenEntry.childId !== req.childId ||
      tokenEntry.expectedVersion !== req.expectedVersion ||
      this.killSwitchActive
    ) {
      return {
        ok: false,
        status: 403,
        error: {
          code: "CEDAR_AUTHORIZATION_DENIED",
          message: "CedarAuthorization denied commit: invalid, expired, or non-ALLOW evalToken.",
        },
      };
    }

    const key = this.childKey(req.familyId, req.childId);
    const currentVersion = this.stateVersions.get(key) ?? 0;

    if (this.idempotencyKeys.has(req.idempotencyKey)) {
      return {
        ok: false,
        status: 409,
        error: { code: "DUPLICATE_IDEMPOTENCY_KEY", message: "Duplicate idempotency key blocked atomically.", currentVersion },
      };
    }
    if (currentVersion !== req.expectedVersion) {
      return {
        ok: false,
        status: 409,
        error: {
          code: "DUPLICATE_CAREGIVER_RACE",
          message: "Another caregiver logged a dose just now. Refreshing family ledger.",
          currentVersion,
        },
      };
    }

    const newVersion = currentVersion + 1;
    const doseId = `dose_${Math.random().toString(16).slice(2, 10)}`;
    const nowIso = new Date().toISOString();
    this.idempotencyKeys.add(req.idempotencyKey);
    this.stateVersions.set(key, newVersion);

    const summary = tokenEntry.doseSummary;
    const existing = this.doses.get(key) ?? [];
    existing.push({
      doseId,
      timestamp: nowIso,
      epochMs: Date.now(),
      productId: summary.productId,
      displayName: summary.displayName,
      proposedAmount: summary.proposedAmount,
      proposedUnit: summary.proposedUnit,
      caregiverId: req.caregiverId,
      ingredientsMg: summary.ingredientsMg,
      ...(summary.cabinetProductId ? { cabinetProductId: summary.cabinetProductId } : {}),
    });
    this.doses.set(key, existing);

    // Inventory goes down with every logged dose (never below zero).
    if (summary.cabinetProductId) {
      const item = (this.cabinets.get(req.familyId) ?? []).find((i) => i.productId === summary.cabinetProductId);
      if (item && typeof item.quantityRemaining === "number") {
        item.quantityRemaining = Math.max(0, Number((item.quantityRemaining - summary.proposedAmount).toFixed(2)));
      }
    }

    const child = this.children.get(key);
    if (child) {
      child.stateVersion = newVersion;
      child.updatedAt = nowIso;
    }

    return {
      ok: true,
      status: 201,
      data: { doseId, newVersion, committedAt: nowIso, dynamodbConditionalWrite: "COMMITTED" },
    };
  }
}

interface ExplanationFacts {
  brandName: string;
  weightKg: number;
  ageMonths: number;
  pcmSingle: number;
  pcm24h: number;
  ibuSingle: number;
  ibu24h: number;
  unchecked: string[];
  antihistamines: Record<string, AntihistamineSummary>;
}

function buildSimExplanation(
  verdict: "ALLOW" | "DENY",
  reasonCodes: ReasonCode[],
  language: "en" | "hi",
  f: ExplanationFacts
): string {
  const usesIbu = f.ibuSingle > 0;
  const unchecked = f.unchecked.map((n) => n.replace(/_/g, " ")).join(", ");
  const ahEntry = Object.entries(f.antihistamines).find(([, v]) => v.singleMg > 0);
  const [ahName, ah] = ahEntry ?? ["", null];
  const ahOnly = ah !== null && f.pcmSingle <= 0 && f.ibuSingle <= 0;
  if (language === "hi") {
    const disc = "यह केवल सुरक्षा जांच है, चिकित्सा सलाह नहीं। कृपया डॉक्टर या फार्मासिस्ट से पुष्टि करें।";
    if (verdict === "ALLOW" && ahOnly && ah) {
      return `सुरक्षा जांच अनुमति (ALLOW): ${f.brandName} में ${ah.singleMg} mg ${ahName} है, जो इस उम्र के लिए लेबल की सीमा (${ah.singleMaxMg} mg प्रति खुराक, 24 घंटे में ${ah.max24hMg} mg) के भीतर है। ${disc}`;
    }
    if (verdict === "ALLOW") {
      return usesIbu
        ? `सुरक्षा जांच अनुमति (ALLOW): ${f.brandName} (${f.weightKg} kg) के लिए आइबुप्रोफेन एकल खुराक ${f.ibuSingle} mg/kg (सीमा 10 mg/kg) और 24 घंटे का कुल योग ${f.ibu24h} mg/kg (सीमा 30 mg/kg) के भीतर है। ${disc}`
        : `सुरक्षा जांच अनुमति (ALLOW): ${f.brandName} (${f.weightKg} kg) के लिए एकल खुराक ${f.pcmSingle} mg/kg (सीमा 15 mg/kg) और 24 घंटे का कुल योग ${f.pcm24h} mg/kg (सीमा 60 mg/kg) के भीतर है। ${disc}`;
    }
    const parts: string[] = [];
    if (reasonCodes.includes("UNVERIFIABLE_LABEL")) {
      parts.push("लेबल या कटी हुई पट्टी से नमक और mg की मात्रा सत्यापित नहीं हो सकी। सूची से दवा चुनें या पट्टी/डिब्बे के पीछे की फोटो लें।");
    }
    if (reasonCodes.includes("NO_DOSE_RULE")) {
      parts.push(`जांच नहीं हुई — फार्मासिस्ट से पूछें: ${unchecked} के लिए इस ऐप में खुराक नियम नहीं है।`);
    }
    if (reasonCodes.includes("ANTIHISTAMINE_UNDER_2Y")) {
      parts.push("सेटिरिज़िन और लेवोसेटिरिज़िन के लेबल कहते हैं कि 2 साल से कम उम्र के बच्चे को देने से पहले डॉक्टर से पूछें।");
    }
    if (reasonCodes.includes("ANTIHISTAMINE_SINGLE_DOSE_EXCEEDED") && ah) {
      parts.push(`${ah.singleMg} mg ${ahName} इस उम्र के लिए लेबल की सीमा (${ah.singleMaxMg} mg प्रति खुराक) से अधिक है।`);
    }
    if (reasonCodes.includes("ANTIHISTAMINE_24H_LIMIT") && ah) {
      parts.push(`इस खुराक से 24 घंटे में ${ahName} ${ah.projected24hMg} mg हो जाएगा; लेबल ${ah.max24hMg} mg तक की अनुमति देता है।`);
    }
    if (reasonCodes.includes("ANTIHISTAMINE_MIN_INTERVAL") && ah) {
      parts.push(`बहुत जल्दी: इस उम्र में ${ahName} की दो खुराकों के बीच लेबल का अंतर ${ah.minGapHours} घंटे है।`);
    }
    if (reasonCodes.includes("UNDER_4_RESTRICTED_FDC")) {
      parts.push(`MoHFW S.O. 4595(E) के अनुसार 4 वर्ष से कम (${f.ageMonths} माह) में CPM+PE मिश्रण प्रतिबंधित है।`);
    }
    if (reasonCodes.includes("SINGLE_DOSE_EXCEEDED")) {
      parts.push(
        usesIbu
          ? `आइबुप्रोफेन एकल खुराक ${f.ibuSingle} mg/kg है जो 10 mg/kg सीमा से अधिक है।`
          : `एकल खुराक ${f.pcmSingle} mg/kg है जो 15 mg/kg सीमा से अधिक है।`
      );
    }
    if (reasonCodes.includes("CUMULATIVE_24H_LIMIT")) {
      parts.push(
        usesIbu
          ? `आइबुप्रोफेन का 24 घंटे का कुल योग ${f.ibu24h} mg/kg, 30 mg/kg सीमा से अधिक है।`
          : `24 घंटे का कुल योग ${f.pcm24h} mg/kg, 60 mg/kg सीमा से अधिक है।`
      );
    }
    if (reasonCodes.includes("MIN_INTERVAL_VIOLATED")) {
      parts.push("पिछली खुराक के बाद न्यूनतम अंतर (पैरासिटामोल 4 घंटे, आइबुप्रोफेन 6 घंटे) पूरा नहीं हुआ है।");
    }
    if (reasonCodes.includes("PCM_IBU_SWITCH_NEEDS_ADVICE")) {
      parts.push("NHS सलाह देता है कि पैरासिटामोल और आइबुप्रोफेन एक साथ न दें। इन्हें बदल-बदल कर तभी दें जब डॉक्टर या नर्स ने कहा हो।");
    }
    if (reasonCodes.includes("UNDER_6M_IBUPROFEN")) {
      parts.push("6 माह से कम उम्र में आइबुप्रोफेन नहीं दिया जाता।");
    }
    if (reasonCodes.includes("UNDER_3M_DOCTOR_REQUIRED")) {
      parts.push("3 माह से कम उम्र के शिशु को कोई भी दवा देने से पहले डॉक्टर से बात करें। इस उम्र में बुखार गंभीर हो सकता है।");
    }
    if (reasonCodes.includes("UNSAFE_TABLET_SPLIT")) {
      parts.push("बच्चे के लिए वयस्क या नॉन-स्प्लिटेबल गोली तोड़ना असुरक्षित है।");
    }
    if (reasonCodes.includes("DUPLICATE_CAREGIVER_WINDOW")) {
      parts.push("दूसरे अभिभावक ने अभी-अभी खुराक दर्ज की है।");
    }
    return `रुकें — सुरक्षा रोक (DENY): ${parts.join(" ")} ${disc}`;
  }

  if (verdict === "ALLOW" && ahOnly && ah) {
    return `Safety check ALLOW for ${f.brandName}: ${ah.singleMg} mg ${ahName} is within the label limit for this age (${ah.singleMaxMg} mg per dose, ${ah.max24hMg} mg in 24 hours). ${SAFETY_DISCLAIMER}`;
  }
  if (verdict === "ALLOW") {
    return usesIbu
      ? `Safety check ALLOW for ${f.brandName} (${f.weightKg} kg child): ibuprofen single dose is ${f.ibuSingle} mg/kg (limit 10 mg/kg) and projected 24h total is ${f.ibu24h} mg/kg (limit 30 mg/kg). ${SAFETY_DISCLAIMER}`
      : `Safety check ALLOW for ${f.brandName} (${f.weightKg} kg child): single dose is ${f.pcmSingle} mg/kg (limit 15 mg/kg) and projected 24h total is ${f.pcm24h} mg/kg (limit 60 mg/kg). ${SAFETY_DISCLAIMER}`;
  }
  const parts: string[] = [];
  if (reasonCodes.includes("UNVERIFIABLE_LABEL")) {
    parts.push(
      `Fail-closed label check: active salt & mg strength could not be corroborated for ${f.brandName}. Pick the medicine from the list, or photograph the back of the strip or box.`
    );
  }
  if (reasonCodes.includes("NO_DOSE_RULE")) {
    parts.push(`Not checked — ask a pharmacist: this app has no dose rule for ${unchecked}, so it cannot say any amount is safe.`);
  }
  if (reasonCodes.includes("ANTIHISTAMINE_UNDER_2Y")) {
    parts.push("Cetirizine and levocetirizine labels say to ask a doctor before giving them to a child under 2 years.");
  }
  if (reasonCodes.includes("ANTIHISTAMINE_SINGLE_DOSE_EXCEEDED") && ah) {
    parts.push(`${ah.singleMg} mg ${ahName} is more than the label allows for this age (${ah.singleMaxMg} mg per dose).`);
  }
  if (reasonCodes.includes("ANTIHISTAMINE_24H_LIMIT") && ah) {
    parts.push(`This dose would take ${ahName} to ${ah.projected24hMg} mg in 24 hours; the label allows ${ah.max24hMg} mg at this age.`);
  }
  if (reasonCodes.includes("ANTIHISTAMINE_MIN_INTERVAL") && ah) {
    parts.push(`Too soon: the label gap between ${ahName} doses at this age is ${ah.minGapHours} hours.`);
  }
  if (reasonCodes.includes("UNDER_4_RESTRICTED_FDC")) {
    parts.push(`Blocked under MoHFW S.O. 4595(E): chlorpheniramine + phenylephrine FDC is restricted below 4 years (${f.ageMonths} months).`);
  }
  if (reasonCodes.includes("SINGLE_DOSE_EXCEEDED")) {
    parts.push(
      usesIbu
        ? `Proposed dose delivers ${f.ibuSingle} mg/kg ibuprofen, exceeding the 10 mg/kg single-dose cap.`
        : `Proposed dose delivers ${f.pcmSingle} mg/kg paracetamol, exceeding the 15 mg/kg single-dose cap (drops vs syrup strength mismatch).`
    );
  }
  if (reasonCodes.includes("CUMULATIVE_24H_LIMIT")) {
    parts.push(
      usesIbu
        ? `Projected 24h ibuprofen total (${f.ibu24h} mg/kg) exceeds the 30 mg/kg/day ceiling.`
        : `Projected 24h paracetamol total (${f.pcm24h} mg/kg) exceeds the 60 mg/kg/day ceiling.`
    );
  }
  if (reasonCodes.includes("MIN_INTERVAL_VIOLATED")) {
    parts.push("The minimum gap since the last dose has not passed (paracetamol 4 hours, ibuprofen 6 hours).");
  }
  if (reasonCodes.includes("PCM_IBU_SWITCH_NEEDS_ADVICE")) {
    parts.push("The NHS advises not giving paracetamol and ibuprofen together. Only switch between them if a doctor or nurse told you to.");
  }
  if (reasonCodes.includes("UNDER_6M_IBUPROFEN")) {
    parts.push("Ibuprofen is blocked for babies under 6 months.");
  }
  if (reasonCodes.includes("UNDER_3M_DOCTOR_REQUIRED")) {
    parts.push("Babies under 3 months need a doctor before any medicine: fever at this age can be serious.");
  }
  if (reasonCodes.includes("UNSAFE_TABLET_SPLIT")) {
    parts.push("Splitting an adult or non-splittable tablet for a young child is unsafe.");
  }
  if (reasonCodes.includes("DUPLICATE_CAREGIVER_WINDOW")) {
    parts.push("Another caregiver logged a dose within the concurrency lock window.");
  }
  return `STOP — Safety DENY: ${parts.join(" ")} ${SAFETY_DISCLAIMER}`;
}

export const localSimulator = new LocalMatraGateSimulator();
