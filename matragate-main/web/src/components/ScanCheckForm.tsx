import { Camera, FlaskConical, Languages, ShieldCheck, UserCheck } from "lucide-react";
import type { ChangeEvent } from "react";
import type { CaregiverId, DemoScenarioId, LanguageCode, ProposedUnit } from "../types";

interface ScenarioMeta {
  id: DemoScenarioId;
  title: string;
  subtitle: string;
  defaultAmount: number;
  defaultUnit: ProposedUnit;
  badge: string;
  badgeClass: string;
}

export const DEMO_SCENARIO_CARDS: ScenarioMeta[] = [
  {
    id: "drops_mixup_5ml",
    title: "Drops Mix-Up 5mL",
    subtitle: "Calpol Drops (100 mg/mL) poured in 5 mL cap",
    defaultAmount: 5,
    defaultUnit: "ml",
    badge: "OVERDOSE TRAP",
    badgeClass: "bg-red-500/15 text-red-300 border-red-500/40",
  },
  {
    id: "cpm_pe_stacking_under4",
    title: "Sinarest Cold Syrup (Under-4)",
    subtitle: "CPM + PE + PCM FDC (MoHFW S.O. 4595(E))",
    defaultAmount: 5,
    defaultUnit: "ml",
    badge: "UNDER-4 FDC",
    badgeClass: "bg-red-500/15 text-red-300 border-red-500/40",
  },
  {
    id: "cut_blister_dolo650",
    title: "Scissor-Cut Dolo Strip",
    subtitle: "Clipped foil missing mg strength (0.5 tablet)",
    defaultAmount: 0.5,
    defaultUnit: "tablet",
    badge: "FAIL-CLOSED",
    badgeClass: "bg-amber-500/15 text-amber-300 border-amber-500/40",
  },
  {
    id: "safe_syrup_5ml",
    title: "Safe Syrup 5mL",
    subtitle: "Calpol 120 Suspension (24 mg/mL · 9.24 mg/kg)",
    defaultAmount: 5,
    defaultUnit: "ml",
    badge: "SAFE CHECK",
    badgeClass: "bg-emerald-500/15 text-emerald-300 border-emerald-500/40",
  },
];

interface ScanCheckFormProps {
  caregiverId: CaregiverId;
  onCaregiverChange: (cg: CaregiverId) => void;
  language: LanguageCode;
  onLanguageChange: (lang: LanguageCode) => void;
  selectedScenario: DemoScenarioId | null;
  onSelectScenario: (card: ScenarioMeta) => void;
  imagePreview: string | null;
  onImageSelected: (base64: string, previewUrl: string) => void;
  onClearImage: () => void;
  proposedAmount: string;
  onProposedAmountChange: (val: string) => void;
  proposedUnit: ProposedUnit;
  onProposedUnitChange: (unit: ProposedUnit) => void;
  loading: boolean;
  onSubmitEvaluate: () => void;
}

