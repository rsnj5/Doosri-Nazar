/** Phone notifications for next-dose reminders (REQ-16), via the Web Push standard. */
import { AUTH_ENABLED } from "./auth";
import { deletePushSubscription, savePushSubscription } from "./api";
import type { LanguageCode } from "./types";

const VAPID_PUBLIC_KEY = ((import.meta.env.VITE_VAPID_PUBLIC_KEY as string | undefined) ?? "").trim();
const STORE_KEY = "matragate.push.v1";

export type PushState = "unsupported" | "needs-home-screen" | "blocked" | "off" | "on";

function isIos(): boolean {
  return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
}

function isStandalone(): boolean {
  return (
    window.matchMedia?.("(display-mode: standalone)").matches === true ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

export function pushConfigured(): boolean {
  return AUTH_ENABLED && VAPID_PUBLIC_KEY.length > 0;
}

function browserSupportsPush(): boolean {
  return typeof window !== "undefined" && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
}

export function urlBase64ToUint8Array(base64: string): Uint8Array<ArrayBuffer> {
  const padded = (base64 + "=".repeat((4 - (base64.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(padded);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i += 1) out[i] = raw.charCodeAt(i);
  return out;
}

export async function getPushState(): Promise<PushState> {
  if (!pushConfigured()) return "unsupported";
  if (!browserSupportsPush()) return isIos() && !isStandalone() ? "needs-home-screen" : "unsupported";
  if (Notification.permission === "denied") return "blocked";
  const reg = await navigator.serviceWorker.getRegistration();
  const sub = reg ? await reg.pushManager.getSubscription() : null;
  return sub && localStorage.getItem(STORE_KEY) ? "on" : "off";
}

export async function enablePush(familyId: string, language: LanguageCode = "en"): Promise<void> {
  const permission = await Notification.requestPermission();
  if (permission !== "granted") {
    throw new Error("Notifications are blocked. Allow them for this site in your phone's settings.");
  }
  const reg = (await navigator.serviceWorker.getRegistration()) ?? (await navigator.serviceWorker.register("/sw.js"));
  await navigator.serviceWorker.ready;
  const sub =
    (await reg.pushManager.getSubscription()) ??
    (await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY),
    }));
  const saved = await savePushSubscription(familyId, sub.toJSON(), language);
  localStorage.setItem(STORE_KEY, JSON.stringify({ familyId, subscriptionId: saved.subscriptionId }));
}

/** The server writes notifications in the language saved with this phone: keep it current. */
export async function updatePushLanguage(familyId: string, language: LanguageCode): Promise<void> {
  const reg = await navigator.serviceWorker.getRegistration();
  const sub = reg ? await reg.pushManager.getSubscription() : null;
  if (sub) await savePushSubscription(familyId, sub.toJSON(), language);
}

export async function disablePush(): Promise<void> {
  const stored = localStorage.getItem(STORE_KEY);
  localStorage.removeItem(STORE_KEY);
  const reg = await navigator.serviceWorker.getRegistration();
  const sub = reg ? await reg.pushManager.getSubscription() : null;
  if (sub) await sub.unsubscribe();
  if (stored) {
    const { familyId, subscriptionId } = JSON.parse(stored) as { familyId: string; subscriptionId: string };
    await deletePushSubscription(familyId, subscriptionId).catch(() => undefined);
  }
}

/** Registers the service worker in production builds so pushes can arrive while the app is closed. */
export function registerServiceWorker(): void {
  if (import.meta.env.PROD && pushConfigured() && typeof navigator !== "undefined" && "serviceWorker" in navigator) {
    void navigator.serviceWorker.register("/sw.js").catch(() => undefined);
  }
}
