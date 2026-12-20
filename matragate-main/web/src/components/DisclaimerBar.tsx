import { useEffect, useRef, useState } from "react";
import { LogOut, MoreHorizontal, ShieldAlert, UserPlus } from "lucide-react";
import { APP_NAME, tr } from "../i18n";
import type { LanguageCode } from "../types";

interface AppHeaderProps {
  language: LanguageCode;
  onLanguageChange: (lang: LanguageCode) => void;
  onInvite?: () => void;
  onSignOut?: () => void;
  signedInAs?: string | null;
  checksPaused?: boolean;
}

/** One-line top bar: app name, language, and a menu for the account actions. */
export function DisclaimerBar({
  language,
  onLanguageChange,
  onInvite,
  onSignOut,
  signedInAs,
  checksPaused = false,
}: AppHeaderProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const hasMenu = Boolean(onInvite || onSignOut || signedInAs);

  useEffect(() => {
    if (!menuOpen) return;
    const close = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [menuOpen]);

  return (
    <header className="sticky top-0 z-30 border-b border-white/10 bg-[#070b16]/85 backdrop-blur-xl pt-[env(safe-area-inset-top)]">
      <div className="mx-auto flex max-w-3xl items-center justify-between gap-3 px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-emerald-400 to-indigo-500 text-xs font-black text-white">
            {tr(language, "DN", "दन")}
          </div>
          <h1 className="truncate whitespace-nowrap text-base font-bold tracking-tight text-white">{APP_NAME[language]}</h1>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={() => onLanguageChange(language === "en" ? "hi" : "en")}
            className="btn-small"
            aria-label={tr(language, "Change language", "भाषा बदलें")}
          >
            {language === "en" ? "हिन्दी" : "English"}
          </button>
          {hasMenu && (
            <div className="relative" ref={menuRef}>
              <button
                type="button"
                className="btn-small px-2"
                aria-label={tr(language, "Menu", "मेन्यू")}
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                onClick={() => setMenuOpen((o) => !o)}
              >
                <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
              </button>
              {menuOpen && (
                <div
                  role="menu"
                  className="animate-pop absolute right-0 mt-2 w-60 overflow-hidden rounded-2xl border border-white/10 bg-[#0f1629] shadow-2xl"
                >
                  {signedInAs && (
                    <p className="truncate border-b border-white/10 px-4 py-3 text-xs text-slate-400">
                      {tr(language, "Signed in as", "साइन इन:")} <span className="text-slate-200">{signedInAs}</span>
                    </p>
                  )}
                  {onInvite && (
                    <button
                      type="button"
                      role="menuitem"
                      className="flex w-full items-center gap-2.5 px-4 py-3 text-left text-sm text-slate-100 hover:bg-white/5"
                      onClick={() => {
                        setMenuOpen(false);
                        onInvite();
                      }}
                    >
                      <UserPlus className="h-4 w-4 text-sky-300" aria-hidden="true" />
                      {tr(language, "Invite your partner", "साथी को आमंत्रित करें")}
                    </button>
                  )}
                  {onSignOut && (
                    <button
                      type="button"
                      role="menuitem"
                      className="flex w-full items-center gap-2.5 px-4 py-3 text-left text-sm text-slate-100 hover:bg-white/5"
                      onClick={() => {
                        setMenuOpen(false);
                        onSignOut();
                      }}
                    >
                      <LogOut className="h-4 w-4 text-slate-400" aria-hidden="true" />
                      {tr(language, "Log out", "लॉग आउट")}
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
      {checksPaused && (
        <div role="alert" className="flex items-center justify-center gap-2 border-t border-amber-400/20 bg-amber-500/10 px-4 py-1.5 text-center text-xs text-amber-100">
          <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-amber-400" aria-hidden="true" />
          {tr(language, "Dose checks are paused right now. Ask a doctor or pharmacist.", "खुराक जांच अभी रुकी हुई है। डॉक्टर या फार्मासिस्ट से पूछें।")}
        </div>
      )}
    </header>
  );
}

/** The always-on safety note, kept to one quiet line above the tab bar. */
export function SafetyNote({ language }: { language: LanguageCode }) {
  return (
    <p className="flex items-center justify-center gap-1.5 px-4 pt-2 text-center text-[11px] leading-snug text-slate-500">
      <ShieldAlert className="h-3 w-3 shrink-0 text-amber-400/80" aria-hidden="true" />
      {tr(
        language,
        "A double-check, not medical advice. When unsure, ask a doctor or pharmacist.",
        "यह सिर्फ़ दोबारा जांच है, डॉक्टरी सलाह नहीं। शक हो तो डॉक्टर या फार्मासिस्ट से पूछें।"
      )}
    </p>
  );
}
