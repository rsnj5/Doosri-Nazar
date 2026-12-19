import type {
  CabinetHazard,
  CabinetItem,
  CabinetItemInput,
  CabinetResponse,
  ChildProfile,
  ChildProfileInput,
  CommitDoseRequest,
  CommitDoseResponse,
  ConflictResponse,
  DemoScenarioId,
  DoseCheckContext,
  DoseRecord,
  EvaluateRequest,
  EvaluateResponse,
  ExtractionResult,
  HealthResponse,
  LedgerResponse,
  ReasonCode,
} from "./types";

export const SAFETY_DISCLAIMER =
  "Safety double-check tool only — NOT medical advice. Always confirm with a doctor or pharmacist.";

const SIM_POLICY_SHA256 =
  "8e4c2a19f47b3d1e6c90b2a5d17f08c4e3219ab7d5f01a8c2d6e4f9031b7c5e2";

export const SAMPLE_CABINET_BOTTLES: CabinetItemInput[] = [
  {
    productId: "calpol_paediatric_drops_100",
    displayName: "Calpol Paediatric Drops (100 mg/mL)",
    formulation: "drops",
    containsCpmPeFdc: false,
    restrictedUnderMonths: null,
    ingredients: [{ name: "paracetamol", mgPerMl: 100 }],
    addedBy: "Mom",
  },
  {
    productId: "calpol_paediatric_syrup_120",
    displayName: "Calpol 120 Paediatric Suspension (24 mg/mL)",
    formulation: "syrup",
    containsCpmPeFdc: false,
    restrictedUnderMonths: null,
    ingredients: [{ name: "paracetamol", mgPerMl: 24 }],
    addedBy: "Dad",
  },
  {
    productId: "cpm_pe_pcm_cold_syrup",
    displayName: "Sinarest New Syrup (PCM + CPM + PE)",
    formulation: "syrup",
    containsCpmPeFdc: true,
    restrictedUnderMonths: 48,
    ingredients: [
      { name: "paracetamol", mgPerMl: 25 },
      { name: "phenylephrine", mgPerMl: 1 },
      { name: "chlorpheniramine", mgPerMl: 0.4 },
    ],
    addedBy: "Mom",
  },
  {
    productId: "dolo_650_tablet",
    displayName: "Dolo-650 Adult Tablet (650 mg)",
    formulation: "tablet",
    containsCpmPeFdc: false,
    restrictedUnderMonths: 144,
    ingredients: [{ name: "paracetamol", mgPerTablet: 650 }],
    addedBy: "Dad",
  },
];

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
  },
};

function computeHazards(items: CabinetItem[]): CabinetHazard[] {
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
    if (item.containsCpmPeFdc) {
      cpmIds.push(item.productId);
    }
  }

  if (dropsIds.length > 0 && syrupIds.length > 0) {
    hazards.push({
      code: "CONCENTRATION_MIXUP_RISK",
      severity: "HIGH",
      message:
        "Shelf has both concentrated paracetamol drops (100 mg/mL) and syrup (24 mg/mL). Never pour drops with a 5 mL syrup cap.",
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
        "Shelf holds a chlorpheniramine + phenylephrine (CPM+PE) FDC restricted for children under 4 years under MoHFW S.O. 4595(E) (Aug 2026).",
      productIds: Array.from(new Set(cpmIds)),
    });
  }
  return hazards;
}

interface SimDoseSummary {
  productId: string;
  displayName: string;
  proposedAmount: number;
  proposedUnit: "ml" | "tablet";
  ingredientsMg: Record<string, number>;
}

export class LocalMatraGateSimulator {
  private children = new Map<string, ChildProfile>();
  private stateVersions = new Map<string, number>();
  private doses = new Map<string, (DoseRecord & { epochMs: number })[]>();
  private idempotencyKeys = new Set<string>();
  private tokens = new Map<
    string,
    { familyId: string; childId: string; expectedVersion: number; verdict: "ALLOW" | "DENY"; doseSummary: SimDoseSummary }
  >();
  private cabinets = new Map<string, CabinetItem[]>();
  private killSwitchActive = false;

