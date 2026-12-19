import { AlertOctagon, CheckCircle2, HelpCircle, PackagePlus, PauseCircle, ShieldAlert, Volume2 } from "lucide-react";
import { useState, type ReactNode } from "react";
import { speak, stopSpeaking } from "../native";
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

function LimitBar({ label, value, cap }: { label: string; value: number; cap: number }) {
  if (!(cap > 0)) return null;
  const pct = Math.round((value / cap) * 100);
  const over = value > cap;
  return (
    <div>
      <div className="flex items-center justify-between text-xs mb-1">
        <span className="text-slate-400">{label}</span>
        <span className={over ? "text-red-300 font-semibold" : "text-slate-200"}>
          {over ? `${pct}% — over the limit` : `${pct}% of the limit`}
        </span>
      </div>
      <div className="h-2.5 w-full overflow-hidden rounded-full bg-white/10">
        <div
          className={`h-full rounded-full bg-gradient-to-r ${over ? "from-rose-500 to-red-400" : "from-emerald-400 to-teal-300"}`}
          style={{ width: `${Math.min(100, pct)}%` }}
        />
      </div>
    </div>
  );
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
  const unchecked = pkSummary.uncheckedIngredients ?? [];
  const showIbu = (pkSummary.ibuSingleMgPerKg ?? 0) > 0;
  const showPcm = pkSummary.pcmSingleMgPerKg > 0;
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
            ? "This phone has no Hindi voice. Install one in your phone's text-to-speech settings."
            : "This phone has no voice for reading aloud. Turn on text-to-speech in your phone's settings."
        );
      }
    } catch {
      setVoiceNote("Couldn't play the voice. Check the volume and try again.");
    } finally {
      setSpeaking(false);
    }
  };

  return (
    <section aria-label="Safety Verdict" className="card animate-rise space-y-4">
      <div className={`animate-pop rounded-2xl border bg-gradient-to-br px-4 py-4 ${STYLE[kind]}`}>
        <div className="flex items-center gap-3">
          <Icon kind={kind} />
          <div>
            <div className="text-xl font-bold tracking-tight">{verdictTitle(kind, evaluation.language)}</div>
            {medicineName && <div className="text-xs opacity-90">{medicineName}</div>}
            {extraction.cabinetItemSource === "manual" && (
              <div className="text-[11px] opacity-80">Picked from the list — compare the strength with the bottle.</div>
            )}
          </div>
        </div>
      </div>

      <ul className="space-y-1.5 text-sm leading-relaxed text-slate-100">
        {reasons.map((r) => (
          <li key={r}>{r}</li>
        ))}
      </ul>

      {unchecked.length > 0 && (
        <p className="notice border-amber-400/40 bg-amber-500/10 text-amber-100">
          This medicine contains <strong>{unchecked.map(prettyIngredient).join(", ")}</strong>. MatraGate has no
          dose limits for it, so it won't say any amount is safe. Ask a pharmacist.
        </p>
      )}

      {(showPcm || showIbu) && kind !== "unreadable" && (
        <div className="space-y-3 rounded-2xl bg-black/25 p-3.5">
          {showPcm && (
            <>
              <LimitBar label="This dose (paracetamol)" value={pkSummary.pcmSingleMgPerKg} cap={pkSummary.pcmSingleCapMgPerKg} />
              <LimitBar label="Total in 24 hours" value={pkSummary.pcm24hProjectedMgPerKg} cap={pkSummary.pcm24hCapMgPerKg} />
            </>
          )}
          {showIbu && (
            <>
              <LimitBar label="This dose (ibuprofen)" value={pkSummary.ibuSingleMgPerKg} cap={pkSummary.ibuSingleCapMgPerKg} />
              <LimitBar label="Total in 24 hours" value={pkSummary.ibu24hProjectedMgPerKg} cap={pkSummary.ibu24hCapMgPerKg} />
            </>
          )}
        </div>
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
            {committedDoseId ? "Logged — your partner can see it" : committing ? "Logging..." : "I gave this dose"}
          </button>
        )}
        <button
          type="button"
          onClick={() => void playVoice()}
          className="btn-ghost"
        >
          <Volume2 className={`h-4 w-4 text-sky-300 ${speaking ? "animate-pulse" : ""}`} aria-hidden="true" />
          {speaking ? "Stop" : "Read aloud"}
        </button>
      </div>
      {voiceNote && <p className="text-[11px] text-amber-200">{voiceNote}</p>}

      {children}

      {offer && onAddToCabinet && (
        <div className="notice border-white/10 bg-white/5 flex flex-wrap items-center justify-between gap-2">
          <div className="text-slate-300">
            Save <strong>{offer.candidate.displayName}</strong> to your medicines at home?
          </div>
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
            className="btn-small"
          >
            <PackagePlus className="h-3.5 w-3.5" aria-hidden="true" />
            {addedToCabinet ? "Saved" : adding ? "Saving..." : "Save"}
          </button>
        </div>
      )}

      {commitError && (
        <p role="alert" className="notice border-rose-400/40 bg-rose-500/10 text-rose-100">
          {commitError}
        </p>
      )}
    </section>
  );
}
