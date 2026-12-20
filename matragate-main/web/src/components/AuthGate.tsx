import { LogIn, Users } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { ApiCommitError, acceptInvite, createFamily, getMe, type MeResponse } from "../api";
import { friendlyError } from "../friendly";
import { APP_NAME, LanguageProvider, saveLanguage, storedLanguage, tr } from "../i18n";
import type { LanguageCode } from "../types";
import {
  AUTH_ERROR_HI,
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

const inputClass = "field";
const buttonClass = "btn-accent w-full";

/**
 * Live-AWS only: sign in, then make sure the parent belongs to a family (create one, or join
 * with the partner's one-time invite) before showing the app for that family.
 */
function errorText(err: unknown, lang: LanguageCode): string {
  if (err instanceof AuthError) return lang === "hi" ? (AUTH_ERROR_HI[err.code] ?? "साइन इन नहीं हो पाया। फिर कोशिश करें।") : err.message;
  if (err instanceof ApiCommitError || err instanceof TypeError) return friendlyError(err, lang);
  return tr(lang, "Something went wrong. Please try again.", "कुछ गड़बड़ हुई। फिर से कोशिश करें।");
}

export function AuthGate({ children }: { children: (familyId: string, onSignOut: () => void) => ReactNode }) {
  const [lang, setLang] = useState<LanguageCode>(storedLanguage);
  const t = (en: string, hi: string) => tr(lang, en, hi);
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
      setMessage(errorText(err, storedLanguage()));
    } finally {
      setBusy(false);
    }
  };

  const loadFamilies = useCallback(async () => {
    const pending = inviteFromUrl();
    if (pending) {
      try {
        const joined = await acceptInvite(pending);
        setMessage(tr(storedLanguage(), "You joined your partner's family.", "आप अपने साथी के परिवार में जुड़ गए।"));
        clearInviteFromUrl();
        setFamilyId(joined.familyId);
      } catch (err) {
        setMessage(
          err instanceof ApiCommitError
            ? friendlyError(err, storedLanguage())
            : tr(storedLanguage(), "That invite could not be used.", "यह आमंत्रण इस्तेमाल नहीं हो सका।")
        );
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

  if (signedIn && familyId) return <LanguageProvider lang={lang}>{children(familyId, handleSignOut)}</LanguageProvider>;

  const card = (body: ReactNode) => (
    <div className="min-h-screen text-slate-100 flex items-center justify-center px-4">
      <section className="card animate-rise w-full max-w-sm p-6 space-y-3">
        <div className="flex items-center justify-between gap-3 pb-1">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-gradient-to-br from-emerald-400 to-indigo-500 text-sm font-black text-white shadow-lg">
              {t("DN", "दन")}
            </div>
            <h1 className="text-xl font-bold tracking-tight">{APP_NAME[lang]}</h1>
          </div>
          <button
            type="button"
            className="btn-small"
            aria-label={t("Change language", "भाषा बदलें")}
            onClick={() => {
              const next = lang === "en" ? "hi" : "en";
              setLang(next);
              saveLanguage(next);
              setMessage(null);
            }}
          >
            {lang === "en" ? "हिन्दी" : "English"}
          </button>
        </div>
        <p className="text-xs text-slate-400">
          {t(
            "Double-check your child's medicine doses with your partner. Not medical advice — when unsure, ask a doctor or pharmacist.",
            "अपने साथी के साथ बच्चे की दवा की खुराक दोबारा जांचें। यह डॉक्टरी सलाह नहीं है — शक हो तो डॉक्टर या फार्मासिस्ट से पूछें।"
          )}
        </p>
        {body}
        {message && (
          <p role="status" className="rounded-xl border border-white/15 bg-black/30 px-3 py-2 text-xs text-slate-200">
            {message}
          </p>
        )}
      </section>
    </div>
  );

  if (signedIn) {
    if (!me) return card(<p className="text-sm text-slate-300">{t("Loading your family…", "आपका परिवार खुल रहा है…")}</p>);
    return card(
      <div className="space-y-4">
        <p className="text-sm text-slate-300">
          {t("Signed in as", "साइन इन:")} <strong>{me.email}</strong>.{" "}
          {t("Start your family, or join your partner's.", "अपना परिवार शुरू करें, या अपने साथी के परिवार में जुड़ें।")}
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
          {t("Start our family", "हमारा परिवार शुरू करें")}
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
            {t("Or type the invite code your partner sent you", "या साथी का भेजा आमंत्रण कोड लिखें")}
            <input
              className={`${inputClass} mt-1 uppercase tracking-widest`}
              value={inviteCode}
              onChange={(e) => setInviteCode(e.target.value)}
              placeholder="ABCD234XYZ"
              autoComplete="off"
            />
          </label>
          <button type="submit" disabled={busy || inviteCode.trim().length < 6} className={buttonClass}>
            {t("Join family", "परिवार में जुड़ें")}
          </button>
        </form>
        <button type="button" onClick={handleSignOut} className="text-xs text-slate-400 underline">
          {t("Log out", "लॉग आउट")}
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
        <p className="text-sm text-slate-300">{t(`We emailed a code to ${email}.`, `हमने ${email} पर एक कोड भेजा है।`)}</p>
        <input className={inputClass} value={code} onChange={(e) => setCode(e.target.value)} placeholder={t("Code", "कोड")} inputMode="numeric" autoComplete="one-time-code" />
        <button type="submit" disabled={busy} className={buttonClass}>
          {t("Confirm", "पक्का करें")}
        </button>
        <button type="button" className="text-xs text-slate-400 underline" onClick={() => void run(() => resendCode(email))}>
          {t("Send the code again", "कोड फिर से भेजें")}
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
        <p className="rounded-xl border border-sky-500/40 bg-sky-500/10 px-3 py-2 text-xs text-sky-200">
          {t("Your partner invited you. Sign in or create an account to join.", "आपके साथी ने आपको बुलाया है। जुड़ने के लिए साइन इन करें या खाता बनाएँ।")}
        </p>
      )}
      {GOOGLE_ENABLED && (
        <>
          <button
            type="button"
            disabled={busy}
            onClick={() => void run(startGoogleSignIn)}
            className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-white hover:bg-slate-100 disabled:opacity-60 px-3 py-2 text-sm font-semibold text-slate-900"
          >
            <GoogleIcon />
            {t("Continue with Google", "Google से आगे बढ़ें")}
          </button>
          <div className="flex items-center gap-2 text-[11px] text-slate-500">
            <span className="h-px flex-1 bg-white/10" />
            {t("or use email", "या ईमेल से")}
            <span className="h-px flex-1 bg-white/10" />
          </div>
        </>
      )}
      <input className={inputClass} type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder={t("Email", "ईमेल")} autoComplete="email" required />
      <input
        className={inputClass}
        type="password"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        placeholder={t("Password", "पासवर्ड")}
        autoComplete={isSignUp ? "new-password" : "current-password"}
        required
      />
      <button type="submit" disabled={busy} className={buttonClass}>
        <LogIn className="mr-1 inline h-4 w-4" aria-hidden="true" />
        {isSignUp ? t("Create account", "खाता बनाएँ") : t("Sign in", "साइन इन करें")}
      </button>
      <button type="button" className="text-xs text-slate-400 underline" onClick={() => setStep(isSignUp ? "signIn" : "signUp")}>
        {isSignUp ? t("I already have an account", "मेरा खाता पहले से है") : t("New here? Create an account", "नए हैं? खाता बनाएँ")}
      </button>
    </form>
  );
}
