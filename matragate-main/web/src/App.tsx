import { useCallback, useEffect, useRef, useState } from "react";
import {
  addCabinetItem,
  candidatesFromError,
  commitDose,
  createInvite,
  createReminder,
  evaluateDose,
  getCabinet,
  getChildLedger,
  getHealth,
  removeCabinetItem,
  resolveReminder,
  scanToCabinet,
  updateCabinetItem,
  upsertChildProfile,
} from "./api";
import { AUTH_ENABLED, currentEmail } from "./auth";
import { AuthGate } from "./components/AuthGate";
import { ChildLedgerBar } from "./components/ChildLedgerBar";
import { DisclaimerBar } from "./components/DisclaimerBar";
import { MedicineCabinetStrip } from "./components/MedicineCabinetStrip";
import { IdentifyPicker, type PickedProduct } from "./components/IdentifyPicker";
import { ReminderPanel } from "./components/ReminderPanel";
import { ScanCheckForm } from "./components/ScanCheckForm";
import { friendlyError } from "./friendly";
import { VerdictCard } from "./components/VerdictCard";
import type {
  CabinetItem,
  CabinetResponse,
  CabinetStockEdit,
  CaregiverId,
  ChildProfileInput,
  EvaluateRequest,
  EvaluateResponse,
  HealthResponse,
  LanguageCode,
  LedgerResponse,
  ProposedUnit,
  Reminder,
  ReminderInput,
} from "./types";

const POLL_INTERVAL_MS = 5000;
const DEFAULT_CHILD_ID = "child-1";
const CAREGIVER_KEY = "matragate.caregiver";
const LANGUAGE_KEY = "matragate.language";

