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
    <section aria-label="Check a dose" className="card space-y-4">
      <div>
        <h2 className="card-title">Check a dose before giving it</h2>
        <p className="card-sub mt-0.5">
          Photograph the part of the box, bottle or strip that says what each ml or tablet contains.
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <label className="flex-1 min-w-[220px] cursor-pointer rounded-3xl border border-dashed border-teal-300/30 bg-gradient-to-br from-teal-400/10 to-indigo-500/10 px-4 py-4 hover:border-teal-300/60 transition flex items-center gap-3 active:scale-[0.99]">
          <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-emerald-400 to-teal-500 text-emerald-950 shadow-lg shadow-emerald-500/30">
            <Camera className="h-5 w-5" aria-hidden="true" />
          </div>
          <div>
            <div className="card-title">
              {imagePreview ? "Take another photo" : "Take a photo of the label"}
            </div>
            <div className="text-[11px] text-slate-400">Hold it flat, in good light, without glare</div>
          </div>
          <input type="file" accept="image/*" capture="environment" onChange={handleFileChange} className="sr-only" />
        </label>

        {imagePreview && (
          <div className="flex items-center gap-2 rounded-2xl border border-white/15 bg-black/30 p-2">
            <img src={imagePreview} alt="Medicine label photo" className="h-12 w-12 rounded-xl object-cover" />
            <button type="button" onClick={onClearImage} className="text-xs text-slate-300 hover:text-red-300 px-2">
              Remove
            </button>
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 border-t border-white/10 pt-3">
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
              className="w-24 rounded-2xl border border-white/15 bg-black/30 px-3 py-2 text-sm font-semibold text-slate-100 tabular-nums"
            />
            <div className="inline-flex rounded-2xl border border-white/15 bg-black/30 p-0.5 text-xs">
              {(["ml", "tablet"] as ProposedUnit[]).map((u) => (
                <button
                  key={u}
                  type="button"
                  onClick={() => onProposedUnitChange(u)}
                  className={`rounded-xl px-3 py-1.5 font-medium transition-colors ${
                    proposedUnit === u ? "bg-white text-slate-900 shadow" : "text-slate-400 hover:text-slate-200"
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
          <div className="inline-flex rounded-2xl border border-white/15 bg-black/30 p-0.5 text-xs">
            {(["Mom", "Dad"] as CaregiverId[]).map((cg) => (
              <button
                key={cg}
                type="button"
                onClick={() => onCaregiverChange(cg)}
                className={`rounded-xl px-3 py-1.5 font-medium transition-colors ${
                  caregiverId === cg ? "bg-white text-slate-900 shadow" : "text-slate-400 hover:text-slate-200"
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
        className="btn-primary w-full"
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
