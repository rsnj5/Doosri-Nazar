import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, BellRing, Package, ShieldCheck } from "lucide-react";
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
  listChildren,
  removeCabinetItem,
  resolveReminder,
  scanToCabinet,
  updateCabinetItem,
  upsertChildProfile,
} from "./api";
import { AUTH_ENABLED, currentEmail } from "./auth";
import { AuthGate } from "./components/AuthGate";
import { ChildLedgerBar } from "./components/ChildLedgerBar";
import { DisclaimerBar, SafetyNote } from "./components/DisclaimerBar";
import { MedicineCabinetStrip } from "./components/MedicineCabinetStrip";
import { IdentifyPicker, type PickedProduct } from "./components/IdentifyPicker";
import { ReminderPanel } from "./components/ReminderPanel";
import { ReminderComposer, type ReminderProblem } from "./components/ReminderComposer";
import { APP_NAME, LANGUAGE_KEY, LanguageProvider, clockTime, reminderAlertText, saveLanguage, tr } from "./i18n";
import { ScanCheckForm } from "./components/ScanCheckForm";
import { TIMING_REASONS, friendlyError, reasonSentences } from "./friendly";
import { alertPermission, isNativeApp, syncReminderAlerts, type AlertState } from "./native";
import { ApiCommitError } from "./api";
import { VerdictCard } from "./components/VerdictCard";
import type {
  CabinetItem,
  CabinetResponse,
  CabinetStockEdit,
  CaregiverId,
  ChildProfileInput,
  ChildSummary,
  EvaluateRequest,
  EvaluateResponse,
  HealthResponse,
  LanguageCode,
  LedgerResponse,
  ProposedUnit,
  Reminder,
} from "./types";

const POLL_INTERVAL_MS = 5000;
const DEFAULT_CHILD_ID = "child-1";
const CAREGIVER_KEY = "matragate.caregiver";
const CHILD_KEY = "matragate.child.";
const ALERT_SYNC_MS = 60_000;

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
        {(familyId, onSignOut) => <FamilyApp familyId={familyId} initialChildId={DEFAULT_CHILD_ID} onSignOut={onSignOut} />}
      </AuthGate>
    );
  }
  return <OfflineApp />;
}

function OfflineApp() {
  const [{ familyId, childId }] = useState(resolveFamilyAndChild);
  return <FamilyApp familyId={familyId} initialChildId={childId} />;
}

/** Turns a reminder error into what the parent sees (and, for timing, the first time that works). */
function reminderProblem(err: unknown, language: LanguageCode): ReminderProblem {
  const details = err instanceof ApiCommitError ? err.details : {};
  const codes = Array.isArray(details.reasonCodes) ? (details.reasonCodes as string[]) : [];
  const earliestAt = typeof details.earliestAt === "string" ? details.earliestAt : undefined;
  const clash = details.clashWith as { displayName?: string; dueAt?: string } | undefined;
  const code = err instanceof ApiCommitError ? err.code : "";
  let message: string;
  if (code === "REMINDER_CLASH" && clash?.dueAt) {
    const at = clockTime(Date.parse(clash.dueAt), language);
    message = tr(
      language,
      `That is too close to the ${clash.displayName ?? "other"} reminder at ${at}. Pick a different time.`,
      `यह ${at} वाले ${clash.displayName ?? "दूसरे"} रिमाइंडर के बहुत पास है। कोई और समय चुनें।`
    );
  } else if (code === "TOO_EARLY" || (earliestAt && codes.every((c) => TIMING_REASONS.has(c)))) {
    message = earliestAt
      ? tr(
          language,
          `Too early for this dose. The earliest is ${clockTime(Date.parse(earliestAt), language)}.`,
          `इस खुराक के लिए यह बहुत जल्दी है। सबसे पहले ${clockTime(Date.parse(earliestAt), language)} पर दे सकते हैं।`
        )
      : tr(language, "Too early for this dose. Pick a later time.", "इस खुराक के लिए यह बहुत जल्दी है। बाद का समय चुनें।");
  } else {
    // One simple reason is enough; the first is the most important.
    message = reasonSentences(codes, language)[0] ?? friendlyError(err, language, tr(language, "Couldn't set the reminder. Try again.", "रिमाइंडर नहीं लग पाया। फिर से कोशिश करें।"));
  }
  return { message, earliestAt };
}

