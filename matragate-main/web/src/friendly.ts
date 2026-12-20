/**
 * Plain-language text for parents. Internal codes (reason codes, HTTP errors, policy names)
 * never reach the screen; they are turned into short sentences here.
 */
import { ApiCommitError } from "./api";
import type { EvaluateResponse, LanguageCode } from "./types";

const ERROR_TEXT: Record<string, { en: string; hi: string }> = {
  CEDAR_AUTHORIZATION_DENIED: { en: "This dose can no longer be logged. Check it again before giving it.", hi: "यह खुराक अब दर्ज नहीं हो सकती। देने से पहले फिर से जांचें।" },
  DUPLICATE_IDEMPOTENCY_KEY: { en: "This dose was already logged.", hi: "यह खुराक पहले ही दर्ज हो चुकी है।" },
  DOSE_NOT_LOGGED: { en: "The dose was not logged. Check it again.", hi: "खुराक दर्ज नहीं हुई। फिर से जांचें।" },
  INVALID_AMOUNT: { en: "Enter an amount greater than zero.", hi: "शून्य से ज़्यादा मात्रा लिखें।" },
  INVALID_DUE_AT: { en: "Pick a valid time.", hi: "सही समय चुनें।" },
  INVALID_EXPIRY: { en: "Enter the expiry as month and year.", hi: "एक्सपायरी महीना और साल में लिखें।" },
  INVALID_STOCK: { en: "Enter how much is left as a number.", hi: "कितनी बची है, अंकों में लिखें।" },
  DUPLICATE_CAREGIVER_WINDOW: { en: "This dose was already logged a moment ago, so it was not logged twice.", hi: "यह खुराक अभी-अभी दर्ज हुई है, इसलिए दोबारा दर्ज नहीं की गई।" },
  DUPLICATE_CAREGIVER_RACE: { en: "Your partner logged this dose at the same moment, so it was logged only once.", hi: "आपके साथी ने उसी समय यह खुराक दर्ज की, इसलिए यह एक ही बार दर्ज हुई।" },
  EVAL_TOKEN_EXPIRED: { en: "That check is too old. Check the dose again before giving it.", hi: "यह जांच पुरानी हो गई है। देने से पहले खुराक फिर से जांचें।" },
  INVALID_EVAL_TOKEN: { en: "That check is no longer valid. Check the dose again.", hi: "यह जांच अब मान्य नहीं है। खुराक फिर से जांचें।" },
  KILL_SWITCH_ACTIVE: { en: "Dose checks are paused right now. Ask a doctor or pharmacist.", hi: "खुराक जांच अभी रुकी हुई है। डॉक्टर या फार्मासिस्ट से पूछें।" },
  UNVERIFIABLE_LABEL: { en: "The label could not be read clearly. Photograph the side that lists what each ml or tablet contains.", hi: "लेबल साफ़ नहीं पढ़ा जा सका। वह हिस्सा फ़ोटो करें जहाँ लिखा है कि हर मि.ली. या गोली में क्या है।" },
  UNIT_MISMATCH: { en: "That unit doesn't fit this medicine. Use ml for syrups and drops, tablets for tablets.", hi: "यह इकाई इस दवा के लिए सही नहीं है। सिरप और ड्रॉप्स के लिए मि.ली., गोलियों के लिए गोली चुनें।" },
  TOO_EARLY: { en: "That is too soon after the last dose.", hi: "यह पिछली खुराक के बहुत जल्दी बाद है।" },
  MEDICINE_REQUIRED: { en: "Choose a saved medicine for the reminder.", hi: "रिमाइंडर के लिए घर में रखी कोई दवा चुनें।" },
  PROFILE_NOT_SET: { en: "Add your child's age and weight first.", hi: "पहले बच्चे की उम्र और वज़न जोड़ें।" },
  REMINDER_NOT_SAFE: { en: "That dose wouldn't be safe at that time.", hi: "उस समय यह खुराक सुरक्षित नहीं होगी।" },
  REMINDER_CLASH: { en: "That is too close to another reminder.", hi: "यह दूसरे रिमाइंडर के बहुत पास है।" },
  NOT_SAFE_NOW: { en: "Don't give this dose now.", hi: "यह खुराक अभी न दें।" },
  MEDICINE_REMOVED: { en: "This medicine was removed from your medicines at home. Check the dose with a photo instead.", hi: "यह दवा घर की दवाओं से हटा दी गई है। फ़ोटो से खुराक जांचें।" },
  ALREADY_RESOLVED: { en: "That reminder was already marked by someone else.", hi: "यह रिमाइंडर किसी और ने पहले ही दर्ज कर दिया है।" },
  INVITE_INVALID: { en: "That invite code doesn't work. It may have been used or expired. Ask for a new one.", hi: "यह आमंत्रण कोड काम नहीं कर रहा। शायद इस्तेमाल हो चुका है या पुराना हो गया है। नया कोड मांगें।" },
  NOT_A_FAMILY_MEMBER: { en: "You are not part of this family yet. Ask your partner for an invite.", hi: "आप अभी इस परिवार में नहीं हैं। अपने साथी से आमंत्रण मांगें।" },
  UNAUTHENTICATED: { en: "Please sign in again.", hi: "कृपया फिर से साइन इन करें।" },
  MEMBERSHIP_UNAVAILABLE: { en: "Couldn't reach the server. Check your internet and try again.", hi: "सर्वर से जुड़ नहीं पाए। इंटरनेट देखें और फिर कोशिश करें।" },
  PUSH_UNAVAILABLE: { en: "Notifications aren't available right now.", hi: "सूचनाएँ अभी उपलब्ध नहीं हैं।" },
  NOT_FOUND: { en: "That item no longer exists.", hi: "यह चीज़ अब मौजूद नहीं है।" },
};

