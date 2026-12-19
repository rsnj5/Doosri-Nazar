import { useCallback, useEffect, useState } from "react";
import {
  addCabinetItem,
  ApiCommitError,
  commitDose,
  evaluateDose,
  getCabinet,
  getChildLedger,
  getHealth,
  IS_LIVE_AWS,
  removeCabinetItem,
  upsertChildProfile,
} from "./api";
import { AwsProofHud } from "./components/AwsProofHud";
import { ChildLedgerBar } from "./components/ChildLedgerBar";
import { DisclaimerBar } from "./components/DisclaimerBar";
import { MedicineCabinetStrip } from "./components/MedicineCabinetStrip";
import { DEMO_SCENARIO_CARDS, ScanCheckForm } from "./components/ScanCheckForm";
import { VerdictCard } from "./components/VerdictCard";
import type {
  AwsProof,
  CabinetItem,
  CabinetItemInput,
  CabinetResponse,
  CaregiverId,
  ChildProfileInput,
  DemoScenarioId,
  EvaluateRequest,
  EvaluateResponse,
  HealthResponse,
  LanguageCode,
  LedgerResponse,
  ProposedUnit,
  RacePhoneOutcome,
  RaceSimulationResult,
} from "./types";

const FAMILY_ID = "fam-home";
const CHILD_ID = "aarav";

function makeIdempotencyKey(prefix: string): string {
  const rand =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
  return `${prefix}-${rand}`;
}

function mapCabinetItemToScenario(item: CabinetItem): {
  scenarioId: DemoScenarioId;
  amount: number;
  unit: ProposedUnit;
} {
  if (item.productId === "calpol_paediatric_drops_100" || item.formulation === "drops") {
    return { scenarioId: "drops_mixup_5ml", amount: 5, unit: "ml" };
  }
  if (item.productId === "cpm_pe_pcm_cold_syrup" || item.containsCpmPeFdc) {
    return { scenarioId: "cpm_pe_stacking_under4", amount: 5, unit: "ml" };
  }
  if (item.productId === "dolo_650_tablet" || item.formulation === "tablet") {
    return { scenarioId: "cut_blister_dolo650", amount: 0.5, unit: "tablet" };
  }
  return { scenarioId: "safe_syrup_5ml", amount: 5, unit: "ml" };
}

