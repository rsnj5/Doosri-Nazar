import { AlarmClock, BellPlus, X } from "lucide-react";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { clockTime, useLang, useT } from "../i18n";
import type { ProposedUnit } from "../types";

export { clockTime };

export interface ReminderProblem {
  message: string;
  /** The first time the dose would pass, when the problem is only the time. */
  earliestAt?: string;
}

interface ReminderComposerProps {
  title: string;
  subtitle?: string;
  medicineName: string;
  unit: ProposedUnit;
  defaultAmount: number;
  /** Earliest time the medicine allows (ms), if a gap applies. */
  earliestMs?: number | null;
  /** Returns null when the reminder was set, otherwise what was wrong. */
  onSubmit: (amount: number, dueIso: string) => Promise<ReminderProblem | null>;
  onDismiss: () => void;
}

const FIVE_MIN = 5 * 60 * 1000;

function roundUp(ms: number): number {
  return Math.ceil(ms / FIVE_MIN) * FIVE_MIN;
}

function toLocalInput(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * A small inline card for setting a checked reminder. It sits under whatever the parent was
 * looking at (a verdict, a reminder they just closed), so nothing is covered up.
 */
export function ReminderComposer({
  title,
  subtitle,
  medicineName,
  unit,
  defaultAmount,
  earliestMs,
  onSubmit,
  onDismiss,
}: ReminderComposerProps) {
  const lang = useLang();
  const t = useT();
  const [now] = useState(() => Date.now());
  const options = useMemo(() => {
    const floor = Math.max(now + FIVE_MIN, earliestMs ?? 0);
    const out: { label: string; ms: number }[] = [];
    if (earliestMs && earliestMs > now + FIVE_MIN) out.push({ label: `${t("Earliest", "सबसे पहले")} · ${clockTime(roundUp(earliestMs), lang)}`, ms: roundUp(earliestMs) });
    for (const h of [1, 4, 6, 8]) {
      const ms = roundUp(now + h * 3600 * 1000);
      if (ms >= floor - 60_000 && !out.some((o) => Math.abs(o.ms - ms) < 20 * 60 * 1000)) {
        out.push({ label: `${t(`In ${h} h`, `${h} घंटे बाद`)} · ${clockTime(ms, lang)}`, ms });
      }
    }
    return out.slice(0, 4);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [earliestMs, now, lang]);

  const [dueMs, setDueMs] = useState<number>(() => options[0]?.ms ?? roundUp(now + 4 * 3600 * 1000));
  const [custom, setCustom] = useState(false);
  const [touched, setTouched] = useState(false);
  // The earliest time can arrive a moment later (after a dose is logged); follow it until the parent picks.
  useEffect(() => {
    if (!touched && options[0]) setDueMs(options[0].ms);
  }, [options, touched]);
  const [amount, setAmount] = useState(String(defaultAmount));
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<ReminderProblem | null>(null);

  const submit = async (e?: FormEvent, at = dueMs) => {
    e?.preventDefault();
    const amt = Number(amount);
    if (!(amt > 0)) {
      setProblem({ message: t("Enter an amount greater than zero.", "शून्य से ज़्यादा मात्रा लिखें।") });
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      setProblem(await onSubmit(amt, new Date(at).toISOString()));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      onSubmit={submit}
      aria-label={t("Set a reminder", "रिमाइंडर लगाएँ")}
      className="animate-rise rounded-3xl border border-indigo-400/30 bg-gradient-to-br from-indigo-500/15 via-sky-500/10 to-transparent p-4 space-y-3"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl bg-indigo-500/25 text-indigo-200">
            <AlarmClock className="h-5 w-5" aria-hidden="true" />
          </div>
          <div>
            <h3 className="text-sm font-semibold text-white">{title}</h3>
            <p className="text-xs text-slate-300">
              {subtitle ?? `${medicineName}. ${t("We check the dose for that time before saving it.", "सेव करने से पहले हम उस समय के लिए खुराक जांचते हैं।")}`}
            </p>
          </div>
        </div>
        <button type="button" onClick={onDismiss} aria-label={t("Not now", "अभी नहीं")} className="rounded-full p-1.5 text-slate-400 hover:bg-white/10 hover:text-white">
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      <div className="flex flex-wrap gap-2" role="group" aria-label={t("When", "कब")}>
        {options.map((o) => (
          <button
            key={o.ms}
            type="button"
            onClick={() => {
              setCustom(false);
              setTouched(true);
              setDueMs(o.ms);
            }}
            className={`chip ${!custom && dueMs === o.ms ? "chip-on" : ""}`}
          >
            {o.label}
          </button>
        ))}
        <button
          type="button"
          onClick={() => {
            setCustom(true);
            setTouched(true);
          }}
          className={`chip ${custom ? "chip-on" : ""}`}
        >
          {t("Pick a time", "समय चुनें")}
        </button>
      </div>

      <div className="flex flex-wrap items-end gap-3">
        {custom && (
          <label className="flex-1 min-w-[12rem] text-xs text-slate-400">
            {t("Time", "समय")}
            <input
              type="datetime-local"
              aria-label={t("Reminder time", "रिमाइंडर का समय")}
              value={toLocalInput(dueMs)}
              onChange={(e) => {
                const ms = new Date(e.target.value).getTime();
                if (Number.isFinite(ms)) setDueMs(ms);
              }}
              className="field mt-1"
            />
          </label>
        )}
        <label className="text-xs text-slate-400">
          {t("Dose", "खुराक")} ({unit === "tablet" ? t("tablets", "गोली") : t("ml", "मि.ली.")})
          <input
            type="number"
            aria-label={t("Reminder dose", "रिमाइंडर की खुराक")}
            min={0.1}
            step="any"
            inputMode="decimal"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            className="field mt-1 w-24 tabular-nums"
          />
        </label>
        <button type="submit" disabled={busy} className="btn-accent flex-1 min-w-[9rem]">
          <BellPlus className="h-4 w-4" aria-hidden="true" />
          {busy ? t("Checking...", "जांच हो रही है...") : t("Set reminder", "रिमाइंडर लगाएँ")}
        </button>
      </div>

      {problem && (
        <div role="alert" className="notice border-rose-400/40 bg-rose-500/10 text-rose-100 space-y-2">
          <p>{problem.message}</p>
          {problem.earliestAt && (
            <button
              type="button"
              className="btn-small border-rose-300/40"
              onClick={() => {
                const ms = roundUp(Date.parse(problem.earliestAt!));
                setCustom(true);
                setTouched(true);
                setDueMs(ms);
                void submit(undefined, ms);
              }}
            >
              {t(`Remind me at ${clockTime(roundUp(Date.parse(problem.earliestAt)), lang)} instead`, `${clockTime(roundUp(Date.parse(problem.earliestAt)), lang)} पर याद दिलाएँ`)}
            </button>
          )}
        </div>
      )}
    </form>
  );
}
