/**
 * Phone features that differ between the Android app and the website:
 * reading a verdict aloud and ringing a reminder at its time.
 */
import { Capacitor } from "@capacitor/core";
import { LocalNotifications } from "@capacitor/local-notifications";
import { TextToSpeech } from "@capacitor-community/text-to-speech";
import { storedLanguage } from "./i18n";
import type { LanguageCode } from "./types";

export function isNativeApp(): boolean {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Read aloud
// ---------------------------------------------------------------------------

export type SpeakResult = "spoken" | "no-voice";

const LOCALE: Record<LanguageCode, string> = { en: "en-IN", hi: "hi-IN" };
let currentAudio: HTMLAudioElement | null = null;

function playMp3(base64: string): Promise<void> {
  return new Promise((resolve, reject) => {
    currentAudio?.pause();
    const audio = new Audio(`data:audio/mpeg;base64,${base64}`);
    currentAudio = audio;
    audio.onended = () => resolve();
    audio.onerror = () => reject(new Error("audio failed"));
    void audio.play().catch(reject);
  });
}

async function browserVoices(): Promise<SpeechSynthesisVoice[]> {
  const synth = window.speechSynthesis;
  let voices = synth.getVoices();
  if (voices.length) return voices;
  // Chrome loads its voices after the page; wait briefly for them.
  await new Promise<void>((resolve) => {
    const done = () => resolve();
    synth.addEventListener?.("voiceschanged", done, { once: true });
    setTimeout(done, 1200);
  });
  voices = synth.getVoices();
  return voices;
}

function pickVoice(voices: SpeechSynthesisVoice[], locale: string): SpeechSynthesisVoice | undefined {
  const norm = (l: string) => l.replace("_", "-").toLowerCase();
  const want = norm(locale);
  const base = want.slice(0, 2);
  return voices.find((v) => norm(v.lang) === want) ?? voices.find((v) => norm(v.lang).startsWith(base));
}

/**
 * Speaks `text` in the parent's language. Uses the phone's own voice; if it has none for
 * this language, falls back to the recorded explanation from the server (when there is one).
 */
export async function speak(text: string, language: LanguageCode, serverAudioBase64?: string | null): Promise<SpeakResult> {
  const locale = LOCALE[language];
  if (isNativeApp()) {
    try {
      await TextToSpeech.stop().catch(() => undefined);
      const { languages } = await TextToSpeech.getSupportedLanguages();
      const supported = languages.some((l) => l.replace("_", "-").toLowerCase().startsWith(locale.slice(0, 2)));
      if (supported || !serverAudioBase64) {
        await TextToSpeech.speak({ text, lang: supported ? locale : "en-IN", rate: 0.95, category: "playback" });
        return "spoken";
      }
    } catch {
      /* fall through to the recorded audio */
    }
    if (serverAudioBase64) {
      await playMp3(serverAudioBase64);
      return "spoken";
    }
    return "no-voice";
  }

  if (typeof window !== "undefined" && "speechSynthesis" in window) {
    const voice = pickVoice(await browserVoices(), locale);
    if (voice) {
      const synth = window.speechSynthesis;
      synth.cancel();
      await new Promise<void>((resolve) => {
        const utter = new SpeechSynthesisUtterance(text);
        utter.voice = voice;
        utter.lang = voice.lang;
        utter.rate = 0.95;
        utter.onend = () => resolve();
        utter.onerror = () => resolve();
        synth.speak(utter);
        synth.resume();
      });
      return "spoken";
    }
  }
  if (serverAudioBase64) {
    await playMp3(serverAudioBase64);
    return "spoken";
  }
  return "no-voice";
}

export function stopSpeaking(): void {
  currentAudio?.pause();
  if (isNativeApp()) void TextToSpeech.stop().catch(() => undefined);
  else if (typeof window !== "undefined" && "speechSynthesis" in window) window.speechSynthesis.cancel();
}

// ---------------------------------------------------------------------------
// Reminder alerts on the Android app (web push does not reach an app's web view)
// ---------------------------------------------------------------------------

export interface ReminderAlert {
  reminderId: string;
  dueMs: number;
  title: string;
  body: string;
}

export type AlertState = "on" | "blocked" | "unsupported";

const CHANNEL_ID = "dose-reminders";
let channelReady: "en" | "hi" | null = null;

/** A stable positive 31-bit number for a reminder ID (Android notification IDs are ints). */
export function alertId(reminderId: string): number {
  let h = 2166136261;
  for (let i = 0; i < reminderId.length; i += 1) {
    h ^= reminderId.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 1) || 1;
}

export async function alertPermission(ask: boolean): Promise<AlertState> {
  if (!isNativeApp()) return "unsupported";
  let perm = await LocalNotifications.checkPermissions();
  if (perm.display !== "granted" && ask) perm = await LocalNotifications.requestPermissions();
  return perm.display === "granted" ? "on" : "blocked";
}

/**
 * Makes the phone's scheduled alerts match the pending reminders: new ones are scheduled,
 * ones that were given, skipped or deleted are cancelled. Both parents' phones do this.
 */
export async function syncReminderAlerts(alerts: ReminderAlert[]): Promise<AlertState> {
  const state = await alertPermission(false);
  if (state !== "on") return state;
  const hi = storedLanguage() === "hi";
  if (channelReady !== (hi ? "hi" : "en")) {
    await LocalNotifications.createChannel({
      id: CHANNEL_ID,
      name: hi ? "खुराक रिमाइंडर" : "Dose reminders",
      description: hi ? "जब आपकी तय की गई दवा की खुराक का समय हो" : "When a medicine dose you planned is due",
      importance: 5,
      visibility: 1,
      vibration: true,
    }).catch(() => undefined);
    channelReady = hi ? "hi" : "en";
  }
  const now = Date.now();
  const wanted = new Map(alerts.filter((a) => a.dueMs > now).map((a) => [alertId(a.reminderId), a]));
  const { notifications: scheduled } = await LocalNotifications.getPending();
  const stale = scheduled.filter((n) => !wanted.has(n.id)).map((n) => ({ id: n.id }));
  if (stale.length) await LocalNotifications.cancel({ notifications: stale });
  const have = new Set(scheduled.map((n) => n.id));
  const fresh = [...wanted.entries()].filter(([id]) => !have.has(id));
  if (fresh.length) {
    await LocalNotifications.schedule({
      notifications: fresh.map(([id, a]) => ({
        id,
        title: a.title,
        body: a.body,
        channelId: CHANNEL_ID,
        schedule: { at: new Date(a.dueMs), allowWhileIdle: true },
        extra: { reminderId: a.reminderId },
      })),
    });
  }
  return "on";
}
