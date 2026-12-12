/**
 * Browser desktop notification preferences (localStorage-backed) and subtle
 * Web Audio chime for background agent replies when `document.hidden` is true.
 */

export const NOTIF_DESKTOP_KEY = "pair:notif-desktop";
export const NOTIF_SOUND_KEY = "pair:notif-sound";

export type DesktopNotifPermission = NotificationPermission | "unsupported";

function isEnabledRaw(raw: string | null): boolean {
  return raw === "on" || raw === "true" || raw === "1";
}

export function readDesktopNotifEnabled(): boolean {
  try {
    return isEnabledRaw(window.localStorage.getItem(NOTIF_DESKTOP_KEY));
  } catch {
    return false;
  }
}

export function writeDesktopNotifEnabled(enabled: boolean): void {
  try {
    window.localStorage.setItem(NOTIF_DESKTOP_KEY, enabled ? "on" : "off");
  } catch {
    // Ignore restricted storage frames
  }
}

export function readNotifSoundEnabled(): boolean {
  try {
    return isEnabledRaw(window.localStorage.getItem(NOTIF_SOUND_KEY));
  } catch {
    return false;
  }
}

export function writeNotifSoundEnabled(enabled: boolean): void {
  try {
    window.localStorage.setItem(NOTIF_SOUND_KEY, enabled ? "on" : "off");
  } catch {
    // Ignore restricted storage frames
  }
}

export function getDesktopNotifPermission(): DesktopNotifPermission {
  if (
    typeof window === "undefined" ||
    typeof window.Notification === "undefined"
  ) {
    return "unsupported";
  }
  return window.Notification.permission;
}

export async function requestDesktopNotifPermission(): Promise<DesktopNotifPermission> {
  if (
    typeof window === "undefined" ||
    typeof window.Notification === "undefined"
  ) {
    return "unsupported";
  }
  try {
    const result = await window.Notification.requestPermission();
    return result || window.Notification.permission;
  } catch {
    return window.Notification.permission;
  }
}

interface ChimeAudioContext {
  readonly currentTime: number;
  readonly state?: string;
  readonly destination: AudioNode;
  createOscillator(): OscillatorNode;
  createGain(): GainNode;
  resume?: () => Promise<void>;
  close(): Promise<void>;
}

function isChimeAudioContext(val: unknown): val is ChimeAudioContext {
  return (
    typeof val === "object" &&
    val !== null &&
    "createOscillator" in val &&
    "createGain" in val &&
    "destination" in val &&
    "close" in val
  );
}

function createAudioContext(): ChimeAudioContext | null {
  if (typeof window === "undefined") return null;
  if (typeof window.AudioContext === "function") {
    return new window.AudioContext();
  }
  const webkitCtor: unknown = Reflect.get(window, "webkitAudioContext");
  if (typeof webkitCtor === "function") {
    const constructed: unknown = Reflect.construct(webkitCtor, []);
    return isChimeAudioContext(constructed) ? constructed : null;
  }
  return null;
}

function scheduleChimeTones(ctx: ChimeAudioContext): void {
  const now = ctx.currentTime;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = "sine";
  osc.frequency.setValueAtTime(660, now);
  osc.frequency.setValueAtTime(880, now + 0.085);
  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.exponentialRampToValueAtTime(0.06, now + 0.015);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.24);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(now);
  osc.stop(now + 0.25);
  const closeOnce = (): void => {
    void ctx.close().catch(() => undefined);
  };
  osc.addEventListener("ended", closeOnce, { once: true });
  window.setTimeout(closeOnce, 1000);
}

export function playNotificationChime(): void {
  let ctx: ChimeAudioContext | null = null;
  try {
    ctx = createAudioContext();
    if (!ctx) return;
    if (ctx.state === "suspended") {
      if (typeof ctx.resume === "function") {
        const activeCtx = ctx;
        void ctx
          .resume()
          .then(() => {
            scheduleChimeTones(activeCtx);
          })
          .catch(() => {
            void activeCtx.close().catch(() => undefined);
          });
      } else {
        void ctx.close().catch(() => undefined);
      }
      return;
    }
    scheduleChimeTones(ctx);
  } catch {
    if (ctx) void ctx.close().catch(() => undefined);
  }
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
      // Ignore Notification constructor errors in restricted contexts
    }
  }
  if (readNotifSoundEnabled()) {
    playNotificationChime();
  }
}
