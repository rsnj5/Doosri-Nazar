import { LogOut, ShieldAlert, UserPlus } from "lucide-react";
import type { LanguageCode } from "../types";

interface AppHeaderProps {
  language: LanguageCode;
  onLanguageChange: (lang: LanguageCode) => void;
  onInvite?: () => void;
  onSignOut?: () => void;
  signedInAs?: string | null;
  checksPaused?: boolean;
}

/** Top bar: app name, language, invite and sign out, plus the always-on safety note. */
export function DisclaimerBar({
  language,
  onLanguageChange,
  onInvite,
  onSignOut,
  signedInAs,
  checksPaused = false,
}: AppHeaderProps) {
  return (
    <header className="sticky top-0 z-30 border-b border-slate-800 bg-[#0B1120]/95 backdrop-blur pt-[env(safe-area-inset-top)]">
      <div className="mx-auto flex max-w-3xl items-center justify-between gap-2 px-4 py-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-500/15 border border-emerald-500/40 text-emerald-400 font-bold text-sm">
            MG
          </div>
          <div className="min-w-0">
            <h1 className="text-base font-semibold tracking-tight text-slate-50">MatraGate</h1>
            <p className="truncate text-[11px] text-slate-400">
              {signedInAs ? signedInAs : "Medicine double-check for your child"}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => onLanguageChange(language === "en" ? "hi" : "en")}
            className="rounded-lg border border-slate-700 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800"
            aria-label="Change language"
          >
            {language === "en" ? "हिन्दी" : "English"}
          </button>
          {onInvite && (
            <button
              type="button"
              onClick={onInvite}
              className="inline-flex items-center gap-1 rounded-lg border border-sky-500/50 bg-sky-500/10 px-2.5 py-1.5 text-xs font-semibold text-sky-200 hover:bg-sky-500/20"
            >
              <UserPlus className="h-3.5 w-3.5" aria-hidden="true" />
              Invite
            </button>
          )}
          {onSignOut && (
            <button
              type="button"
              onClick={onSignOut}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800"
            >
              <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
              Log out
            </button>
          )}
        </div>
      </div>
      <div className="flex items-center justify-center gap-2 border-t border-amber-500/20 bg-amber-500/10 px-4 py-1.5 text-center text-[11px] text-amber-200">
        <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-amber-400" aria-hidden="true" />
        <span>
          {checksPaused
            ? "Dose checks are paused right now. Ask a doctor or pharmacist."
            : "A double-check, not medical advice. When unsure, ask a doctor or pharmacist."}
        </span>
      </div>
    </header>
  );
}
