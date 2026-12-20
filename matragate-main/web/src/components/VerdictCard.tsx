import { AlertOctagon, CheckCircle2, HelpCircle, PackagePlus, PauseCircle, ShieldAlert, Volume2 } from "lucide-react";
import { useState, type ReactNode } from "react";
import { speak, stopSpeaking } from "../native";
import { useT } from "../i18n";
import { DoseMath } from "./DoseMath";
import { prettyIngredient, verdictKind, verdictReasons, verdictTitle, type VerdictKind } from "../friendly";
import type { EvaluateResponse } from "../types";

interface VerdictCardProps {
  evaluation: EvaluateResponse;
  committing: boolean;
  committedDoseId: string | null;
  commitError: string | null;
  onConfirmAndLog: () => Promise<void>;
  onAddToCabinet?: () => Promise<void>;
  addedToCabinet?: boolean;
  childName?: string;
  /** Shown under the buttons, e.g. the offer to set a reminder. */
  children?: ReactNode;
}

const STYLE: Record<VerdictKind, string> = {
  safe: "from-emerald-400/30 via-teal-400/15 to-transparent border-emerald-300/40 text-emerald-50",
  stop: "from-rose-500/35 via-red-500/15 to-transparent border-rose-300/40 text-rose-50",
  unreadable: "from-amber-400/30 via-orange-400/10 to-transparent border-amber-300/40 text-amber-50",
  not_checked: "from-amber-400/30 via-orange-400/10 to-transparent border-amber-300/40 text-amber-50",
  paused: "from-slate-400/25 via-slate-500/10 to-transparent border-slate-300/30 text-slate-50",
};

function Icon({ kind }: { kind: VerdictKind }) {
  const cls = "h-9 w-9 shrink-0 drop-shadow";
  if (kind === "safe") return <CheckCircle2 className={`${cls} text-emerald-400`} aria-hidden="true" />;
  if (kind === "not_checked") return <HelpCircle className={`${cls} text-amber-400`} aria-hidden="true" />;
  if (kind === "unreadable") return <ShieldAlert className={`${cls} text-amber-400`} aria-hidden="true" />;
  if (kind === "paused") return <PauseCircle className={`${cls} text-slate-300`} aria-hidden="true" />;
  return <AlertOctagon className={`${cls} text-red-400`} aria-hidden="true" />;
}

