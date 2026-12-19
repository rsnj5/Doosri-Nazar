/**
 * Plain-language text for parents. Internal codes (reason codes, HTTP errors, policy names)
 * never reach the screen; they are turned into short sentences here.
 */
import { ApiCommitError } from "./api";
import type { EvaluateResponse, LanguageCode } from "./types";

const ERROR_TEXT: Record<string, string> = {
  CEDAR_AUTHORIZATION_DENIED: "This dose can no longer be logged. Check it again before giving it.",
  DUPLICATE_IDEMPOTENCY_KEY: "This dose was already logged.",
  DOSE_NOT_LOGGED: "The dose was not logged. Check it again.",
  INVALID_AMOUNT: "Enter an amount greater than zero.",
  INVALID_DUE_AT: "Pick a valid time.",
  INVALID_EXPIRY: "Enter the expiry as month and year.",
  INVALID_STOCK: "Enter how much is left as a number.",
  DUPLICATE_CAREGIVER_WINDOW: "This dose was already logged a moment ago, so it was not logged twice.",
  DUPLICATE_CAREGIVER_RACE: "Your partner logged this dose at the same moment, so it was logged only once.",
  EVAL_TOKEN_EXPIRED: "That check is too old. Check the dose again before giving it.",
  INVALID_EVAL_TOKEN: "That check is no longer valid. Check the dose again.",
  KILL_SWITCH_ACTIVE: "Dose checks are paused right now. Ask a doctor or pharmacist.",
  UNVERIFIABLE_LABEL: "The label could not be read clearly. Photograph the side that lists what each ml or tablet contains.",
  UNIT_MISMATCH: "That unit doesn't fit this medicine. Use ml for syrups and drops, tablets for tablets.",
  TOO_EARLY: "That is earlier than the medicine allows. Pick a later time.",
  ALREADY_RESOLVED: "That reminder was already marked by someone else.",
  INVITE_INVALID: "That invite code doesn't work. It may have been used or expired. Ask for a new one.",
  NOT_A_FAMILY_MEMBER: "You are not part of this family yet. Ask your partner for an invite.",
  UNAUTHENTICATED: "Please sign in again.",
  MEMBERSHIP_UNAVAILABLE: "Couldn't reach the server. Check your internet and try again.",
  PUSH_UNAVAILABLE: "Notifications aren't available right now.",
  NOT_FOUND: "That item no longer exists.",
};

/** A short, friendly sentence for any error thrown by the API layer. */
export function friendlyError(err: unknown, fallback = "Something went wrong. Please try again."): string {
  if (err instanceof ApiCommitError) {
    if (ERROR_TEXT[err.code]) return ERROR_TEXT[err.code];
    if (err.status === 409) return "Your partner just logged a dose. Check again before giving anything.";
    if (err.status === 0 || err.status >= 500) return "Couldn't reach the server. Check your internet and try again.";
    return fallback;
  }
  if (err instanceof TypeError) return "Couldn't reach the server. Check your internet and try again.";
  return fallback;
}

export type VerdictKind = "safe" | "stop" | "unreadable" | "not_checked" | "paused";

export function verdictKind(evaluation: EvaluateResponse): VerdictKind {
  if (evaluation.verdict === "ALLOW") return "safe";
  const codes = evaluation.reasonCodes;
  if (codes.includes("KILL_SWITCH_ACTIVE")) return "paused";
  if (codes.length > 0 && codes.every((c) => c === "NO_DOSE_RULE")) return "not_checked";
  if (codes.includes("UNVERIFIABLE_LABEL")) return "unreadable";
  return "stop";
}

const TITLES: Record<VerdictKind, Record<LanguageCode, string>> = {
  safe: { en: "OK to give", hi: "देना ठीक है" },
  stop: { en: "Don't give this dose", hi: "यह खुराक न दें" },
  unreadable: { en: "Couldn't read the label", hi: "लेबल पढ़ा नहीं जा सका" },
  not_checked: { en: "Can't check this medicine", hi: "इस दवा की जांच नहीं हो सकती" },
  paused: { en: "Checks are paused", hi: "जांच अभी रुकी है" },
};

export function verdictTitle(kind: VerdictKind, language: LanguageCode): string {
  return TITLES[kind][language] ?? TITLES[kind].en;
}

/** Drops the internal ALLOW/DENY words and the repeated disclaimer from the explanation. */
export function plainExplanation(text: string): string {
  return text
    .replace(/Safety check ALLOW for /g, "Check passed for ")
    .replace(/STOP — Safety DENY:\s*/g, "")
    .replace(/Do not administer\./g, "Do not give it.")
    .replace(/सुरक्षा जांच अनुमति \(ALLOW\):\s*/g, "")
    .replace(/रुकें — सुरक्षा रोक \(DENY\):\s*/g, "")
    .replace(/\s*Safety double-check tool only[^.]*\.[^.]*\./g, "")
    .replace(/\s*यह केवल सुरक्षा जांच है[^।]*।[^।]*।/g, "")
    .trim();
}

export function formatAge(ageMonths: number): string {
  const years = Math.floor(ageMonths / 12);
  const months = ageMonths % 12;
  if (years === 0) return `${months} month${months === 1 ? "" : "s"}`;
  if (months === 0) return `${years} year${years === 1 ? "" : "s"}`;
  return `${years} yr ${months} mo`;
}

export function prettyIngredient(name: string): string {
  const s = name.replace(/_/g, " ");
  return s.charAt(0).toUpperCase() + s.slice(1);
}
