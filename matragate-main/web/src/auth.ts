/**
 * Parent sign-in against Amazon Cognito (REQ-15), using the Cognito user-pool JSON API directly
 * (no SDK). Enabled only when the app talks to the live AWS API and a client ID is configured;
 * the offline simulator has no sign-in.
 */

const CLIENT_ID = ((import.meta.env.VITE_COGNITO_CLIENT_ID as string | undefined) ?? "").trim();
const REGION = ((import.meta.env.VITE_COGNITO_REGION as string | undefined) ?? "ap-south-1").trim();
const API_BASE = ((import.meta.env.VITE_API_BASE_URL as string | undefined) ?? "").trim();
const STORAGE_KEY = "matragate.auth.v1";

export const AUTH_ENABLED = API_BASE.length > 0 && CLIENT_ID.length > 0;

interface StoredSession {
  email: string;
  idToken: string;
  refreshToken: string;
  expiresAtMs: number;
}

export class AuthError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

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
  save({ email, idToken: r.IdToken, refreshToken: r.RefreshToken, expiresAtMs: Date.now() + r.ExpiresIn * 1000 });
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
