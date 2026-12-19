import { useState } from "react";
import { Baby, Clock, Edit3, Check, X } from "lucide-react";
import type { ChildProfileInput, LedgerResponse } from "../types";

interface ChildLedgerBarProps {
  ledger: LedgerResponse | null;
  onUpdateProfile: (input: ChildProfileInput) => Promise<void>;
}

export function ChildLedgerBar({ ledger, onUpdateProfile }: ChildLedgerBarProps) {
  const child = ledger?.child;
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(child?.name ?? "Aarav");
  const [ageMonths, setAgeMonths] = useState(String(child?.ageMonths ?? 28));
  const [weightKg, setWeightKg] = useState(String(child?.weightKg ?? 13.0));
  const [saving, setSaving] = useState(false);

  const pcm24hMg = ledger?.rolling24hMg.paracetamol ?? 0;
  const pcm24hMgPerKg = ledger?.rolling24hMgPerKg.paracetamol ?? 0;
  const pct24h = Math.min(100, Math.round((pcm24hMgPerKg / 60) * 100));

  const startEdit = () => {
    setName(child?.name ?? "Aarav");
    setAgeMonths(String(child?.ageMonths ?? 28));
    setWeightKg(String(child?.weightKg ?? 13.0));
    setEditing(true);
  };

  const saveEdit = async () => {
    const parsedAge = Math.max(0, Math.min(216, parseInt(ageMonths, 10) || 0));
    const parsedWeight = Math.max(2, Math.min(80, parseFloat(weightKg) || 13));
    setSaving(true);
    try {
      await onUpdateProfile({
        name: name.trim() || "Aarav",
        ageMonths: parsedAge,
        weightKg: parsedWeight,
      });
      setEditing(false);
    } finally {
      setSaving(false);
    }
  };

  return (
    <section
      aria-label="Child Profile and 24-Hour Caregiver Ledger"
      className="rounded-2xl border border-slate-800 bg-slate-900/90 p-4 shadow-lg"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-slate-800 border border-slate-700 text-sky-400">
            <Baby className="h-5 w-5" aria-hidden="true" />
          </div>
          {!editing ? (
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-semibold text-slate-100">
                  {child?.name ?? "Aarav"} — {child?.ageMonths ?? 28} months,{" "}
                  {(child?.weightKg ?? 13).toFixed(1)} kg
                </h2>
                <button
                  type="button"
                  onClick={startEdit}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800/80 px-2 py-0.5 text-[11px] font-medium text-slate-300 hover:border-slate-500 hover:text-white"
                >
                  <Edit3 className="h-3 w-3" aria-hidden="true" />
                  Edit
                </button>
              </div>
              <p className="text-xs text-slate-400">
                Shared Family Ledger · Version{" "}
                <span className="font-mono text-slate-300">
                  v{ledger?.stateVersion ?? 0}
                </span>
              </p>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <input
                aria-label="Child Name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-24 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100"
                placeholder="Name"
              />
              <label className="flex items-center gap-1 text-xs text-slate-400">
                <input
                  aria-label="Age in months"
                  type="number"
                  min={0}
                  max={216}
                  value={ageMonths}
                  onChange={(e) => setAgeMonths(e.target.value)}
                  className="w-16 rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs text-slate-100 tabular-nums"
                />
                mo
              </label>
              <label className="flex items-center gap-1 text-xs text-slate-400">
                <input
                  aria-label="Weight in kg"
                  type="number"
                  step="0.5"
                  min={2}
                  max={80}
                  value={weightKg}
                  onChange={(e) => setWeightKg(e.target.value)}
                  className="w-16 rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs text-slate-100 tabular-nums"
                />
                kg
              </label>
              <button
                type="button"
                disabled={saving}
                onClick={saveEdit}
                className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500"
              >
                <Check className="h-3.5 w-3.5" aria-hidden="true" />
                Save
              </button>
              <button
                type="button"
                onClick={() => setEditing(false)}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2 py-1.5 text-xs text-slate-300"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          )}
        </div>

        <div className="min-w-[200px] flex-1 max-w-xs">
          <div className="flex items-center justify-between text-xs mb-1">
            <span className="text-slate-400">Rolling 24h Paracetamol</span>
            <span className="font-mono font-semibold text-slate-100 tabular-nums">
              {pcm24hMgPerKg.toFixed(1)} / 60.0 mg/kg ({pcm24hMg} mg)
            </span>
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-slate-800">
            <div
              className={`h-full transition-all ${
                pct24h >= 85 ? "bg-red-500" : pct24h >= 60 ? "bg-amber-400" : "bg-emerald-500"
              }`}
              style={{ width: `${pct24h}%` }}
            />
          </div>
        </div>
      </div>

      <div className="mt-3 border-t border-slate-800/80 pt-3">
        <div className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider text-slate-400 mb-2">
          <Clock className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Recent 24h Doses ({ledger?.doses.length ?? 0})</span>
        </div>
        {ledger && ledger.doses.length > 0 ? (
          <div className="flex flex-wrap gap-2">
            {ledger.doses.slice(0, 4).map((dose) => (
              <div
                key={dose.doseId}
                className="flex items-center gap-2 rounded-xl border border-slate-800 bg-slate-950/70 px-3 py-1.5 text-xs"
              >
                <span className="rounded-md bg-slate-800 px-1.5 py-0.5 text-[10px] font-semibold text-sky-300">
                  {dose.caregiverId}
                </span>
                <span className="font-medium text-slate-200">{dose.displayName}</span>
                <span className="text-slate-400 tabular-nums">
                  {dose.proposedAmount} {dose.proposedUnit}
                </span>
                {dose.ingredientsMg.paracetamol !== undefined && (
                  <span className="font-mono text-[11px] text-emerald-400 tabular-nums">
                    {dose.ingredientsMg.paracetamol} mg PCM
                  </span>
                )}
              </div>
            ))}
          </div>
        ) : (
          <p className="text-xs text-slate-500">
            No doses logged in the last 24 hours. Family ledger is synchronized across caregivers.
          </p>
        )}
      </div>
    </section>
  );
}
