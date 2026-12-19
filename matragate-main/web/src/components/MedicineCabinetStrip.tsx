import { AlertTriangle, PackagePlus, Trash2, Zap } from "lucide-react";
import { SAMPLE_CABINET_BOTTLES } from "../simulator";
import type { CabinetItem, CabinetItemInput, CabinetResponse } from "../types";

interface MedicineCabinetStripProps {
  cabinet: CabinetResponse | null;
  onAddBottle: (item: CabinetItemInput) => Promise<void>;
  onRemoveBottle: (productId: string) => Promise<void>;
  onCheckFromCabinet: (item: CabinetItem) => void;
}

export function MedicineCabinetStrip({
  cabinet,
  onAddBottle,
  onRemoveBottle,
  onCheckFromCabinet,
}: MedicineCabinetStripProps) {
  const items = cabinet?.items ?? [];
  const hazards = cabinet?.hazards ?? [];
  const presentIds = new Set(items.map((i) => i.productId));
  const missingSamples = SAMPLE_CABINET_BOTTLES.filter((b) => !presentIds.has(b.productId));

  return (
    <section
      aria-label="Shared Home Medicine Cabinet"
      className="rounded-2xl border border-slate-800 bg-slate-900/90 p-4 shadow-lg"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <div>
          <h2 className="text-sm font-semibold text-slate-100">
            Shared Home Medicine Cabinet
          </h2>
          <p className="text-xs text-slate-400">
            Persistent household shelf state — detects cross-bottle hazards before 2 AM dosing
          </p>
        </div>
        <span className="rounded-full bg-slate-800 border border-slate-700 px-2.5 py-0.5 text-[11px] font-medium text-slate-300">
          {items.length} on shelf
        </span>
      </div>

      {hazards.length > 0 && (
        <div className="mb-3 space-y-2" role="region" aria-label="Proactive Shelf Hazard Banner">
          {hazards.map((hazard) => (
            <div
              key={hazard.code}
              className={`rounded-xl border px-3 py-2.5 text-xs ${
                hazard.severity === "HIGH"
                  ? "border-red-500/40 bg-red-500/10 text-red-200"
                  : "border-amber-500/40 bg-amber-500/10 text-amber-200"
              }`}
            >
              <div className="flex items-center gap-2 font-semibold">
                <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span className="font-mono tracking-tight">{hazard.code}</span>
                <span className="rounded bg-black/30 px-1.5 py-0.5 text-[10px]">
                  {hazard.severity}
                </span>
              </div>
              <p className="mt-1 text-slate-200/90 leading-relaxed">{hazard.message}</p>
            </div>
          ))}
        </div>
      )}

      {items.length > 0 ? (
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          {items.map((item) => (
            <div
              key={item.productId}
              className="flex flex-col justify-between rounded-xl border border-slate-800 bg-slate-950/70 p-3"
            >
              <div>
                <div className="flex items-start justify-between gap-2">
                  <h3 className="text-xs font-semibold text-slate-100 leading-snug">
                    {item.displayName}
                  </h3>
                  <span className="shrink-0 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] uppercase text-slate-300">
                    {item.formulation}
                  </span>
                </div>
                <p className="mt-1 text-[11px] text-slate-400">
                  {item.ingredients
                    .map((i) =>
                      i.mgPerMl !== undefined
                        ? `${i.name} ${i.mgPerMl} mg/mL`
                        : `${i.name} ${i.mgPerTablet ?? 0} mg/tab`
                    )
                    .join(" · ")}
                </p>
              </div>
              <div className="mt-3 flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => onCheckFromCabinet(item)}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg bg-slate-800 hover:bg-emerald-600/90 border border-slate-700 hover:border-emerald-500 px-2.5 py-1.5 text-xs font-medium text-slate-100 transition-colors"
                >
                  <Zap className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
                  Check Dose From Cabinet
                </button>
                <button
                  type="button"
                  aria-label={`Remove ${item.displayName}`}
                  onClick={() => onRemoveBottle(item.productId)}
                  className="inline-flex items-center justify-center rounded-lg border border-slate-800 bg-slate-900 p-1.5 text-slate-400 hover:border-red-500/40 hover:text-red-300"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <p className="rounded-xl border border-dashed border-slate-800 p-3 text-center text-xs text-slate-500">
          Home shelf is empty. Add bottles below to enable proactive shelf hazard detection.
        </p>
      )}

      {missingSamples.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-slate-800/80 pt-3">
          <span className="inline-flex items-center gap-1 text-[11px] text-slate-400 mr-1">
            <PackagePlus className="h-3.5 w-3.5" aria-hidden="true" />
            Quick-add bottle:
          </span>
          {missingSamples.map((sample) => (
            <button
              key={sample.productId}
              type="button"
              onClick={() => onAddBottle(sample)}
              className="rounded-lg border border-slate-700 bg-slate-800/70 px-2.5 py-1 text-[11px] font-medium text-slate-200 hover:border-sky-500/50 hover:text-white"
            >
              + {sample.displayName.split("(")[0].trim()}
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