export function ScanCheckForm({
  caregiverId,
  onCaregiverChange,
  language,
  onLanguageChange,
  selectedScenario,
  onSelectScenario,
  imagePreview,
  onImageSelected,
  onClearImage,
  proposedAmount,
  onProposedAmountChange,
  proposedUnit,
  onProposedUnitChange,
  loading,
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
  };

  return (
    <section
      aria-label="Scan and Check Dose Form"
      className="rounded-2xl border border-slate-800 bg-slate-900/90 p-4 shadow-lg space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-slate-100">
            Scan Bottle or Pick Real Scenario
          </h2>
          <p className="text-xs text-sky-300/90 mt-0.5">
            Composition-First tip: Photograph the &quot;Each ml / 5ml contains...&quot; salt panel
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-xl border border-slate-700 bg-slate-950 p-0.5 text-xs">
            <span className="flex items-center px-2 text-slate-400">
              <UserCheck className="h-3.5 w-3.5" aria-hidden="true" />
            </span>
            {(["Mom", "Dad"] as CaregiverId[]).map((cg) => (
              <button
                key={cg}
                type="button"
                onClick={() => onCaregiverChange(cg)}
                className={`rounded-lg px-2.5 py-1 font-medium transition-colors ${
                  caregiverId === cg
                    ? "bg-sky-600 text-white"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                {cg}
              </button>
            ))}
          </div>

          <div className="inline-flex rounded-xl border border-slate-700 bg-slate-950 p-0.5 text-xs">
            <span className="flex items-center px-2 text-slate-400">
              <Languages className="h-3.5 w-3.5" aria-hidden="true" />
            </span>
            <button
              type="button"
              onClick={() => onLanguageChange("en")}
              className={`rounded-lg px-2.5 py-1 font-medium transition-colors ${
                language === "en"
                  ? "bg-emerald-600 text-white"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              English
            </button>
            <button
              type="button"
              onClick={() => onLanguageChange("hi")}
              className={`rounded-lg px-2.5 py-1 font-medium transition-colors ${
                language === "hi"
                  ? "bg-emerald-600 text-white"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              हिन्दी
            </button>
          </div>
        </div>
      </div>

      {/* Camera input */}
      <div className="flex flex-wrap items-center gap-3">
        <label className="flex-1 min-w-[220px] cursor-pointer rounded-xl border border-dashed border-slate-700 bg-slate-950/70 px-4 py-3 hover:border-emerald-500/60 transition-colors flex items-center gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-400">
            <Camera className="h-5 w-5" aria-hidden="true" />
          </div>
          <div>
            <div className="text-xs font-semibold text-slate-100">
              Snap Bottle / Blister Strip Photo
            </div>
            <div className="text-[11px] text-slate-400">
              Opens rear camera · Dual Textract + Nova OCR verification
            </div>
          </div>
          <input
            type="file"
            accept="image/*"
            capture="environment"
            onChange={handleFileChange}
            className="sr-only"
          />
        </label>

        {imagePreview && (
          <div className="flex items-center gap-2 rounded-xl border border-slate-700 bg-slate-950 p-2">
            <img
              src={imagePreview}
              alt="Captured medicine label preview"
              className="h-12 w-12 rounded-lg object-cover"
            />
            <button
              type="button"
              onClick={onClearImage}
              className="text-xs text-slate-300 hover:text-red-300 px-2"
            >
              Clear
            </button>
          </div>
        )}
      </div>

      {/* 4 one-click scenario cards */}
      <div>
        <div className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider text-slate-400 mb-2">
          <FlaskConical className="h-3.5 w-3.5" aria-hidden="true" />
          <span>One-Click Real-Bottle Demo Scenarios</span>
        </div>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {DEMO_SCENARIO_CARDS.map((card) => {
            const active = !imagePreview && selectedScenario === card.id;
            return (
              <button
                key={card.id}
                type="button"
                onClick={() => onSelectScenario(card)}
                className={`text-left rounded-xl border p-3 transition-all ${
                  active
                    ? "border-sky-400 bg-sky-500/10 ring-1 ring-sky-400/50"
                    : "border-slate-800 bg-slate-950/70 hover:border-slate-700"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-100">{card.title}</span>
                  <span
                    className={`rounded-md border px-1.5 py-0.5 text-[10px] font-semibold ${card.badgeClass}`}
                  >
                    {card.badge}
                  </span>
                </div>
                <p className="mt-1 text-[11px] text-slate-400">{card.subtitle}</p>
              </button>
            );
          })}
        </div>
      </div>

      {/* Proposed Dose Input + Submit */}
      <div className="flex flex-wrap items-end gap-3 border-t border-slate-800/80 pt-3">
        <div className="flex-1 min-w-[140px]">
          <label htmlFor="proposed-amount" className="block text-[11px] font-medium text-slate-400 mb-1">
            Proposed Dose Amount
          </label>
          <div className="flex items-center gap-2">
            <input
              id="proposed-amount"
              type="number"
              step="0.5"
              min="0.5"
              max="100"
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
                    proposedUnit === u
                      ? "bg-slate-700 text-white"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  {u === "ml" ? "mL" : "tablet"}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => {
                onProposedAmountChange("0.5");
                onProposedUnitChange("tablet");
              }}
              className="rounded-lg border border-slate-700 bg-slate-800/80 px-2 py-1.5 text-[11px] text-slate-300 hover:text-white"
            >
              0.5 tab
            </button>
          </div>
        </div>

        <button
          type="button"
          disabled={loading}
          onClick={onSubmitEvaluate}
          className="inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 px-5 py-2.5 text-sm font-semibold text-white shadow-lg shadow-emerald-950/50 transition-colors"
        >
          <ShieldCheck className="h-4 w-4" aria-hidden="true" />
          {loading ? "Checking Cedar Policies..." : "Verify Safety"}
        </button>
      </div>
    </section>
  );
}
