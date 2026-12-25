/**
 * Browser desktop notification preferences (localStorage-backed) and subtle
 * Web Audio chime for background agent replies when `document.hidden` is true.
 */
import { readStorageString, writeStorageString } from "./storage.ts";

const NOTIF_DESKTOP_KEY = "pair:notif-desktop";
const NOTIF_SOUND_KEY = "pair:notif-sound";

export type DesktopNotifPermission = NotificationPermission | "unsupported";

const isEnabledRaw = (raw: string | null): boolean =>
  raw === "on" || raw === "true" || raw === "1";

export const readDesktopNotifEnabled = (): boolean =>
  isEnabledRaw(readStorageString("local", NOTIF_DESKTOP_KEY));
export const writeDesktopNotifEnabled = (enabled: boolean): void =>
  writeStorageString("local", NOTIF_DESKTOP_KEY, enabled ? "on" : "off");
export const readNotifSoundEnabled = (): boolean =>
  isEnabledRaw(readStorageString("local", NOTIF_SOUND_KEY));
export const writeNotifSoundEnabled = (enabled: boolean): void =>
  writeStorageString("local", NOTIF_SOUND_KEY, enabled ? "on" : "off");

export function getDesktopNotifPermission(): DesktopNotifPermission {
  return typeof window === "undefined" ||
    typeof window.Notification === "undefined"
    ? "unsupported"
    : window.Notification.permission;
}

export async function requestDesktopNotifPermission(): Promise<DesktopNotifPermission> {
  if (getDesktopNotifPermission() === "unsupported") return "unsupported";
  try {
    return (
      (await window.Notification.requestPermission()) ||
      window.Notification.permission
    );
  } catch {
    return window.Notification.permission;
  }
}

function scheduleChimeTones(ctx: AudioContext): void {
  const now = ctx.currentTime;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = "sine";
  osc.frequency.setValueAtTime(660, now);
  osc.frequency.setValueAtTime(880, now + 0.085);
  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.exponentialRampToValueAtTime(0.06, now + 0.015);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.24);
  osc.connect(gain).connect(ctx.destination);
  osc.addEventListener("ended", () => void ctx.close(), { once: true });
  osc.start(now);
  osc.stop(now + 0.25);
}

function playNotificationChime(): void {
  const ctx = new AudioContext();
  // Autoplay policy keeps the context suspended until the page has been used.
  void ctx
    .resume()
    .then(() => scheduleChimeTones(ctx))
    .catch(() => ctx.close());
}

export function notifyBackgroundAgentReply(options: {
  title: string;
  body: string;
  tag: string;
}): void {
  if (typeof document === "undefined" || !document.hidden) return;
  if (readDesktopNotifEnabled() && getDesktopNotifPermission() === "granted") {
    try {
      const notif = new window.Notification(options.title, {
        body: options.body,
        tag: options.tag,
      });
      notif.addEventListener(
        "click",
        () => {
          window.focus();
          notif.close();
        },
        { once: true },
      );
    } catch {
      // Ignore restricted Notification constructor errors.
    }
  }
  if (readNotifSoundEnabled()) playNotificationChime();
}
