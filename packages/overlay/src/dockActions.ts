/**
 * Generic host-extensible dock action registry and window.__PAIR_OVERLAY_API__
 * bridge allowing host pages to register custom dock buttons and toggle their
 * active state without coupling @pair/overlay to any specific host app.
 */
import type { DockActionConfig } from "@pair/protocol/overlay-types";

export type HostStatusKind = "state" | "activity" | "event";
export type HostStatusTone = "neutral" | "accent" | "ok" | "warn" | "danger";

export interface HostStatusMessage {
  key?: string;
  kind?: HostStatusKind;
  tone?: HostStatusTone;
  text: string;
  actionLabel?: string;
  onAction?: () => void;
}

export interface PairOverlayApi {
  registerDockAction(
    action: DockActionConfig,
    onClick?: (id: string) => void,
  ): void;
  setDockActionActive(id: string, active: boolean): void;
  setDockHidden(hidden: boolean): void;
  pushStatus(msg: HostStatusMessage | null): void;
}

export interface DockActionRegistry {
  getActions(): readonly DockActionConfig[];
  isDockHidden(): boolean;
  getHostStatus(): HostStatusMessage | null;
  subscribe(listener: () => void): () => void;
  registerDockAction(
    action: DockActionConfig,
    onClick?: (id: string) => void,
  ): void;
  setDockActionActive(id: string, active: boolean): void;
  setDockHidden(hidden: boolean): void;
  pushStatus(msg: HostStatusMessage | null): void;
  triggerAction(action: DockActionConfig): void;
}

const VALID_ICONS = new Set<DockActionConfig["icon"]>([
  "sidebar",
  "menu",
  "home",
  "layers",
  "custom",
]);

function parseIcon(raw: unknown): DockActionConfig["icon"] {
  if (typeof raw === "string") {
    for (const valid of VALID_ICONS) {
      if (valid === raw) return valid;
    }
  }
  return "custom";
}

function toRecord(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return null;
  }
  return { ...raw };
}

export function parseDockActionConfig(raw: unknown): DockActionConfig | null {
  const rec = toRecord(raw);
  if (!rec) return null;
  const id = typeof rec.id === "string" ? rec.id.trim() : "";
  const label = typeof rec.label === "string" ? rec.label.trim() : "";
  if (!id || !label) return null;
  const position =
    rec.position === "start" || rec.position === "end"
      ? rec.position
      : undefined;
  return {
    id,
    label,
    icon: parseIcon(rec.icon),
    svgPath: typeof rec.svgPath === "string" ? rec.svgPath : undefined,
    position,
    active: rec.active === true,
    eventName: typeof rec.eventName === "string" ? rec.eventName : undefined,
  };
}

const HOST_EVENT_MS = 3500;
const VALID_STATUS_KINDS = new Set<HostStatusKind>([
  "state",
  "activity",
  "event",
]);
const VALID_STATUS_TONES = new Set<HostStatusTone>([
  "neutral",
  "accent",
  "ok",
  "warn",
  "danger",
]);

function matchEnum<T extends string>(
  raw: unknown,
  allowed: ReadonlySet<T>,
): T | undefined {
  if (typeof raw !== "string") return undefined;
  for (const item of allowed) {
    if (item === raw) return item;
  }
  return undefined;
}

function optionalString(raw: unknown): string | undefined {
  return typeof raw === "string" ? raw : undefined;
}

function parseHostStatusMessage(raw: unknown): HostStatusMessage | null {
  const rec = toRecord(raw);
  if (!rec) return null;
  const key = optionalString(rec.key);
  const text = typeof rec.text === "string" ? rec.text.trim() : "";
  if (rec.clear === true || !text) {
    return key ? { key, text: "" } : null;
  }
  const rawAction = rec.onAction;
  const onAction =
    typeof rawAction === "function"
      ? (): void => {
          Reflect.apply(rawAction, undefined, []);
        }
      : undefined;
  return {
    key,
    kind: matchEnum(rec.kind, VALID_STATUS_KINDS),
    tone: matchEnum(rec.tone, VALID_STATUS_TONES),
    text,
    actionLabel: optionalString(rec.actionLabel),
    onAction,
  };
}

function shouldClearHostStatus(
  current: HostStatusMessage | null,
  msg: HostStatusMessage | null,
): boolean {
  if (current === null) return false;
  if (!msg?.key) return true;
  return current.key === msg.key;
}