  constructor() {
    this.seedDefaults("fam-home", "aarav");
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
        name: "Aarav",
        ageMonths: 28,
        weightKg: 13.0,
        stateVersion: 0,
        updatedAt: new Date().toISOString(),
      });
      this.stateVersions.set(key, 0);
      this.doses.set(key, []);
    }
    if (!this.cabinets.has(familyId)) {
      const nowIso = new Date().toISOString();
      this.cabinets.set(familyId, [
        { ...SAMPLE_CABINET_BOTTLES[0], addedAt: nowIso },
        { ...SAMPLE_CABINET_BOTTLES[2], addedAt: nowIso },
      ]);
    }
  }

  reset(familyId = "fam-home", childId = "aarav"): void {
    const key = this.childKey(familyId, childId);
    this.children.delete(key);
    this.stateVersions.delete(key);
    this.doses.delete(key);
    this.cabinets.delete(familyId);
    this.idempotencyKeys.clear();
    this.tokens.clear();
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

  async upsertChildProfile(
    familyId: string,
    childId: string,
    input: ChildProfileInput
  ): Promise<ChildProfile> {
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
    };
    this.children.set(key, updated);
    return { ...updated };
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

    return {
      child: { ...child, stateVersion },
      stateVersion,
      rolling24hMg,
      rolling24hMgPerKg,
      doses: recent
        .slice()
        .sort((a, b) => b.epochMs - a.epochMs)
        .map(({ epochMs: _omit, ...rest }) => rest),
    };
  }

  async getCabinet(familyId: string): Promise<CabinetResponse> {
    this.seedDefaults(familyId, "aarav");
    const items = (this.cabinets.get(familyId) ?? []).map((i) => ({ ...i }));
    return {
      familyId,
      items,
      hazards: computeHazards(items),
    };
  }

  async addCabinetItem(familyId: string, input: CabinetItemInput): Promise<CabinetResponse> {
    this.seedDefaults(familyId, "aarav");
    const items = this.cabinets.get(familyId) ?? [];
    const nextItem: CabinetItem = { ...input, addedAt: new Date().toISOString() };
    const filtered = items.filter((i) => i.productId !== input.productId);
    const updated = [...filtered, nextItem];
    this.cabinets.set(familyId, updated);
    return {
      familyId,
      items: updated.map((i) => ({ ...i })),
      hazards: computeHazards(updated),
    };
  }

  async removeCabinetItem(familyId: string, productId: string): Promise<CabinetResponse> {
    this.seedDefaults(familyId, "aarav");
    const items = (this.cabinets.get(familyId) ?? []).filter((i) => i.productId !== productId);
    this.cabinets.set(familyId, items);
    return {
      familyId,
      items: items.map((i) => ({ ...i })),
      hazards: computeHazards(items),
    };
  }

  async evaluateDose(req: EvaluateRequest): Promise<EvaluateResponse> {
    this.seedDefaults(req.familyId, req.childId);
    const ledger = await this.getChildLedger(req.familyId, req.childId);
    const child = ledger.child;
    const expectedVersion = ledger.stateVersion;

    const tpl = req.demoScenarioId ? SCENARIO_TEMPLATES[req.demoScenarioId] : null;
    const extraction: ExtractionResult = tpl
      ? {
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
        }
      : {
          brandName: "Uploaded Photo (Offline Simulator — Fail Closed)",
          productId: null,
          formulation: "unknown",
          labelCompleteness: "unreadable",
          confidencePct: 0,
          labelVerified: false,
          textractTokensMatched: [],
          ingredients: [],
        };

    const proposedPcmMg =
      extraction.ingredients.find((i) => i.name === "paracetamol")?.proposedDoseMg ?? 0;
    const proposedIbuMg =
      extraction.ingredients.find((i) => i.name === "ibuprofen")?.proposedDoseMg ?? 0;
    const priorPcmMg = ledger.rolling24hMg.paracetamol ?? 0;
    const priorIbuMg = ledger.rolling24hMg.ibuprofen ?? 0;

    const pcmSingleX100 =
      proposedPcmMg > 0 ? Math.ceil((proposedPcmMg * 100) / child.weightKg) : 0;
    const pcm24hX100 =
      priorPcmMg + proposedPcmMg > 0
        ? Math.ceil(((priorPcmMg + proposedPcmMg) * 100) / child.weightKg)
        : 0;
    const ibuSingleX100 =
      proposedIbuMg > 0 ? Math.ceil((proposedIbuMg * 100) / child.weightKg) : 0;
    const ibu24hX100 =
      priorIbuMg + proposedIbuMg > 0
        ? Math.ceil(((priorIbuMg + proposedIbuMg) * 100) / child.weightKg)
        : 0;

    const latestPcmDose = ledger.doses.find((d) => (d.ingredientsMg.paracetamol ?? 0) > 0);
    const hasPriorPcm = Boolean(latestPcmDose);
    const elapsedSec = latestPcmDose
      ? Math.max(0, (Date.now() - Date.parse(latestPcmDose.timestamp)) / 1000)
      : 86400;
    const hoursSinceX10 = hasPriorPcm ? Math.floor((elapsedSec * 10) / 3600) : 240;

    const isSplitTablet =
      req.proposedUnit === "tablet" && Math.abs(req.proposedAmount % 1) > 1e-6;
    const duplicateWindow =
      ledger.doses.length > 0 && Date.now() - Date.parse(ledger.doses[0].timestamp) < 60_000;

    const cedarContext: DoseCheckContext = {
      label_verified: extraction.labelVerified,
      ocr_confidence_pct: extraction.confidencePct,
      kill_switch_active: this.killSwitchActive,
      child_age_months: child.ageMonths,
      pcm_single_mg_per_kg_x100: pcmSingleX100,
      pcm_24h_projected_mg_per_kg_x100: pcm24hX100,
      ibu_single_mg_per_kg_x100: ibuSingleX100,
      ibu_24h_projected_mg_per_kg_x100: ibu24hX100,
      has_prior_pcm_dose: hasPriorPcm,
      hours_since_last_pcm_x10: hoursSinceX10,
      contains_cpm_pe_fdc: tpl?.containsCpmPeFdc ?? false,
      is_split_tablet: isSplitTablet,
      is_non_splittable: tpl?.isNonSplittable ?? true,
      duplicate_window_active: duplicateWindow,
    };

    const reasonCodes: ReasonCode[] = [];
    const cedarPoliciesTriggered: string[] = [];

    if (cedarContext.kill_switch_active) {
      reasonCodes.push("KILL_SWITCH_ACTIVE");
      cedarPoliciesTriggered.push("forbid_kill_switch_active");
    }
    if (!cedarContext.label_verified || cedarContext.ocr_confidence_pct < 85) {
      reasonCodes.push("UNVERIFIABLE_LABEL");
      cedarPoliciesTriggered.push("forbid_unverified_or_clipped_label");
    }
    if (cedarContext.pcm_single_mg_per_kg_x100 > 1500 || cedarContext.ibu_single_mg_per_kg_x100 > 1000) {
      reasonCodes.push("SINGLE_DOSE_EXCEEDED");
      cedarPoliciesTriggered.push("forbid_single_dose_exceeded");
    }
    if (cedarContext.pcm_24h_projected_mg_per_kg_x100 > 6000 || cedarContext.ibu_24h_projected_mg_per_kg_x100 > 3000) {
      reasonCodes.push("CUMULATIVE_24H_LIMIT");
      cedarPoliciesTriggered.push("forbid_cumulative_24h_exceeded");
    }
    if (cedarContext.has_prior_pcm_dose && cedarContext.hours_since_last_pcm_x10 < 40) {
      reasonCodes.push("MIN_INTERVAL_VIOLATED");
      cedarPoliciesTriggered.push("forbid_min_interval_violated");
    }
    if (cedarContext.contains_cpm_pe_fdc && cedarContext.child_age_months < 48) {
      reasonCodes.push("UNDER_4_RESTRICTED_FDC");
      cedarPoliciesTriggered.push("forbid_under_4_cpm_pe_fdc");
    }
    if (cedarContext.ibu_single_mg_per_kg_x100 > 0 && cedarContext.child_age_months < 6) {
      reasonCodes.push("UNDER_6M_IBUPROFEN");
      cedarPoliciesTriggered.push("forbid_under_6m_ibuprofen");
    }
    if (cedarContext.is_split_tablet && (cedarContext.is_non_splittable || cedarContext.child_age_months < 144)) {
      reasonCodes.push("UNSAFE_TABLET_SPLIT");
      cedarPoliciesTriggered.push("forbid_unsafe_tablet_split");
    }
    if (cedarContext.duplicate_window_active) {
      reasonCodes.push("DUPLICATE_CAREGIVER_WINDOW");
      cedarPoliciesTriggered.push("forbid_duplicate_caregiver_window");
    }

    const verdict: "ALLOW" | "DENY" = reasonCodes.length === 0 ? "ALLOW" : "DENY";
    if (verdict === "ALLOW") {
      reasonCodes.push("SAFE_WITHIN_LIMITS");
      cedarPoliciesTriggered.push("permit_verified_safe_dose");
    }

    const pcmSingle = Number((pcmSingleX100 / 100).toFixed(2));
    const pcm24h = Number((pcm24hX100 / 100).toFixed(2));

    let evalToken: string | null = null;
    if (verdict === "ALLOW") {
      evalToken = `sim.${btoa(
        JSON.stringify({ f: req.familyId, c: req.childId, v: expectedVersion, n: Date.now() })
      )}`;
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
        },
      });
    }

    const explanationText = buildSimExplanation(
      verdict,
      reasonCodes,
      req.language,
      extraction.brandName,
      child.weightKg,
      child.ageMonths,
      pcmSingle,
      pcm24h
    );

    return {
      verdict,
      reasonCodes,
      cedarPoliciesTriggered,
      extraction,
      pkSummary: {
        childWeightKg: child.weightKg,
        childAgeMonths: child.ageMonths,
        pcmSingleMgPerKg: pcmSingle,
        pcm24hProjectedMgPerKg: pcm24h,
        pcmSingleCapMgPerKg: 15,
        pcm24hCapMgPerKg: 60,
        hoursSinceLastPcm: hasPriorPcm ? Number((hoursSinceX10 / 10).toFixed(1)) : null,
        cedarContext,
      },
      explanationText,
      language: req.language,
      audioBase64: null,
      evalToken,
      expectedVersion,
      disclaimer: SAFETY_DISCLAIMER,
      awsProof: {
        region: "ap-south-1",
        xrayTraceId: `Root=1-sim-${Math.random().toString(16).slice(2, 14)}`,
        bedrockModelId: "apac.amazon.nova-lite-v1:0",
        textractBlockCount: tpl?.textractBlockCount ?? 0,
        cedarLatencyMs: 0.42,
        policySha256: SIM_POLICY_SHA256,
        symccVerified: true,
        killSwitchActive: this.killSwitchActive,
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
        error: {
          code: "DUPLICATE_IDEMPOTENCY_KEY",
          message: "Duplicate idempotency key blocked atomically.",
          currentVersion,
        },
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

    const existing = this.doses.get(key) ?? [];
    existing.push({
      doseId,
      timestamp: nowIso,
      epochMs: Date.now(),
      productId: tokenEntry.doseSummary.productId,
      displayName: tokenEntry.doseSummary.displayName,
      proposedAmount: tokenEntry.doseSummary.proposedAmount,
      proposedUnit: tokenEntry.doseSummary.proposedUnit,
      caregiverId: req.caregiverId,
      ingredientsMg: tokenEntry.doseSummary.ingredientsMg,
    });
    this.doses.set(key, existing);

    const child = this.children.get(key);
    if (child) {
      child.stateVersion = newVersion;
      child.updatedAt = nowIso;
    }

    return {
      ok: true,
      status: 201,
      data: {
        doseId,
        newVersion,
        committedAt: nowIso,
        dynamodbConditionalWrite: "COMMITTED",
      },
    };
  }
}

