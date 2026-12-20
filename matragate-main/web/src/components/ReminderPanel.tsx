import { BellRing, Check, CheckCircle2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { PushToggle } from "./PushToggle";
import { ReminderComposer, clockTime, type ReminderProblem } from "./ReminderComposer";
import { amountText, caregiverName, reminderAlertText, tr, useLang, useT } from "../i18n";
import type { LanguageCode } from "../types";
import type { AlertState } from "../native";
import type { LedgerResponse, Reminder } from "../types";

interface ReminderPanelProps {
  ledger: LedgerResponse;
  childName: string;
  /** Logs the planned dose (it was checked when the reminder was set). */
  onGiven: (reminder: Reminder) => Promise<ReminderProblem | null>;
  onSkip: (reminder: Reminder) => Promise<string | null>;
  /** Sets the next reminder for the same medicine. */
  onCreateNext: (reminder: Reminder, amount: number, dueIso: string) => Promise<ReminderProblem | null>;
  /** Earliest time a medicine may be given again (ms), from the latest ledger. */
  earliestFor: (cabinetProductId?: string) => number | null;
  /** Set when signed in to the live API on a browser: offers web push. */
  pushFamilyId?: string;
  /** Android app: whether reminders ring on this phone. */
  alertState?: AlertState;
  onEnableAlerts?: () => void;
}

function dueLabel(dueMs: number, now: number, lang: LanguageCode): string {
  const mins = Math.round((dueMs - now) / 60000);
  if (mins <= 0) return tr(lang, "Due now", "अभी देनी है");
  const at = clockTime(dueMs, lang);
  if (mins < 60) return tr(lang, `In ${mins} min · ${at}`, `${mins} मिनट बाद · ${at}`);
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return tr(lang, `In ${h} h${m ? ` ${m} min` : ""} · ${at}`, `${h} घंटे${m ? ` ${m} मिनट` : ""} बाद · ${at}`);
}

export function ReminderPanel({
  ledger,
  childName,
  onGiven,
  onSkip,
  onCreateNext,
  earliestFor,
  pushFamilyId,
  alertState,
  onEnableAlerts,
}: ReminderPanelProps) {
  const reminders = ledger.reminders ?? [];
  const pending = reminders.filter((r) => r.status === "pending");
  const resolved = reminders.filter((r) => r.status !== "pending").slice(-3).reverse();
  const lang = useLang();
  const t = useT();

  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);

  const [busyId, setBusyId] = useState<string | null>(null);
  const [problems, setProblems] = useState<Record<string, ReminderProblem>>({});
  const [done, setDone] = useState<{ reminder: Reminder; given: boolean } | null>(null);
  const [nextSet, setNextSet] = useState<string | null>(null);

  // Browser notification when a reminder becomes due while the website is open.
  const notified = useRef(new Set<string>());
  useEffect(() => {
    for (const r of pending) {
      if (r.dueEpochSec * 1000 <= now && !notified.current.has(r.reminderId)) {
        notified.current.add(r.reminderId);
        if (typeof Notification !== "undefined" && Notification.permission === "granted") {
          const text = reminderAlertText(childName, r.displayName, r.proposedAmount, r.proposedUnit, lang);
          new Notification(text.title, {
            body: text.body,
            tag: `reminder-${r.reminderId}`, // same tag as the server push, so the phone shows one
          });
        }
      }
    }
  }, [pending, now, childName, lang]);

  const resolve = async (r: Reminder, given: boolean) => {
    setBusyId(r.reminderId);
    setNextSet(null);
    setProblems(({ [r.reminderId]: _drop, ...rest }) => rest);
    try {
      if (given) {
        const problem = await onGiven(r);
        if (problem) {
          setProblems((p) => ({ ...p, [r.reminderId]: problem }));
          return;
        }
      } else {
        const msg = await onSkip(r);
        if (msg) {
          setProblems((p) => ({ ...p, [r.reminderId]: { message: msg } }));
          return;
        }
      }
      setDone({ reminder: r, given });
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section aria-label={t("Dose reminders", "खुराक रिमाइंडर")} className="card space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-2xl bg-indigo-500/20 text-indigo-200">
            <BellRing className="h-5 w-5" aria-hidden="true" />
          </div>
          <div>
            <h2 className="card-title">{t("Upcoming doses", "आने वाली खुराक")}</h2>
            <p className="card-sub">{childName ? t(`Reminders for ${childName}`, `${childName} के रिमाइंडर`) : t("Reminders", "रिमाइंडर")}</p>
          </div>
        </div>
      </div>

      {alertState === "blocked" && onEnableAlerts && (
        <div className="notice border-amber-400/40 bg-amber-500/10 text-amber-100 flex flex-wrap items-center justify-between gap-2">
          <span>{t("Allow notifications so reminders ring on this phone.", "सूचनाएँ चालू करें ताकि रिमाइंडर इस फ़ोन पर बजें।")}</span>
          <button type="button" className="btn-small" onClick={onEnableAlerts}>
            {t("Allow", "चालू करें")}
          </button>
        </div>
      )}
      {alertState === "on" && pending.length > 0 && (
        <p className="text-[11px] text-slate-400">{t("This phone will ring when each dose is due.", "हर खुराक के समय यह फ़ोन बजेगा।")}</p>
      )}
      {pushFamilyId && <PushToggle familyId={pushFamilyId} />}

      {pending.length > 0 ? (
        <ul className="space-y-2">
          {pending.map((r) => {
            const dueMs = r.dueEpochSec * 1000;
            const due = dueMs <= now;
            const problem = problems[r.reminderId];
            return (
              <li
                key={r.reminderId}
                className={`animate-rise rounded-2xl border p-3 ${
                  due ? "border-amber-400/50 bg-amber-400/10" : "border-white/10 bg-black/20"
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-white">
                      {r.displayName} · {amountText(r.proposedAmount, r.proposedUnit, lang)}
                    </div>
                    <div className={`text-xs ${due ? "text-amber-200 font-semibold" : "text-slate-400"}`}>
                      {dueLabel(dueMs, now, lang)} · {t(`set by ${r.createdBy}`, `${caregiverName(r.createdBy, "hi")} ने लगाया`)}
                    </div>
                  </div>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      disabled={busyId === r.reminderId}
                      onClick={() => void resolve(r, true)}
                      className="btn-primary px-3.5 py-2"
                    >
                      <Check className="h-4 w-4" aria-hidden="true" />
                      {t("Given", "दे दी")}
                    </button>
                    <button
                      type="button"
                      disabled={busyId === r.reminderId}
                      onClick={() => void resolve(r, false)}
                      className="btn-ghost px-3 py-2"
                    >
                      <X className="h-4 w-4" aria-hidden="true" />
                      {t("Not given", "नहीं दी")}
                    </button>
                  </div>
                </div>
                {problem && (
                  <div role="alert" className="notice mt-2 border-rose-400/40 bg-rose-500/10 text-rose-100">
                    {problem.message}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        !done && (
          <p className="rounded-2xl border border-dashed border-white/10 px-3 py-4 text-center text-xs text-slate-400">
            {t(
              "No reminders yet. Check a dose, and you can set a reminder for the next one right there.",
              "अभी कोई रिमाइंडर नहीं है। खुराक जांचें, वहीं अगली खुराक का रिमाइंडर लगा सकते हैं।"
            )}
          </p>
        )
      )}

      {done && (
        <div className="space-y-2">
          <p role="status" className="animate-pop flex items-center gap-2 text-sm text-emerald-200">
            <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
            {done.given
              ? t(`${done.reminder.displayName} logged as given.`, `${done.reminder.displayName} दी गई, दर्ज हो गया।`)
              : t(`${done.reminder.displayName} marked as not given.`, `${done.reminder.displayName} नहीं दी गई, दर्ज हो गया।`)}
            {nextSet && ` ${nextSet}`}
          </p>
          {!nextSet && done.reminder.cabinetProductId && (
            <ReminderComposer
              key={done.reminder.reminderId}
              title={t("Set the next reminder?", "अगला रिमाइंडर लगाएँ?")}
              medicineName={done.reminder.displayName}
              unit={done.reminder.proposedUnit}
              defaultAmount={done.reminder.proposedAmount}
              earliestMs={earliestFor(done.reminder.cabinetProductId)}
              onSubmit={async (amount, dueIso) => {
                const problem = await onCreateNext(done.reminder, amount, dueIso);
                if (!problem) setNextSet(t(`Next reminder set for ${clockTime(Date.parse(dueIso), lang)}.`, `अगला रिमाइंडर ${clockTime(Date.parse(dueIso), lang)} के लिए लग गया।`));
                return problem;
              }}
              onDismiss={() => setDone(null)}
            />
          )}
        </div>
      )}


      {resolved.length > 0 && (
        <ul className="space-y-0.5 text-[11px] text-slate-500">
          {resolved.map((r) => (
            <li key={r.reminderId}>
              {r.displayName} ·{" "}
              {r.status === "given"
                ? t(`given by ${r.resolvedBy}`, `${caregiverName(r.resolvedBy, "hi")} ने दी`)
                : t(`not given by ${r.resolvedBy}`, `${caregiverName(r.resolvedBy, "hi")} ने नहीं दी`)}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
