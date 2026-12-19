import { ShieldAlert } from "lucide-react";
import { SAFETY_DISCLAIMER } from "../simulator";

interface DisclaimerBarProps {
  isLiveAws: boolean;
  killSwitchActive: boolean;
}

export function DisclaimerBar({ isLiveAws, killSwitchActive }: DisclaimerBarProps) {
  return (
    <header className="sticky top-0 z-30 border-b border-slate-800 bg-[#0B1120]/95 backdrop-blur">
      <div className="bg-amber-500/10 border-b border-amber-500/30 px-4 py-2 text-center text-xs font-medium text-amber-200 flex items-center justify-center gap-2">
        <ShieldAlert className="h-4 w-4 shrink-0 text-amber-400" aria-hidden="true" />
        <span>{SAFETY_DISCLAIMER}</span>
      </div>
      <div className="mx-auto flex max-w-3xl items-center justify-between px-4 py-3">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-500/15 border border-emerald-500/40 text-emerald-400 font-bold text-sm">
            MG
          </div>
          <div>
            <h1 className="text-base font-semibold tracking-tight text-slate-50">
              MATRAGATE
            </h1>
            <p className="text-[11px] text-slate-400">
              2 AM Pediatric Safety Double-Check
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {killSwitchActive && (
            <span className="rounded-full bg-red-500/20 border border-red-500/50 px-2.5 py-0.5 text-[11px] font-semibold text-red-300">
              KILL SWITCH ON
            </span>
          )}
          <span
            className={`rounded-full px-2.5 py-1 text-[11px] font-semibold tracking-wide border ${
              isLiveAws
                ? "bg-emerald-500/15 border-emerald-500/40 text-emerald-300"
                : "bg-sky-500/15 border-sky-500/40 text-sky-300"
            }`}
          >
            {isLiveAws ? "LIVE AWS ap-south-1" : "LOCAL SIMULATOR"}
          </span>
        </div>
      </div>
    </header>
  );
}
