import { Camera, ShieldCheck } from "lucide-react";
import type { ChangeEvent } from "react";
import type { CaregiverId, ProposedUnit } from "../types";

interface ScanCheckFormProps {
  caregiverId: CaregiverId;
  onCaregiverChange: (cg: CaregiverId) => void;
  imagePreview: string | null;
  onImageSelected: (base64: string, previewUrl: string) => void;
  onClearImage: () => void;
  proposedAmount: string;
  onProposedAmountChange: (val: string) => void;
  proposedUnit: ProposedUnit;
  onProposedUnitChange: (unit: ProposedUnit) => void;
  loading: boolean;
  canSubmit: boolean;
  onSubmitEvaluate: () => void;
}

export function ScanCheckForm({
  caregiverId,
  onCaregiverChange,
  imagePreview,
  onImageSelected,
  onClearImage,
  proposedAmount,
  onProposedAmountChange,
  proposedUnit,
  onProposedUnitChange,
  loading,
  canSubmit,
  onSubmitEvaluate,
}: ScanCheckFormProps) {
  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result ?? "");
      onImageSelected(result, result);
    };
    reader.readAsDataURL(file);
    e.target.value = "";
  };

  return (
    <section
      aria-label="Check a dose"
      className="rounded-2xl border border-slate-800 bg-slate-900/90 p-4 shadow-lg space-y-4"
    >
      <div>
        <h2 className="text-sm font-semibold text-slate-100">Check a dose before giving it</h2>
        <p className="text-xs text-slate-400 mt-0.5">
          Photograph the part of the box, bottle or strip that says what each ml or tablet contains.
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <label className="flex-1 min-w-[220px] cursor-pointer rounded-xl border border-dashed border-slate-700 bg-slate-950/70 px-4 py-3 hover:border-emerald-500/60 transition-colors flex items-center gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-400">
            <Camera className="h-5 w-5" aria-hidden="true" />
          </div>
          <div>
            <div className="text-sm font-semibold text-slate-100">
              {imagePreview ? "Take another photo" : "Take a photo of the label"}
            </div>
            <div className="text-[11px] text-slate-400">Hold it flat, in good light, without glare</div>
          </div>
          <input type="file" accept="image/*" capture="environment" onChange={handleFileChange} className="sr-only" />
        </label>

        {imagePreview && (
          <div className="flex items-center gap-2 rounded-xl border border-slate-700 bg-slate-950 p-2">
            <img src={imagePreview} alt="Medicine label photo" className="h-12 w-12 rounded-lg object-cover" />
            <button type="button" onClick={onClearImage} className="text-xs text-slate-300 hover:text-red-300 px-2">
              Remove
            </button>
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 border-t border-slate-800/80 pt-3">
        <div>
          <label htmlFor="proposed-amount" className="block text-xs text-slate-400 mb-1">
            How much will you give?
          </label>
          <div className="flex items-center gap-2">
            <input
              id="proposed-amount"
              type="number"
              step="0.5"
              min="0.5"
              max="100"
              inputMode="decimal"
              value={proposedAmount}
              onChange={(e) => onProposedAmountChange(e.target.value)}
              className="w-24 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm font-semibold text-slate-100 tabular-nums"
            />
            <div className="inline-flex rounded-xl border border-slate-700 bg-slate-950 p-0.5 text-xs">
              {(["ml", "tablet"] as ProposedUnit[]).map((u) => (
                <button
                  key={u}
                  type="button"
                  onClick={() => onProposedUnitChange(u)}
                  className={`rounded-lg px-3 py-1.5 font-medium transition-colors ${
                    proposedUnit === u ? "bg-slate-700 text-white" : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  {u === "ml" ? "ml" : "tablets"}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div>
          <span className="block text-xs text-slate-400 mb-1">Who is giving it?</span>
          <div className="inline-flex rounded-xl border border-slate-700 bg-slate-950 p-0.5 text-xs">
            {(["Mom", "Dad"] as CaregiverId[]).map((cg) => (
              <button
                key={cg}
                type="button"
                onClick={() => onCaregiverChange(cg)}
                className={`rounded-lg px-3 py-1.5 font-medium transition-colors ${
                  caregiverId === cg ? "bg-sky-600 text-white" : "text-slate-400 hover:text-slate-200"
                }`}
              >
                {cg}
              </button>
            ))}
          </div>
        </div>
      </div>

      <button
        type="button"
        disabled={loading || !canSubmit}
        onClick={onSubmitEvaluate}
        className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 px-5 py-3 text-sm font-semibold text-white"
      >
        <ShieldCheck className="h-4 w-4" aria-hidden="true" />
        {loading ? "Checking..." : "Check this dose"}
      </button>
      {!canSubmit && (
        <p className="text-center text-[11px] text-slate-500">Take a photo first, or tap "Check a dose" on a medicine at home.</p>
      )}
    </section>
  );
}
