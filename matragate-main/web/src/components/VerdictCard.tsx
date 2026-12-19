import { AlertOctagon, CheckCircle2, HelpCircle, PackagePlus, PauseCircle, ShieldAlert, Volume2 } from "lucide-react";
import { useState } from "react";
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
}

const STYLE: Record<VerdictKind, string> = {
  safe: "border-emerald-500/60 bg-emerald-500/15 text-emerald-100",
  stop: "border-red-500/60 bg-red-500/15 text-red-100",
  unreadable: "border-amber-500/60 bg-amber-500/15 text-amber-100",
  not_checked: "border-amber-500/60 bg-amber-500/15 text-amber-100",
  paused: "border-slate-500/60 bg-slate-500/15 text-slate-100",
};

function Icon({ kind }: { kind: VerdictKind }) {
  const cls = "h-7 w-7 shrink-0";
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
      <div className="h-2 w-full overflow-hidden rounded-full bg-slate-800">
        <div className={`h-full ${over ? "bg-red-500" : "bg-emerald-500"}`} style={{ width: `${Math.min(100, pct)}%` }} />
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
}: VerdictCardProps) {
  const [speaking, setSpeaking] = useState(false);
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

  const playVoice = () => {
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(spoken);
      utter.lang = evaluation.language === "hi" ? "hi-IN" : "en-IN";
      utter.rate = 0.95;
      utter.onend = () => setSpeaking(false);
      utter.onerror = () => setSpeaking(false);
      setSpeaking(true);
      window.speechSynthesis.speak(utter);
    }
  };

  return (
    <section aria-label="Safety Verdict" className="rounded-2xl border border-slate-800 bg-slate-900/95 p-4 shadow-xl space-y-4">
      <div className={`rounded-xl border px-4 py-3.5 ${STYLE[kind]}`}>
        <div className="flex items-center gap-3">
          <Icon kind={kind} />
          <div>
            <div className="text-lg font-bold tracking-tight">{verdictTitle(kind, evaluation.language)}</div>
            {medicineName && <div className="text-xs opacity-90">{medicineName}</div>}
            {extraction.cabinetItemSource === "manual" && (
              <div className="text-[11px] opacity-80">Picked from the list — compare the strength with the bottle.</div>
            )}
          </div>
        </div>
      </div>

      <ul className="space-y-1.5 text-sm leading-relaxed text-slate-200">
        {reasons.map((r) => (
          <li key={r}>{r}</li>
        ))}
      </ul>

      {unchecked.length > 0 && (
        <p className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-100">
          This medicine contains <strong>{unchecked.map(prettyIngredient).join(", ")}</strong>. MatraGate has no
          dose limits for it, so it won't say any amount is safe. Ask a pharmacist.
        </p>
      )}

      {(showPcm || showIbu) && kind !== "unreadable" && (
        <div className="space-y-2.5 rounded-xl border border-slate-800 bg-slate-950/70 p-3">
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
            className="flex-1 min-w-[180px] inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 px-4 py-3 text-sm font-semibold text-white"
          >
            <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
            {committedDoseId ? "Logged — your partner can see it" : committing ? "Logging..." : "I gave this dose"}
          </button>
        )}
        <button
          type="button"
          onClick={playVoice}
          className="inline-flex items-center gap-2 rounded-xl border border-slate-700 bg-slate-800 hover:bg-slate-700 px-3.5 py-3 text-xs font-semibold text-slate-100"
        >
          <Volume2 className="h-4 w-4 text-sky-400" aria-hidden="true" />
          {speaking ? "Speaking..." : "Read aloud"}
        </button>
      </div>

      {offer && onAddToCabinet && (
        <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/5 px-3.5 py-2.5 text-xs flex flex-wrap items-center justify-between gap-2">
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
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600/80 hover:bg-emerald-500 disabled:opacity-60 px-3 py-1.5 font-semibold text-white"
          >
            <PackagePlus className="h-3.5 w-3.5" aria-hidden="true" />
            {addedToCabinet ? "Saved" : adding ? "Saving..." : "Save"}
          </button>
        </div>
      )}

      {commitError && (
        <p role="alert" className="rounded-xl border border-red-500/40 bg-red-500/10 px-3.5 py-2.5 text-xs text-red-200">
          {commitError}
        </p>
      )}
    </section>
  );
}
