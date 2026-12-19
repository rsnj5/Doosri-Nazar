import { AlertTriangle, Camera, ListPlus, PackagePlus, RefreshCw, ShieldCheck, Trash2, Zap } from "lucide-react";
import { useState, type ChangeEvent } from "react";
import type { CabinetItem, CabinetResponse, CabinetStockEdit, DemoScenarioId } from "../types";
import { CatalogSearch } from "./IdentifyPicker";

/** Labels the offline demo can "scan" into the cabinet (each is a verified label). */
const DEMO_LABELS: { id: DemoScenarioId; title: string }[] = [
  { id: "drops_mixup_5ml", title: "Calpol drops label" },
  { id: "safe_syrup_5ml", title: "Calpol 120 syrup label" },
  { id: "cpm_pe_stacking_under4", title: "Sinarest syrup label" },
  { id: "cut_blister_dolo650", title: "Cut Dolo strip" },
];

interface MedicineCabinetStripProps {
  cabinet: CabinetResponse | null;
  onRemoveBottle: (productId: string) => Promise<void>;
  onCheckFromCabinet: (item: CabinetItem) => void;
  onAddFromCatalog: (productId: string) => Promise<void>;
  /** Returns a message to show (success or why it was refused). */
  onScanToCabinet: (input: { demoScenarioId?: DemoScenarioId; imageBase64?: string }) => Promise<string>;
  onUpdateItem: (productId: string, changes: CabinetStockEdit) => Promise<void>;
}

function strengthText(item: CabinetItem): string {
  return item.ingredients
    .map((i) => (i.mgPerMl !== undefined ? `${i.name} ${i.mgPerMl} mg/mL` : `${i.name} ${i.mgPerTablet ?? 0} mg/tab`))
    .join(" · ");
}

function StockLine({
  item,
  onUpdateItem,
}: {
  item: CabinetItem;
  onUpdateItem: MedicineCabinetStripProps["onUpdateItem"];
}) {
  const [editing, setEditing] = useState(false);
  const [expiry, setExpiry] = useState(item.expiry ?? "");
  const [remaining, setRemaining] = useState(item.quantityRemaining !== undefined ? String(item.quantityRemaining) : "");
  const unit = item.quantityUnit ?? (item.formulation === "tablet" ? "tablet" : "ml");
  const unitLabel = unit === "tablet" ? "tablets" : "mL";

  if (editing) {
    return (
      <form
        className="mt-2 flex flex-wrap items-end gap-1.5 text-[11px]"
        onSubmit={async (e) => {
          e.preventDefault();
          const changes: CabinetStockEdit = {};
          if (expiry) changes.expiry = expiry;
          if (remaining !== "") changes.quantityRemaining = Number(remaining);
          await onUpdateItem(item.productId, changes);
          setEditing(false);
        }}
      >
        <label className="flex flex-col text-slate-400">
          Expiry
          <input
            type="month"
            value={expiry}
            onChange={(e) => setExpiry(e.target.value)}
            className="rounded border border-slate-700 bg-slate-950 px-1.5 py-0.5 text-slate-100"
          />
        </label>
        <label className="flex flex-col text-slate-400">
          Left ({unitLabel})
          <input
            type="number"
            min={0}
            step="any"
            value={remaining}
            onChange={(e) => setRemaining(e.target.value)}
            className="w-20 rounded border border-slate-700 bg-slate-950 px-1.5 py-0.5 text-slate-100"
          />
        </label>
        <button type="submit" className="rounded border border-sky-500/50 bg-sky-500/15 px-2 py-0.5 text-sky-200">
          Save
        </button>
        <button type="button" onClick={() => setEditing(false)} className="px-1 text-slate-400">
          Cancel
        </button>
      </form>
    );
  }

  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-slate-400">
      <span>Exp {item.expiry ?? "not set"}</span>
      <span>
        · {item.quantityRemaining !== undefined ? `${item.quantityRemaining} ${unitLabel} left` : "stock not set"}
      </span>
      {item.packSize !== undefined && (
        <button
          type="button"
          onClick={() => void onUpdateItem(item.productId, { quantityRemaining: item.packSize })}
          className="inline-flex items-center gap-0.5 text-sky-300 hover:text-sky-200"
          aria-label={`Restocked ${item.displayName}`}
        >
          <RefreshCw className="h-3 w-3" aria-hidden="true" />
          Restocked
        </button>
      )}
      <button type="button" onClick={() => setEditing(true)} className="text-slate-300 underline underline-offset-2">
        Edit
      </button>
    </div>
  );
}

