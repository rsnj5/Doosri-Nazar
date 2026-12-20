import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import swSource from "../public/sw.js?raw";

const PUBLIC_KEY = "BDFdCS69K-0lFIV1UGndX7MCa4Y_a1FrkV-LUmT9M1Ns13c8kqXSxvrJV49nsK07Z0qZxJ06SkUt4QsjBKMx6Eo";

describe("phone notifications for reminders (REQ-16)", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv("VITE_API_BASE_URL", "https://api.example.test");
    vi.stubEnv("VITE_COGNITO_CLIENT_ID", "client123");
    vi.stubEnv("VITE_VAPID_PUBLIC_KEY", PUBLIC_KEY);
    localStorage.clear();
    localStorage.setItem(
      "matragate.auth.v1",
      JSON.stringify({ idToken: "id-token-1", refreshToken: "r", expiresAtMs: Date.now() + 3_600_000, email: "mom@example.com" })
    );
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("subscribes this phone with the server key and saves it for the signed-in family", async () => {
    let subscribeOptions: PushSubscriptionOptionsInit | undefined;
    const subJson = { endpoint: "https://fcm.googleapis.com/fcm/send/abc", keys: { p256dh: "k", auth: "a" } };
    const reg = {
      pushManager: {
        getSubscription: vi.fn(async () => null),
        subscribe: vi.fn(async (opts: PushSubscriptionOptionsInit) => {
          subscribeOptions = opts;
          return { toJSON: () => subJson };
        }),
      },
    };
    vi.stubGlobal("Notification", Object.assign(function Notification() {}, {
      permission: "default",
      requestPermission: vi.fn(async () => "granted"),
    }));
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: { getRegistration: vi.fn(async () => reg), register: vi.fn(), ready: Promise.resolve(reg) },
    });
    const calls: { url: string; init?: RequestInit }[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ subscriptionId: "a".repeat(32), familyId: "fam-1", userId: "u1" }), { status: 201 });
    }));

    const { enablePush } = await import("./push");
    await enablePush("fam-1");

    expect(subscribeOptions?.userVisibleOnly).toBe(true);
    expect((subscribeOptions?.applicationServerKey as Uint8Array).length).toBe(65);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://api.example.test/v1/families/fam-1/push-subscriptions");
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({ subscription: subJson, language: "en" });
    expect((calls[0].init?.headers as Record<string, string>).Authorization).toBe("Bearer id-token-1");
    expect(JSON.parse(localStorage.getItem("matragate.push.v1")!)).toEqual({ familyId: "fam-1", subscriptionId: "a".repeat(32) });
  });

  it("refuses politely when the parent blocks notifications", async () => {
    vi.stubGlobal("Notification", Object.assign(function Notification() {}, {
      permission: "default",
      requestPermission: vi.fn(async () => "denied"),
    }));
    const { enablePush } = await import("./push");
    await expect(enablePush("fam-1")).rejects.toThrow(/blocked/);
  });
});

describe("service worker", () => {
  it("shows the reminder from the push payload and keeps it on screen", async () => {
    const listeners: Record<string, (e: unknown) => void> = {};
    const shown: { title: string; options: NotificationOptions & { data?: { url: string } } }[] = [];
    const self = {
      addEventListener: (type: string, fn: (e: unknown) => void) => (listeners[type] = fn),
      registration: { showNotification: async (title: string, options: NotificationOptions) => shown.push({ title, options }) },
      clients: { claim: async () => undefined },
      skipWaiting: () => undefined,
      location: { origin: "https://app.example.test" },
    };
    new Function("self", swSource)(self);

    let pending: Promise<unknown> = Promise.resolve();
    listeners.push({
      data: { json: () => ({ title: "Next dose reminder", body: "Calpol 250 5 ml is due.", tag: "reminder-r1", url: "/" }) },
      waitUntil: (p: Promise<unknown>) => (pending = p),
    });
    await pending;

    expect(shown).toHaveLength(1);
    expect(shown[0].title).toBe("Next dose reminder");
    expect(shown[0].options.body).toBe("Calpol 250 5 ml is due.");
    expect(shown[0].options.tag).toBe("reminder-r1");
    expect(shown[0].options.requireInteraction).toBe(true);
  });
});
