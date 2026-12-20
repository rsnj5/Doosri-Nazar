/**
 * One language at a time: every screen reads the parent's choice from here, so Hindi screens
 * show only Hindi and English screens only English. Medicine brand names stay as printed on the
 * bottle, because that is what the parent compares against.
 */
import { createContext, useContext, type ReactNode } from "react";
import type { LanguageCode } from "./types";

export const APP_NAME = { en: "Doosri Nazar", hi: "दूसरी नज़र" } as const;
export const LANGUAGE_KEY = "matragate.language";

export function storedLanguage(): LanguageCode {
  try {
    return localStorage.getItem(LANGUAGE_KEY) === "hi" ? "hi" : "en";
  } catch {
    return "en";
  }
}

export function saveLanguage(lang: LanguageCode): void {
  try {
    localStorage.setItem(LANGUAGE_KEY, lang);
  } catch {
    /* private mode */
  }
}

const LangContext = createContext<LanguageCode>("en");

export function LanguageProvider({ lang, children }: { lang: LanguageCode; children: ReactNode }) {
  return <LangContext.Provider value={lang}>{children}</LangContext.Provider>;
}

export function useLang(): LanguageCode {
  return useContext(LangContext);
}

/** Picks the text for the current language: `t("Save", "सेव करें")`. */
export function useT(): (en: string, hi: string) => string {
  const lang = useLang();
  return (en, hi) => (lang === "hi" ? hi : en);
}

export function tr(lang: LanguageCode, en: string, hi: string): string {
  return lang === "hi" ? hi : en;
}

/** "5:45 AM" / "सुबह 5:45". */
export function clockTime(ms: number, lang: LanguageCode = "en"): string {
  const d = new Date(ms);
  const sameDay = d.toDateString() === new Date().toDateString();
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  const isTomorrow = d.toDateString() === tomorrow.toDateString();
  if (lang === "hi") {
    const h = d.getHours();
    const part = h < 4 ? "रात" : h < 12 ? "सुबह" : h < 16 ? "दोपहर" : h < 20 ? "शाम" : "रात";
    const time = `${part} ${h % 12 === 0 ? 12 : h % 12}:${String(d.getMinutes()).padStart(2, "0")}`;
    if (sameDay) return time;
    if (isTomorrow) return `कल ${time}`;
    return `${d.getDate()}/${d.getMonth() + 1} ${time}`;
  }
  const time = d.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", hour12: true }).replace(/am|pm/, (m) => m.toUpperCase());
  if (sameDay) return time;
  if (isTomorrow) return `tomorrow ${time}`;
  return `${d.toLocaleDateString("en-IN", { day: "numeric", month: "short" })} ${time}`;
}

/** "5 ml", "1 tablet", "2 tablets" / "5 मि.ली.", "1 गोली". */
export function amountText(amount: number, unit: string, lang: LanguageCode = "en"): string {
  if (unit === "tablet") return lang === "hi" ? `${amount} गोली` : `${amount} ${amount === 1 ? "tablet" : "tablets"}`;
  return lang === "hi" ? `${amount} मि.ली.` : `${amount} ml`;
}

/** The caregiver labels stored as "Mom" / "Dad". */
export function caregiverName(id: string | undefined, lang: LanguageCode = "en"): string {
  if (!id) return "";
  if (lang !== "hi") return id;
  return id === "Mom" ? "माँ" : id === "Dad" ? "पापा" : id;
}

/** Text for the phone alert when a reminder is due. */
export function reminderAlertText(
  childName: string,
  medicine: string,
  amount: number,
  unit: string,
  lang: LanguageCode
): { title: string; body: string } {
  const who = childName.trim();
  return lang === "hi"
    ? {
        title: who ? `${who} की दवा का समय` : "दवा का समय",
        body: `${medicine} · ${amountText(amount, unit, "hi")}। देने से पहले ऐप खोलें।`,
      }
    : {
        title: who ? `Time for ${who}'s medicine` : "Time for medicine",
        body: `${medicine} · ${amountText(amount, unit, "en")}. Open the app before you give it.`,
      };
}
