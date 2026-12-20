import { AlertTriangle, Camera, ListPlus, RefreshCw, ShieldCheck, Trash2, Zap } from "lucide-react";
import { useState, type ChangeEvent } from "react";
import { prettyIngredient } from "../friendly";
import { tr, useLang, useT } from "../i18n";
import type { CabinetItem, CabinetResponse, CabinetStockEdit, LanguageCode } from "../types";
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

function strengthText(item: CabinetItem, lang: LanguageCode): string {
  return item.ingredients
    .map((i) =>
      i.mgPerMl !== undefined
        ? `${prettyIngredient(i.name, lang)} ${+(i.mgPerMl * 5).toFixed(2)} ${tr(lang, "mg per 5 ml", "मि.ग्रा. प्रति 5 मि.ली.")}`
        : `${prettyIngredient(i.name, lang)} ${i.mgPerTablet ?? 0} ${tr(lang, "mg per tablet", "मि.ग्रा. प्रति गोली")}`
    )
    .join(" + ");
}

/** Cabinet warnings, written here by code so they follow the chosen language. */
function hazardText(
  hazard: { code: string; message: string; productIds?: string[] },
  items: CabinetItem[],
  lang: LanguageCode
): string {
  const names = (hazard.productIds ?? [])
    .map((id) => items.find((i) => i.productId === id)?.displayName)
    .filter(Boolean)
    .join(", ");
  const list = names ? ` (${names})` : "";
  switch (hazard.code) {
    case "CONCENTRATION_MIXUP_RISK":
      return tr(
        lang,
        `You have both paracetamol drops and paracetamol syrup${list}. The drops are much stronger: never measure drops with the syrup cup.`,
        `आपके पास पैरासिटामोल ड्रॉप्स और सिरप दोनों हैं${list}। ड्रॉप्स बहुत ज़्यादा तेज़ हैं: ड्रॉप्स को कभी सिरप के कप से न नापें।`
      );
    case "HIDDEN_PARACETAMOL_STACKING_RISK":
      return tr(
        lang,
        `More than one medicine at home has paracetamol${list}. Don't give them together.`,
        `घर की एक से ज़्यादा दवाओं में पैरासिटामोल है${list}। इन्हें एक साथ न दें।`
      );
    case "UNDER_4_RESTRICTED_ITEM_ON_SHELF":
      return tr(
        lang,
        `This cold medicine is not for children under 4${list}.`,
        `यह सर्दी की दवा 4 साल से छोटे बच्चों के लिए नहीं है${list}।`
      );
    case "EXPIRED_ON_SHELF":
      return tr(
        lang,
        `Expired${list}. Don't use it; ask a pharmacist how to throw it away.`,
        `एक्सपायर हो गई${list}। इसे इस्तेमाल न करें; फेंकने का तरीका फार्मासिस्ट से पूछें।`
      );
    case "EXPIRING_SOON":
      return tr(lang, `Expires within 30 days${list}.`, `30 दिन के अंदर एक्सपायर होगी${list}।`);
    case "LOW_STOCK":
      return tr(lang, `Running low${list}. Buy more before you need it.`, `कम बची है${list}। ज़रूरत से पहले और खरीद लें।`);
    default:
      return lang === "hi" ? "घर की दवाओं में से एक को ध्यान से देखें।" : hazard.message;
  }
}