const OFFLINE = { en: "Couldn't reach the server. Check your internet and try again.", hi: "सर्वर से जुड़ नहीं पाए। इंटरनेट देखें और फिर कोशिश करें।" };

/** A short, friendly sentence for any error thrown by the API layer, in the parent's language. */
export function friendlyError(err: unknown, lang: LanguageCode, fallback?: string): string {
  const fb = fallback ?? (lang === "hi" ? "कुछ गड़बड़ हुई। फिर से कोशिश करें।" : "Something went wrong. Please try again.");
  if (err instanceof ApiCommitError) {
    if (ERROR_TEXT[err.code]) return ERROR_TEXT[err.code][lang];
    if (err.status === 409)
      return lang === "hi"
        ? "आपके साथी ने अभी एक खुराक दर्ज की है। कुछ भी देने से पहले फिर से जांचें।"
        : "Your partner just logged a dose. Check again before giving anything.";
    if (err.status === 0 || err.status >= 500) return OFFLINE[lang];
    return fb;
  }
  if (err instanceof TypeError) return OFFLINE[lang];
  return fb;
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

export function formatAge(ageMonths: number, lang: LanguageCode = "en"): string {
  const years = Math.floor(ageMonths / 12);
  const months = ageMonths % 12;
  if (lang === "hi") {
    if (years === 0) return `${months} महीने`;
    if (months === 0) return `${years} साल`;
    return `${years} साल ${months} महीने`;
  }
  if (years === 0) return `${months} month${months === 1 ? "" : "s"}`;
  if (months === 0) return `${years} year${years === 1 ? "" : "s"}`;
  return `${years} yr ${months} mo`;
}

const INGREDIENT_HI: Record<string, string> = {
  paracetamol: "पैरासिटामोल",
  acetaminophen: "पैरासिटामोल",
  ibuprofen: "आइबुप्रोफेन",
  cetirizine: "सेटिरिज़िन",
  levocetirizine: "लेवोसेटिरिज़िन",
  chlorpheniramine: "क्लोरफेनिरामिन",
  chlorphenamine: "क्लोरफेनिरामिन",
  phenylephrine: "फिनाइलेफ्रिन",
  ambroxol: "एम्ब्रोक्सोल",
  bromhexine: "ब्रोमहेक्सिन",
  salbutamol: "सालबुटामोल",
  albuterol: "सालबुटामोल",
};

export function prettyIngredient(name: string, lang: LanguageCode = "en"): string {
  if (lang === "hi" && INGREDIENT_HI[name.toLowerCase()]) return INGREDIENT_HI[name.toLowerCase()];
  const s = name.replace(/_/g, " ");
  return s.charAt(0).toUpperCase() + s.slice(1);
}

const REASONS: Record<string, { en: string; hi: string }> = {
  SINGLE_DOSE_EXCEEDED: {
    en: "This is more than one safe dose for your child's weight.",
    hi: "यह आपके बच्चे के वज़न के हिसाब से एक सुरक्षित खुराक से ज़्यादा है।",
  },
  CUMULATIVE_24H_LIMIT: {
    en: "This would be too much medicine in 24 hours.",
    hi: "इससे 24 घंटे में दवा बहुत ज़्यादा हो जाएगी।",
  },
  MIN_INTERVAL_VIOLATED: {
    en: "It's too soon after the last dose. Wait longer before the next one.",
    hi: "पिछली खुराक को अभी बहुत कम समय हुआ है। अगली खुराक के लिए और इंतज़ार करें।",
  },
  PCM_IBU_SWITCH_NEEDS_ADVICE: {
    en: "Your child had a different fever medicine recently. Ask a doctor before switching.",
    hi: "बच्चे को हाल ही में दूसरी बुखार की दवा दी गई है। बदलने से पहले डॉक्टर से पूछें।",
  },
  UNDER_4_RESTRICTED_FDC: {
    en: "Cold medicines with this mix of ingredients are not for children under 4.",
    hi: "इन दवाओं के मेल वाली सर्दी की दवा 4 साल से छोटे बच्चों के लिए नहीं है।",
  },
  UNDER_6M_IBUPROFEN: {
    en: "Ibuprofen is not for babies under 6 months.",
    hi: "आइबुप्रोफेन 6 महीने से छोटे बच्चों के लिए नहीं है।",
  },
  UNDER_3M_DOCTOR_REQUIRED: {
    en: "Babies under 3 months need a doctor before any medicine.",
    hi: "3 महीने से छोटे बच्चे को कोई भी दवा देने से पहले डॉक्टर ज़रूरी है।",
  },
  UNVERIFIABLE_LABEL: {
    en: "We couldn't read the medicine's ingredients and strength clearly.",
    hi: "दवा के घटक और मात्रा साफ़ नहीं पढ़ी जा सकीं।",
  },
  UNSAFE_TABLET_SPLIT: {
    en: "This tablet should not be split for a child.",
    hi: "यह गोली बच्चे के लिए तोड़कर नहीं देनी चाहिए।",
  },
  KILL_SWITCH_ACTIVE: {
    en: "Dose checks are paused right now. Ask a doctor or pharmacist.",
    hi: "खुराक जांच अभी रुकी हुई है। डॉक्टर या फार्मासिस्ट से पूछें।",
  },
  DUPLICATE_CAREGIVER_WINDOW: {
    en: "A dose was logged a moment ago. Check with your partner first.",
    hi: "अभी-अभी एक खुराक दर्ज हुई है। पहले अपने साथी से पूछें।",
  },
  NO_DOSE_RULE: {
    en: "We have no dose limits for one of its ingredients, so we can't say it's safe. Ask a pharmacist.",
    hi: "इसके एक घटक की खुराक सीमा हमारे पास नहीं है, इसलिए हम इसे सुरक्षित नहीं कह सकते। फार्मासिस्ट से पूछें।",
  },
  ANTIHISTAMINE_UNDER_2Y: {
    en: "This allergy medicine needs a doctor's advice for children under 2.",
    hi: "2 साल से छोटे बच्चों के लिए इस एलर्जी की दवा पर डॉक्टर की सलाह ज़रूरी है।",
  },
  ANTIHISTAMINE_SINGLE_DOSE_EXCEEDED: {
    en: "This is more than the label allows in one dose for your child's age.",
    hi: "यह आपके बच्चे की उम्र के लिए लेबल पर लिखी एक खुराक से ज़्यादा है।",
  },
  ANTIHISTAMINE_24H_LIMIT: {
    en: "This would be more than the label allows in 24 hours.",
    hi: "इससे 24 घंटे में लेबल की सीमा से ज़्यादा हो जाएगा।",
  },
  ANTIHISTAMINE_MIN_INTERVAL: {
    en: "It's too soon after the last dose of this allergy medicine.",
    hi: "इस एलर्जी की दवा की पिछली खुराक को अभी बहुत कम समय हुआ है।",
  },
};

/** Plain sentences for a list of reason codes (no duplicates). */
export function reasonSentences(codes: readonly string[], lang: LanguageCode = "en"): string[] {
  const out: string[] = [];
  for (const code of codes) {
    const text = REASONS[code]?.[lang];
    if (text && !out.includes(text)) out.push(text);
  }
  return out;
}

/** Reasons that only mean "not yet": a later time can pass. */
export const TIMING_REASONS = new Set([
  "MIN_INTERVAL_VIOLATED",
  "ANTIHISTAMINE_MIN_INTERVAL",
  "CUMULATIVE_24H_LIMIT",
  "ANTIHISTAMINE_24H_LIMIT",
  "DUPLICATE_CAREGIVER_WINDOW",
]);

/** One short sentence per reason, in the parent's language. */
export function verdictReasons(evaluation: EvaluateResponse, childName?: string): string[] {
  const lang: LanguageCode = evaluation.language === "hi" ? "hi" : "en";
  if (evaluation.verdict === "ALLOW") {
    const who = childName?.trim();
    return [
      lang === "hi"
        ? `यह खुराक ${who ? `${who} की` : "बच्चे की"} उम्र और वज़न के लिए सीमा के अंदर है। दवा के साथ आए कप या ड्रॉपर से नापें।`
        : `This dose is within the limit for ${who ? `${who}'s` : "your child's"} age and weight. Measure it with the cup or dropper that came with the medicine.`,
    ];
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const code of evaluation.reasonCodes) {
    const text = REASONS[code]?.[lang];
    if (text && !seen.has(text)) {
      seen.add(text);
      out.push(text);
    }
  }
  return out.length ? out : [plainExplanation(evaluation.explanationText)];
}
