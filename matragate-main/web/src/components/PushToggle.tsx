import { Bell, BellOff } from "lucide-react";
import { useEffect, useState } from "react";
import { disablePush, enablePush, getPushState, updatePushLanguage, type PushState } from "../push";
import { ApiCommitError } from "../api";
import { friendlyError } from "../friendly";
import { useLang, useT } from "../i18n";

/** Lets a parent get next-dose reminders on their phone even when the app is closed (REQ-16). */
export function PushToggle({ familyId }: { familyId: string }) {
  const t = useT();
  const lang = useLang();
  const [state, setState] = useState<PushState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    void getPushState().then((s) => live && setState(s)).catch(() => live && setState("unsupported"));
    return () => {
      live = false;
    };
  }, []);

  // A language change also changes the language of the notifications this phone gets.
  useEffect(() => {
    if (state === "on") void updatePushLanguage(familyId, lang).catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lang]);

  if (state === null || state === "unsupported") return null;

  async function toggle() {
    setBusy(true);
    setError(null);
    try {
      if (state === "on") {
        await disablePush();
        setState("off");
      } else {
        await enablePush(familyId, lang);
        setState("on");
      }
    } catch (err) {
      setError(
        err instanceof ApiCommitError || err instanceof TypeError
          ? friendlyError(err, lang)
          : t("Could not change phone notifications.", "फ़ोन की सूचनाएँ नहीं बदल पाईं।")
      );
      setState(await getPushState().catch(() => "off" as PushState));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="rounded-2xl border border-white/10 bg-black/20 px-3 py-2 text-xs text-slate-300 space-y-1">
      {state === "needs-home-screen" && (
        <p>
          {t(
            "On iPhone, add Doosri Nazar to your Home Screen first (Share → Add to Home Screen), then open it from there to turn on reminder notifications.",
            "iPhone पर पहले दूसरी नज़र को होम स्क्रीन पर जोड़ें (Share → Add to Home Screen), फिर वहीं से खोलकर रिमाइंडर सूचनाएँ चालू करें।"
          )}
        </p>
      )}
      {state === "blocked" && <p>{t("Notifications are blocked for this site. Allow them in your phone's settings to get reminders.", "इस साइट के लिए सूचनाएँ बंद हैं। रिमाइंडर पाने के लिए फ़ोन की सेटिंग में चालू करें।")}</p>}
      {(state === "on" || state === "off") && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span>
            {state === "on"
              ? t(
                  "This phone gets a notification when a reminder is due or your partner logs a dose, even if the app is closed.",
                  "रिमाइंडर का समय होने पर या साथी के खुराक दर्ज करने पर इस फ़ोन पर सूचना आएगी, ऐप बंद हो तब भी।"
                )
              : t(
                  "Get a notification on this phone when a reminder is due or your partner logs a dose.",
                  "रिमाइंडर का समय होने पर या साथी के खुराक दर्ज करने पर इस फ़ोन पर सूचना पाएँ।"
                )}
          </span>
          <button
            type="button"
            disabled={busy}
            onClick={() => void toggle()}
            className="inline-flex items-center gap-1 rounded-xl border border-sky-500/50 px-2.5 py-1 font-semibold text-sky-200 hover:bg-sky-500/10 disabled:opacity-50"
          >
            {state === "on" ? <BellOff className="h-3.5 w-3.5" aria-hidden="true" /> : <Bell className="h-3.5 w-3.5" aria-hidden="true" />}
            {state === "on" ? t("Turn off phone notifications", "फ़ोन सूचनाएँ बंद करें") : t("Turn on phone notifications", "फ़ोन सूचनाएँ चालू करें")}
          </button>
        </div>
      )}
      {error && <p role="alert" className="text-rose-300">{error}</p>}
    </div>
  );
}