function StockLine({
  item,
  onUpdateItem,
}: {
  item: CabinetItem;
  onUpdateItem: MedicineCabinetStripProps["onUpdateItem"];
}) {
  const [editing, setEditing] = useState(false);
  const t = useT();
  const [expiry, setExpiry] = useState(item.expiry ?? "");
  const [remaining, setRemaining] = useState(item.quantityRemaining !== undefined ? String(item.quantityRemaining) : "");
  const unit = item.quantityUnit ?? (item.formulation === "tablet" ? "tablet" : "ml");
  const unitLabel = unit === "tablet" ? t("tablets", "गोली") : t("ml", "मि.ली.");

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
          {t("Expiry", "एक्सपायरी")}
          <input
            type="month"
            value={expiry}
            onChange={(e) => setExpiry(e.target.value)}
            className="rounded-lg border border-white/15 bg-black/30 px-1.5 py-0.5 text-slate-100"
          />
        </label>
        <label className="flex flex-col text-slate-400">
          {t("Amount left", "कितनी बची")} ({unitLabel})
          <input
            type="number"
            min={0}
            step="any"
            value={remaining}
            onChange={(e) => setRemaining(e.target.value)}
            className="w-20 rounded-lg border border-white/15 bg-black/30 px-1.5 py-0.5 text-slate-100"
          />
        </label>
        <button type="submit" className="rounded-lg border border-sky-500/50 bg-sky-500/15 px-2 py-0.5 text-sky-200">
          {t("Save", "सेव करें")}
        </button>
        <button type="button" onClick={() => setEditing(false)} className="px-1 text-slate-400">
          {t("Cancel", "रद्द करें")}
        </button>
      </form>
    );
  }

  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-slate-400">
      {item.expiry && <span>{t(`Expires ${item.expiry}`, `एक्सपायरी ${item.expiry}`)}</span>}
      {item.quantityRemaining !== undefined && (
        <span>
          {item.expiry ? "· " : ""}
          {t(`${item.quantityRemaining} ${unitLabel} left`, `${item.quantityRemaining} ${unitLabel} बची`)}
        </span>
      )}
      {item.packSize !== undefined && (
        <button
          type="button"
          onClick={() => void onUpdateItem(item.productId, { quantityRemaining: item.packSize })}
          className="inline-flex items-center gap-0.5 text-sky-300 hover:text-sky-200"
          aria-label={t(`Restocked ${item.displayName}`, `${item.displayName} नई खरीदी`)}
        >
          <RefreshCw className="h-3 w-3" aria-hidden="true" />
          {t("Bought new", "नई खरीदी")}
        </button>
      )}
      <button type="button" onClick={() => setEditing(true)} className="text-slate-300 underline underline-offset-2">
        {item.expiry || item.quantityRemaining !== undefined ? t("Edit", "बदलें") : t("Add expiry and amount", "एक्सपायरी और मात्रा जोड़ें")}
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
  const lang = useLang();
  const t = useT();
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
      aria-label={t("Medicines at home", "घर की दवाएँ")}
      className="card"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <div>
          <h2 className="card-title">{t("Medicines at home", "घर की दवाएँ")}</h2>
          <p className="text-xs text-slate-400">{t("Shared with your partner. We warn you about mix-ups and expiry.", "आपके साथी के साथ साझा। गड़बड़ी और एक्सपायरी पर हम चेतावनी देते हैं।")}</p>
        </div>
        <span className="rounded-full bg-white/10 border border-white/15 px-2.5 py-0.5 text-[11px] font-medium text-slate-300">
          {items.length}
        </span>
      </div>

      {hazards.length > 0 && (
        <div className="mb-3 space-y-2" role="region" aria-label={t("Warnings about medicines at home", "घर की दवाओं के बारे में चेतावनी")}>
          {hazards.map((hazard) => (
            <div
              key={hazard.code}
              className={`rounded-2xl border px-3 py-2.5 text-xs ${
                hazard.severity === "HIGH"
                  ? "border-red-500/40 bg-red-500/10 text-red-200"
                  : "border-amber-500/40 bg-amber-500/10 text-amber-200"
              }`}
            >
              <div className="flex items-start gap-2">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <p className="leading-relaxed">{hazardText(hazard, items, lang)}</p>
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
              className="flex flex-col justify-between rounded-2xl border border-white/10 bg-black/20 p-3"
            >
              <div>
                <div className="flex items-start justify-between gap-2">
                  <h3 className="text-xs font-semibold text-slate-100 leading-snug">{item.displayName}</h3>
                  <span className="shrink-0 rounded-lg bg-white/10 px-1.5 py-0.5 text-[10px] text-slate-300">
                    {item.formulation === "tablet" ? t("Tablet", "गोली") : item.formulation === "drops" ? t("Drops", "ड्रॉप्स") : t("Syrup", "सिरप")}
                  </span>
                </div>
                <p className="mt-1 text-[11px] text-slate-400">{strengthText(item, lang)}</p>
                {item.source === "label" ? (
                  <span className="mt-1 inline-flex items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300">
                    <ShieldCheck className="h-3 w-3" aria-hidden="true" />
                    {t("Read from label", "लेबल से पढ़ी गई")}
                  </span>
                ) : (
                  <span className="mt-1 inline-block rounded-lg border border-amber-500/40 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300">
                    {t("Picked from list — check the strength on the bottle", "सूची से चुनी गई — बोतल पर ताकत जांचें")}
                  </span>
                )}
                <StockLine item={item} onUpdateItem={onUpdateItem} />
              </div>
              <div className="mt-3 flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => onCheckFromCabinet(item)}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl bg-white/10 hover:bg-emerald-600/90 border border-white/15 hover:border-emerald-500 px-2.5 py-1.5 text-xs font-medium text-slate-100 transition-colors"
                >
                  <Zap className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
                  {t("Check a dose", "खुराक जांचें")}
                </button>
                <button
                  type="button"
                  aria-label={t(`Remove ${item.displayName}`, `${item.displayName} हटाएँ`)}
                  onClick={() => onRemoveBottle(item.productId)}
                  className="inline-flex items-center justify-center rounded-xl border border-white/10 bg-white/5 p-1.5 text-slate-400 hover:border-red-500/40 hover:text-red-300"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <p className="rounded-2xl border border-dashed border-white/10 p-3 text-center text-xs text-slate-500">
          {t(
            "No medicines saved yet. Add the ones you keep at home so we can warn you about mix-ups.",
            "अभी कोई दवा सेव नहीं है। घर में रखी दवाएँ जोड़ें ताकि हम गड़बड़ी पर चेतावनी दे सकें।"
          )}
        </p>
      )}

      <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-white/10 pt-3">
        <button
          type="button"
          onClick={() => {
            setMode(mode === "scan" ? "none" : "scan");
            setScanMessage(null);
          }}
          className="inline-flex items-center gap-1 rounded-xl border border-sky-500/50 bg-sky-500/10 px-2.5 py-1 text-[11px] font-semibold text-sky-200 hover:bg-sky-500/20"
        >
          <Camera className="h-3.5 w-3.5" aria-hidden="true" />
          {t("Scan a medicine", "दवा स्कैन करें")}
        </button>
        <button
          type="button"
          onClick={() => {
            setMode(mode === "manual" ? "none" : "manual");
            setScanMessage(null);
          }}
          className="inline-flex items-center gap-1 rounded-xl border border-white/15 bg-white/10/70 px-2.5 py-1 text-[11px] font-medium text-slate-200 hover:border-slate-500"
        >
          <ListPlus className="h-3.5 w-3.5" aria-hidden="true" />
          {t("Choose from list", "सूची से चुनें")}
        </button>
      </div>

      {mode === "scan" && (
        <div className="mt-2 space-y-2 rounded-2xl border border-white/10 bg-black/30/60 p-3 text-xs" aria-label={t("Scan a medicine", "दवा स्कैन करें")}>
          <p className="text-slate-400">
            {t(
              "Photograph the part of the label that says what each ml or tablet contains.",
              "लेबल का वह हिस्सा फ़ोटो करें जहाँ लिखा है कि हर मि.ली. या गोली में क्या है।"
            )}
          </p>
          <div className="flex flex-wrap gap-1.5">
            <label className="inline-flex cursor-pointer items-center gap-1 rounded-xl border border-white/15 bg-white/10 px-3 py-1.5 font-medium text-slate-100 hover:border-sky-500/50">
              <Camera className="h-3.5 w-3.5" aria-hidden="true" />
              {scanning ? t("Reading the label...", "लेबल पढ़ा जा रहा है...") : t("Take photo", "फ़ोटो लें")}
              <input type="file" accept="image/*" capture="environment" className="sr-only" disabled={scanning} onChange={handleFile} />
            </label>
          </div>
          {scanMessage && (
            <p role="status" className="rounded-xl border border-white/15 bg-white/5 px-2.5 py-1.5 text-slate-200">
              {scanMessage}
            </p>
          )}
        </div>
      )}

      {mode === "manual" && (
        <div className="mt-2 space-y-2 rounded-2xl border border-amber-500/30 bg-amber-500/5 p-3 text-xs">
          <p className="text-amber-200/90">
            {t(
              "Make sure the name and strength match what is printed on your bottle or strip.",
              "पक्का करें कि नाम और ताकत आपकी बोतल या पत्ते पर लिखे से मिलते हैं।"
            )}
          </p>
          <CatalogSearch
            label={t("Search medicines", "दवा खोजें")}
            placeholder={t("e.g. calpol 120, ibugesic", "जैसे calpol 120, ibugesic")}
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
