/**
 * Generic host-extensible dock action registry and window.__PAIR_OVERLAY_API__
 * bridge allowing host pages to register custom dock buttons and toggle their
 * active state without coupling @pair/overlay to any specific host app.
 */
import type { DockActionConfig } from "@pair/protocol/overlay-types";

export interface PairOverlayApi {
  registerDockAction(
    action: DockActionConfig,
    onClick?: (id: string) => void,
  ): void;
  setDockActionActive(id: string, active: boolean): void;
  setDockHidden(hidden: boolean): void;
}

export interface DockActionRegistry {
  getActions(): readonly DockActionConfig[];
  isDockHidden(): boolean;
  subscribe(listener: () => void): () => void;
  registerDockAction(
    action: DockActionConfig,
    onClick?: (id: string) => void,
  ): void;
  setDockActionActive(id: string, active: boolean): void;
  setDockHidden(hidden: boolean): void;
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

export function createDockActionRegistry(
  initial?: readonly DockActionConfig[],
): DockActionRegistry {
  let actions: DockActionConfig[] = initial ? [...initial] : [];
  let dockHidden = false;
  const callbacks = new Map<string, (id: string) => void>();
  const listeners = new Set<() => void>();

  const emit = (): void => {
    for (const listener of listeners) listener();
  };

  return {
    getActions: () => actions,
    isDockHidden: () => dockHidden,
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

export function installOverlayApi(registry: DockActionRegistry): () => void {
  const api: PairOverlayApi = {
    registerDockAction: (action, onClick) =>
      registry.registerDockAction(action, onClick),
    setDockActionActive: (id, active) =>
      registry.setDockActionActive(id, active),
    setDockHidden: (hidden) => registry.setDockHidden(hidden),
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
  window.addEventListener("pair-overlay:set-dock-action", onActionEvent);
  window.addEventListener("pair-overlay:set-dock-hidden", onHiddenEvent);
  return (): void => {
    window.removeEventListener("pair-overlay:set-dock-action", onActionEvent);
    window.removeEventListener("pair-overlay:set-dock-hidden", onHiddenEvent);
  };
}
