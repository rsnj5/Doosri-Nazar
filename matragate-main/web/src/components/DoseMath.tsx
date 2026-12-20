import { BookOpen, ChevronDown, ChevronUp } from "lucide-react";
import { useState } from "react";
import { formatAge, prettyIngredient } from "../friendly";
import { tr } from "../i18n";
import type { EvaluateResponse, LanguageCode } from "../types";

/** Refusals that mean "too much medicine": only these get the "How was this checked?" panel. */
export const OVERDOSE_REASONS = [
  "SINGLE_DOSE_EXCEEDED",
  "CUMULATIVE_24H_LIMIT",
  "ANTIHISTAMINE_SINGLE_DOSE_EXCEEDED",
  "ANTIHISTAMINE_24H_LIMIT",
] as const;

interface Source {
  name: { en: string; hi: string };
  url: string;
}

// Each limit in the dose engine (packages/pk-engine) and the published guidance it matches.
const SOURCES: Record<string, Source[]> = {
  paracetamol: [
    {
      name: {
        en: "bpac NZ, Paracetamol dosing for children: 15 mg/kg per dose, at most 60 mg/kg (and 4 g) a day",
        hi: "bpac NZ, बच्चों में पैरासिटामोल: एक खुराक में 15 मि.ग्रा./किलो, दिन में ज़्यादा से ज़्यादा 60 मि.ग्रा./किलो (और 4 ग्राम)",
      },
      url: "https://bpac.org.nz/2018/paracetamol.aspx",
    },
    {
      name: {
        en: "Sydney Children's Hospitals Network, Paracetamol guideline: 15 mg/kg (up to 1 g) every 4–6 hours, at most 60 mg/kg (up to 4 g) a day",
        hi: "सिडनी चिल्ड्रन्स हॉस्पिटल्स नेटवर्क, पैरासिटामोल दिशानिर्देश: हर 4–6 घंटे में 15 मि.ग्रा./किलो (1 ग्राम तक), दिन में ज़्यादा से ज़्यादा 60 मि.ग्रा./किलो (4 ग्राम तक)",
      },
      url: "https://resources.schn.health.nsw.gov.au/policies/policies/pdf/2008-8006.pdf",
    },
  ],
  ibuprofen: [
    {
      name: {
        en: "MSF Essential Drugs, Ibuprofen (oral): 5–10 mg/kg per dose, at most 30 mg/kg a day",
        hi: "MSF आवश्यक दवाएँ, आइबुप्रोफेन (मुँह से): एक खुराक में 5–10 मि.ग्रा./किलो, दिन में ज़्यादा से ज़्यादा 30 मि.ग्रा./किलो",
      },
      url: "https://medicalguidelines.msf.org/viewport/EssDr/english/ibuprofen-oral-16683877.html",
    },
  ],
  cetirizine: [
    {
      name: {
        en: "Product labels: US Children's Zyrtec (FDA) and UK cetirizine oral solution (eMC); the stricter limit is used",
        hi: "दवा के लेबल: अमेरिका का Children's Zyrtec (FDA) और ब्रिटेन का सेटिरिज़िन घोल (eMC); जो सीमा ज़्यादा सख़्त है, वही ली गई है",
      },
      url: "https://dailymed.nlm.nih.gov/dailymed/search.cfm?query=childrens+zyrtec",
    },
  ],
  levocetirizine: [
    {
      name: {
        en: "Product labels: UK Xyzal oral solution (eMC) and US levocetirizine (DailyMed); the stricter limit is used",
        hi: "दवा के लेबल: ब्रिटेन का Xyzal घोल (eMC) और अमेरिका का लेवोसेटिरिज़िन (DailyMed); जो सीमा ज़्यादा सख़्त है, वही ली गई है",
      },
      url: "https://dailymed.nlm.nih.gov/dailymed/search.cfm?query=levocetirizine",
    },
  ],
};

// Weight-based limits never go above the adult maximum (calculator.py).
const WEIGHT_RULES = {
  paracetamol: { single: 15, day: 60, adultSingle: 1000, adultDay: 4000 },
  ibuprofen: { single: 10, day: 30, adultSingle: 400, adultDay: 1200 },
} as const;

