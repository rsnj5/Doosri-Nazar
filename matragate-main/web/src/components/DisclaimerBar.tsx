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
    <header className="sticky top-0 z-30 border-b border-white/10 bg-[#070b16]/80 backdrop-blur-xl pt-[env(safe-area-inset-top)]">
      <div className="mx-auto flex max-w-3xl items-center justify-between gap-2 px-4 py-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-emerald-400 to-indigo-500 text-sm font-black text-white shadow-lg shadow-indigo-500/30">
            MG
          </div>
          <div className="min-w-0">
            <h1 className="text-base font-bold tracking-tight text-white">MatraGate</h1>
            <p className="truncate text-[11px] text-slate-400">
              {signedInAs ? signedInAs : "Medicine double-check for your child"}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => onLanguageChange(language === "en" ? "hi" : "en")}
            className="btn-small"
            aria-label="Change language"
          >
            {language === "en" ? "हिन्दी" : "English"}
          </button>
          {onInvite && (
            <button
              type="button"
              onClick={onInvite}
              className="btn-small border-sky-400/40 bg-sky-400/15 text-sky-100"
            >
              <UserPlus className="h-3.5 w-3.5" aria-hidden="true" />
              Invite
            </button>
          )}
          {onSignOut && (
            <button
              type="button"
              onClick={onSignOut}
              className="btn-small"
            >
              <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
              Log out
            </button>
          )}
        </div>
      </div>
      <div className="flex items-center justify-center gap-2 border-t border-white/5 px-4 py-1.5 text-center text-[11px] text-amber-200/90">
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
