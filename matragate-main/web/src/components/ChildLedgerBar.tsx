import { useState, type FormEvent } from "react";
import { Clock, Edit3, Plus } from "lucide-react";
import { formatAge } from "../friendly";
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
      <h2 className="card-title">{title}</h2>
      <p className="card-sub">
        Doses are checked against your child's age and weight, so keep these up to date.
      </p>
      <label className="block text-xs text-slate-400">
        Name
        <input aria-label="Child Name" className="field mt-1" value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <div className="grid grid-cols-3 gap-2">
        <label className="block text-xs text-slate-400">
          Age (years)
          <input aria-label="Age in years" className="field mt-1" type="number" min={0} max={18} inputMode="numeric" value={years} onChange={(e) => setYears(e.target.value)} />
        </label>
        <label className="block text-xs text-slate-400">
          + months
          <input aria-label="Age months" className="field mt-1" type="number" min={0} max={11} inputMode="numeric" value={months} onChange={(e) => setMonths(e.target.value)} />
        </label>
        <label className="block text-xs text-slate-400">
          Weight (kg)
          <input aria-label="Weight in kg" className="field mt-1" type="number" step="0.1" min={2} max={80} inputMode="decimal" value={weight} onChange={(e) => setWeight(e.target.value)} />
        </label>
      </div>
      {error && <p role="alert" className="text-xs text-rose-300">{error}</p>}
      <div className="flex gap-2">
        <button type="submit" disabled={saving} className="btn-primary flex-1">
          {saving ? "Saving..." : "Save"}
        </button>
        {onCancel && (
          <button type="button" onClick={onCancel} className="btn-ghost">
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

/** The family's children (switch between them, add one) and the selected child's last 24 hours. */
export function ChildLedgerBar({ kids, selectedChildId, ledger, onSelect, onSaveChild }: ChildLedgerBarProps) {
  const [mode, setMode] = useState<"view" | "edit" | "add">("view");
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
      <section aria-label="Your child" className="card animate-rise">
        <ChildForm
          title={firstChild ? "First, tell us about your child" : adding ? "Add a child" : `Edit ${child.name}'s details`}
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

  const pcmPerKg = ledger.rolling24hMgPerKg.paracetamol ?? 0;
  const pct = Math.min(100, Math.round((pcmPerKg / 60) * 100));

  return (
    <section aria-label="Your child" className="card space-y-4">
      <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1" role="tablist" aria-label="Children">
        {kids.map((k, i) => {
          const on = k.childId === selectedChildId;
          return (
            <button
              key={k.childId}
              type="button"
              role="tab"
              aria-selected={on}
              onClick={() => onSelect(k.childId)}
              className={`flex shrink-0 items-center gap-2 rounded-full border py-1 pl-1 pr-3.5 text-sm font-medium transition ${
                on ? "border-white/30 bg-white/15 text-white" : "border-white/10 bg-white/5 text-slate-300"
              }`}
            >
              <Avatar name={k.name} index={i} size="h-7 w-7 text-xs" />
              {k.name}
            </button>
          );
        })}
        <button
          type="button"
          onClick={() => setMode("add")}
          className="flex shrink-0 items-center gap-1.5 rounded-full border border-dashed border-white/20 px-3.5 py-1 text-sm text-slate-300 hover:bg-white/5"
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
          Add child
        </button>
      </div>

      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Avatar name={child.name} index={selectedIndex} size="h-12 w-12 text-lg" />
          <div>
            <h2 className="text-lg font-semibold tracking-tight text-white">{child.name}</h2>
            <p className="text-xs text-slate-400">
              {formatAge(child.ageMonths)} · {child.weightKg} kg
            </p>
          </div>
        </div>
        <button type="button" onClick={() => setMode("edit")} className="btn-small">
          <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
          Edit
        </button>
      </div>

      {pcmPerKg > 0 && (
        <div>
          <div className="flex items-center justify-between text-xs mb-1.5">
            <span className="text-slate-400">Paracetamol in the last 24 hours</span>
            <span className="text-slate-200">{pct}% of the daily limit</span>
          </div>
          <div className="h-2.5 w-full overflow-hidden rounded-full bg-white/10">
            <div
              className={`h-full rounded-full bg-gradient-to-r ${
                pct >= 85 ? "from-rose-500 to-red-400" : pct >= 60 ? "from-amber-400 to-orange-400" : "from-emerald-400 to-teal-300"
              }`}
              style={{ width: `${pct}%` }}
            />
          </div>
        </div>
      )}

      <div className="border-t border-white/10 pt-3">
        <div className="flex items-center gap-1.5 text-xs font-medium text-slate-400 mb-2">
          <Clock className="h-3.5 w-3.5" aria-hidden="true" />
          Given in the last 24 hours
        </div>
        {ledger.doses.length > 0 ? (
          <ul className="space-y-1.5">
            {ledger.doses.slice(0, 6).map((dose) => (
              <li key={dose.doseId} className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-black/20 px-3 py-2 text-xs">
                <span className="text-slate-100">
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
