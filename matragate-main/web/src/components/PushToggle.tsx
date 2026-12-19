import { Bell, BellOff } from "lucide-react";
import { useEffect, useState } from "react";
import { disablePush, enablePush, getPushState, type PushState } from "../push";

/** Lets a parent get next-dose reminders on their phone even when the app is closed (REQ-16). */
export function PushToggle({ familyId }: { familyId: string }) {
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

  if (state === null || state === "unsupported") return null;

  async function toggle() {
    setBusy(true);
    setError(null);
    try {
      if (state === "on") {
        await disablePush();
        setState("off");
      } else {
        await enablePush(familyId);
        setState("on");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not change phone notifications.");
      setState(await getPushState().catch(() => "off" as PushState));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="rounded-xl border border-slate-800 bg-slate-950/70 px-3 py-2 text-xs text-slate-300 space-y-1">
      {state === "needs-home-screen" && (
        <p>On iPhone, add MatraGate to your Home Screen first (Share → Add to Home Screen), then open it from there to turn on reminder notifications.</p>
      )}
      {state === "blocked" && <p>Notifications are blocked for this site. Allow them in your phone's settings to get reminders.</p>}
      {(state === "on" || state === "off") && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span>
            {state === "on"
              ? "This phone gets a notification when a reminder is due or your partner logs a dose, even if the app is closed."
              : "Get a notification on this phone when a reminder is due or your partner logs a dose."}
          </span>
          <button
            type="button"
            disabled={busy}
            onClick={() => void toggle()}
            className="inline-flex items-center gap-1 rounded-lg border border-sky-500/50 px-2.5 py-1 font-semibold text-sky-200 hover:bg-sky-500/10 disabled:opacity-50"
          >
            {state === "on" ? <BellOff className="h-3.5 w-3.5" aria-hidden="true" /> : <Bell className="h-3.5 w-3.5" aria-hidden="true" />}
            {state === "on" ? "Turn off phone notifications" : "Turn on phone notifications"}
          </button>
        </div>
      )}
      {error && <p role="alert" className="text-rose-300">{error}</p>}
    </div>
  );
}