function mg(n: number): string {
  return String(Math.round(n * 10) / 10);
}

interface Line {
  label: string;
  value: string;
  over?: boolean;
}

function weightLines(
  name: "paracetamol" | "ibuprofen",
  evaluation: EvaluateResponse,
  lang: LanguageCode
): Line[] {
  const pk = evaluation.pkSummary;
  const w = pk.childWeightKg;
  const rule = WEIGHT_RULES[name];
  const perKgSingle = name === "paracetamol" ? pk.pcmSingleMgPerKg : pk.ibuSingleMgPerKg;
  const perKgDay = name === "paracetamol" ? pk.pcm24hProjectedMgPerKg : pk.ibu24hProjectedMgPerKg;
  if (!(perKgSingle > 0)) return [];
  const doseMg =
    evaluation.extraction.ingredients.find((i) => i.name === name)?.proposedDoseMg ??
    perKgSingle * Math.min(w, rule.adultSingle / rule.single);
  const dayMg = perKgDay * Math.min(w, rule.adultDay / rule.day);
  const singleLimit = Math.min(rule.single * w, rule.adultSingle);
  const dayLimit = Math.min(rule.day * w, rule.adultDay);
  const drug = prettyIngredient(name, lang);
  const unit = tr(lang, "mg", "मि.ग्रा.");
  const capped = (limit: number, perKg: number, adult: number) =>
    limit === adult
      ? tr(lang, `${adult} ${unit} (adult maximum)`, `${adult} ${unit} (बड़ों की अधिकतम सीमा)`)
      : `${perKg} ${unit} × ${w} ${tr(lang, "kg", "किलो")} = ${mg(limit)} ${unit}`;
  const lines: Line[] = [
    { label: tr(lang, `${drug} in this dose`, `इस खुराक में ${drug}`), value: `${mg(doseMg)} ${unit}`, over: doseMg > singleLimit + 0.05 },
    { label: tr(lang, "Limit for one dose", "एक खुराक की सीमा"), value: capped(singleLimit, rule.single, rule.adultSingle) },
  ];
  if (evaluation.reasonCodes.includes("CUMULATIVE_24H_LIMIT")) {
    const before = Math.max(0, dayMg - doseMg);
    lines.push(
      { label: tr(lang, "Already given in the last 24 hours", "पिछले 24 घंटे में पहले से दी गई"), value: `${mg(before)} ${unit}` },
      { label: tr(lang, "Total with this dose", "इस खुराक के साथ कुल"), value: `${mg(dayMg)} ${unit}`, over: dayMg > dayLimit + 0.05 },
      { label: tr(lang, "Limit in 24 hours", "24 घंटे की सीमा"), value: capped(dayLimit, rule.day, rule.adultDay) }
    );
  }
  return lines;
}

function antihistamineLines(name: string, evaluation: EvaluateResponse, lang: LanguageCode): Line[] {
  const ah = evaluation.pkSummary.antihistamines?.[name];
  if (!ah || !(ah.singleMg > 0)) return [];
  const unit = tr(lang, "mg", "मि.ग्रा.");
  const drug = prettyIngredient(name, lang);
  const lines: Line[] = [
    {
      label: tr(lang, `${drug} in this dose`, `इस खुराक में ${drug}`),
      value: `${mg(ah.singleMg)} ${unit}`,
      over: ah.singleMaxMg !== null && ah.singleMg > ah.singleMaxMg,
    },
  ];
  if (ah.singleMaxMg !== null)
    lines.push({ label: tr(lang, "Label limit for one dose at this age", "इस उम्र के लिए लेबल पर एक खुराक की सीमा"), value: `${mg(ah.singleMaxMg)} ${unit}` });
  if (evaluation.reasonCodes.includes("ANTIHISTAMINE_24H_LIMIT") && ah.max24hMg !== null) {
    lines.push(
      { label: tr(lang, "Total in 24 hours with this dose", "इस खुराक के साथ 24 घंटे में कुल"), value: `${mg(ah.projected24hMg)} ${unit}`, over: ah.projected24hMg > ah.max24hMg },
      { label: tr(lang, "Label limit in 24 hours at this age", "इस उम्र के लिए लेबल पर 24 घंटे की सीमा"), value: `${mg(ah.max24hMg)} ${unit}` }
    );
  }
  return lines;
}

