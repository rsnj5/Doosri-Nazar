import { BellRing, Check, Clock, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { PushToggle } from "./PushToggle";
import { prettyIngredient } from "../friendly";
import type { CabinetItem, LedgerResponse, ProposedUnit, Reminder, ReminderInput } from "../types";

interface ReminderPanelProps {
  ledger: LedgerResponse | null;
  cabinetItems: CabinetItem[];
  caregiverId: string;
  onCreate: (input: ReminderInput) => Promise<string | null>;
  /** "Given" runs the safety check first; the reminder closes only after the dose is logged. */
  onGiven: (reminder: Reminder) => void;
  onSkip: (reminder: Reminder) => Promise<void>;
  message: string | null;
  /** Set when signed in to the live API: offers phone notifications for this family. */
  pushFamilyId?: string;
}

function toLocalInput(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatTime(iso: string): string {
  return new Date(iso).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" });
}

export function ReminderPanel({ ledger, cabinetItems, caregiverId, onCreate, onGiven, onSkip, message, pushFamilyId }: ReminderPanelProps) {
  const reminders = ledger?.reminders ?? [];
  const pending = reminders.filter((r) => r.status === "pending");
  const resolved = reminders.filter((r) => r.status !== "pending").slice(-3);
  const nextEligible = ledger?.nextEligibleAt ?? {};

  const [productId, setProductId] = useState<string>("");
  const [amount, setAmount] = useState("5");
  const selected = cabinetItems.find((i) => i.productId === productId) ?? cabinetItems[0];
  const unit: ProposedUnit = selected?.formulation === "tablet" ? "tablet" : "ml";

  // Default the time to the earliest the minimum gap allows for this medicine (never earlier).
  const earliestMs = useMemo(() => {
    let earliest = Date.now() + 5 * 60 * 1000;
    for (const ing of selected?.ingredients ?? []) {
      const next = nextEligible[ing.name];
      if (next) earliest = Math.max(earliest, Date.parse(next));
    }
    return earliest;
  }, [selected, nextEligible]);
  const [dueLocal, setDueLocal] = useState<string>("");
  const dueValue = dueLocal || toLocalInput(earliestMs);

  // Browser notification when a pending reminder becomes due (while the app is open).
  const notified = useRef(new Set<string>());
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    for (const r of pending) {
      if (r.dueEpochSec * 1000 <= now && !notified.current.has(r.reminderId)) {
        notified.current.add(r.reminderId);
        if (typeof Notification !== "undefined" && Notification.permission === "granted") {
          new Notification("Medicine reminder", {
            body: `${r.displayName} ${r.proposedAmount} ${r.proposedUnit} is due. Check it in MatraGate before giving it.`,
            tag: `reminder-${r.reminderId}`, // same tag as the server push, so the phone shows one notification
          });
        }
      }
    }
  }, [pending, now]);

  const eligibleEntries = Object.entries(nextEligible).filter(([, v]) => v);

  return (
    <section aria-label="Dose reminders" className="rounded-2xl border border-slate-800 bg-slate-900/90 p-4 shadow-lg space-y-3">
      <div className="flex items-center gap-2">
        <BellRing className="h-4 w-4 text-sky-400" aria-hidden="true" />
        <h2 className="text-sm font-semibold text-slate-100">Reminders</h2>
      </div>

      {pushFamilyId && <PushToggle familyId={pushFamilyId} />}

      {eligibleEntries.length > 0 && (
        <div className="flex flex-wrap gap-2 text-[11px]">
          {eligibleEntries.map(([ingredient, at]) => {
            const ready = Date.parse(at as string) <= now;
            return (
              <span
                key={ingredient}
                className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 ${
                  ready ? "border-emerald-500/40 text-emerald-300" : "border-slate-700 text-slate-300"
                }`}
              >
                <Clock className="h-3 w-3" aria-hidden="true" />
                {prettyIngredient(ingredient)}: {ready ? "can be given again" : `wait until ${formatTime(at as string)}`}
              </span>
            );
          })}
        </div>
      )}

      {pending.length > 0 && (
        <ul className="space-y-1.5">
          {pending.map((r) => {
            const due = r.dueEpochSec * 1000 <= now;
            return (
              <li
                key={r.reminderId}
                className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs ${
                  due ? "border-amber-500/50 bg-amber-500/10" : "border-slate-800 bg-slate-950/70"
                }`}
              >
                <div className="text-slate-200">
                  <strong>{r.displayName}</strong> {r.proposedAmount} {r.proposedUnit} · {due ? "due now" : formatTime(r.dueAt)}
                  <span className="block text-[11px] text-slate-400">Set by {r.createdBy}</span>
                </div>
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    onClick={() => onGiven(r)}
                    className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 px-2.5 py-1 font-semibold text-white"
                  >
                    <Check className="h-3.5 w-3.5" aria-hidden="true" />
                    Given
                  </button>
                  <button
                    type="button"
                    onClick={() => void onSkip(r)}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2.5 py-1 text-slate-200 hover:bg-slate-800"
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                    Not given
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {resolved.length > 0 && (
        <ul className="space-y-0.5 text-[11px] text-slate-500">
          {resolved.map((r) => (
            <li key={r.reminderId}>
              {r.displayName} · {r.status === "given" ? "given" : "not given"} by {r.resolvedBy}
            </li>
          ))}
        </ul>
      )}

      {cabinetItems.length > 0 ? (
        <form
          className="flex flex-wrap items-end gap-2 text-[11px]"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!selected) return;
            if (typeof Notification !== "undefined" && Notification.permission === "default") {
              void Notification.requestPermission();
            }
            const err = await onCreate({
              dueAt: new Date(dueValue).toISOString(),
              proposedAmount: Number(amount),
              proposedUnit: unit,
              createdBy: caregiverId,
              cabinetProductId: selected.productId,
            });
            if (!err) setDueLocal("");
          }}
        >
          <label className="flex flex-col text-slate-400">
            Medicine
            <select
              value={selected?.productId ?? ""}
              onChange={(e) => {
                setProductId(e.target.value);
                setDueLocal("");
              }}
              className="max-w-[12rem] rounded border border-slate-700 bg-slate-950 px-1.5 py-1 text-slate-100"
            >
              {cabinetItems.map((i) => (
                <option key={i.productId} value={i.productId}>
                  {i.displayName}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col text-slate-400">
            Amount ({unit === "tablet" ? "tablets" : "ml"})
            <input
              type="number"
              min={0.1}
              step="any"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              className="w-20 rounded border border-slate-700 bg-slate-950 px-1.5 py-1 text-slate-100"
            />
          </label>
          <label className="flex flex-col text-slate-400">
            Remind at
            <input
              type="datetime-local"
              value={dueValue}
              onChange={(e) => setDueLocal(e.target.value)}
              className="rounded border border-slate-700 bg-slate-950 px-1.5 py-1 text-slate-100"
            />
          </label>
          <button type="submit" className="rounded-lg border border-sky-500/50 bg-sky-500/15 px-3 py-1.5 font-semibold text-sky-200">
            Set reminder
          </button>
        </form>
      ) : (
        <p className="text-[11px] text-slate-500">Save a medicine under "Medicines at home" to set a reminder.</p>
      )}

      <p className="text-[11px] text-slate-500">
        When a reminder is due, tap "Given" and the dose is checked again before it is logged.
      </p>

      {message && (
        <p role="status" className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-200">
          {message}
        </p>
      )}
    </section>
  );
}