export function VerdictCard({
  evaluation,
  committing,
  committedDoseId,
  commitError,
  onConfirmAndLog,
  onAddToCabinet,
  addedToCabinet = false,
  childName,
  children,
}: VerdictCardProps) {
  const [speaking, setSpeaking] = useState(false);
  const [voiceNote, setVoiceNote] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  const kind = verdictKind(evaluation);
  const isAllow = kind === "safe";
  const { pkSummary, extraction } = evaluation;
  const t = useT();
  const unchecked = pkSummary.uncheckedIngredients ?? [];
  const offer = evaluation.cabinetOffer;
  const reasons = verdictReasons(evaluation, childName).filter(
    (r) => !(unchecked.length > 0 && r.startsWith(evaluation.language === "hi" ? "इसके एक घटक" : "We have no dose limits"))
  );
  const spoken = [verdictTitle(kind, evaluation.language), ...reasons].join(". ");
  const medicineName = extraction.identificationSource === "unidentified" ? null : extraction.brandName;

  const playVoice = async () => {
    if (speaking) {
      stopSpeaking();
      setSpeaking(false);
      return;
    }
    setVoiceNote(null);
    setSpeaking(true);
    try {
      const res = await speak(spoken, evaluation.language, evaluation.audioBase64);
      if (res === "no-voice") {
        setVoiceNote(
          evaluation.language === "hi"
            ? "इस फ़ोन में हिंदी आवाज़ नहीं है। फ़ोन की टेक्स्ट-टू-स्पीच सेटिंग में हिंदी आवाज़ इंस्टॉल करें।"
            : "This phone has no voice for reading aloud. Turn on text-to-speech in your phone's settings."
        );
      }
    } catch {
      setVoiceNote(t("Couldn't play the voice. Check the volume and try again.", "आवाज़ नहीं चल पाई। आवाज़ तेज़ करके फिर कोशिश करें।"));
    } finally {
      setSpeaking(false);
    }
  };

  return (
    <section aria-label={t("Safety Verdict", "जांच का नतीजा")} className="card animate-rise space-y-4">
      <div className={`animate-pop rounded-2xl border bg-gradient-to-br px-4 py-4 ${STYLE[kind]}`}>
        <div className="flex items-center gap-3">
          <Icon kind={kind} />
          <div>
            <div className="text-xl font-bold tracking-tight">{verdictTitle(kind, evaluation.language)}</div>
            {medicineName && <div className="text-xs opacity-90">{medicineName}</div>}
            {extraction.cabinetItemSource === "manual" && (
              <div className="text-[11px] opacity-80">{t("Picked from the list — compare the strength with the bottle.", "सूची से चुनी गई — बोतल पर लिखी ताकत से मिलाएँ।")}</div>
            )}
          </div>
        </div>
      </div>

      <ul className="space-y-1.5 text-sm leading-relaxed text-slate-100">
        {reasons.map((r) => (
          <li key={r}>{r}</li>
        ))}
      </ul>

      <DoseMath evaluation={evaluation} />

      {unchecked.length > 0 && (
        <p className="notice border-amber-400/40 bg-amber-500/10 text-amber-100">
          {t("This medicine contains", "इस दवा में")} <strong>{unchecked.map((n) => prettyIngredient(n, evaluation.language)).join(", ")}</strong>
          {t(
            ". We have no dose limits for it, so we won't say any amount is safe. Ask a pharmacist.",
            " है। इसकी खुराक सीमा हमारे पास नहीं है, इसलिए हम कोई मात्रा सुरक्षित नहीं कहेंगे। फार्मासिस्ट से पूछें।"
          )}
        </p>
      )}


      <div className="flex flex-wrap items-center gap-2">
        {isAllow && (
          <button
            type="button"
            disabled={committing || Boolean(committedDoseId)}
            onClick={onConfirmAndLog}
            className="btn-primary flex-1 min-w-[180px]"
          >
            <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
            {committedDoseId
              ? t("Logged — your partner can see it", "दर्ज हो गया — आपका साथी इसे देख सकता है")
              : committing
                ? t("Logging...", "दर्ज हो रहा है...")
                : t("I gave this dose", "मैंने यह खुराक दे दी")}
          </button>
        )}
        <button
          type="button"
          onClick={() => void playVoice()}
          className="btn-ghost"
        >
          <Volume2 className={`h-4 w-4 text-sky-300 ${speaking ? "animate-pulse" : ""}`} aria-hidden="true" />
          {speaking ? t("Stop", "रोकें") : t("Read aloud", "पढ़कर सुनाएँ")}
        </button>
      </div>
      {voiceNote && <p className="text-[11px] text-amber-200">{voiceNote}</p>}

      {children}

      {offer && onAddToCabinet && (
        <button
          type="button"
          disabled={adding || addedToCabinet}
          onClick={async () => {
            setAdding(true);
            try {
              await onAddToCabinet();
            } finally {
              setAdding(false);
            }
          }}
          className="flex items-center gap-1.5 text-left text-xs font-medium text-slate-300 underline-offset-4 hover:underline disabled:no-underline disabled:opacity-70"
        >
          <PackagePlus className="h-3.5 w-3.5 shrink-0 text-teal-300" aria-hidden="true" />
          {addedToCabinet
            ? t(`${offer.candidate.displayName} saved to medicines at home`, `${offer.candidate.displayName} घर की दवाओं में सेव हो गई`)
            : adding
              ? t("Saving...", "सेव हो रही है...")
              : t(`Save ${offer.candidate.displayName} to medicines at home`, `${offer.candidate.displayName} को घर की दवाओं में सेव करें`)}
        </button>
      )}

      {commitError && (
        <p role="alert" className="notice border-rose-400/40 bg-rose-500/10 text-rose-100">
          {commitError}
        </p>
      )}
    </section>
  );
}
