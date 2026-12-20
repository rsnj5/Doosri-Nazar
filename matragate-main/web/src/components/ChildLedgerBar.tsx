import { useState, type FormEvent } from "react";
import { Clock, Edit3, Plus } from "lucide-react";
import { formatAge } from "../friendly";
import { amountText, caregiverName, clockTime, useLang, useT } from "../i18n";
import type { ChildProfileInput, ChildSummary, LedgerResponse } from "../types";

interface ChildLedgerBarProps {
  /** Every child in the family with a saved profile. */
  kids: ChildSummary[];
  selectedChildId: string;
  /** The selected child's ledger. */
  ledger: LedgerResponse | null;
  onSelect: (childId: string) => void;
  /** Saves the selected child (childId) or a new child (null). */
  onSaveChild: (childId: string | null, input: ChildProfileInput) => Promise<void>;
}

const AVATAR = [
  "from-pink-400 to-rose-500",
  "from-sky-400 to-indigo-500",
  "from-amber-300 to-orange-500",
  "from-emerald-300 to-teal-500",
  "from-violet-400 to-fuchsia-500",
];

export function avatarGradient(index: number): string {
  return AVATAR[index % AVATAR.length];
}

function Avatar({ name, index, size = "h-10 w-10 text-base" }: { name: string; index: number; size?: string }) {
  return (
    <span
      aria-hidden="true"
      className={`inline-flex shrink-0 items-center justify-center rounded-full bg-gradient-to-br ${avatarGradient(index)} ${size} font-bold text-white shadow-lg`}
    >
      {(name.trim()[0] ?? "?").toUpperCase()}
    </span>
  );
}

