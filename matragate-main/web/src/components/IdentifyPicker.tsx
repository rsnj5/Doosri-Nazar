import { Camera, Check, Search, X } from "lucide-react";
import { useEffect, useState } from "react";
import { searchCatalog } from "../api";
import { useT } from "../i18n";
import type { CatalogProduct, IdentificationCandidate } from "../types";

export interface PickedProduct {
  productId: string;
  displayName: string;
  composition: string;
  formulation: string;
  source: "cabinet" | "catalog";
}

/** Debounced, spelling-tolerant catalog search ("dollo 650" finds "Dolo 650"). */
export function CatalogSearch({
  onPick,
  placeholder,
  label,
}: {
  onPick: (product: CatalogProduct) => void;
  placeholder?: string;
  label?: string;
}) {
  const t = useT();
  placeholder ??= t("Type the name on the strip, e.g. dolo 650", "पत्ते पर लिखा नाम लिखें, जैसे dolo 650");
  label ??= t("Search medicines", "दवा खोजें");
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<CatalogProduct[]>([]);
  const [searched, setSearched] = useState(false);

  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) {
      setResults([]);
      setSearched(false);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      void searchCatalog(q)
        .then((res) => {
          if (!cancelled) {
            setResults(res);
            setSearched(true);
          }
        })
        .catch(() => {
          if (!cancelled) setResults([]);
        });
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query]);

  return (
    <div className="space-y-1.5">
      <label className="relative block">
        <span className="sr-only">{label}</span>
        <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
        <input
          type="search"
          aria-label={label}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={placeholder}
          className="w-full rounded-xl border border-white/15 bg-black/30 py-1.5 pl-8 pr-2 text-xs text-slate-100 placeholder:text-slate-500 focus:border-sky-500 focus:outline-none"
        />
      </label>
      {results.length > 0 && (
        <ul className="space-y-1" aria-label={t("Search results", "खोज के नतीजे")}>
          {results.map((p) => (
            <li key={p.productId}>
              <button
                type="button"
                onClick={() => onPick(p)}
                className="w-full rounded-xl border border-white/10 bg-black/20 px-2.5 py-1.5 text-left text-xs hover:border-sky-500/50"
              >
                <span className="font-semibold text-slate-100">{p.displayName}</span>
                <span className="block text-[11px] text-slate-400">{p.composition}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {searched && results.length === 0 && (
        <p className="text-[11px] text-slate-500">{t("No match. Check the spelling and the strength printed on the strip.", "कुछ नहीं मिला। स्पेलिंग और पत्ते पर लिखी ताकत जांचें।")}</p>
      )}
    </div>
  );
}

interface IdentifyPickerProps {
  candidates: IdentificationCandidate[];
  onConfirm: (picked: PickedProduct) => void;
  busy?: boolean;
}

/**
 * Shown when a cut strip or worn label cannot be read. The parent picks the medicine
 * (their own cabinet first), confirms the composition, and only then is the dose checked.
 * "Not sure" never guesses: it asks for a photo of the back of the strip or the box.
 */
export function IdentifyPicker({ candidates, onConfirm, busy = false }: IdentifyPickerProps) {
  const t = useT();
  const [pending, setPending] = useState<PickedProduct | null>(null);
  const [notSure, setNotSure] = useState(false);

  const cabinetFirst = candidates.filter((c) => c.source === "cabinet");
  const fromCatalog = candidates.filter((c) => c.source === "catalog");

  if (notSure) {
    return (
      <section
        aria-label={t("Identify medicine", "दवा पहचानें")}
        className="rounded-2xl border border-amber-500/40 bg-amber-500/10 p-4 text-xs text-amber-100 space-y-2"
      >
        <div className="flex items-center gap-2 font-semibold">
          <Camera className="h-4 w-4" aria-hidden="true" />
          {t("No dose check without knowing the medicine", "दवा पता हुए बिना खुराक जांच नहीं होगी")}
        </div>
        <p>
          {t(
            "We will not guess. Take a photo of the back of the strip (where the salt and mg are printed) or of the box, then scan again. If you still can't tell, ask a pharmacist.",
            "हम अंदाज़ा नहीं लगाएँगे। पत्ते के पीछे की (जहाँ साल्ट और मि.ग्रा. लिखा है) या डिब्बे की फ़ोटो लें, फिर से स्कैन करें। फिर भी पता न चले तो फार्मासिस्ट से पूछें।"
          )}
        </p>
        <button
          type="button"
          onClick={() => setNotSure(false)}
          className="rounded-xl border border-amber-500/40 px-2.5 py-1 font-medium hover:bg-amber-500/20"
        >
          {t("Back to the list", "सूची पर वापस")}
        </button>
      </section>
    );
  }

  return (
    <section
      aria-label={t("Identify medicine", "दवा पहचानें")}
      className="card space-y-3"
    >
      <div>
        <h2 className="card-title">{t("Which medicine is this?", "यह कौन सी दवा है?")}</h2>
        <p className="text-xs text-slate-400">
          {t(
            "The label could not be read. Pick it from your medicines at home or search by the name on the strip.",
            "लेबल पढ़ा नहीं जा सका। घर की दवाओं में से चुनें या पत्ते पर लिखे नाम से खोजें।"
          )}
        </p>
      </div>

      {pending ? (
        <div className="rounded-2xl border border-violet-500/40 bg-violet-500/10 p-3 text-xs space-y-2" role="alertdialog" aria-label={t("Confirm medicine", "दवा पक्की करें")}>
          <p className="text-slate-100">
            <strong>{pending.displayName}</strong>: {pending.composition}. <strong>{t("Is this right?", "क्या यह सही है?")}</strong>
          </p>
          <p className="text-[11px] text-slate-400">{t("Compare with the name and mg printed on the strip or box.", "पत्ते या डिब्बे पर लिखे नाम और मि.ग्रा. से मिलाएँ।")}</p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => onConfirm(pending)}
              className="inline-flex items-center gap-1 rounded-xl bg-gradient-to-r from-indigo-500 to-sky-400 disabled:opacity-60 px-3 py-1.5 font-semibold text-white"
            >
              <Check className="h-3.5 w-3.5" aria-hidden="true" />
              {t("Yes, check this dose", "हाँ, यह खुराक जांचें")}
            </button>
            <button
              type="button"
              onClick={() => setPending(null)}
              className="inline-flex items-center gap-1 rounded-xl border border-white/15 px-3 py-1.5 text-slate-200 hover:bg-white/10"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
              {t("No", "नहीं")}
            </button>
          </div>
        </div>
      ) : (
        <>
          {cabinetFirst.length > 0 && (
            <div className="space-y-1">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-sky-300">{t("In your medicines at home", "घर की दवाओं में")}</div>
              {cabinetFirst.map((c) => (
                <CandidateButton key={c.productId} candidate={c} onPick={setPending} />
              ))}
            </div>
          )}
          {fromCatalog.length > 0 && (
            <div className="space-y-1">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">{t("Possible matches", "हो सकती है")}</div>
              {fromCatalog.map((c) => (
                <CandidateButton key={c.productId} candidate={c} onPick={setPending} />
              ))}
            </div>
          )}
          <CatalogSearch
            onPick={(p) =>
              setPending({
                productId: p.productId,
                displayName: p.displayName,
                composition: p.composition,
                formulation: p.formulation,
                source: "catalog",
              })
            }
          />
          <button
            type="button"
            onClick={() => setNotSure(true)}
            className="text-xs font-medium text-amber-300 underline underline-offset-2 hover:text-amber-200"
          >
            {t("I'm not sure which medicine this is", "मुझे पक्का नहीं पता कि यह कौन सी दवा है")}
          </button>
        </>
      )}
    </section>
  );
}

function CandidateButton({
  candidate,
  onPick,
}: {
  candidate: IdentificationCandidate;
  onPick: (p: PickedProduct) => void;
}) {
  return (
    <button
      type="button"
      onClick={() => onPick({ ...candidate })}
      className="w-full rounded-xl border border-white/10 bg-black/20 px-2.5 py-1.5 text-left text-xs hover:border-violet-500/50"
    >
      <span className="font-semibold text-slate-100">{candidate.displayName}</span>
      <span className="block text-[11px] text-slate-400">{candidate.composition}</span>
    </button>
  );
}