function stored<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
  try {
    const v = localStorage.getItem(key);
    return allowed.includes(v as T) ? (v as T) : fallback;
  } catch {
    return fallback;
  }
}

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

  const [caregiverId, setCaregiverIdState] = useState<CaregiverId>(() => stored(CAREGIVER_KEY, ["Mom", "Dad"] as const, "Mom"));
  const [language, setLanguage] = useState<LanguageCode>(() => stored(LANGUAGE_KEY, ["en", "hi"] as const, "en"));
  const setCaregiverId = (cg: CaregiverId) => {
    setCaregiverIdState(cg);
    try {
      localStorage.setItem(CAREGIVER_KEY, cg);
    } catch {
      /* private mode */
    }
  };
  const [imageBase64, setImageBase64] = useState<string | null>(null);
  const [imagePreview, setImagePreview] = useState<string | null>(null);
  const [proposedAmount, setProposedAmount] = useState<string>("5");
  const [proposedUnit, setProposedUnit] = useState<ProposedUnit>("ml");

  const [evaluating, setEvaluating] = useState(false);
  const [evaluation, setEvaluation] = useState<EvaluateResponse | null>(null);
  const [committing, setCommitting] = useState(false);
  const [committedDoseId, setCommittedDoseId] = useState<string | null>(null);
  const [commitError, setCommitError] = useState<string | null>(null);
  const [addedToCabinet, setAddedToCabinet] = useState(false);
  const [activeReminder, setActiveReminder] = useState<Reminder | null>(null);
  const [reminderMessage, setReminderMessage] = useState<string | null>(null);
  const [shareMessage, setShareMessage] = useState<string | null>(null);
  const [loadError, setLoadError] = useState(false);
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
      setLoadError(false);
    } catch {
      // Keep the last good state; the next poll retries.
      setLoadError(true);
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
        note = `Invite sent. Your partner can also type the code ${invite.code} after signing in. It works once, within 48 hours.`;
      } else {
        url.searchParams.set("family", FAMILY_ID);
        note = "Link copied. Anyone with this link can see and log doses.";
      }
    } catch (err) {
      setShareMessage(friendlyError(err, "Couldn't create an invite. Try again."));
      return;
    }
    const link = url.toString();
    try {
      if (typeof navigator.share === "function") {
        await navigator.share({ title: "MatraGate", text: "Join me on MatraGate to share our child's medicine log", url: link });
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
      setAddedToCabinet(false);

      const amt = overrides?.amount ?? (parseFloat(proposedAmount) || 5);
      const unit = overrides?.unit ?? proposedUnit;
      const lang = overrides?.lang ?? language;
      const cg = overrides?.cg ?? caregiverId;
      const img = overrides?.imgB64 !== undefined ? overrides.imgB64 : imageBase64;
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
              : {}),
      };

      try {
        const res = await evaluateDose(req);
        setEvaluation(res);
      } catch (err) {
        setCommitError(friendlyError(err, "Couldn't check this dose. Try again."));
      } finally {
        setEvaluating(false);
      }
    },
    [FAMILY_ID, CHILD_ID, caregiverId, imageBase64, language, proposedAmount, proposedUnit]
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
      setCommitError(friendlyError(err, "Couldn't save this medicine. Try again."));
    }
  };

  const handleScanToCabinet = async (input: { imageBase64: string }) => {
    try {
      const updated = await scanToCabinet(FAMILY_ID, { ...input, addedBy: caregiverId });
      setCabinet(updated);
      return `Saved ${updated.addedItem?.displayName ?? "the medicine"}.`;
    } catch (err) {
      const candidates = candidatesFromError(err);
      if (!candidates.length && !(err instanceof Error && "code" in err && (err as { code: string }).code === "UNVERIFIABLE_LABEL")) {
        return friendlyError(err, "Couldn't save this medicine. Try again.");
      }
      const hint = candidates.length
        ? ` It might be ${candidates.map((c) => c.displayName).join(", ")} — use "Choose from list" if you are sure.`
        : "";
      return `Couldn't read the label clearly. Photograph the side that lists what each ml or tablet contains.${hint}`;
    }
  };

  const handleUpdateCabinetItem = async (productId: string, changes: CabinetStockEdit) => {
    const updated = await updateCabinetItem(FAMILY_ID, productId, changes);
    setCabinet(updated);
  };

  const handleCreateReminder = async (input: ReminderInput): Promise<string | null> => {
    try {
      const r = await createReminder(FAMILY_ID, CHILD_ID, input);
      setReminderMessage(`Reminder set for ${new Date(r.dueAt).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" })}.`);
      setLedger(await getChildLedger(FAMILY_ID, CHILD_ID));
      return null;
    } catch (err) {
      let msg = friendlyError(err, "Couldn't set the reminder. Try again.");
      const earliest = (err as { details?: Record<string, unknown> })?.details?.earliestAt;
      if (typeof earliest === "string") {
        msg += ` The earliest is ${new Date(earliest).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" })}.`;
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
      setReminderMessage(friendlyError(err, "Couldn't update the reminder. Try again."));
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
    setProposedAmount(String(amount));
    setProposedUnit(unit);
    void runEvaluation({ cabinetProductId: item.productId, imgB64: null, amount, unit });
    if (typeof document !== "undefined") {
      const el = document.getElementById("check-section");
      if (el && typeof el.scrollIntoView === "function") el.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  };

  const handleLanguageChange = (nextLang: LanguageCode) => {
    setLanguage(nextLang);
    try {
      localStorage.setItem(LANGUAGE_KEY, nextLang);
    } catch {
      /* private mode */
    }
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
          setReminderMessage(friendlyError(err, "The dose was logged, but the reminder wasn't updated."));
        }
        setActiveReminder(null);
      }
      await refreshState();
    } catch (err) {
      setCommitError(friendlyError(err, "The dose was not logged. Check it again before giving it."));
      const updatedLedger = await getChildLedger(FAMILY_ID, CHILD_ID);
      setLedger(updatedLedger);
    } finally {
      setCommitting(false);
    }
  };

  const profileReady = ledger?.child?.profileSet !== false;
  const canSubmit = Boolean(imageBase64) || Boolean(lastEvalInput.current);

  return (
    <div className="min-h-screen bg-[#0B1120] text-slate-100 pb-[calc(3rem+env(safe-area-inset-bottom))]">
      <DisclaimerBar
        language={language}
        onLanguageChange={handleLanguageChange}
        onInvite={() => void handleShare()}
        onSignOut={onSignOut}
        signedInAs={AUTH_ENABLED ? currentEmail() : null}
        checksPaused={health?.killSwitchActive ?? false}
      />

      <main className="mx-auto max-w-3xl px-4 pt-5 space-y-5">
        {loadError && (
          <p role="status" className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-100">
            Can't reach the server. Check your internet connection; we'll keep trying.
          </p>
        )}
        {shareMessage && (
          <p role="status" className="break-words rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-300">
            {shareMessage}
          </p>
        )}

        <ChildLedgerBar ledger={ledger} onUpdateProfile={handleUpdateProfile} />

        {profileReady && ledger && (
          <>
            <div id="check-section">
              <ScanCheckForm
                caregiverId={caregiverId}
                onCaregiverChange={setCaregiverId}
                imagePreview={imagePreview}
                onImageSelected={(b64, preview) => {
                  setImageBase64(b64);
                  setImagePreview(preview);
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
                canSubmit={canSubmit}
                onSubmitEvaluate={() => void runEvaluation({ reuseLastIdentification: true })}
              />
            </div>

            {commitError && !evaluation && (
              <p role="alert" className="rounded-xl border border-red-500/40 bg-red-500/10 px-3.5 py-2.5 text-xs text-red-200">
                {commitError}
              </p>
            )}

            {evaluation && (
              <VerdictCard
                evaluation={evaluation}
                committing={committing}
                committedDoseId={committedDoseId}
                commitError={commitError}
                onConfirmAndLog={handleConfirmAndLog}
                onAddToCabinet={handleAddOfferToCabinet}
                addedToCabinet={addedToCabinet}
                childName={ledger.child.name}
              />
            )}

            {evaluation && evaluation.extraction.identificationSource === "unidentified" && (
              <IdentifyPicker
                key={evaluation.evalToken ?? evaluation.awsProof.xrayTraceId}
                candidates={evaluation.identificationCandidates ?? []}
                onConfirm={handlePickIdentified}
                busy={evaluating}
              />
            )}

            <MedicineCabinetStrip
              cabinet={cabinet}
              onRemoveBottle={handleRemoveBottle}
              onCheckFromCabinet={handleCheckFromCabinet}
              onAddFromCatalog={handleAddFromCatalog}
              onScanToCabinet={handleScanToCabinet}
              onUpdateItem={handleUpdateCabinetItem}
            />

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
          </>
        )}
      </main>
    </div>
  );
}

export default App;