/** Why "Given" was refused, in one short sentence. */
function givenProblem(err: unknown, language: LanguageCode): string {
  const details = err instanceof ApiCommitError ? err.details : {};
  const codes = Array.isArray(details.reasonCodes) ? (details.reasonCodes as string[]) : [];
  const earliestAt = typeof details.earliestAt === "string" ? details.earliestAt : undefined;
  if (err instanceof ApiCommitError && err.code === "NOT_SAFE_NOW") {
    if (earliestAt && codes.every((c) => TIMING_REASONS.has(c))) {
      const at = clockTime(Date.parse(earliestAt), language);
      return tr(language, `Too early for this dose. You can give it from ${at}.`, `अभी यह खुराक देना जल्दी है। इसे ${at} से दे सकते हैं।`);
    }
    const reason = reasonSentences(codes, language)[0];
    return reason
      ? `${tr(language, "Don't give it now.", "अभी न दें।")} ${reason}`
      : friendlyError(err, language);
  }
  return friendlyError(err, language, tr(language, "Couldn't log this dose. Try again.", "खुराक दर्ज नहीं हो पाई। फिर से कोशिश करें।"));
}

function earliestFromLedger(ledger: LedgerResponse | null, ingredientNames: string[]): number | null {
  let earliest = 0;
  for (const name of ingredientNames) {
    const next = ledger?.nextEligibleAt?.[name];
    if (next) earliest = Math.max(earliest, Date.parse(next));
  }
  return earliest > 0 ? earliest : null;
}

