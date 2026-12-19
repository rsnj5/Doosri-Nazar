import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

function fakeIdToken(email: string): string {
  const b64 = (o: unknown) => btoa(JSON.stringify(o)).replace(/=+$/, "");
  return `${b64({ alg: "none" })}.${b64({ email })}.sig`;
}

describe("Continue with Google", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv("VITE_API_BASE_URL", "https://api.example.test");
    vi.stubEnv("VITE_COGNITO_CLIENT_ID", "client123");
    vi.stubEnv("VITE_COGNITO_DOMAIN", "https://matragate-1.auth.ap-south-1.amazoncognito.com");
    localStorage.clear();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("sends the parent to Google with PKCE, then trades the returned code for tokens", async () => {
    const assign = vi.fn();
    vi.stubGlobal("location", { ...window.location, origin: "https://app.example.test", assign, href: "https://app.example.test/" });
    const auth = await import("./auth");
    expect(auth.GOOGLE_ENABLED).toBe(true);

    await auth.startGoogleSignIn();
    const url = new URL(assign.mock.calls[0][0] as string);
    expect(url.pathname).toBe("/oauth2/authorize");
    expect(url.searchParams.get("identity_provider")).toBe("Google");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("redirect_uri")).toBe("https://app.example.test/");
    const state = url.searchParams.get("state")!;

    const fetchMock = vi.fn(async (_u: string, init?: RequestInit) => {
      const body = new URLSearchParams(String(init?.body));
      expect(body.get("grant_type")).toBe("authorization_code");
      expect(body.get("code_verifier")?.length).toBeGreaterThan(40);
      return new Response(JSON.stringify({ id_token: fakeIdToken("mom@example.com"), refresh_token: "r", expires_in: 3600 }));
    });
    vi.stubGlobal("fetch", fetchMock);
    await auth.completeGoogleSignIn(`https://app.example.test/?code=abc&state=${state}`);
    expect(auth.isSignedIn()).toBe(true);
    expect(auth.currentEmail()).toBe("mom@example.com");
  });

  it("refuses a return whose state does not match (no tokens are requested)", async () => {
    const auth = await import("./auth");
    localStorage.setItem("matragate.oauth.pending", JSON.stringify({ verifier: "v", state: "good", redirect: "x" }));
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(auth.completeGoogleSignIn("https://app.example.test/?code=abc&state=evil")).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(auth.isSignedIn()).toBe(false);
  });
});
