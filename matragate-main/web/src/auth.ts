/**
 * Parent sign-in against Amazon Cognito (REQ-15), using the Cognito user-pool JSON API directly
 * (no SDK). Enabled only when the app talks to the live AWS API and a client ID is configured;
 * the offline simulator has no sign-in.
 */

const CLIENT_ID = ((import.meta.env.VITE_COGNITO_CLIENT_ID as string | undefined) ?? "").trim();
const REGION = ((import.meta.env.VITE_COGNITO_REGION as string | undefined) ?? "ap-south-1").trim();
const API_BASE = ((import.meta.env.VITE_API_BASE_URL as string | undefined) ?? "").trim();
const DOMAIN = ((import.meta.env.VITE_COGNITO_DOMAIN as string | undefined) ?? "").trim().replace(/\/+$/, "");
const STORAGE_KEY = "matragate.auth.v1";
const PENDING_KEY = "matragate.oauth.pending";
/** The Android app's own link that Google sign-in returns to (see android/app/src/main/AndroidManifest.xml). */
export const NATIVE_REDIRECT = "com.matragate.app://auth";

export const AUTH_ENABLED = API_BASE.length > 0 && CLIENT_ID.length > 0;
/** "Continue with Google" needs the Cognito sign-in domain from the stack output SignInDomain. */
export const GOOGLE_ENABLED = AUTH_ENABLED && DOMAIN.length > 0;

interface StoredSession {
  email: string;
  idToken: string;
  refreshToken: string;
  expiresAtMs: number;
  /** "google" sessions refresh through the sign-in domain instead of the user-pool API. */
  via?: "password" | "google";
}

export class AuthError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

/** Hindi text for each sign-in error code (English text is the error's message). */
export const AUTH_ERROR_HI: Record<string, string> = {
  NotAuthorizedException: "ईमेल या पासवर्ड गलत है।",
  UserNotConfirmedException: "साइन अप पूरा करने के लिए ईमेल पर आया कोड डालें।",
  UsernameExistsException: "इस ईमेल से खाता पहले से है। साइन इन करें।",
  CodeMismatchException: "कोड सही नहीं है। ईमेल देखें और फिर कोशिश करें।",
  ExpiredCodeException: "कोड पुराना हो गया है। नया कोड मांगें।",
  InvalidPasswordException: "कम से कम 10 अक्षर लें: बड़े और छोटे अक्षर, एक अंक और एक चिह्न।",
  LimitExceededException: "बहुत बार कोशिश हुई। कुछ मिनट रुककर फिर कोशिश करें।",
  NoTokens: "साइन इन पूरा नहीं हुआ। फिर कोशिश करें।",
  GoogleSignInFailed: "Google से साइन इन पूरा नहीं हुआ। फिर कोशिश करें।",
  GoogleOff: "इस ऐप के लिए Google साइन इन चालू नहीं है।",
  GoogleCancelled: "Google साइन इन रद्द हो गया।",
  GoogleStateMismatch: "Google से साइन इन पूरा नहीं हुआ। फिर कोशिश करें।",
};

const FRIENDLY: Record<string, string> = {
  NotAuthorizedException: "Wrong email or password.",
  UserNotConfirmedException: "Enter the code we emailed you to finish signing up.",
  UsernameExistsException: "An account with this email already exists. Sign in instead.",
  CodeMismatchException: "That code is not right. Check the email and try again.",
  ExpiredCodeException: "That code has expired. Ask for a new one.",
  InvalidPasswordException:
    "Use at least 10 characters with upper and lower case letters, a number and a symbol.",
  LimitExceededException: "Too many tries. Wait a few minutes and try again.",
};

async function cognito<T>(target: string, body: Record<string, unknown>): Promise<T> {
  const resp = await fetch(`https://cognito-idp.${REGION}.amazonaws.com/`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-amz-json-1.1",
      "X-Amz-Target": `AWSCognitoIdentityProviderService.${target}`,
    },
    body: JSON.stringify(body),
  });
  const data = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
  if (!resp.ok) {
    const type = String(data.__type ?? "UnknownError").split("#").pop() ?? "UnknownError";
    throw new AuthError(type, FRIENDLY[type] ?? String(data.message ?? "Sign-in failed."));
  }
  return data as T;
}