export function App() {
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [ledger, setLedger] = useState<LedgerResponse | null>(null);
  const [cabinet, setCabinet] = useState<CabinetResponse | null>(null);

  const [caregiverId, setCaregiverId] = useState<CaregiverId>("Mom");
  const [language, setLanguage] = useState<LanguageCode>("en");
  const [selectedScenario, setSelectedScenario] = useState<DemoScenarioId | null>("drops_mixup_5ml");
  const [imageBase64, setImageBase64] = useState<string | null>(null);
  const [imagePreview, setImagePreview] = useState<string | null>(null);
  const [proposedAmount, setProposedAmount] = useState<string>("5");
  const [proposedUnit, setProposedUnit] = useState<ProposedUnit>("ml");

  const [evaluating, setEvaluating] = useState(false);
  const [evaluation, setEvaluation] = useState<EvaluateResponse | null>(null);
  const [committing, setCommitting] = useState(false);
  const [committedDoseId, setCommittedDoseId] = useState<string | null>(null);
  const [commitError, setCommitError] = useState<string | null>(null);
  const [raceRunning, setRaceRunning] = useState(false);
  const [raceResult, setRaceResult] = useState<RaceSimulationResult | null>(null);

  const refreshState = useCallback(async () => {
    const [h, l, c] = await Promise.all([
      getHealth(),
      getChildLedger(FAMILY_ID, CHILD_ID),
      getCabinet(FAMILY_ID),
    ]);
    setHealth(h);
    setLedger(l);
    setCabinet(c);
  }, []);

  useEffect(() => {
    void refreshState();
  }, [refreshState]);

  const runEvaluation = useCallback(
    async (overrides?: {
      scenarioId?: DemoScenarioId | null;
      imgB64?: string | null;
      amount?: number;
      unit?: ProposedUnit;
      lang?: LanguageCode;
      cg?: CaregiverId;
    }) => {
      setEvaluating(true);
      setCommittedDoseId(null);
      setCommitError(null);
      setRaceResult(null);

      const amt = overrides?.amount ?? (parseFloat(proposedAmount) || 5);
      const unit = overrides?.unit ?? proposedUnit;
      const lang = overrides?.lang ?? language;
      const cg = overrides?.cg ?? caregiverId;
      const img = overrides?.imgB64 !== undefined ? overrides.imgB64 : imageBase64;
      const scen = overrides?.scenarioId !== undefined ? overrides.scenarioId : selectedScenario;

      const req: EvaluateRequest = {
        familyId: FAMILY_ID,
        childId: CHILD_ID,
        caregiverId: cg,
        proposedAmount: Math.max(0.1, Math.min(100, amt)),
        proposedUnit: unit,
        language: lang,
        ...(img ? { imageBase64: img } : scen ? { demoScenarioId: scen } : {}),
      };

      try {
        const res = await evaluateDose(req);
        setEvaluation(res);
      } catch (err) {
        setCommitError(err instanceof Error ? err.message : "Evaluation failed");
      } finally {
        setEvaluating(false);
      }
    },
    [caregiverId, imageBase64, language, proposedAmount, proposedUnit, selectedScenario]
  );

  const handleUpdateProfile = async (input: ChildProfileInput) => {
    await upsertChildProfile(FAMILY_ID, CHILD_ID, input);
    const updatedLedger = await getChildLedger(FAMILY_ID, CHILD_ID);
    setLedger(updatedLedger);
  };

  const handleAddBottle = async (item: CabinetItemInput) => {
    const updated = await addCabinetItem(FAMILY_ID, { ...item, addedBy: caregiverId });
    setCabinet(updated);
  };

  const handleRemoveBottle = async (productId: string) => {
    const updated = await removeCabinetItem(FAMILY_ID, productId);
    setCabinet(updated);
  };

  const handleCheckFromCabinet = (item: CabinetItem) => {
    const mapped = mapCabinetItemToScenario(item);
    setImageBase64(null);
    setImagePreview(null);
    setSelectedScenario(mapped.scenarioId);
    setProposedAmount(String(mapped.amount));
    setProposedUnit(mapped.unit);
    void runEvaluation({
      scenarioId: mapped.scenarioId,
      imgB64: null,
      amount: mapped.amount,
      unit: mapped.unit,
    });
  };

  const handleSelectScenario = (card: (typeof DEMO_SCENARIO_CARDS)[number]) => {
    setImageBase64(null);
    setImagePreview(null);
    setSelectedScenario(card.id);
    setProposedAmount(String(card.defaultAmount));
    setProposedUnit(card.defaultUnit);
    void runEvaluation({
      scenarioId: card.id,
      imgB64: null,
      amount: card.defaultAmount,
      unit: card.defaultUnit,
    });
  };

  const handleLanguageChange = (nextLang: LanguageCode) => {
    setLanguage(nextLang);
    if (evaluation) {
      void runEvaluation({ lang: nextLang });
    }
  };

  const handleConfirmAndLog = async () => {
    if (!evaluation || evaluation.verdict !== "ALLOW" || !evaluation.evalToken) {
      return;
    }
    setCommitting(true);
    setCommitError(null);
    try {
      const committed = await commitDose({
        familyId: FAMILY_ID,
        childId: CHILD_ID,
        caregiverId,
        evalToken: evaluation.evalToken,
        expectedVersion: evaluation.expectedVersion,
        idempotencyKey: makeIdempotencyKey("single-commit"),
      });
      setCommittedDoseId(committed.doseId);
      const updatedLedger = await getChildLedger(FAMILY_ID, CHILD_ID);
      setLedger(updatedLedger);
    } catch (err) {
      if (err instanceof ApiCommitError) {
        setCommitError(`${err.code}: ${err.message}`);
      } else {
        setCommitError("Commit blocked by authorization or concurrency guard.");
      }
      const updatedLedger = await getChildLedger(FAMILY_ID, CHILD_ID);
      setLedger(updatedLedger);
    } finally {
      setCommitting(false);
    }
  };

  const handleSimulateRace = async () => {
    if (!evaluation || evaluation.verdict !== "ALLOW" || !evaluation.evalToken) {
      return;
    }
    setRaceRunning(true);
    setCommitError(null);

    const reqA = {
      familyId: FAMILY_ID,
      childId: CHILD_ID,
      caregiverId: "Mom",
      evalToken: evaluation.evalToken,
      expectedVersion: evaluation.expectedVersion,
      idempotencyKey: makeIdempotencyKey("race-mom"),
    };
    const reqB = {
      familyId: FAMILY_ID,
      childId: CHILD_ID,
      caregiverId: "Dad",
      evalToken: evaluation.evalToken,
      expectedVersion: evaluation.expectedVersion,
      idempotencyKey: makeIdempotencyKey("race-dad"),
    };

    try {
      const [resA, resB] = await Promise.allSettled([commitDose(reqA), commitDose(reqB)]);

      const formatOutcome = (
        label: "Phone A" | "Phone B",
        cg: string,
        settled: PromiseSettledResult<{ doseId: string; newVersion: number }>
      ): RacePhoneOutcome => {
        if (settled.status === "fulfilled") {
          return {
            label,
            caregiverId: cg,
            statusCode: 201,
            summary: `${label}: 201 COMMITTED`,
            detail: `Dose ${settled.value.doseId} · Ledger v${settled.value.newVersion}`,
          };
        }
        const err = settled.reason;
        const code = err instanceof ApiCommitError ? err.code : "DUPLICATE_CAREGIVER_RACE";
        const statusCode = err instanceof ApiCommitError && err.status === 403 ? 403 : 409;
        return {
          label,
          caregiverId: cg,
          statusCode,
          summary: `${label}: ${statusCode} ${code} BLOCKED`,
          detail: err instanceof Error ? err.message : "Concurrent caregiver race blocked",
        };
      };

      const outA = formatOutcome("Phone A", "Mom", resA);
      const outB = formatOutcome("Phone B", "Dad", resB);

      // Present committed winner in Phone A slot and blocked loser in Phone B slot cleanly
      const winnerFirst =
        outA.statusCode === 201
          ? { phoneA: outA, phoneB: outB }
          : {
              phoneA: { ...outB, label: "Phone A" as const, summary: outB.summary.replace("Phone B", "Phone A") },
              phoneB: { ...outA, label: "Phone B" as const, summary: outA.summary.replace("Phone A", "Phone B") },
            };

      setRaceResult({
        ...winnerFirst,
        executedAt: new Date().toISOString(),
      });
      if (outA.statusCode === 201) setCommittedDoseId(resA.status === "fulfilled" ? resA.value.doseId : null);
      if (outB.statusCode === 201) setCommittedDoseId(resB.status === "fulfilled" ? resB.value.doseId : null);

      const updatedLedger = await getChildLedger(FAMILY_ID, CHILD_ID);
      setLedger(updatedLedger);
    } finally {
      setRaceRunning(false);
    }
  };

  const hudProof: AwsProof = evaluation?.awsProof ?? {
    region: health?.region ?? "ap-south-1",
    xrayTraceId: "Root=1-ready-awaiting-eval",
    bedrockModelId: "apac.amazon.nova-lite-v1:0",
    textractBlockCount: 0,
    cedarLatencyMs: 0,
    policySha256: health?.policySha256 ?? "pending",
    symccVerified: health?.symccVerified ?? true,
    killSwitchActive: health?.killSwitchActive ?? false,
  };

  return (
    <div className="min-h-screen bg-[#0B1120] text-slate-100 pb-12">
      <DisclaimerBar
        isLiveAws={IS_LIVE_AWS}
        killSwitchActive={hudProof.killSwitchActive}
      />

      <main className="mx-auto max-w-3xl px-4 pt-5 space-y-5">
        <ChildLedgerBar ledger={ledger} onUpdateProfile={handleUpdateProfile} />

        <MedicineCabinetStrip
          cabinet={cabinet}
          onAddBottle={handleAddBottle}
          onRemoveBottle={handleRemoveBottle}
          onCheckFromCabinet={handleCheckFromCabinet}
        />

        <ScanCheckForm
          caregiverId={caregiverId}
          onCaregiverChange={setCaregiverId}
          language={language}
          onLanguageChange={handleLanguageChange}
          selectedScenario={selectedScenario}
          onSelectScenario={handleSelectScenario}
          imagePreview={imagePreview}
          onImageSelected={(b64, preview) => {
            setImageBase64(b64);
            setImagePreview(preview);
            setSelectedScenario(null);
          }}
          onClearImage={() => {
            setImageBase64(null);
            setImagePreview(null);
          }}
          proposedAmount={proposedAmount}
          onProposedAmountChange={setProposedAmount}
          proposedUnit={proposedUnit}
          onProposedUnitChange={setProposedUnit}
          loading={evaluating}
          onSubmitEvaluate={() => void runEvaluation()}
        />

        {evaluation && (
          <VerdictCard
            evaluation={evaluation}
            committing={committing}
            committedDoseId={committedDoseId}
            commitError={commitError}
            raceResult={raceResult}
            raceRunning={raceRunning}
            onConfirmAndLog={handleConfirmAndLog}
            onSimulateRace={handleSimulateRace}
          />
        )}

        <AwsProofHud awsProof={hudProof} isLiveAws={IS_LIVE_AWS} />
      </main>
    </div>
  );
}

export default App;
