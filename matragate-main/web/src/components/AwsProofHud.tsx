import { useState } from "react";
import { ChevronDown, ChevronUp, Cpu, Shield } from "lucide-react";
import type { AwsProof } from "../types";

interface AwsProofHudProps {
  awsProof: AwsProof;
  isLiveAws: boolean;
}

export function AwsProofHud({ awsProof, isLiveAws }: AwsProofHudProps) {
  const [expanded, setExpanded] = useState(true);

  return (
    <section
      aria-label="AWS Live Proof HUD"
      className="rounded-2xl border border-slate-800 bg-slate-900/90 shadow-lg overflow-hidden"
    >
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        aria-expanded={expanded}
        className="w-full flex items-center justify-between px-4 py-3 text-left hover:bg-slate-800/50 transition-colors"
      >
        <div className="flex items-center gap-2.5">
          <Cpu className="h-4 w-4 text-emerald-400" aria-hidden="true" />
          <span className="text-xs font-semibold uppercase tracking-wider text-slate-200">
            AWS Live Proof HUD
          </span>
          <span
            className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
              isLiveAws
                ? "bg-emerald-500/15 text-emerald-300 border border-emerald-500/40"
                : "bg-sky-500/15 text-sky-300 border border-sky-500/40"
            }`}
          >
            {isLiveAws ? "LIVE AWS ap-south-1" : "LOCAL SIMULATOR"}
          </span>
        </div>
        <div className="flex items-center gap-2 text-xs text-slate-400">
          <span className="hidden sm:inline font-mono text-emerald-400">
            {awsProof.symccVerified
              ? "SymCC Formal Proofs: 11/11 Verified"
              : "SymCC Formal Proofs: Unverified"}
          </span>
          {expanded ? (
            <ChevronUp className="h-4 w-4" aria-hidden="true" />
          ) : (
            <ChevronDown className="h-4 w-4" aria-hidden="true" />
          )}
        </div>
      </button>

      {expanded && (
        <div className="border-t border-slate-800 bg-slate-950/70 p-4 grid grid-cols-2 gap-3 sm:grid-cols-4 text-xs">
          <div>
            <div className="text-[11px] text-slate-400">Region</div>
            <div className="font-mono font-semibold text-slate-100 mt-0.5">
              {awsProof.region}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-slate-400">X-Ray Trace ID</div>
            <div className="font-mono text-sky-300 truncate mt-0.5" title={awsProof.xrayTraceId}>
              {awsProof.xrayTraceId}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-slate-400">Bedrock Model ID</div>
            <div className="font-mono text-slate-100 truncate mt-0.5" title={awsProof.bedrockModelId}>
              {awsProof.bedrockModelId}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-slate-400">Textract Blocks</div>
            <div className="font-mono font-semibold text-slate-100 tabular-nums mt-0.5">
              {awsProof.textractBlockCount}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-slate-400">Cedar Latency (ms)</div>
            <div className="font-mono font-semibold text-emerald-400 tabular-nums mt-0.5">
              {awsProof.cedarLatencyMs.toFixed(2)} ms
            </div>
          </div>
          <div>
            <div className="text-[11px] text-slate-400">Policy SHA-256</div>
            <div className="font-mono text-slate-300 truncate mt-0.5" title={awsProof.policySha256}>
              {awsProof.policySha256.slice(0, 16)}…
            </div>
          </div>
          <div>
            <div className="text-[11px] text-slate-400 flex items-center gap-1">
              <Shield className="h-3 w-3 text-emerald-400" aria-hidden="true" />
              Formal Verification
            </div>
            <div className="font-mono font-semibold text-emerald-400 mt-0.5">
              {awsProof.symccVerified
                ? "SymCC Formal Proofs: 11/11 Verified"
                : "SymCC Formal Proofs: Unverified"}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-slate-400">Kill Switch Status</div>
            <div
              className={`font-mono font-semibold mt-0.5 ${
                awsProof.killSwitchActive ? "text-red-400" : "text-emerald-400"
              }`}
            >
              {awsProof.killSwitchActive ? "ACTIVE (FAIL-CLOSED)" : "ARMED / OFF"}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
