import { useState, type FormEvent } from "react";
import { Baby, Clock, Edit3 } from "lucide-react";
import { formatAge } from "../friendly";
import type { ChildProfileInput, LedgerResponse } from "../types";

interface ChildLedgerBarProps {
  ledger: LedgerResponse | null;
  onUpdateProfile: (input: ChildProfileInput) => Promise<void>;
}

const inputClass =
  "w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:border-sky-500 focus:outline-none";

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

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const y = parseInt(years || "0", 10);
    const m = parseInt(months || "0", 10);
    const w = parseFloat(weight);
    const ageMonths = (Number.isFinite(y) ? y : 0) * 12 + (Number.isFinite(m) ? m : 0);
    if (!name.trim()) return setError("Enter your child's name.");
    if (ageMonths < 0 || ageMonths > 216 || m > 11) return setError("Check the age.");
    if (!Number.isFinite(w) || w < 2 || w > 80) return setError("Enter the weight in kg (between 2 and 80).");
    setSaving(true);
    setError(null);
    try {
      await onSave({ name: name.trim(), ageMonths, weightKg: Math.round(w * 10) / 10 });
    } catch {
      setError("Couldn't save. Check your internet and try again.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={submit} className="space-y-3" aria-label="Child details">
      <h2 className="text-sm font-semibold text-slate-100">{title}</h2>
      <p className="text-xs text-slate-400">
        Doses are checked against your child's age and weight, so keep these up to date.
      </p>
      <label className="block text-xs text-slate-400">
        Name
        <input aria-label="Child Name" className={`${inputClass} mt-1`} value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <div className="grid grid-cols-3 gap-2">
        <label className="block text-xs text-slate-400">
          Age (years)
          <input aria-label="Age in years" className={`${inputClass} mt-1`} type="number" min={0} max={18} inputMode="numeric" value={years} onChange={(e) => setYears(e.target.value)} />
        </label>
        <label className="block text-xs text-slate-400">
          + months
          <input aria-label="Age months" className={`${inputClass} mt-1`} type="number" min={0} max={11} inputMode="numeric" value={months} onChange={(e) => setMonths(e.target.value)} />
        </label>
        <label className="block text-xs text-slate-400">
          Weight (kg)
          <input aria-label="Weight in kg" className={`${inputClass} mt-1`} type="number" step="0.1" min={2} max={80} inputMode="decimal" value={weight} onChange={(e) => setWeight(e.target.value)} />
        </label>
      </div>
      {error && <p role="alert" className="text-xs text-rose-300">{error}</p>}
      <div className="flex gap-2">
        <button type="submit" disabled={saving} className="flex-1 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 px-4 py-2.5 text-sm font-semibold text-white">
          {saving ? "Saving..." : "Save"}
        </button>
        {onCancel && (
          <button type="button" onClick={onCancel} className="rounded-xl border border-slate-700 px-4 py-2.5 text-sm text-slate-200">
            Cancel
          </button>
        )}
      </div>
    </form>
  );
}

function timeOf(iso: string): string {
  return new Date(iso).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" });
}

export function ChildLedgerBar({ ledger, onUpdateProfile }: ChildLedgerBarProps) {
  const child = ledger?.child;
  const [editing, setEditing] = useState(false);

  const sectionClass = "rounded-2xl border border-slate-800 bg-slate-900/90 p-4 shadow-lg";

  if (!ledger || !child) {
    return <section className={sectionClass}><p className="text-sm text-slate-400">Loading...</p></section>;
  }

  if (child.profileSet === false || editing) {
    return (
      <section aria-label="Your child" className={sectionClass}>
        <ChildForm
          title={child.profileSet === false ? "First, tell us about your child" : "Edit your child's details"}
          initial={child.profileSet === false ? undefined : child}
          onSave={async (input) => {
            await onUpdateProfile(input);
            setEditing(false);
          }}
          onCancel={child.profileSet === false ? undefined : () => setEditing(false)}
        />
      </section>
    );
  }

  const pcmPerKg = ledger.rolling24hMgPerKg.paracetamol ?? 0;
  const pct = Math.min(100, Math.round((pcmPerKg / 60) * 100));

  return (
    <section aria-label="Your child" className={`${sectionClass} space-y-3`}>
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-slate-800 border border-slate-700 text-sky-400">
            <Baby className="h-5 w-5" aria-hidden="true" />
          </div>
          <div>
            <h2 className="text-sm font-semibold text-slate-100">{child.name}</h2>
            <p className="text-xs text-slate-400">
              {formatAge(child.ageMonths)} · {child.weightKg} kg
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setEditing(true)}
          className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2.5 py-1 text-xs text-slate-200 hover:bg-slate-800"
        >
          <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
          Edit
        </button>
      </div>

      {pcmPerKg > 0 && (
        <div>
          <div className="flex items-center justify-between text-xs mb-1">
            <span className="text-slate-400">Paracetamol in the last 24 hours</span>
            <span className="text-slate-200">{pct}% of the daily limit</span>
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-slate-800">
            <div
              className={`h-full ${pct >= 85 ? "bg-red-500" : pct >= 60 ? "bg-amber-400" : "bg-emerald-500"}`}
              style={{ width: `${pct}%` }}
            />
          </div>
        </div>
      )}

      <div className="border-t border-slate-800/80 pt-3">
        <div className="flex items-center gap-1.5 text-xs font-medium text-slate-400 mb-2">
          <Clock className="h-3.5 w-3.5" aria-hidden="true" />
          Given in the last 24 hours
        </div>
        {ledger.doses.length > 0 ? (
          <ul className="space-y-1.5">
            {ledger.doses.slice(0, 6).map((dose) => (
              <li key={dose.doseId} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-950/70 px-3 py-2 text-xs">
                <span className="text-slate-200">
                  <strong>{dose.displayName}</strong> · {dose.proposedAmount} {dose.proposedUnit === "tablet" ? "tablet" : "ml"}
                </span>
                <span className="text-slate-400">
                  {timeOf(dose.timestamp)} · by {dose.caregiverId}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-slate-500">Nothing given yet. Doses you log show up here for your partner too.</p>
        )}
      </div>
    </section>
  );
}
