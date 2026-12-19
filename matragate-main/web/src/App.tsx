import { Share2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  addCabinetItem,
  ApiCommitError,
  candidatesFromError,
  commitDose,
  createInvite,
  createReminder,
  evaluateDose,
  getCabinet,
  getChildLedger,
  getHealth,
  IS_LIVE_AWS,
  removeCabinetItem,
  resolveReminder,
  scanToCabinet,
  updateCabinetItem,
  upsertChildProfile,
} from "./api";
import { AUTH_ENABLED, currentEmail } from "./auth";
import { AuthGate } from "./components/AuthGate";
import { AwsProofHud } from "./components/AwsProofHud";
import { ChildLedgerBar } from "./components/ChildLedgerBar";
import { DisclaimerBar } from "./components/DisclaimerBar";
import { MedicineCabinetStrip } from "./components/MedicineCabinetStrip";
import { IdentifyPicker, type PickedProduct } from "./components/IdentifyPicker";
import { ReminderPanel } from "./components/ReminderPanel";
import { DEMO_SCENARIO_CARDS, ScanCheckForm } from "./components/ScanCheckForm";
import { VerdictCard } from "./components/VerdictCard";
import type {
  AwsProof,
  CabinetItem,
  CabinetResponse,
  CabinetStockEdit,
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
  Reminder,
  ReminderInput,
} from "./types";

const POLL_INTERVAL_MS = 5000;
const DEFAULT_CHILD_ID = "aarav";

function randomId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID().replace(/-/g, "").slice(0, 12);
  }
  return Math.random().toString(36).slice(2, 14);
}

/**
 * The family comes from the link (?family=abc123) so both parents' phones share one ledger.
 * A first visit without one gets a fresh, hard-to-guess family ID written into the URL.
 * Until real sign-in exists, anyone holding this link can see and log doses for the family.
 */
export function resolveFamilyAndChild(): { familyId: string; childId: string } {
  if (typeof window === "undefined") return { familyId: "fam-home", childId: DEFAULT_CHILD_ID };
  const url = new URL(window.location.href);
  const valid = /^[A-Za-z0-9_-]{4,64}$/;
  let familyId = url.searchParams.get("family") ?? "";
  if (!valid.test(familyId)) {
    familyId = `fam-${randomId()}`;
    url.searchParams.set("family", familyId);
    window.history.replaceState(null, "", url.toString());
  }
  const child = url.searchParams.get("child") ?? "";
  return { familyId, childId: valid.test(child) ? child : DEFAULT_CHILD_ID };
}

function makeIdempotencyKey(prefix: string): string {
  const rand =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
  return `${prefix}-${rand}`;
}

function defaultAmountFor(item: { formulation: string }): { amount: number; unit: ProposedUnit } {
  if (item.formulation === "tablet") return { amount: 1, unit: "tablet" };
  if (item.formulation === "drops") return { amount: 1, unit: "ml" };
  return { amount: 5, unit: "ml" };
}

export function App() {
  if (AUTH_ENABLED) {
    return (
      <AuthGate>
        {(familyId, onSignOut) => (
          <FamilyApp familyId={familyId} childId={DEFAULT_CHILD_ID} onSignOut={onSignOut} />
        )}
      </AuthGate>
    );
  }
  return <OfflineApp />;
}

function OfflineApp() {
  const [{ familyId, childId }] = useState(resolveFamilyAndChild);
  return <FamilyApp familyId={familyId} childId={childId} />;
}