function load(): StoredSession | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? (JSON.parse(raw) as StoredSession) : null;
  } catch {
    return null;
  }
}

function save(session: StoredSession | null): void {
  if (session) localStorage.setItem(STORAGE_KEY, JSON.stringify(session));
  else localStorage.removeItem(STORAGE_KEY);
}

interface AuthResult {
  AuthenticationResult?: { IdToken: string; RefreshToken?: string; ExpiresIn: number };
}

export async function signUp(email: string, password: string): Promise<void> {
  await cognito("SignUp", {
    ClientId: CLIENT_ID,
    Username: email,
    Password: password,
    UserAttributes: [{ Name: "email", Value: email }],
  });
}

export async function confirmSignUp(email: string, code: string): Promise<void> {
  await cognito("ConfirmSignUp", { ClientId: CLIENT_ID, Username: email, ConfirmationCode: code.trim() });
}

export async function resendCode(email: string): Promise<void> {
  await cognito("ResendConfirmationCode", { ClientId: CLIENT_ID, Username: email });
}

export async function signIn(email: string, password: string): Promise<void> {
  const res = await cognito<AuthResult>("InitiateAuth", {
    ClientId: CLIENT_ID,
    AuthFlow: "USER_PASSWORD_AUTH",
    AuthParameters: { USERNAME: email, PASSWORD: password },
  });
  const r = res.AuthenticationResult;
  if (!r?.IdToken || !r.RefreshToken) throw new AuthError("NoTokens", "Sign-in did not complete.");
  save({ email, idToken: r.IdToken, refreshToken: r.RefreshToken, expiresAtMs: Date.now() + r.ExpiresIn * 1000, via: "password" });
}

export function signOut(): void {
  save(null);
}

export function currentEmail(): string | null {
  return load()?.email ?? null;
}

export function isSignedIn(): boolean {
  return load() !== null;
}

/** A valid ID token, refreshed when it is about to expire; null when signed out. */
export async function getIdToken(): Promise<string | null> {
  const session = load();
  if (!session) return null;
  if (session.expiresAtMs - Date.now() > 60_000) return session.idToken;
  if (session.via === "google") {
    try {
      const t = await tokenRequest({ grant_type: "refresh_token", refresh_token: session.refreshToken });
      save({ ...session, idToken: t.id_token, expiresAtMs: Date.now() + t.expires_in * 1000 });
      return t.id_token;
    } catch {
      save(null);
      return null;
    }
  }
  try {
    const res = await cognito<AuthResult>("InitiateAuth", {
      ClientId: CLIENT_ID,
      AuthFlow: "REFRESH_TOKEN_AUTH",
      AuthParameters: { REFRESH_TOKEN: session.refreshToken },
    });
    const r = res.AuthenticationResult;
    if (!r?.IdToken) throw new AuthError("NoTokens", "Session expired.");
    save({ ...session, idToken: r.IdToken, expiresAtMs: Date.now() + r.ExpiresIn * 1000 });
    return r.IdToken;
  } catch {
    save(null);
    return null;
  }
}

// ---------------------------------------------------------------------------
// Continue with Google: Cognito hosted sign-in with the authorization-code flow and PKCE.
// No client secret lives in the app; the one-time code is exchanged for tokens here.
// ---------------------------------------------------------------------------

