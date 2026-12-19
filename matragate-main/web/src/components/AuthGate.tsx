import { LogIn, Users } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { acceptInvite, createFamily, getMe, type MeResponse } from "../api";
import {
  AuthError,
  completeGoogleSignIn,
  confirmSignUp,
  GOOGLE_ENABLED,
  isSignedIn,
  isSignInReturn,
  NATIVE_REDIRECT,
  resendCode,
  signIn,
  signOutEverywhere,
  signUp,
  startGoogleSignIn,
} from "../auth";

type Step = "signIn" | "signUp" | "confirm";

const INVITE_KEY = "matragate.pendingInvite";

/** The invite code from the link; kept across the Google sign-in round trip. */
function inviteFromUrl(): string | null {
  const fromUrl = new URL(window.location.href).searchParams.get("invite");
  const code = fromUrl ?? localStorage.getItem(INVITE_KEY);
  if (!code || !/^[A-Za-z0-9]{6,20}$/.test(code)) return null;
  localStorage.setItem(INVITE_KEY, code.toUpperCase());
  return code.toUpperCase();
}

function clearInviteFromUrl(): void {
  localStorage.removeItem(INVITE_KEY);
  const url = new URL(window.location.href);
  url.searchParams.delete("invite");
  window.history.replaceState(null, "", url.toString());
}

function clearSignInReturnFromUrl(): void {
  const url = new URL(window.location.href);
  for (const k of ["code", "state", "error", "error_description"]) url.searchParams.delete(k);
  window.history.replaceState(null, "", url.toString());
}

function GoogleIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-4 w-4" aria-hidden="true">
      <path fill="#EA4335" d="M12 10.2v3.9h5.5c-.2 1.3-1.6 3.8-5.5 3.8-3.3 0-6-2.7-6-6.1s2.7-6.1 6-6.1c1.9 0 3.1.8 3.8 1.5l2.6-2.5C16.8 3.2 14.6 2.2 12 2.2 6.6 2.2 2.2 6.6 2.2 12s4.4 9.8 9.8 9.8c5.7 0 9.4-4 9.4-9.6 0-.6-.1-1.1-.2-1.6H12z" />
    </svg>
  );
}

const inputClass =
  "w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:border-sky-500 focus:outline-none";
const buttonClass =
  "w-full rounded-lg bg-sky-600 hover:bg-sky-500 disabled:opacity-60 px-3 py-2 text-sm font-semibold text-white";

/**
 * Live-AWS only: sign in, then make sure the parent belongs to a family (create one, or join
 * with the partner's one-time invite) before showing the app for that family.
 */