function FamilyApp({
  familyId: FAMILY_ID,
  initialChildId,
  onSignOut,
}: {
  familyId: string;
  initialChildId: string;
  onSignOut?: () => void;
}) {
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [kids, setKids] = useState<ChildSummary[]>([]);
  const [childId, setChildIdState] = useState<string>(() => {
    try {
      return localStorage.getItem(CHILD_KEY + FAMILY_ID) || initialChildId;
    } catch {
      return initialChildId;
    }
  });
  const CHILD_ID = childId;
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
  const [offerOpen, setOfferOpen] = useState(false);
  const [offerDismissed, setOfferDismissed] = useState(false);
  const [offerDone, setOfferDone] = useState<string | null>(null);
  const [tab, setTab] = useState<"check" | "reminders" | "medicines">("check");
  const [showResult, setShowResult] = useState(false);
  const [shareMessage, setShareMessage] = useState<string | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [alertState, setAlertState] = useState<AlertState>("unsupported");
  const lastEvalInput = useRef<{ cabinetProductId?: string; confirmedProductId?: string } | null>(null);

  const selectChild = (id: string) => {
    if (id === CHILD_ID) return;
    setChildIdState(id);
    setLedger(null);
    setEvaluation(null);
    setShowResult(false);
    setCommittedDoseId(null);
    setCommitError(null);
    setImageBase64(null);
    setImagePreview(null);
    lastEvalInput.current = null;
    try {
      localStorage.setItem(CHILD_KEY + FAMILY_ID, id);
    } catch {
      /* private mode */
    }
  };

  const refreshState = useCallback(async () => {
    try {
      const [h, k, l, c] = await Promise.all([
        getHealth(),
        listChildren(FAMILY_ID),
        getChildLedger(FAMILY_ID, CHILD_ID),
        getCabinet(FAMILY_ID),
      ]);
      const saved = k.filter((x) => x.profileSet);
      setHealth(h);
      setKids(saved);
      setLedger(l);
      setCabinet(c);
      setLoadError(false);
      // The remembered child may have been removed; fall back to the first one.
      if (saved.length > 0 && !saved.some((x) => x.childId === CHILD_ID)) selectChild(saved[0].childId);
    } catch {
      // Keep the last good state; the next poll retries.
      setLoadError(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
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

  // Android app: every pending reminder, for every child, rings on this phone at its time.
  const syncAlerts = useCallback(async () => {
    if (!isNativeApp()) return;
    try {
      const ids = kids.length ? kids.map((k) => k.childId) : [CHILD_ID];
      const ledgers = await Promise.all(ids.map((id) => getChildLedger(FAMILY_ID, id)));
      const alerts = ledgers.flatMap((l) =>
        (l.reminders ?? [])
          .filter((r) => r.status === "pending")
          .map((r) => ({
            reminderId: r.reminderId,
            dueMs: r.dueEpochSec * 1000,
            ...reminderAlertText(l.child.name ?? "", r.displayName, r.proposedAmount, r.proposedUnit, language),
          }))
      );
      setAlertState(await syncReminderAlerts(alerts));
    } catch {
      /* try again on the next sync */
    }
  }, [FAMILY_ID, CHILD_ID, kids, language]);
  useEffect(() => {
    void syncAlerts();
    const t = setInterval(() => void syncAlerts(), ALERT_SYNC_MS);
    return () => clearInterval(t);
  }, [syncAlerts]);

  const handleShare = async () => {
    const url = new URL(window.location.href);
    url.search = "";
    let note: string;
    try {
      if (AUTH_ENABLED) {
        // Signed-in mode: a one-time invite code, valid 48 hours. The family ID alone grants nothing.
        const invite = await createInvite(FAMILY_ID);
        url.searchParams.set("invite", invite.code);
        note = tr(
          language,
          `Invite sent. Your partner can also type the code ${invite.code} after signing in. It works once, within 48 hours.`,
          `आमंत्रण भेज दिया। आपका साथी साइन इन करके कोड ${invite.code} भी लिख सकता है। यह 48 घंटे में एक बार चलेगा।`
        );
      } else {
        url.searchParams.set("family", FAMILY_ID);
        note = tr(language, "Link copied. Anyone with this link can see and log doses.", "लिंक कॉपी हो गया। इस लिंक वाला कोई भी खुराक देख और दर्ज कर सकता है।");
      }
    } catch (err) {
      setShareMessage(friendlyError(err, language, tr(language, "Couldn't create an invite. Try again.", "आमंत्रण नहीं बन पाया। फिर से कोशिश करें।")));
      return;
    }
    const link = url.toString();
    try {
      if (typeof navigator.share === "function") {
        await navigator.share({
          title: APP_NAME[language],
          text: tr(language, "Join me on Doosri Nazar to share our children's medicine log", "बच्चों की दवा का रिकॉर्ड साझा करने के लिए दूसरी नज़र पर मेरे साथ जुड़ें"),
          url: link,
        });
        setShareMessage(note);
        return;
      }
      await navigator.clipboard.writeText(link);
      setShareMessage(note);
    } catch {
      setShareMessage(`${note} ${tr(language, "Link", "लिंक")}: ${link}`);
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
      setOfferOpen(false);
      setOfferDismissed(false);
      setOfferDone(null);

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
        setShowResult(true);
      } catch (err) {
        setCommitError(friendlyError(err, lang, tr(lang, "Couldn't check this dose. Try again.", "खुराक की जांच नहीं हो पाई। फिर से कोशिश करें।")));
      } finally {
        setEvaluating(false);
      }
    },
    [FAMILY_ID, CHILD_ID, caregiverId, imageBase64, language, proposedAmount, proposedUnit]
  );

  const handleSaveChild = async (id: string | null, input: ChildProfileInput) => {
    const target = id ?? (kids.length === 0 && ledger?.child.profileSet === false ? CHILD_ID : `child-${randomId().slice(0, 8)}`);
    await upsertChildProfile(FAMILY_ID, target, input);
    setKids((await listChildren(FAMILY_ID)).filter((x) => x.profileSet));
    if (target !== CHILD_ID) selectChild(target);
    else setLedger(await getChildLedger(FAMILY_ID, CHILD_ID));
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
      setCommitError(friendlyError(err, language, tr(language, "Couldn't save this medicine. Try again.", "दवा सेव नहीं हो पाई। फिर से कोशिश करें।")));
    }
  };

  const handleScanToCabinet = async (input: { imageBase64: string }) => {
    try {
      const updated = await scanToCabinet(FAMILY_ID, { ...input, addedBy: caregiverId });
      setCabinet(updated);
      return tr(language, `Saved ${updated.addedItem?.displayName ?? "the medicine"}.`, `${updated.addedItem?.displayName ?? "दवा"} सेव हो गई।`);
    } catch (err) {
      const candidates = candidatesFromError(err);
      if (!candidates.length && !(err instanceof Error && "code" in err && (err as { code: string }).code === "UNVERIFIABLE_LABEL")) {
        return friendlyError(err, language, tr(language, "Couldn't save this medicine. Try again.", "दवा सेव नहीं हो पाई। फिर से कोशिश करें।"));
      }
      const names = candidates.map((c) => c.displayName).join(", ");
      const hint = candidates.length
        ? tr(language, ` It might be ${names} — use "Choose from list" if you are sure.`, ` यह ${names} हो सकती है — पक्का हो तो "सूची से चुनें" इस्तेमाल करें।`)
        : "";
      return (
        tr(
          language,
          "Couldn't read the label clearly. Photograph the side that lists what each ml or tablet contains.",
          "लेबल साफ़ नहीं पढ़ा जा सका। वह हिस्सा फ़ोटो करें जहाँ लिखा है कि हर मि.ली. या गोली में क्या है।"
        ) + hint
      );
    }
  };

  const handleUpdateCabinetItem = async (productId: string, changes: CabinetStockEdit) => {
    const updated = await updateCabinetItem(FAMILY_ID, productId, changes);
    setCabinet(updated);
  };

  /** Sets a checked reminder; null when it was saved, otherwise what was wrong. */
  const createCheckedReminder = async (
    cabinetProductId: string,
    amount: number,
    unit: ProposedUnit,
    dueIso: string
  ): Promise<ReminderProblem | null> => {
    try {
      await createReminder(FAMILY_ID, CHILD_ID, {
        cabinetProductId,
        proposedAmount: amount,
        proposedUnit: unit,
        dueAt: dueIso,
        createdBy: caregiverId,
      });
      if (isNativeApp()) setAlertState(await alertPermission(true));
      else if (typeof Notification !== "undefined" && Notification.permission === "default") void Notification.requestPermission();
      setLedger(await getChildLedger(FAMILY_ID, CHILD_ID));
      void syncAlerts();
      return null;
    } catch (err) {
      return reminderProblem(err, language);
    }
  };

  /** A reminder needs a saved medicine: save the checked one first if it isn't saved yet. */
  const reminderFromVerdict = async (amount: number, dueIso: string): Promise<ReminderProblem | null> => {
    const source = evaluation?.reminderSource;
    if (!evaluation || !source)
      return { message: tr(language, "Save this medicine first, then set a reminder.", "पहले यह दवा सेव करें, फिर रिमाइंडर लगाएँ।") };
    let productId: string;
    try {
      if ("cabinetProductId" in source) {
        productId = source.cabinetProductId;
      } else if ("cabinetToken" in source) {
        productId = evaluation.cabinetOffer?.candidate.productId ?? "";
        if (!addedToCabinet) {
          setCabinet(await addCabinetItem(FAMILY_ID, { cabinetToken: source.cabinetToken, addedBy: caregiverId }));
          setAddedToCabinet(true);
        }
      } else {
        productId = source.catalogProductId;
        if (!cabinet?.items.some((i) => i.productId === productId)) {
          setCabinet(await addCabinetItem(FAMILY_ID, { catalogProductId: productId, addedBy: caregiverId }));
        }
      }
    } catch (err) {
      return { message: friendlyError(err, language, tr(language, "Couldn't save this medicine. Try again.", "दवा सेव नहीं हो पाई। फिर से कोशिश करें।")) };
    }
    const problem = await createCheckedReminder(productId, amount, evaluation.extraction.formulation === "tablet" ? "tablet" : "ml", dueIso);
    if (!problem) {
      const at = clockTime(Date.parse(dueIso), language);
      setOfferDone(tr(language, `Reminder set for ${at}.`, `रिमाइंडर ${at} के लिए लग गया।`));
    }
    return problem;
  };

  const handleReminderGiven = async (reminder: Reminder): Promise<ReminderProblem | null> => {
    try {
      await resolveReminder(FAMILY_ID, CHILD_ID, reminder.reminderId, { status: "given", caregiverId });
      await refreshState();
      void syncAlerts();
      return null;
    } catch (err) {
      await refreshState();
      return { message: givenProblem(err, language) };
    }
  };

  const handleReminderSkip = async (reminder: Reminder): Promise<string | null> => {
    try {
      await resolveReminder(FAMILY_ID, CHILD_ID, reminder.reminderId, { status: "skipped", caregiverId });
      await refreshState();
      void syncAlerts();
      return null;
    } catch (err) {
      await refreshState();
      return friendlyError(err, language, tr(language, "Couldn't update the reminder. Try again.", "रिमाइंडर अपडेट नहीं हो पाया। फिर से कोशिश करें।"));
    }
  };

  const earliestForProduct = (cabinetProductId?: string): number | null => {
    const item = cabinet?.items.find((i) => i.productId === cabinetProductId);
    return earliestFromLedger(ledger, item ? item.ingredients.map((i) => i.name) : []);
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
    setTab("check");
    void runEvaluation({ cabinetProductId: item.productId, imgB64: null, amount, unit });
    if (typeof document !== "undefined" && document.scrollingElement) document.scrollingElement.scrollTop = 0;
  };

  const handleLanguageChange = (nextLang: LanguageCode) => {
    setLanguage(nextLang);
    saveLanguage(nextLang);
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
      await refreshState();
    } catch (err) {
      setCommitError(
        friendlyError(err, language, tr(language, "The dose was not logged. Check it again before giving it.", "खुराक दर्ज नहीं हुई। देने से पहले फिर से जांचें।"))
      );
      const updatedLedger = await getChildLedger(FAMILY_ID, CHILD_ID);
      setLedger(updatedLedger);
    } finally {
      setCommitting(false);
    }
  };

  const profileReady = ledger?.child?.profileSet !== false;
  const canSubmit = Boolean(imageBase64) || Boolean(lastEvalInput.current);
  const childName = ledger?.child?.name ?? "";

  // When to offer a reminder under the verdict (never covering it):
  //  - right after "I gave this dose": for the next dose;
  //  - when it's only "not yet" (too soon, or the 24 h total): for when it will be OK;
  //  - when it's OK but not given yet: on request ("Giving it later?").
  const onlyTiming =
    evaluation?.verdict === "DENY" &&
    evaluation.reasonCodes.length > 0 &&
    evaluation.reasonCodes.every((c) => TIMING_REASONS.has(c));
  const canRemind = Boolean(evaluation?.reminderSource) && !offerDismissed;
  const autoOffer = canRemind && (Boolean(committedDoseId) || onlyTiming);
  const showOffer = canRemind && (autoOffer || offerOpen) && !offerDone;
  const offerEarliest = evaluation
    ? earliestFromLedger(ledger, evaluation.extraction.ingredients.map((i) => i.name))
    : null;
  const offerTitle = committedDoseId
    ? tr(
        language,
        `Set a reminder for ${childName ? `${childName}'s` : "the"} next dose?`,
        `${childName ? `${childName} की` : ""} अगली खुराक का रिमाइंडर लगाएँ?`.trim()
      )
    : onlyTiming
      ? tr(language, "Remind me when it's OK to give", "जब देना ठीक हो, तब याद दिलाएँ")
      : tr(language, "Remind me to give it later", "बाद में देने के लिए याद दिलाएँ");

  const pendingCount = (ledger?.reminders ?? []).filter((r) => r.status === "pending").length;
  const resultOpen = Boolean(evaluation) && showResult;
  const ready = profileReady && Boolean(ledger);
  const TABS = [
    { id: "check" as const, label: tr(language, "Check", "जांच"), Icon: ShieldCheck, badge: 0 },
    { id: "reminders" as const, label: tr(language, "Reminders", "रिमाइंडर"), Icon: BellRing, badge: pendingCount },
    { id: "medicines" as const, label: tr(language, "Medicines", "दवाइयाँ"), Icon: Package, badge: cabinet?.hazards.length ?? 0 },
  ];

  return (
    <LanguageProvider lang={language}>
    <div className="min-h-screen text-slate-100 pb-[calc(6rem+env(safe-area-inset-bottom))]">
      <DisclaimerBar
        language={language}
        onLanguageChange={handleLanguageChange}
        onInvite={() => void handleShare()}
        onSignOut={onSignOut}
        signedInAs={AUTH_ENABLED ? currentEmail() : null}
        checksPaused={health?.killSwitchActive ?? false}
      />

      <main className="mx-auto max-w-3xl space-y-4 px-4 pt-4">
        {loadError && (
          <p role="status" className="notice border-amber-400/40 bg-amber-500/10 text-amber-100">
            {tr(language, "Can't reach the server. Check your internet connection; we'll keep trying.", "सर्वर से जुड़ नहीं पा रहे। इंटरनेट देखें; हम कोशिश करते रहेंगे।")}
          </p>
        )}
        {shareMessage && (
          <p role="status" className="notice break-words border-white/10 bg-white/5 text-slate-200">
            {shareMessage}
          </p>
        )}

        {(!ready || tab === "check") && (
          <ChildLedgerBar
            kids={kids}
            selectedChildId={CHILD_ID}
            ledger={ledger}
            onSelect={selectChild}
            onSaveChild={handleSaveChild}
          />
        )}

        {ready && ledger && tab === "check" && (
          <>
            {!resultOpen && (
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
            )}

            {commitError && !resultOpen && (
              <p role="alert" className="notice border-rose-400/40 bg-rose-500/10 text-rose-100">
                {commitError}
              </p>
            )}

            {resultOpen && evaluation && (
              <>
                <button
                  type="button"
                  className="inline-flex items-center gap-1.5 text-sm font-medium text-teal-200"
                  onClick={() => setShowResult(false)}
                >
                  <ArrowLeft className="h-4 w-4" aria-hidden="true" />
                  {tr(language, "Check another dose", "दूसरी खुराक जांचें")}
                </button>
                <VerdictCard
                  evaluation={evaluation}
                  committing={committing}
                  committedDoseId={committedDoseId}
                  commitError={commitError}
                  onConfirmAndLog={handleConfirmAndLog}
                  onAddToCabinet={handleAddOfferToCabinet}
                  addedToCabinet={addedToCabinet}
                  childName={childName}
                >
                  {showOffer && (
                    <ReminderComposer
                      key={`${evaluation.evalToken ?? evaluation.awsProof.xrayTraceId}-${committedDoseId ?? ""}`}
                      title={offerTitle}
                      medicineName={evaluation.extraction.brandName}
                      unit={evaluation.extraction.formulation === "tablet" ? "tablet" : "ml"}
                      defaultAmount={parseFloat(proposedAmount) || 1}
                      earliestMs={offerEarliest}
                      onSubmit={reminderFromVerdict}
                      onDismiss={() => setOfferDismissed(true)}
                    />
                  )}
                  {canRemind && !showOffer && !offerDone && evaluation.verdict === "ALLOW" && !committedDoseId && (
                    <button type="button" className="text-xs font-medium text-indigo-200 underline-offset-4 hover:underline" onClick={() => setOfferOpen(true)}>
                      {tr(language, "Giving it later? Set a reminder instead", "बाद में देंगे? रिमाइंडर लगाएँ")}
                    </button>
                  )}
                  {offerDone && (
                    <p role="status" className="animate-pop notice border-indigo-300/30 bg-indigo-500/10 text-indigo-100">
                      {offerDone}
                    </p>
                  )}
                </VerdictCard>

                {evaluation.extraction.identificationSource === "unidentified" && (
                  <IdentifyPicker
                    key={evaluation.evalToken ?? evaluation.awsProof.xrayTraceId}
                    candidates={evaluation.identificationCandidates ?? []}
                    onConfirm={handlePickIdentified}
                    busy={evaluating}
                  />
                )}
              </>
            )}
          </>
        )}

        {ready && ledger && tab === "reminders" && (
          <ReminderPanel
            ledger={ledger}
            childName={childName}
            onGiven={handleReminderGiven}
            onSkip={handleReminderSkip}
            onCreateNext={(r, amount, dueIso) =>
              createCheckedReminder(r.cabinetProductId ?? "", amount, r.proposedUnit, dueIso)
            }
            earliestFor={earliestForProduct}
            pushFamilyId={AUTH_ENABLED && !isNativeApp() ? FAMILY_ID : undefined}
            alertState={alertState}
            onEnableAlerts={() => void alertPermission(true).then(setAlertState).then(() => syncAlerts())}
          />
        )}

        {ready && tab === "medicines" && (
          <MedicineCabinetStrip
            cabinet={cabinet}
            onRemoveBottle={handleRemoveBottle}
            onCheckFromCabinet={handleCheckFromCabinet}
            onAddFromCatalog={handleAddFromCatalog}
            onScanToCabinet={handleScanToCabinet}
            onUpdateItem={handleUpdateCabinetItem}
          />
        )}

        <SafetyNote language={language} />
      </main>

      {ready && (
        <nav
          aria-label={tr(language, "Sections", "हिस्से")}
          className="fixed inset-x-0 bottom-0 z-30 border-t border-white/10 bg-[#070b16]/90 backdrop-blur-xl pb-[env(safe-area-inset-bottom)]"
        >
          <div className="mx-auto grid max-w-3xl grid-cols-3">
            {TABS.map(({ id, label, Icon, badge }) => (
              <button
                key={id}
                type="button"
                aria-current={tab === id ? "page" : undefined}
                onClick={() => setTab(id)}
                className={`relative flex flex-col items-center gap-1 py-2.5 text-[11px] font-medium transition ${tab === id ? "text-teal-300" : "text-slate-400"}`}
              >
                <span className="relative">
                  <Icon className="h-5 w-5" aria-hidden="true" />
                  {badge > 0 && (
                    <span aria-hidden="true" className="absolute -right-2.5 -top-1.5 min-w-[16px] rounded-full bg-rose-500 px-1 text-center text-[10px] font-bold leading-4 text-white">
                      {badge}
                    </span>
                  )}
                </span>
                {label}
              </button>
            ))}
          </div>
        </nav>
      )}
    </div>
    </LanguageProvider>
  );
}

export default App;