/**
 * "How was this checked?": shown only when a dose is refused as too much. It lays out the
 * child's weight and age, the limit, this dose, and the published source of the limit.
 */
export function DoseMath({ evaluation }: { evaluation: EvaluateResponse }) {
  const [open, setOpen] = useState(false);
  const lang: LanguageCode = evaluation.language === "hi" ? "hi" : "en";
  if (evaluation.verdict !== "DENY" || !evaluation.reasonCodes.some((c) => (OVERDOSE_REASONS as readonly string[]).includes(c))) {
    return null;
  }
  const pk = evaluation.pkSummary;
  const sections = (
    [
      ["paracetamol", weightLines("paracetamol", evaluation, lang)],
      ["ibuprofen", weightLines("ibuprofen", evaluation, lang)],
      ["cetirizine", antihistamineLines("cetirizine", evaluation, lang)],
      ["levocetirizine", antihistamineLines("levocetirizine", evaluation, lang)],
    ] as [string, Line[]][]
  ).filter(([, lines]) => lines.some((l) => l.over));
  if (sections.length === 0) return null;

  return (
    <div className="rounded-2xl border border-white/10 bg-black/20">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left text-xs font-medium text-sky-200"
      >
        <span className="inline-flex items-center gap-1.5">
          <BookOpen className="h-3.5 w-3.5" aria-hidden="true" />
          {tr(lang, "How was this checked?", "यह कैसे जांचा गया?")}
        </span>
        {open ? <ChevronUp className="h-4 w-4" aria-hidden="true" /> : <ChevronDown className="h-4 w-4" aria-hidden="true" />}
      </button>
      {open && (
        <div className="space-y-3 border-t border-white/10 px-3.5 py-3 text-xs text-slate-300" role="region" aria-label={tr(lang, "How this dose was checked", "यह खुराक कैसे जांची गई")}>
          <p>
            {tr(lang, "Your child", "आपका बच्चा")}: <strong className="text-slate-100">{pk.childWeightKg} {tr(lang, "kg", "किलो")}</strong>,{" "}
            <strong className="text-slate-100">{formatAge(pk.childAgeMonths, lang)}</strong>
          </p>
          {sections.map(([name, lines]) => (
            <div key={name} className="space-y-1.5">
              <dl className="space-y-1">
                {lines.map((l) => (
                  <div key={l.label} className="flex flex-wrap justify-between gap-x-3">
                    <dt className="text-slate-400">{l.label}</dt>
                    <dd className={l.over ? "font-semibold text-rose-300" : "text-slate-100"}>
                      {l.value}
                      {l.over ? tr(lang, " — more than the limit", " — सीमा से ज़्यादा") : ""}
                    </dd>
                  </div>
                ))}
              </dl>
              <div className="text-[11px] text-slate-400">
                {tr(lang, "Source", "स्रोत")}:
                <ul className="mt-0.5 list-disc space-y-0.5 pl-4">
                  {(SOURCES[name] ?? []).map((s) => (
                    <li key={s.url}>
                      <a href={s.url} target="_blank" rel="noopener noreferrer" className="text-sky-300 underline underline-offset-2">
                        {s.name[lang]}
                      </a>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          ))}
          <p className="text-[11px] text-slate-500">
            {tr(
              lang,
              "Where published limits differ, the app uses the stricter one. It is a double-check, not medical advice: ask a doctor or pharmacist before giving more.",
              "जहाँ प्रकाशित सीमाएँ अलग हैं, ऐप ज़्यादा सख़्त सीमा लेता है। यह सिर्फ़ दोबारा जांच है, डॉक्टरी सलाह नहीं: ज़्यादा देने से पहले डॉक्टर या फार्मासिस्ट से पूछें।"
            )}
          </p>
        </div>
      )}
    </div>
  );
}