function isNative(): boolean {
  const cap = (globalThis as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
  return Boolean(cap?.isNativePlatform?.());
}

export function redirectUri(): string {
  return isNative() ? NATIVE_REDIRECT : `${window.location.origin}/`;
}

function base64Url(bytes: Uint8Array): string {
  let bin = "";
  bytes.forEach((b) => (bin += String.fromCharCode(b)));
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function randomString(len = 48): string {
  const bytes = new Uint8Array(len);
  crypto.getRandomValues(bytes);
  return base64Url(bytes);
}

async function pkceChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return base64Url(new Uint8Array(digest));
}

interface TokenResponse {
  id_token: string;
  refresh_token?: string;
  expires_in: number;
}

async function tokenRequest(params: Record<string, string>): Promise<TokenResponse> {
  const resp = await fetch(`${DOMAIN}/oauth2/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: CLIENT_ID, ...params }).toString(),
  });
  const data = (await resp.json().catch(() => ({}))) as Partial<TokenResponse> & { error?: string };
  if (!resp.ok || !data.id_token) throw new AuthError("GoogleSignInFailed", "Google sign-in didn't finish. Try again.");
  return data as TokenResponse;
}

function emailFromIdToken(idToken: string): string {
  try {
    const payload = idToken.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    const json = JSON.parse(decodeURIComponent(escape(atob(payload)))) as { email?: string };
    return json.email ?? "";
  } catch {
    return "";
  }
}

/** Opens Google sign-in: the browser on the web, a secure in-app browser tab on Android. */
export async function startGoogleSignIn(): Promise<void> {
  if (!GOOGLE_ENABLED) throw new AuthError("GoogleOff", "Google sign-in isn't set up for this app.");
  const verifier = randomString();
  const state = randomString(24);
  localStorage.setItem(PENDING_KEY, JSON.stringify({ verifier, state, redirect: redirectUri() }));
  const url = new URL(`${DOMAIN}/oauth2/authorize`);
  url.search = new URLSearchParams({
    identity_provider: "Google",
    response_type: "code",
    client_id: CLIENT_ID,
    redirect_uri: redirectUri(),
    scope: "openid email profile",
    state,
    code_challenge: await pkceChallenge(verifier),
    code_challenge_method: "S256",
  }).toString();
  if (isNative()) {
    const { Browser } = await import("@capacitor/browser");
    await Browser.open({ url: url.toString() });
  } else {
    window.location.assign(url.toString());
  }
}

/** True when this URL is Google sign-in coming back to the app. */
export function isSignInReturn(url: string): boolean {
  try {
    const u = new URL(url);
    return (u.searchParams.has("code") || u.searchParams.has("error")) && u.searchParams.has("state");
  } catch {
    return false;
  }
}

/** Finishes Google sign-in from the return URL. Throws with a friendly message on failure. */
export async function completeGoogleSignIn(url: string): Promise<void> {
  const u = new URL(url);
  const raw = localStorage.getItem(PENDING_KEY);
  localStorage.removeItem(PENDING_KEY);
  const pending = raw ? (JSON.parse(raw) as { verifier: string; state: string; redirect: string }) : null;
  if (u.searchParams.get("error")) throw new AuthError("GoogleCancelled", "Google sign-in was cancelled.");
  const code = u.searchParams.get("code");
  if (!pending || !code || u.searchParams.get("state") !== pending.state) {
    throw new AuthError("GoogleStateMismatch", "Google sign-in didn't finish. Try again.");
  }
  const t = await tokenRequest({
    grant_type: "authorization_code",
    code,
    redirect_uri: pending.redirect,
    code_verifier: pending.verifier,
  });
  if (!t.refresh_token) throw new AuthError("NoTokens", "Google sign-in didn't finish. Try again.");
  save({
    email: emailFromIdToken(t.id_token),
    idToken: t.id_token,
    refreshToken: t.refresh_token,
    expiresAtMs: Date.now() + t.expires_in * 1000,
    via: "google",
  });
}

/** Signs out here and, for Google sessions, also ends the sign-in page's session so another account can be picked. */
export async function signOutEverywhere(): Promise<void> {
  const session = load();
  save(null);
  if (session?.via !== "google" || !DOMAIN) return;
  const url = `${DOMAIN}/logout?${new URLSearchParams({ client_id: CLIENT_ID, logout_uri: redirectUri() })}`;
  try {
    if (isNative()) {
      const { Browser } = await import("@capacitor/browser");
      await Browser.open({ url });
    } else {
      window.location.assign(url);
    }
  } catch {
    // Local sign-out already happened.
  }
}
