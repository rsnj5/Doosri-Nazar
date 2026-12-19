import { LogIn, Users } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { acceptInvite, createFamily, getMe, type MeResponse } from "../api";
import { AuthError, confirmSignUp, isSignedIn, resendCode, signIn, signOut, signUp } from "../auth";

type Step = "signIn" | "signUp" | "confirm";

function inviteFromUrl(): string | null {
  const code = new URL(window.location.href).searchParams.get("invite");
  return code && /^[A-Za-z0-9]{6,20}$/.test(code) ? code.toUpperCase() : null;
}

function clearInviteFromUrl(): void {
  const url = new URL(window.location.href);
  url.searchParams.delete("invite");
  window.history.replaceState(null, "", url.toString());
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

  const handleSignOut = () => {
    signOut();
    setSignedIn(false);
    setMe(null);
    setFamilyId(null);
  };

  if (signedIn && familyId) return <>{children(familyId, handleSignOut)}</>;

  const card = (body: ReactNode) => (
    <div className="min-h-screen bg-[#0B1120] text-slate-100 flex items-center justify-center px-4">
      <section className="w-full max-w-sm rounded-2xl border border-slate-800 bg-slate-900/95 p-5 space-y-3 shadow-xl">
        <h1 className="text-lg font-bold">MatraGate</h1>
        <p className="text-xs text-slate-400">
          Safety double-check tool only — NOT medical advice. Always confirm with a doctor or pharmacist.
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
          Signed in as <strong>{me.email}</strong>. Set up your family to start.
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
          Create our family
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
            Or join with the invite code from your partner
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
          Sign out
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