function buildSimExplanation(
  verdict: "ALLOW" | "DENY",
  reasonCodes: ReasonCode[],
  language: "en" | "hi",
  brandName: string,
  weightKg: number,
  ageMonths: number,
  pcmSingle: number,
  pcm24h: number
): string {
  if (language === "hi") {
    const disc = "यह केवल सुरक्षा जांच है, चिकित्सा सलाह नहीं। कृपया डॉक्टर या फार्मासिस्ट से पुष्टि करें।";
    if (verdict === "ALLOW") {
      return `सुरक्षा जांच अनुमति (ALLOW): ${brandName} (${weightKg} kg) के लिए एकल खुराक ${pcmSingle} mg/kg (सीमा 15 mg/kg) और 24 घंटे का कुल योग ${pcm24h} mg/kg (सीमा 60 mg/kg) के भीतर है। ${disc}`;
    }
    const parts: string[] = [];
    if (reasonCodes.includes("UNVERIFIABLE_LABEL")) {
      parts.push("लेबल या कटी हुई पट्टी से नमक और mg की मात्रा सत्यापित नहीं हो सकी।");
    }
    if (reasonCodes.includes("UNDER_4_RESTRICTED_FDC")) {
      parts.push(`MoHFW S.O. 4595(E) के अनुसार 4 वर्ष से कम (${ageMonths} माह) में CPM+PE मिश्रण प्रतिबंधित है।`);
    }
    if (reasonCodes.includes("SINGLE_DOSE_EXCEEDED")) {
      parts.push(`एकल खुराक ${pcmSingle} mg/kg है जो 15 mg/kg सीमा से अधिक है।`);
    }
    if (reasonCodes.includes("CUMULATIVE_24H_LIMIT")) {
      parts.push(`24 घंटे का कुल योग ${pcm24h} mg/kg, 60 mg/kg सीमा से अधिक है।`);
    }
    if (reasonCodes.includes("MIN_INTERVAL_VIOLATED")) {
      parts.push("पिछली पैरासिटामोल खुराक के बाद न्यूनतम 4 घंटे का अंतर पूरा नहीं हुआ है।");
    }
    if (reasonCodes.includes("UNSAFE_TABLET_SPLIT")) {
      parts.push("बच्चे के लिए वयस्क या नॉन-स्प्लिटेबल गोली तोड़ना असुरक्षित है।");
    }
    return `रुकें — सुरक्षा रोक (DENY): ${parts.join(" ")} ${disc}`;
  }

  if (verdict === "ALLOW") {
    return `Safety check ALLOW for ${brandName} (${weightKg} kg child): single dose is ${pcmSingle} mg/kg (limit 15 mg/kg) and projected 24h total is ${pcm24h} mg/kg (limit 60 mg/kg). ${SAFETY_DISCLAIMER}`;
  }
  const parts: string[] = [];
  if (reasonCodes.includes("UNVERIFIABLE_LABEL")) {
    parts.push(`Fail-closed label check: active salt & mg strength could not be corroborated for ${brandName}.`);
  }
  if (reasonCodes.includes("UNDER_4_RESTRICTED_FDC")) {
    parts.push(`Blocked under MoHFW S.O. 4595(E): chlorpheniramine + phenylephrine FDC is restricted below 4 years (${ageMonths} months).`);
  }
  if (reasonCodes.includes("SINGLE_DOSE_EXCEEDED")) {
    parts.push(`Proposed dose delivers ${pcmSingle} mg/kg paracetamol, exceeding the 15 mg/kg single-dose cap (drops vs syrup strength mismatch).`);
  }
  if (reasonCodes.includes("CUMULATIVE_24H_LIMIT")) {
    parts.push(`Projected 24h paracetamol total (${pcm24h} mg/kg) exceeds the 60 mg/kg/day ceiling.`);
  }
  if (reasonCodes.includes("MIN_INTERVAL_VIOLATED")) {
    parts.push("Minimum 4.0-hour interval since the last paracetamol dose has not elapsed.");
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
