import { AlertTriangle, Camera, ListPlus, RefreshCw, ShieldCheck, Trash2, Zap } from "lucide-react";
import { useState, type ChangeEvent } from "react";
import { prettyIngredient } from "../friendly";
import type { CabinetItem, CabinetResponse, CabinetStockEdit } from "../types";
import { CatalogSearch } from "./IdentifyPicker";

interface MedicineCabinetStripProps {
  cabinet: CabinetResponse | null;
  onRemoveBottle: (productId: string) => Promise<void>;
  onCheckFromCabinet: (item: CabinetItem) => void;
  onAddFromCatalog: (productId: string) => Promise<void>;
  /** Returns a message to show (success or why it was refused). */
  onScanToCabinet: (input: { imageBase64: string }) => Promise<string>;
  onUpdateItem: (productId: string, changes: CabinetStockEdit) => Promise<void>;
}

function strengthText(item: CabinetItem): string {
  return item.ingredients
    .map((i) =>
      i.mgPerMl !== undefined
        ? `${prettyIngredient(i.name)} ${+(i.mgPerMl * 5).toFixed(2)} mg per 5 ml`
        : `${prettyIngredient(i.name)} ${i.mgPerTablet ?? 0} mg per tablet`
    )
    .join(" + ");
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
  const unitLabel = unit === "tablet" ? "tablets" : "ml";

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
          Amount left ({unitLabel})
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
      {item.expiry && <span>Expires {item.expiry}</span>}
      {item.quantityRemaining !== undefined && (
        <span>
          {item.expiry ? "· " : ""}
          {item.quantityRemaining} {unitLabel} left
        </span>
      )}
      {item.packSize !== undefined && (
        <button
          type="button"
          onClick={() => void onUpdateItem(item.productId, { quantityRemaining: item.packSize })}
          className="inline-flex items-center gap-0.5 text-sky-300 hover:text-sky-200"
          aria-label={`Restocked ${item.displayName}`}
        >
          <RefreshCw className="h-3 w-3" aria-hidden="true" />
          Bought new
        </button>
      )}
      <button type="button" onClick={() => setEditing(true)} className="text-slate-300 underline underline-offset-2">
        {item.expiry || item.quantityRemaining !== undefined ? "Edit" : "Add expiry and amount"}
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

  const runScan = async (input: { imageBase64: string }) => {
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
      aria-label="Medicines at home"
      className="rounded-2xl border border-slate-800 bg-slate-900/90 p-4 shadow-lg"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <div>
          <h2 className="text-sm font-semibold text-slate-100">Medicines at home</h2>
          <p className="text-xs text-slate-400">Shared with your partner. We warn you about mix-ups and expiry.</p>
        </div>
        <span className="rounded-full bg-slate-800 border border-slate-700 px-2.5 py-0.5 text-[11px] font-medium text-slate-300">
          {items.length}
        </span>
      </div>

      {hazards.length > 0 && (
        <div className="mb-3 space-y-2" role="region" aria-label="Warnings about medicines at home">
          {hazards.map((hazard) => (
            <div
              key={hazard.code}
              className={`rounded-xl border px-3 py-2.5 text-xs ${
                hazard.severity === "HIGH"
                  ? "border-red-500/40 bg-red-500/10 text-red-200"
                  : "border-amber-500/40 bg-amber-500/10 text-amber-200"
              }`}
            >
              <div className="flex items-start gap-2">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <p className="leading-relaxed">{hazard.message}</p>
              </div>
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
                  <span className="shrink-0 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300">
                    {item.formulation === "tablet" ? "Tablet" : item.formulation === "drops" ? "Drops" : "Syrup"}
                  </span>
                </div>
                <p className="mt-1 text-[11px] text-slate-400">{strengthText(item)}</p>
                {item.source === "label" ? (
                  <span className="mt-1 inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300">
                    <ShieldCheck className="h-3 w-3" aria-hidden="true" />
                    Read from label
                  </span>
                ) : (
                  <span className="mt-1 inline-block rounded border border-amber-500/40 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300">
                    Picked from list — check the strength on the bottle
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
                  Check a dose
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
          No medicines saved yet. Add the ones you keep at home so we can warn you about mix-ups.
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
          Scan a medicine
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
          Choose from list
        </button>
      </div>

      {mode === "scan" && (
        <div className="mt-2 space-y-2 rounded-xl border border-slate-800 bg-slate-950/60 p-3 text-xs" aria-label="Scan a medicine">
          <p className="text-slate-400">
            Photograph the part of the label that says what each ml or tablet contains.
          </p>
          <div className="flex flex-wrap gap-1.5">
            <label className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 font-medium text-slate-100 hover:border-sky-500/50">
              <Camera className="h-3.5 w-3.5" aria-hidden="true" />
              {scanning ? "Reading the label..." : "Take photo"}
              <input type="file" accept="image/*" capture="environment" className="sr-only" disabled={scanning} onChange={handleFile} />
            </label>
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
            Make sure the name and strength match what is printed on your bottle or strip.
          </p>
          <CatalogSearch
            label="Search medicines"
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
