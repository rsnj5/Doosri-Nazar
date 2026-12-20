import { Camera, ShieldCheck } from "lucide-react";
import type { ChangeEvent } from "react";
import { caregiverName, useLang, useT } from "../i18n";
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
  const t = useT();
  const lang = useLang();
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
    <section aria-label={t("Check a dose", "खुराक जांचें")} className="card space-y-4">
      <div>
        <h2 className="card-title">{t("Check a dose before giving it", "देने से पहले खुराक जांचें")}</h2>
        <p className="card-sub mt-0.5">
          {t(
            "Photograph the part of the box, bottle or strip that says what each ml or tablet contains.",
            "डिब्बे, बोतल या पत्ते का वह हिस्सा फ़ोटो करें जहाँ लिखा है कि हर मि.ली. या गोली में क्या है।"
          )}
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <label className="flex-1 min-w-[220px] cursor-pointer rounded-3xl border border-dashed border-teal-300/30 bg-gradient-to-br from-teal-400/10 to-indigo-500/10 px-4 py-4 hover:border-teal-300/60 transition flex items-center gap-3 active:scale-[0.99]">
          <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-emerald-400 to-teal-500 text-emerald-950 shadow-lg shadow-emerald-500/30">
            <Camera className="h-5 w-5" aria-hidden="true" />
          </div>
          <div>
            <div className="card-title">
              {imagePreview ? t("Take another photo", "दूसरी फ़ोटो लें") : t("Take a photo of the label", "लेबल की फ़ोटो लें")}
            </div>
            <div className="text-[11px] text-slate-400">{t("Hold it flat, in good light, without glare", "सीधा रखें, अच्छी रोशनी में, बिना चमक के")}</div>
          </div>
          <input type="file" accept="image/*" capture="environment" onChange={handleFileChange} className="sr-only" />
        </label>

        {imagePreview && (
          <div className="flex items-center gap-2 rounded-2xl border border-white/15 bg-black/30 p-2">
            <img src={imagePreview} alt={t("Medicine label photo", "दवा के लेबल की फ़ोटो")} className="h-12 w-12 rounded-xl object-cover" />
            <button type="button" onClick={onClearImage} className="text-xs text-slate-300 hover:text-red-300 px-2">
              {t("Remove", "हटाएँ")}
            </button>
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 border-t border-white/10 pt-3">
        <div>
          <label htmlFor="proposed-amount" className="block text-xs text-slate-400 mb-1">
            {t("How much will you give?", "कितनी देंगे?")}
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
                  {u === "ml" ? t("ml", "मि.ली.") : t("tablets", "गोली")}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div>
          <span className="block text-xs text-slate-400 mb-1">{t("Who is giving it?", "कौन दे रहा है?")}</span>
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
                {caregiverName(cg, lang)}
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
        {loading ? t("Checking...", "जांच हो रही है...") : t("Check this dose", "यह खुराक जांचें")}
      </button>
      {!canSubmit && (
        <p className="text-center text-[11px] text-slate-500">{t(
            'Take a photo first, or tap "Check a dose" on a medicine at home.',
            'पहले फ़ोटो लें, या घर की किसी दवा पर "खुराक जांचें" दबाएँ।'
          )}</p>
      )}
    </section>
  );
}