export function MedicineCabinetStrip({
  cabinet,
  onRemoveBottle,
  onCheckFromCabinet,
  onAddFromCatalog,
  onScanToCabinet,
  onUpdateItem,
}: MedicineCabinetStripProps) {
  const items = cabinet?.items ?? [];
  const hazards = cabinet?.hazards ?? [];
  const [mode, setMode] = useState<"none" | "scan" | "manual">("none");
  const [scanMessage, setScanMessage] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);

  const runScan = async (input: { demoScenarioId?: DemoScenarioId; imageBase64?: string }) => {
    setScanning(true);
    try {
      setScanMessage(await onScanToCabinet(input));
    } finally {
      setScanning(false);
    }
  };

  const handleFile = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result ?? "");
      void runScan({ imageBase64: result.split(",")[1] ?? "" });
    };
    reader.readAsDataURL(file);
    e.target.value = "";
  };

  return (
    <section
      aria-label="Shared Home Medicine Cabinet"
      className="rounded-2xl border border-slate-800 bg-slate-900/90 p-4 shadow-lg"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <div>
          <h2 className="text-sm font-semibold text-slate-100">Shared Home Medicine Cabinet</h2>
          <p className="text-xs text-slate-400">
            Shared with your partner — expiry, stock and cross-bottle hazards before 2 AM dosing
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
                <span className="rounded bg-black/30 px-1.5 py-0.5 text-[10px]">{hazard.severity}</span>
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
                  <h3 className="text-xs font-semibold text-slate-100 leading-snug">{item.displayName}</h3>
                  <span className="shrink-0 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] uppercase text-slate-300">
                    {item.formulation}
                  </span>
                </div>
                <p className="mt-1 text-[11px] text-slate-400">{strengthText(item)}</p>
                {item.source === "label" ? (
                  <span className="mt-1 inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300">
                    <ShieldCheck className="h-3 w-3" aria-hidden="true" />
                    Verified from label
                  </span>
                ) : (
                  <span className="mt-1 inline-block rounded border border-amber-500/40 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300">
                    Added manually, not verified from label
                  </span>
                )}
                <StockLine item={item} onUpdateItem={onUpdateItem} />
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
          Home shelf is empty. Scan your medicines below to enable shelf hazard detection.
        </p>
      )}

      <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-slate-800/80 pt-3">
        <button
          type="button"
          onClick={() => {
            setMode(mode === "scan" ? "none" : "scan");
            setScanMessage(null);
          }}
          className="inline-flex items-center gap-1 rounded-lg border border-sky-500/50 bg-sky-500/10 px-2.5 py-1 text-[11px] font-semibold text-sky-200 hover:bg-sky-500/20"
        >
          <Camera className="h-3.5 w-3.5" aria-hidden="true" />
          Scan my cabinet
        </button>
        <button
          type="button"
          onClick={() => {
            setMode(mode === "manual" ? "none" : "manual");
            setScanMessage(null);
          }}
          className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800/70 px-2.5 py-1 text-[11px] font-medium text-slate-200 hover:border-slate-500"
        >
          <ListPlus className="h-3.5 w-3.5" aria-hidden="true" />
          Pick from list (manual)
        </button>
      </div>

      {mode === "scan" && (
        <div className="mt-2 space-y-2 rounded-xl border border-slate-800 bg-slate-950/60 p-3 text-xs" aria-label="Scan my cabinet">
          <p className="text-slate-400">
            Photograph each bottle or strip label. Only labels whose salt and mg are verified are added as "Verified from label".
          </p>
          <div className="flex flex-wrap gap-1.5">
            <label className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 font-medium text-slate-100 hover:border-sky-500/50">
              <PackagePlus className="h-3.5 w-3.5" aria-hidden="true" />
              Upload label photo
              <input type="file" accept="image/*" capture="environment" className="sr-only" onChange={handleFile} />
            </label>
            {DEMO_LABELS.map((d) => (
              <button
                key={d.id}
                type="button"
                disabled={scanning}
                onClick={() => void runScan({ demoScenarioId: d.id })}
                className="rounded-lg border border-slate-700 bg-slate-800/70 px-2.5 py-1 text-[11px] text-slate-200 hover:border-sky-500/50 disabled:opacity-60"
              >
                Demo: {d.title}
              </button>
            ))}
          </div>
          {scanMessage && (
            <p role="status" className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-slate-200">
              {scanMessage}
            </p>
          )}
        </div>
      )}

      {mode === "manual" && (
        <div className="mt-2 space-y-2 rounded-xl border border-amber-500/30 bg-amber-500/5 p-3 text-xs">
          <p className="text-amber-200/90">
            Items picked from the list are marked "Added manually, not verified from label". Check the strength against
            the bottle before relying on it.
          </p>
          <CatalogSearch
            label="Search medicines to add"
            placeholder="e.g. calpol 120, ibugesic"
            onPick={async (p) => {
              await onAddFromCatalog(p.productId);
              setMode("none");
            }}
          />
        </div>
      )}
    </section>
  );
}
