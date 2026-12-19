import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

describe("Sign-in gate (live AWS mode)", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv("VITE_API_BASE_URL", "https://api.example.test");
    vi.stubEnv("VITE_COGNITO_CLIENT_ID", "client123");
    localStorage.clear();
    window.history.replaceState(null, "", "/?invite=ABCD234XYZ");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("signs in, joins the partner's family from the invite link, and sends the token to the API", async () => {
    const calls: { url: string; auth?: string; target?: string }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        const headers = (init?.headers ?? {}) as Record<string, string>;
        calls.push({ url, auth: headers.Authorization, target: headers["X-Amz-Target"] });
        const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
        if (url.includes("cognito-idp")) {
          return json({ AuthenticationResult: { IdToken: "id-token-1", RefreshToken: "r1", ExpiresIn: 3600 } });
        }
        if (url.endsWith("/v1/invites/ABCD234XYZ/accept")) return json({ familyId: "fam-partner" });
        if (url.endsWith("/v1/me")) {
          return json({ userId: "u1", email: "dad@example.com", displayName: "dad", families: [{ familyId: "fam-partner" }] });
        }
        return json({});
      })
    );

    const { AuthGate } = await import("./components/AuthGate");
    render(<AuthGate>{(familyId) => <div>family:{familyId}</div>}</AuthGate>);

    expect(screen.getByText(/Your partner invited you/)).toBeInTheDocument();
    fireEvent.change(screen.getByPlaceholderText("Email"), { target: { value: "dad@example.com" } });
    fireEvent.change(screen.getByPlaceholderText("Password"), { target: { value: "Secret#12345" } });
    fireEvent.click(screen.getByRole("button", { name: /Sign in/ }));

    await waitFor(() => expect(screen.getByText("family:fam-partner")).toBeInTheDocument());
    const apiCalls = calls.filter((c) => c.url.startsWith("https://api.example.test"));
    expect(apiCalls.length).toBeGreaterThan(0);
    expect(apiCalls.every((c) => c.auth === "Bearer id-token-1")).toBe(true);
    expect(calls.find((c) => c.target)?.target).toBe("AWSCognitoIdentityProviderService.InitiateAuth");
    expect(new URL(window.location.href).searchParams.get("invite")).toBeNull();
  });
});