export function createDockActionRegistry(
  initial?: readonly DockActionConfig[],
): DockActionRegistry {
  let actions: DockActionConfig[] = initial ? [...initial] : [];
  let dockHidden = false;
  let hostStatus: HostStatusMessage | null = null;
  let statusTimer: ReturnType<typeof setTimeout> | null = null;
  const callbacks = new Map<string, (id: string) => void>();
  const listeners = new Set<() => void>();

  const emit = (): void => {
    for (const listener of listeners) listener();
  };

  const clearStatusTimer = (): void => {
    if (statusTimer !== null) {
      clearTimeout(statusTimer);
      statusTimer = null;
    }
  };

  return {
    getActions: () => actions,
    isDockHidden: () => dockHidden,
    getHostStatus: () => hostStatus,
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return (): void => {
        listeners.delete(listener);
      };
    },
    registerDockAction(
      action: DockActionConfig,
      onClick?: (id: string) => void,
    ): void {
      const idx = actions.findIndex((item) => item.id === action.id);
      if (idx >= 0) {
        actions = actions.map((item, i) => (i === idx ? { ...action } : item));
      } else {
        actions = [...actions, { ...action }];
      }
      if (onClick) callbacks.set(action.id, onClick);
      emit();
    },
    setDockActionActive(id: string, active: boolean): void {
      let changed = false;
      const next: DockActionConfig[] = [];
      for (const item of actions) {
        if (item.id === id && item.active !== active) {
          changed = true;
          next.push({ ...item, active });
        } else {
          next.push(item);
        }
      }
      if (changed) {
        actions = next;
        emit();
      }
    },
    setDockHidden(hidden: boolean): void {
      if (dockHidden !== hidden) {
        dockHidden = hidden;
        emit();
      }
    },
    pushStatus(msg: HostStatusMessage | null): void {
      const text = msg?.text.trim() ?? "";
      if (!msg || !text) {
        if (shouldClearHostStatus(hostStatus, msg)) {
          clearStatusTimer();
          hostStatus = null;
          emit();
        }
        return;
      }
      clearStatusTimer();
      const next: HostStatusMessage = { ...msg, text };
      hostStatus = next;
      emit();
      if ((next.kind ?? "event") === "event") {
        statusTimer = setTimeout(() => {
          statusTimer = null;
          if (hostStatus === next) {
            hostStatus = null;
            emit();
          }
        }, HOST_EVENT_MS);
      }
    },
    triggerAction(action: DockActionConfig): void {
      const eventName = action.eventName ?? "pair-overlay:action";
      if (typeof window !== "undefined") {
        window.dispatchEvent(
          new CustomEvent(eventName, { detail: { id: action.id } }),
        );
      }
      callbacks.get(action.id)?.(action.id);
    },
  };
}

function handleSetDockActionEvent(
  event: Event,
  registry: DockActionRegistry,
): void {
  if (!(event instanceof CustomEvent)) return;
  const detail = toRecord(event.detail);
  if (!detail) return;
  const parsedAction = parseDockActionConfig(detail.action ?? detail);
  if (parsedAction && typeof detail.label === "string") {
    registry.registerDockAction(parsedAction);
    return;
  }
  const id = typeof detail.id === "string" ? detail.id : "";
  if (id && typeof detail.active === "boolean") {
    registry.setDockActionActive(id, detail.active);
  }
}

function handleSetDockHiddenEvent(
  event: Event,
  registry: DockActionRegistry,
): void {
  if (!(event instanceof CustomEvent)) return;
  const detail = toRecord(event.detail);
  if (detail && typeof detail.hidden === "boolean") {
    registry.setDockHidden(detail.hidden);
  }
}

function handlePushStatusEvent(
  event: Event,
  registry: DockActionRegistry,
): void {
  if (!(event instanceof CustomEvent)) return;
  if (event.detail === null || event.detail === undefined) {
    registry.pushStatus(null);
    return;
  }
  registry.pushStatus(parseHostStatusMessage(event.detail));
}

export function installOverlayApi(registry: DockActionRegistry): () => void {
  const api: PairOverlayApi = {
    registerDockAction: (action, onClick) =>
      registry.registerDockAction(action, onClick),
    setDockActionActive: (id, active) =>
      registry.setDockActionActive(id, active),
    setDockHidden: (hidden) => registry.setDockHidden(hidden),
    pushStatus: (msg) => registry.pushStatus(msg),
  };
  Object.defineProperty(window, "__PAIR_OVERLAY_API__", {
    value: api,
    configurable: true,
    writable: true,
  });
  const onActionEvent = (event: Event): void => {
    handleSetDockActionEvent(event, registry);
  };
  const onHiddenEvent = (event: Event): void => {
    handleSetDockHiddenEvent(event, registry);
  };
  const onStatusEvent = (event: Event): void => {
    handlePushStatusEvent(event, registry);
  };
  window.addEventListener("pair-overlay:set-dock-action", onActionEvent);
  window.addEventListener("pair-overlay:set-dock-hidden", onHiddenEvent);
  window.addEventListener("pair-overlay:push-status", onStatusEvent);
  return (): void => {
    window.removeEventListener("pair-overlay:set-dock-action", onActionEvent);
    window.removeEventListener("pair-overlay:set-dock-hidden", onHiddenEvent);
    window.removeEventListener("pair-overlay:push-status", onStatusEvent);
  };
}