export function AuthGate({ children }: { children: (familyId: string, onSignOut: () => void) => ReactNode }) {
  const [signedIn, setSignedIn] = useState(isSignedIn());
  const [step, setStep] = useState<Step>("signIn");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [me, setMe] = useState<MeResponse | null>(null);
  const [familyId, setFamilyId] = useState<string | null>(null);
  const [inviteCode, setInviteCode] = useState(inviteFromUrl() ?? "");

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setMessage(null);
    try {
      await fn();
    } catch (err) {
      setMessage(err instanceof AuthError || err instanceof Error ? err.message : "Something went wrong.");
    } finally {
      setBusy(false);
    }
  };

  const loadFamilies = useCallback(async () => {
    const pending = inviteFromUrl();
    if (pending) {
      try {
        const joined = await acceptInvite(pending);
        setMessage("You joined your partner's family.");
        clearInviteFromUrl();
        setFamilyId(joined.familyId);
      } catch (err) {
        setMessage(err instanceof Error ? err.message : "That invite could not be used.");
        clearInviteFromUrl();
      }
    }
    const profile = await getMe();
    setMe(profile);
    const wanted = new URL(window.location.href).searchParams.get("family");
    const match = profile.families.find((f) => f.familyId === wanted) ?? profile.families[0];
    if (match) setFamilyId((current) => current ?? match.familyId);
  }, []);

  useEffect(() => {
    if (signedIn) void run(loadFamilies);
  }, [signedIn, loadFamilies]);

  // Google sign-in coming back: as a page load on the web, as an app link on Android.
  useEffect(() => {
    const finish = (url: string) =>
      void run(async () => {
        await completeGoogleSignIn(url);
        setSignedIn(true);
      });
    if (isSignInReturn(window.location.href)) {
      const url = window.location.href;
      clearSignInReturnFromUrl();
      finish(url);
    }
    let remove: (() => void) | undefined;
    const cap = (globalThis as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
    if (cap?.isNativePlatform?.()) {
      void (async () => {
        const [{ App: CapApp }, { Browser }] = await Promise.all([import("@capacitor/app"), import("@capacitor/browser")]);
        const handle = await CapApp.addListener("appUrlOpen", ({ url }) => {
          if (!url.startsWith(NATIVE_REDIRECT)) return;
          void Browser.close().catch(() => undefined);
          if (isSignInReturn(url)) finish(url);
        });
        remove = () => void handle.remove();
      })();
    }
    return () => remove?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleSignOut = () => {
    setSignedIn(false);
    setMe(null);
    setFamilyId(null);
    void signOutEverywhere();
  };

  if (signedIn && familyId) return <>{children(familyId, handleSignOut)}</>;

  const card = (body: ReactNode) => (
    <div className="min-h-screen bg-[#0B1120] text-slate-100 flex items-center justify-center px-4">
      <section className="w-full max-w-sm rounded-2xl border border-slate-800 bg-slate-900/95 p-5 space-y-3 shadow-xl">
        <h1 className="text-lg font-bold">MatraGate</h1>
        <p className="text-xs text-slate-400">
          Double-check your child's medicine doses with your partner. Not medical advice — when unsure, ask a doctor
          or pharmacist.
        </p>
        {body}
        {message && (
          <p role="status" className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-200">
            {message}
          </p>
        )}
      </section>
    </div>
  );

  if (signedIn) {
    if (!me) return card(<p className="text-sm text-slate-300">Loading your family…</p>);
    return card(
      <div className="space-y-4">
        <p className="text-sm text-slate-300">
          Signed in as <strong>{me.email}</strong>. Start your family, or join your partner's.
        </p>
        <button
          type="button"
          disabled={busy}
          className={buttonClass}
          onClick={() =>
            void run(async () => {
              const fam = await createFamily();
              setFamilyId(fam.familyId);
            })
          }
        >
          <Users className="mr-1 inline h-4 w-4" aria-hidden="true" />
          Start our family
        </button>
        <form
          className="space-y-2"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            void run(async () => {
              const joined = await acceptInvite(inviteCode);
              setFamilyId(joined.familyId);
            });
          }}
        >
          <label className="block text-xs text-slate-400">
            Or type the invite code your partner sent you
            <input
              className={`${inputClass} mt-1 uppercase tracking-widest`}
              value={inviteCode}
              onChange={(e) => setInviteCode(e.target.value)}
              placeholder="ABCD234XYZ"
              autoComplete="off"
            />
          </label>
          <button type="submit" disabled={busy || inviteCode.trim().length < 6} className={buttonClass}>
            Join family
          </button>
        </form>
        <button type="button" onClick={handleSignOut} className="text-xs text-slate-400 underline">
          Log out
        </button>
      </div>
    );
  }

  if (step === "confirm") {
    return card(
      <form
        className="space-y-2"
        onSubmit={(e) => {
          e.preventDefault();
          void run(async () => {
            await confirmSignUp(email, code);
            await signIn(email, password);
            setSignedIn(true);
          });
        }}
      >
        <p className="text-sm text-slate-300">We emailed a code to {email}.</p>
        <input className={inputClass} value={code} onChange={(e) => setCode(e.target.value)} placeholder="Code" inputMode="numeric" autoComplete="one-time-code" />
        <button type="submit" disabled={busy} className={buttonClass}>
          Confirm
        </button>
        <button type="button" className="text-xs text-slate-400 underline" onClick={() => void run(() => resendCode(email))}>
          Send the code again
        </button>
      </form>
    );
  }

  const isSignUp = step === "signUp";
  return card(
    <form
      className="space-y-2"
      onSubmit={(e) => {
        e.preventDefault();
        void run(async () => {
          if (isSignUp) {
            await signUp(email, password);
            setStep("confirm");
          } else {
            try {
              await signIn(email, password);
              setSignedIn(true);
            } catch (err) {
              if (err instanceof AuthError && err.code === "UserNotConfirmedException") setStep("confirm");
              throw err;
            }
          }
        });
      }}
    >
      {inviteCode && (
        <p className="rounded-lg border border-sky-500/40 bg-sky-500/10 px-3 py-2 text-xs text-sky-200">
          Your partner invited you. Sign in or create an account to join.
        </p>
      )}
      {GOOGLE_ENABLED && (
        <>
          <button
            type="button"
            disabled={busy}
            onClick={() => void run(startGoogleSignIn)}
            className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-white hover:bg-slate-100 disabled:opacity-60 px-3 py-2 text-sm font-semibold text-slate-900"
          >
            <GoogleIcon />
            Continue with Google
          </button>
          <div className="flex items-center gap-2 text-[11px] text-slate-500">
            <span className="h-px flex-1 bg-slate-800" />
            or use email
            <span className="h-px flex-1 bg-slate-800" />
          </div>
        </>
      )}
      <input className={inputClass} type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="Email" autoComplete="email" required />
      <input
        className={inputClass}
        type="password"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        placeholder="Password"
        autoComplete={isSignUp ? "new-password" : "current-password"}
        required
      />
      <button type="submit" disabled={busy} className={buttonClass}>
        <LogIn className="mr-1 inline h-4 w-4" aria-hidden="true" />
        {isSignUp ? "Create account" : "Sign in"}
      </button>
      <button type="button" className="text-xs text-slate-400 underline" onClick={() => setStep(isSignUp ? "signIn" : "signUp")}>
        {isSignUp ? "I already have an account" : "New here? Create an account"}
      </button>
    </form>
  );
}