function ChildForm({
  initial,
  title,
  onSave,
  onCancel,
}: {
  initial?: { name: string; ageMonths: number; weightKg: number };
  title: string;
  onSave: (input: ChildProfileInput) => Promise<void>;
  onCancel?: () => void;
}) {
  const [name, setName] = useState(initial?.name ?? "");
  const [years, setYears] = useState(initial ? String(Math.floor(initial.ageMonths / 12)) : "");
  const [months, setMonths] = useState(initial ? String(initial.ageMonths % 12) : "");
  const [weight, setWeight] = useState(initial ? String(initial.weightKg) : "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const t = useT();

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const y = parseInt(years || "0", 10);
    const m = parseInt(months || "0", 10);
    const w = parseFloat(weight);
    const ageMonths = (Number.isFinite(y) ? y : 0) * 12 + (Number.isFinite(m) ? m : 0);
    if (!name.trim()) return setError(t("Enter your child's name.", "बच्चे का नाम लिखें।"));
    if (ageMonths < 0 || ageMonths > 216 || m > 11) return setError(t("Check the age.", "उम्र जांचें।"));
    if (!Number.isFinite(w) || w < 2 || w > 80) return setError(t("Enter the weight in kg (between 2 and 80).", "वज़न किलो में लिखें (2 से 80 के बीच)।"));
    setSaving(true);
    setError(null);
    try {
      await onSave({ name: name.trim(), ageMonths, weightKg: Math.round(w * 10) / 10 });
    } catch {
      setError(t("Couldn't save. Check your internet and try again.", "सेव नहीं हो पाया। इंटरनेट देखें और फिर कोशिश करें।"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={submit} className="space-y-3" aria-label={t("Child details", "बच्चे की जानकारी")}>
      <h2 className="card-title">{title}</h2>
      <p className="card-sub">
        {t(
          "Doses are checked against your child's age and weight, so keep these up to date.",
          "खुराक बच्चे की उम्र और वज़न से जांची जाती है, इसलिए इन्हें सही रखें।"
        )}
      </p>
      <label className="block text-xs text-slate-400">
        {t("Name", "नाम")}
        <input aria-label={t("Child Name", "बच्चे का नाम")} className="field mt-1" value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <div className="grid grid-cols-3 gap-2">
        <label className="block text-xs text-slate-400">
          {t("Age (years)", "उम्र (साल)")}
          <input aria-label={t("Age in years", "उम्र साल में")} className="field mt-1" type="number" min={0} max={18} inputMode="numeric" value={years} onChange={(e) => setYears(e.target.value)} />
        </label>
        <label className="block text-xs text-slate-400">
          {t("+ months", "+ महीने")}
          <input aria-label={t("Age months", "उम्र महीने")} className="field mt-1" type="number" min={0} max={11} inputMode="numeric" value={months} onChange={(e) => setMonths(e.target.value)} />
        </label>
        <label className="block text-xs text-slate-400">
          {t("Weight (kg)", "वज़न (किलो)")}
          <input aria-label={t("Weight in kg", "वज़न किलो में")} className="field mt-1" type="number" step="0.1" min={2} max={80} inputMode="decimal" value={weight} onChange={(e) => setWeight(e.target.value)} />
        </label>
      </div>
      {error && <p role="alert" className="text-xs text-rose-300">{error}</p>}
      <div className="flex gap-2">
        <button type="submit" disabled={saving} className="btn-primary flex-1">
          {saving ? t("Saving...", "सेव हो रहा है...") : t("Save", "सेव करें")}
        </button>
        {onCancel && (
          <button type="button" onClick={onCancel} className="btn-ghost">
            {t("Cancel", "रद्द करें")}
          </button>
        )}
      </div>
    </form>
  );
}

/** The family's children (switch between them, add one) and the selected child's last 24 hours. */
export function ChildLedgerBar({ kids, selectedChildId, ledger, onSelect, onSaveChild }: ChildLedgerBarProps) {
  const [mode, setMode] = useState<"view" | "edit" | "add">("view");
  const [showAll, setShowAll] = useState(false);
  const lang = useLang();
  const t = useT();
  const child = ledger?.child;
  const selectedIndex = Math.max(0, kids.findIndex((k) => k.childId === selectedChildId));

  if (!ledger || !child) {
    return (
      <section className="card">
        <div className="h-10 w-40 animate-pulse rounded-2xl bg-white/10" />
      </section>
    );
  }

  const firstChild = kids.length === 0 && child.profileSet === false;
  if (firstChild || mode !== "view") {
    const adding = mode === "add";
    return (
      <section aria-label={t("Your child", "आपका बच्चा")} className="card animate-rise">
        <ChildForm
          title={
            firstChild
              ? t("First, tell us about your child", "पहले अपने बच्चे के बारे में बताएँ")
              : adding
                ? t("Add a child", "बच्चा जोड़ें")
                : t(`Edit ${child.name}'s details`, `${child.name} की जानकारी बदलें`)
          }
          initial={firstChild || adding ? undefined : child}
          onSave={async (input) => {
            await onSaveChild(adding ? null : child.childId, input);
            setMode("view");
          }}
          onCancel={firstChild ? undefined : () => setMode("view")}
        />
      </section>
    );
  }


  const latest = ledger.doses[0];
  const more = Math.max(0, ledger.doses.length - 1);

  return (
    <section aria-label={t("Your child", "आपका बच्चा")} className="card space-y-3 py-3">
      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <Avatar name={child.name} index={selectedIndex} size="h-10 w-10 text-base" />
          <div className="min-w-0">
            <h2 className="truncate text-base font-semibold tracking-tight text-white">{child.name}</h2>
            <p className="text-xs text-slate-400">
              {formatAge(child.ageMonths, lang)} · {child.weightKg} {t("kg", "किलो")}
            </p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <button type="button" onClick={() => setMode("edit")} className="btn-small px-2" aria-label={t("Edit", "बदलें")}>
            <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <button type="button" onClick={() => setMode("add")} className="btn-small px-2" aria-label={t("Add child", "बच्चा जोड़ें")}>
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>

      {kids.length > 1 && (
        <div className="-mx-1 flex gap-2 overflow-x-auto px-1" role="tablist" aria-label={t("Children", "बच्चे")}>
          {kids.map((k, i) => {
            const on = k.childId === selectedChildId;
            return (
              <button
                key={k.childId}
                type="button"
                role="tab"
                aria-selected={on}
                onClick={() => onSelect(k.childId)}
                className={`flex shrink-0 items-center gap-1.5 rounded-full border py-0.5 pl-0.5 pr-3 text-xs font-medium transition ${
                  on ? "border-white/30 bg-white/15 text-white" : "border-white/10 bg-white/5 text-slate-300"
                }`}
              >
                <Avatar name={k.name} index={i} size="h-6 w-6 text-[10px]" />
                {k.name}
              </button>
            );
          })}
        </div>
      )}

      <div className="border-t border-white/10 pt-2.5 text-xs">
        <div className="flex items-center gap-1.5 font-medium text-slate-400">
          <Clock className="h-3.5 w-3.5" aria-hidden="true" />
          {t("Given in the last 24 hours", "पिछले 24 घंटे में दी गई")}
        </div>
        {latest ? (
          <>
            <ul className="mt-1.5 space-y-1">
              {(showAll ? ledger.doses.slice(0, 6) : [latest]).map((dose) => (
                <li key={dose.doseId} className="flex flex-wrap items-center justify-between gap-x-2 text-slate-100">
                  <span>
                    <strong>{dose.displayName}</strong> · {amountText(dose.proposedAmount, dose.proposedUnit, lang)}
                  </span>
                  <span className="text-slate-400">
                    {clockTime(Date.parse(dose.timestamp), lang)} · {t(`by ${dose.caregiverId}`, `${caregiverName(dose.caregiverId, "hi")} ने दी`)}
                  </span>
                </li>
              ))}
            </ul>
            {more > 0 && (
              <button type="button" className="mt-1 text-[11px] font-medium text-teal-200" onClick={() => setShowAll((v) => !v)}>
                {showAll ? t("Show less", "कम दिखाएँ") : t(`+${more} more`, `+${more} और`)}
              </button>
            )}
          </>
        ) : (
          <p className="mt-1 text-slate-500">
            {t("Nothing given yet. Logged doses show here for both parents.", "अभी कुछ नहीं दिया। दर्ज खुराक दोनों माता-पिता को यहाँ दिखेगी।")}
          </p>
        )}
      </div>
    </section>
  );
}