function FamilyApp({
  familyId: FAMILY_ID,
  childId: CHILD_ID,
  onSignOut,
}: {
  familyId: string;
  childId: string;
  onSignOut?: () => void;
}) {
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
  const [addedToCabinet, setAddedToCabinet] = useState(false);
  const [activeReminder, setActiveReminder] = useState<Reminder | null>(null);
  const [reminderMessage, setReminderMessage] = useState<string | null>(null);
  const [shareMessage, setShareMessage] = useState<string | null>(null);
  const lastEvalInput = useRef<{ cabinetProductId?: string; confirmedProductId?: string } | null>(null);

  const refreshState = useCallback(async () => {
    try {
      const [h, l, c] = await Promise.all([
        getHealth(),
        getChildLedger(FAMILY_ID, CHILD_ID),
        getCabinet(FAMILY_ID),
      ]);
      setHealth(h);
      setLedger(l);
      setCabinet(c);
    } catch {
      // Keep the last good state; the next poll retries.
    }
  }, [FAMILY_ID, CHILD_ID]);

  // The other parent's phone stays current: poll every few seconds while visible,
  // and refresh immediately when the tab regains focus.
  useEffect(() => {
    void refreshState();
    const timer = setInterval(() => {
      if (typeof document === "undefined" || document.visibilityState === "visible") void refreshState();
    }, POLL_INTERVAL_MS);
    const onFocus = () => void refreshState();
    const onVisibility = () => {
      if (document.visibilityState === "visible") void refreshState();
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [refreshState]);

  const handleShare = async () => {
    const url = new URL(window.location.href);
    url.search = "";
    let note: string;
    try {
      if (AUTH_ENABLED) {
        // Signed-in mode: a one-time invite code, valid 48 hours. The family ID alone grants nothing.
        const invite = await createInvite(FAMILY_ID);
        url.searchParams.set("invite", invite.code);
        note = `Invite code ${invite.code} — works once, for 48 hours. Your partner signs in with their own account to join.`;
      } else {
        url.searchParams.set("family", FAMILY_ID);
        note = "Link copied. Offline demo: anyone with this link can see and log doses.";
      }
    } catch (err) {
      setShareMessage(err instanceof ApiCommitError ? err.message : "Could not create an invite.");
      return;
    }
    const link = url.toString();
    try {
      if (typeof navigator.share === "function") {
        await navigator.share({ title: "MatraGate family ledger", text: "Join our child's shared dose log", url: link });
        setShareMessage(note);
        return;
      }
      await navigator.clipboard.writeText(link);
      setShareMessage(note);
    } catch {
      setShareMessage(`${note} Link: ${link}`);
    }
  };

  const runEvaluation = useCallback(
    async (overrides?: {
      scenarioId?: DemoScenarioId | null;
      imgB64?: string | null;
      amount?: number;
      unit?: ProposedUnit;
      lang?: LanguageCode;
      cg?: CaregiverId;
      cabinetProductId?: string;
      confirmedProductId?: string;
      reuseLastIdentification?: boolean;
    }) => {
      setEvaluating(true);
      setCommittedDoseId(null);
      setCommitError(null);
      setRaceResult(null);
      setAddedToCabinet(false);

      const amt = overrides?.amount ?? (parseFloat(proposedAmount) || 5);
      const unit = overrides?.unit ?? proposedUnit;
      const lang = overrides?.lang ?? language;
      const cg = overrides?.cg ?? caregiverId;
      const img = overrides?.imgB64 !== undefined ? overrides.imgB64 : imageBase64;
      const scen = overrides?.scenarioId !== undefined ? overrides.scenarioId : selectedScenario;
      const known =
        overrides?.cabinetProductId || overrides?.confirmedProductId
          ? { cabinetProductId: overrides.cabinetProductId, confirmedProductId: overrides.confirmedProductId }
          : overrides?.reuseLastIdentification
            ? lastEvalInput.current
            : null;
      lastEvalInput.current = known;

      const req: EvaluateRequest = {
        familyId: FAMILY_ID,
        childId: CHILD_ID,
        caregiverId: cg,
        proposedAmount: Math.max(0.1, Math.min(100, amt)),
        proposedUnit: unit,
        language: lang,
        ...(known?.cabinetProductId
          ? { cabinetProductId: known.cabinetProductId }
          : known?.confirmedProductId
            ? { confirmedProductId: known.confirmedProductId }
            : img
              ? { imageBase64: img }
              : scen
                ? { demoScenarioId: scen }
                : {}),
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
    [FAMILY_ID, CHILD_ID, caregiverId, imageBase64, language, proposedAmount, proposedUnit, selectedScenario]
  );

  const handleUpdateProfile = async (input: ChildProfileInput) => {
    await upsertChildProfile(FAMILY_ID, CHILD_ID, input);
    const updatedLedger = await getChildLedger(FAMILY_ID, CHILD_ID);
    setLedger(updatedLedger);
  };

  const handleAddFromCatalog = async (catalogProductId: string) => {
    const updated = await addCabinetItem(FAMILY_ID, { catalogProductId, addedBy: caregiverId });
    setCabinet(updated);
  };

  const handleAddOfferToCabinet = async () => {
    const offer = evaluation?.cabinetOffer;
    if (!offer) return;
    try {
      const updated = await addCabinetItem(FAMILY_ID, { cabinetToken: offer.cabinetToken, addedBy: caregiverId });
      setCabinet(updated);
      setAddedToCabinet(true);
    } catch (err) {
      setCommitError(err instanceof ApiCommitError ? `${err.code}: ${err.message}` : "Could not add to cabinet");
    }
  };

  const handleScanToCabinet = async (input: { demoScenarioId?: DemoScenarioId; imageBase64?: string }) => {
    try {
      const updated = await scanToCabinet(FAMILY_ID, { ...input, addedBy: caregiverId });
      setCabinet(updated);
      return `Added ${updated.addedItem?.displayName ?? "medicine"} — verified from label.`;
    } catch (err) {
      const candidates = candidatesFromError(err);
      const hint = candidates.length
        ? ` Possible matches: ${candidates.map((c) => c.displayName).join(", ")}. Use "Pick from list" if you are sure.`
        : "";
      return `Not added: the label could not be verified. Photograph the back of the strip or the box.${hint}`;
    }
  };

  const handleUpdateCabinetItem = async (productId: string, changes: CabinetStockEdit) => {
    const updated = await updateCabinetItem(FAMILY_ID, productId, changes);
    setCabinet(updated);
  };

  const handleCreateReminder = async (input: ReminderInput): Promise<string | null> => {
    try {
      const r = await createReminder(FAMILY_ID, CHILD_ID, input);
      setReminderMessage(`Reminder set for ${new Date(r.dueAt).toLocaleString()}.`);
      setLedger(await getChildLedger(FAMILY_ID, CHILD_ID));
      return null;
    } catch (err) {
      let msg = err instanceof ApiCommitError ? err.message : "Could not set the reminder";
      if (err instanceof ApiCommitError && typeof err.details.earliestAt === "string") {
        msg += ` Earliest: ${new Date(err.details.earliestAt).toLocaleString()}.`;
      }
      setReminderMessage(msg);
      return msg;
    }
  };

  const handleReminderGiven = (reminder: Reminder) => {
    setActiveReminder(reminder);
    setReminderMessage(`Checking ${reminder.displayName} before you give it...`);
    setProposedAmount(String(reminder.proposedAmount));
    setProposedUnit(reminder.proposedUnit);
    void runEvaluation({
      cabinetProductId: reminder.cabinetProductId,
      amount: reminder.proposedAmount,
      unit: reminder.proposedUnit,
    });
  };

  const handleReminderSkip = async (reminder: Reminder) => {
    try {
      await resolveReminder(FAMILY_ID, CHILD_ID, reminder.reminderId, { status: "skipped", caregiverId });
      setReminderMessage(`Marked "${reminder.displayName}" as not given.`);
    } catch (err) {
      setReminderMessage(err instanceof ApiCommitError ? err.message : "Could not update the reminder");
    }
    if (activeReminder?.reminderId === reminder.reminderId) setActiveReminder(null);
    setLedger(await getChildLedger(FAMILY_ID, CHILD_ID));
  };

  const handlePickIdentified = (picked: PickedProduct) => {
    const { amount, unit } =
      picked.formulation === "tablet"
        ? { amount: parseFloat(proposedAmount) || 1, unit: "tablet" as ProposedUnit }
        : defaultAmountFor(picked);
    setProposedUnit(unit);
    setProposedAmount(String(amount));
    void runEvaluation({
      ...(picked.source === "cabinet" ? { cabinetProductId: picked.productId } : { confirmedProductId: picked.productId }),
      amount,
      unit,
    });
  };

  const handleRemoveBottle = async (productId: string) => {
    const updated = await removeCabinetItem(FAMILY_ID, productId);
    setCabinet(updated);
  };

  const handleCheckFromCabinet = (item: CabinetItem) => {
    const { amount, unit } = defaultAmountFor(item);
    setImageBase64(null);
    setImagePreview(null);
    setSelectedScenario(null);
    setProposedAmount(String(amount));
    setProposedUnit(unit);
    void runEvaluation({ cabinetProductId: item.productId, imgB64: null, amount, unit });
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
      void runEvaluation({ lang: nextLang, reuseLastIdentification: true });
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
      if (activeReminder) {
        try {
          await resolveReminder(FAMILY_ID, CHILD_ID, activeReminder.reminderId, {
            status: "given",
            caregiverId,
            doseId: committed.doseId,
          });
          setReminderMessage(`"${activeReminder.displayName}" marked as given and logged.`);
        } catch (err) {
          setReminderMessage(err instanceof ApiCommitError ? err.message : "Dose logged; reminder not updated");
        }
        setActiveReminder(null);
      }
      await refreshState();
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
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
          <span>
            {AUTH_ENABLED ? <>Signed in as {currentEmail()} · </> : <>Family <span className="font-mono text-slate-300">{FAMILY_ID}</span> · </>}
            updates every {POLL_INTERVAL_MS / 1000}s
            {onSignOut && (
              <button type="button" onClick={onSignOut} className="ml-2 underline">
                Sign out
              </button>
            )}
          </span>
          <button
            type="button"
            onClick={() => void handleShare()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-sky-500/50 bg-sky-500/10 px-3 py-1.5 font-semibold text-sky-200 hover:bg-sky-500/20"
          >
            <Share2 className="h-3.5 w-3.5" aria-hidden="true" />
            Share with your partner
          </button>
        </div>
        {shareMessage && (
          <p role="status" className="break-all rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-300">
            {shareMessage}
          </p>
        )}

        <ChildLedgerBar ledger={ledger} onUpdateProfile={handleUpdateProfile} />

        <ReminderPanel
          ledger={ledger}
          cabinetItems={cabinet?.items ?? []}
          caregiverId={caregiverId}
          onCreate={handleCreateReminder}
          onGiven={handleReminderGiven}
          onSkip={handleReminderSkip}
          message={reminderMessage}
          pushFamilyId={AUTH_ENABLED ? FAMILY_ID : undefined}
        />

        <MedicineCabinetStrip
          cabinet={cabinet}
          onRemoveBottle={handleRemoveBottle}
          onCheckFromCabinet={handleCheckFromCabinet}
          onAddFromCatalog={handleAddFromCatalog}
          onScanToCabinet={handleScanToCabinet}
          onUpdateItem={handleUpdateCabinetItem}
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
            lastEvalInput.current = null;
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
          onSubmitEvaluate={() => void runEvaluation({ reuseLastIdentification: true })}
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
            onAddToCabinet={handleAddOfferToCabinet}
            addedToCabinet={addedToCabinet}
          />
        )}

        {evaluation && evaluation.extraction.identificationSource === "unidentified" && (
          <IdentifyPicker
            key={evaluation.awsProof.xrayTraceId}
            candidates={evaluation.identificationCandidates ?? []}
            onConfirm={handlePickIdentified}
            busy={evaluating}
          />
        )}

        <AwsProofHud awsProof={hudProof} isLiveAws={IS_LIVE_AWS} />
      </main>
    </div>
  );
}

export default App;
