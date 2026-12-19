import {
  AlertOctagon,
  CheckCircle2,
  HelpCircle,
  Lock,
  PackagePlus,
  ShieldAlert,
  Smartphone,
  Volume2,
} from "lucide-react";
import { useState } from "react";
import type { EvaluateResponse, RaceSimulationResult } from "../types";

interface VerdictCardProps {
  evaluation: EvaluateResponse;
  committing: boolean;
  committedDoseId: string | null;
  commitError: string | null;
  raceResult: RaceSimulationResult | null;
  raceRunning: boolean;
  onConfirmAndLog: () => Promise<void>;
  onSimulateRace: () => Promise<void>;
  onAddToCabinet?: () => Promise<void>;
  addedToCabinet?: boolean;
}

const IDENTIFICATION_BADGE: Record<string, string> = {
  label: "border-emerald-500/40 bg-emerald-500/10 text-emerald-300",
  cabinet: "border-sky-500/40 bg-sky-500/10 text-sky-300",
  parent_confirmed: "border-violet-500/40 bg-violet-500/10 text-violet-300",
  unidentified: "border-amber-500/40 bg-amber-500/10 text-amber-300",
};

function DoseBar({ label, value, cap }: { label: string; value: number; cap: number }) {
  const pct = Math.min(100, Math.round((value / cap) * 100));
  return (
    <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3">
      <div className="flex items-center justify-between text-xs mb-1.5">
        <span className="text-slate-400">{label}</span>
        <span className="font-mono font-semibold text-slate-100 tabular-nums">
          {value.toFixed(2)} / {cap.toFixed(1)} mg/kg
        </span>
      </div>
      <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-800">
        <div
          className={`h-full transition-all ${value > cap ? "bg-red-500" : "bg-emerald-500"}`}
          style={{ width: `${pct}%` }}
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
  raceResult,
  raceRunning,
  onConfirmAndLog,
  onSimulateRace,
  onAddToCabinet,
  addedToCabinet = false,
}: VerdictCardProps) {
  const [speaking, setSpeaking] = useState(false);
  const [adding, setAdding] = useState(false);

  const isAllow = evaluation.verdict === "ALLOW";
  const isUnverifiable =
    !isAllow && evaluation.reasonCodes.includes("UNVERIFIABLE_LABEL");
  // "Not checked" only when the missing dose rule is the sole reason; a hard block still reads DENY.
  const isNotChecked =
    !isAllow && evaluation.reasonCodes.every((rc) => rc === "NO_DOSE_RULE");

  const bannerClasses = isAllow
    ? "border-emerald-500/60 bg-emerald-500/15 text-emerald-100"
    : isUnverifiable || isNotChecked
      ? "border-amber-500/60 bg-amber-500/15 text-amber-100"
      : "border-red-500/60 bg-red-500/15 text-red-100";

  const bannerLabel = isAllow
    ? "ALLOW — WITHIN SAFE BOUNDS"
    : isNotChecked
      ? "NOT CHECKED — ASK A PHARMACIST"
      : isUnverifiable
        ? "REFUSED — UNVERIFIABLE LABEL"
        : "DENY — SAFETY BLOCK";

  const { pkSummary, extraction } = evaluation;
  const unchecked = pkSummary.uncheckedIngredients ?? [];
  const showIbu = (pkSummary.ibuSingleMgPerKg ?? 0) > 0;
  const showPcm = pkSummary.pcmSingleMgPerKg > 0 || !showIbu;
  const offer = evaluation.cabinetOffer;

  const playVoice = () => {
    if (evaluation.audioBase64) {
      setSpeaking(true);
      const audio = new Audio(`data:audio/mp3;base64,${evaluation.audioBase64}`);
      audio.onended = () => setSpeaking(false);
      audio.onerror = () => setSpeaking(false);
      void audio.play().catch(() => setSpeaking(false));
      return;
    }
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(evaluation.explanationText);
      utter.lang = evaluation.language === "hi" ? "hi-IN" : "en-IN";
      utter.rate = 0.95;
      utter.onend = () => setSpeaking(false);
      utter.onerror = () => setSpeaking(false);
      setSpeaking(true);
      window.speechSynthesis.speak(utter);
    }
  };

  const commitDisabled = !isAllow || committing || Boolean(committedDoseId);

  return (
    <section
      aria-label="Safety Verdict"
      className="rounded-2xl border border-slate-800 bg-slate-900/95 p-4 shadow-xl space-y-4"
    >
      {/* High-contrast Verdict Banner */}
      <div className={`rounded-xl border px-4 py-3.5 ${bannerClasses}`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            {isAllow ? (
              <CheckCircle2 className="h-6 w-6 text-emerald-400 shrink-0" aria-hidden="true" />
            ) : isNotChecked ? (
              <HelpCircle className="h-6 w-6 text-amber-400 shrink-0" aria-hidden="true" />
            ) : isUnverifiable ? (
              <ShieldAlert className="h-6 w-6 text-amber-400 shrink-0" aria-hidden="true" />
            ) : (
              <AlertOctagon className="h-6 w-6 text-red-400 shrink-0" aria-hidden="true" />
            )}
            <div>
              <div className="text-base font-bold tracking-tight">{bannerLabel}</div>
              <div className="text-xs opacity-90">{extraction.brandName}</div>
              {extraction.identificationLabel && (
                <span
                  data-testid="identification-badge"
                  className={`mt-1 inline-block rounded-md border px-1.5 py-0.5 text-[10px] font-semibold ${
                    IDENTIFICATION_BADGE[extraction.identificationSource] ?? IDENTIFICATION_BADGE.unidentified
                  }`}
                >
                  {extraction.identificationLabel}
                  {extraction.cabinetItemSource === "manual" ? " · added manually, not verified from label" : ""}
                </span>
              )}
            </div>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {evaluation.reasonCodes.map((rc) => (
              <span
                key={rc}
                className="rounded-md bg-black/35 px-2 py-0.5 font-mono text-[11px] font-semibold"
              >
                {rc}
              </span>
            ))}
          </div>
        </div>
      </div>

      {/* Extraction & OCR Corroboration Metadata */}
      <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3 text-xs space-y-1.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-medium text-slate-300">
            Dual-OCR Verification:{" "}
            <strong className={extraction.labelVerified ? "text-emerald-400" : "text-amber-400"}>
              {extraction.labelVerified ? "VERIFIED" : "UNVERIFIED (FAIL-CLOSED)"}
            </strong>
          </span>
          <span className="font-mono text-slate-400 tabular-nums">
            Completeness: {extraction.labelCompleteness} · Confidence: {extraction.confidencePct}%
          </span>
        </div>
        {extraction.textractTokensMatched.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            <span className="text-slate-400">Textract tokens:</span>
            {extraction.textractTokensMatched.map((tok) => (
              <span
                key={tok}
                className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-sky-300"
              >
                {tok}
              </span>
            ))}
          </div>
        )}
      </div>

      {unchecked.length > 0 && (
        <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-100">
          <strong>Not checked — ask a pharmacist.</strong> MatraGate has no dose rule for{" "}
          <span className="font-semibold">{unchecked.map((n) => n.replace(/_/g, " ")).join(", ")}</span>, so it
          will not say any amount is safe.
        </div>
      )}

      {/* Single-dose & 24h mg/kg progress bars */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {showPcm && (
          <>
            <DoseBar label="Single Dose (Paracetamol)" value={pkSummary.pcmSingleMgPerKg} cap={pkSummary.pcmSingleCapMgPerKg} />
            <DoseBar label="Projected 24h Total" value={pkSummary.pcm24hProjectedMgPerKg} cap={pkSummary.pcm24hCapMgPerKg} />
          </>
        )}
        {showIbu && (
          <>
            <DoseBar label="Single Dose (Ibuprofen)" value={pkSummary.ibuSingleMgPerKg} cap={pkSummary.ibuSingleCapMgPerKg} />
            <DoseBar
              label="Projected 24h Ibuprofen"
              value={pkSummary.ibu24hProjectedMgPerKg}
              cap={pkSummary.ibu24hCapMgPerKg}
            />
          </>
        )}
      </div>

      {/* Cedar policy badges */}
      <div className="flex flex-wrap items-center gap-1.5 text-xs">
        <span className="text-slate-400">Cedar Policies:</span>
        {evaluation.cedarPoliciesTriggered.map((policy) => (
          <span
            key={policy}
            className={`rounded-md border px-2 py-0.5 font-mono text-[11px] ${
              policy.startsWith("permit")
                ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                : "border-red-500/40 bg-red-500/10 text-red-300"
            }`}
          >
            {policy}
          </span>
        ))}
      </div>

      {/* Bilingual Explanation + Voice Playback */}
      <div className="rounded-xl border border-slate-800 bg-slate-950/80 p-3.5 space-y-2.5">
        <p className="text-sm leading-relaxed text-slate-200">{evaluation.explanationText}</p>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={playVoice}
            className="inline-flex items-center gap-2 rounded-xl border border-slate-700 bg-slate-800 hover:bg-slate-700 px-3.5 py-2 text-xs font-semibold text-slate-100"
          >
            <Volume2 className="h-4 w-4 text-sky-400" aria-hidden="true" />
            {speaking ? "Speaking..." : `Play Voice Explanation (${evaluation.language === "hi" ? "हिन्दी" : "English"})`}
          </button>
          <span className="text-[11px] text-slate-500">
            {evaluation.audioBase64 ? "Amazon Polly Neural MP3" : "Web Speech Fallback"}
          </span>
        </div>
      </div>

      {/* Action Buttons: Confirm & Log Dose + 2-Phone Race */}
      <div className="flex flex-wrap items-center gap-3 pt-1">
        <button
          type="button"
          disabled={commitDisabled}
          onClick={onConfirmAndLog}
          className={`flex-1 min-w-[200px] inline-flex items-center justify-center gap-2 rounded-xl px-4 py-3 text-sm font-semibold transition-colors ${
            commitDisabled
              ? "cursor-not-allowed bg-slate-800 text-slate-500 border border-slate-700"
              : "bg-emerald-600 hover:bg-emerald-500 text-white shadow-lg shadow-emerald-950/50"
          }`}
        >
          <Lock className="h-4 w-4" aria-hidden="true" />
          {committedDoseId
            ? `Logged (${committedDoseId})`
            : committing
              ? "Logging to DynamoDB..."
              : "Confirm & Log Dose"}
        </button>

        <button
          type="button"
          disabled={!isAllow || raceRunning}
          onClick={onSimulateRace}
          className={`inline-flex items-center justify-center gap-2 rounded-xl border px-4 py-3 text-xs font-semibold transition-colors ${
            !isAllow || raceRunning
              ? "cursor-not-allowed border-slate-800 bg-slate-900 text-slate-500"
              : "border-sky-500/50 bg-sky-500/15 hover:bg-sky-500/25 text-sky-200"
          }`}
        >
          <Smartphone className="h-4 w-4" aria-hidden="true" />
          {raceRunning ? "Firing 2 Phones..." : "Simulate Concurrent Parent Race (2 Phones)"}
        </button>
      </div>

      {offer && onAddToCabinet && (
        <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/5 px-3.5 py-2.5 text-xs flex flex-wrap items-center justify-between gap-2">
          <div className="text-slate-300">
            <span className="font-semibold text-emerald-300">Verified from label:</span>{" "}
            {offer.candidate.displayName} — {offer.candidate.composition}
            {offer.candidate.expiry ? ` · Exp ${offer.candidate.expiry}` : ""}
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
            className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/50 bg-emerald-600/80 hover:bg-emerald-500 disabled:opacity-60 px-3 py-1.5 font-semibold text-white"
          >
            <PackagePlus className="h-3.5 w-3.5" aria-hidden="true" />
            {addedToCabinet ? "Added to cabinet" : adding ? "Adding..." : "Add to cabinet"}
          </button>
        </div>
      )}

      {commitError && (
        <div className="rounded-xl border border-red-500/40 bg-red-500/10 px-3.5 py-2.5 text-xs text-red-200">
          {commitError}
        </div>
      )}

      {raceResult && (
        <div className="rounded-xl border border-sky-500/40 bg-slate-950 p-3.5 space-y-2">
          <div className="text-xs font-semibold text-sky-300">
            Concurrent Caregiver Optimistic Lock Result (DynamoDB TransactWriteItems)
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 text-xs">
            <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-2.5">
              <div className="font-mono font-bold text-emerald-300">
                {raceResult.phoneA.summary}
              </div>
              <div className="mt-0.5 text-slate-300">
                {raceResult.phoneA.caregiverId} · {raceResult.phoneA.detail}
              </div>
            </div>
            <div className="rounded-lg border border-red-500/40 bg-red-500/10 p-2.5">
              <div className="font-mono font-bold text-red-300">
                {raceResult.phoneB.summary}
              </div>
              <div className="mt-0.5 text-slate-300">
                {raceResult.phoneB.caregiverId} · {raceResult.phoneB.detail}
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
