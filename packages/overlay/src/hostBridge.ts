/**
 * Host-page bridge (`window.__PAIR_OVERLAY_API__` and `pair-overlay:*`
 * events): dock actions, Settings sections, status messages, and form modals.
 */
import { useSyncExternalStore } from "react";
import type {
  DockActionConfig,
  SettingsFieldConfig,
  SettingsSectionConfig,
} from "@ryansaxe/pair-protocol/overlay-types";
import {
  normalizeDockBadge,
  parseDockActionConfig,
  parseHostStatusMessage,
  parseSafeActionHref,
  parseSettingsSection,
  type HostStatusMessage,
} from "./hostConfigParsers.ts";
import { parseHostModalSpec, type HostModalSpec } from "./hostModalSpec.ts";
import { readBool, readOptionalTrimmed, toRecord } from "./lib/decode.ts";

export type { HostStatusMessage } from "./hostConfigParsers.ts";

const STATUS_EVENT_MS = 3500;

type HostModalCommand =
  | { readonly kind: "open"; readonly spec: HostModalSpec }
  | { readonly kind: "close"; readonly id?: string };

interface DockActionSnapshot {
  readonly actions: readonly DockActionConfig[];
  readonly settingsSections: readonly SettingsSectionConfig[];
  readonly dockHidden: boolean;
  readonly hostStatus: HostStatusMessage | null;
}

export type DockActionRegistry = ReturnType<typeof createDockActionRegistry>;

const upsertById = <T extends { readonly id: string }>(
  list: readonly T[],
  item: T,
): T[] =>
  list.some((x) => x.id === item.id)
    ? list.map((x) => (x.id === item.id ? item : x))
    : [...list, item];

function withFieldValue(
  field: SettingsFieldConfig,
  value: unknown,
): SettingsFieldConfig {
  if (field.kind === "toggle" && typeof value === "boolean") {
    return { ...field, value };
  }
  return field.kind === "select" && typeof value === "string"
    ? { ...field, value }
    : field;
}

const dispatchHostEvent = (name: string, detail: unknown): void => {
  window.dispatchEvent(new CustomEvent(name, { detail }));
};

export function createDockActionRegistry(
  initialActions: readonly DockActionConfig[] = [],
  initialSections: readonly SettingsSectionConfig[] = [],
) {
  let snapshot: DockActionSnapshot = {
    actions: initialActions,
    settingsSections: initialSections,
    dockHidden: false,
    hostStatus: null,
  };
  let statusTimer: ReturnType<typeof setTimeout> | undefined;
  const actionCallbacks = new Map<string, (id: string) => void>();
  const settingCallbacks = new Map<
    string,
    (fieldId: string, value: unknown) => void
  >();
  const listeners = new Set<() => void>();
  const modalListeners = new Set<(cmd: HostModalCommand) => void>();

  const update = (patch: Partial<DockActionSnapshot>): void => {
    snapshot = { ...snapshot, ...patch };
    for (const listener of listeners) listener();
  };
  const setStatus = (hostStatus: HostStatusMessage | null): void => {
    clearTimeout(statusTimer);
    update({ hostStatus });
  };
  const clearStatus = (key: string | undefined): void => {
    const current = snapshot.hostStatus;
    if (current && (!key || current.key === key)) setStatus(null);
  };
  const patchAction = (id: string, patch: Partial<DockActionConfig>): void => {
    const current = snapshot.actions.find((item) => item.id === id);
    const changes = Object.entries(patch).some(
      ([key, value]) => current && Reflect.get(current, key) !== value,
    );
    if (current && changes) {
      update({
        actions: upsertById(snapshot.actions, { ...current, ...patch }),
      });
    }
  };
  const sendModalCommand = (cmd: HostModalCommand): void => {
    for (const listener of modalListeners) listener(cmd);
  };

  return {
    getSnapshot: (): DockActionSnapshot => snapshot,
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener);
      return (): void => {
        listeners.delete(listener);
      };
    },
    registerDockAction: (
      action: DockActionConfig,
      onClick?: (id: string) => void,
    ): void => {
      if (onClick) actionCallbacks.set(action.id, onClick);
      update({ actions: upsertById(snapshot.actions, { ...action }) });
    },
    setDockActionActive: (id: string, active: boolean): void =>
      patchAction(id, { active }),
    setDockActionBadge: (
      id: string,
      badge: string | number | null | undefined,
    ): void => patchAction(id, { badge: normalizeDockBadge(badge) }),
    setDockHidden: (dockHidden: boolean): void => {
      if (dockHidden !== snapshot.dockHidden) update({ dockHidden });
    },
    /** Shows a message, or clears the one with a matching (or any) key. */
    pushStatus: (msg: HostStatusMessage | null): void => {
      const text = msg?.text.trim();
      if (!msg || !text) {
        clearStatus(msg?.key);
        return;
      }
      setStatus({ ...msg, text });
      if ((msg.kind ?? "event") === "event") {
        statusTimer = setTimeout(() => setStatus(null), STATUS_EVENT_MS);
      }
    },
    triggerAction: (action: DockActionConfig): void => {
      dispatchHostEvent(action.eventName ?? "pair-overlay:action", {
        id: action.id,
      });
      actionCallbacks.get(action.id)?.(action.id);
      const href = parseSafeActionHref(action.href);
      if (href) window.location.assign(href);
    },
    registerSettingsSection: (
      section: SettingsSectionConfig,
      onChange?: (fieldId: string, value: unknown) => void,
    ): void => {
      if (onChange) settingCallbacks.set(section.id, onChange);
      update({
        settingsSections: upsertById(snapshot.settingsSections, section),
      });
    },
    triggerSettingChange: (
      section: SettingsSectionConfig,
      fieldId: string,
      value: unknown,
    ): void => {
      const shown = snapshot.settingsSections.find((s) => s.id === section.id);
      if (shown) {
        const fields = shown.fields.map((field) =>
          field.id === fieldId ? withFieldValue(field, value) : field,
        );
        const next = { ...shown, fields };
        update({
          settingsSections: upsertById(snapshot.settingsSections, next),
        });
      }
      dispatchHostEvent(section.eventName ?? "pair-overlay:setting-change", {
        sectionId: section.id,
        fieldId,
        value,
      });
      settingCallbacks.get(section.id)?.(fieldId, value);
    },
    openModal: (raw: unknown): void => {
      const spec = parseHostModalSpec(raw);
      if (spec) sendModalCommand({ kind: "open", spec });
    },
    closeModal: (id?: string): void => sendModalCommand({ kind: "close", id }),
    subscribeModalCommands: (
      listener: (cmd: HostModalCommand) => void,
    ): (() => void) => {
      modalListeners.add(listener);
      return (): void => {
        modalListeners.delete(listener);
      };
    },
  };
}

/** One event either registers a labelled action or patches an existing one. */
function applyDockActionEvent(
  registry: DockActionRegistry,
  detail: unknown,
): void {
  const rec = toRecord(detail);
  if (!rec) return;
  const parsed = parseDockActionConfig(rec.action ?? rec);
  if (parsed && typeof rec.label === "string") {
    registry.registerDockAction(parsed);
    return;
  }
  const id = typeof rec.id === "string" ? rec.id : "";
  if (!id) return;
  const active = readBool(rec, "active");
  if (active !== undefined) registry.setDockActionActive(id, active);
  if ("badge" in rec) {
    registry.setDockActionBadge(id, normalizeDockBadge(rec.badge));
  }
}

export function installOverlayApi(registry: DockActionRegistry): () => void {
  Object.defineProperty(window, "__PAIR_OVERLAY_API__", {
    value: {
      registerDockAction: registry.registerDockAction,
      setDockActionActive: registry.setDockActionActive,
      setDockActionBadge: registry.setDockActionBadge,
      setDockHidden: registry.setDockHidden,
      pushStatus: registry.pushStatus,
      registerSettingsSection: registry.registerSettingsSection,
      openModal: registry.openModal,
      closeModal: registry.closeModal,
    },
    configurable: true,
    writable: true,
  });
  window.dispatchEvent(new CustomEvent("pair-overlay:ready"));
  const handlers: Readonly<Record<string, (detail: unknown) => void>> = {
    "set-dock-action": (detail) => applyDockActionEvent(registry, detail),
    "set-dock-hidden": (detail) => {
      const hidden = readBool(toRecord(detail) ?? {}, "hidden");
      if (hidden !== undefined) registry.setDockHidden(hidden);
    },
    "push-status": (detail) =>
      registry.pushStatus(parseHostStatusMessage(detail)),
    "register-settings-section": (detail) => {
      const section = parseSettingsSection(detail);
      if (section) registry.registerSettingsSection(section);
    },
    "open-modal": registry.openModal,
    "close-modal": (detail) =>
      registry.closeModal(readOptionalTrimmed(toRecord(detail)?.id)),
  };
  const listeners = new AbortController();
  for (const [name, handle] of Object.entries(handlers)) {
    window.addEventListener(
      `pair-overlay:${name}`,
      (event) => {
        if (event instanceof CustomEvent) handle(event.detail);
      },
      { signal: listeners.signal },
    );
  }
  return (): void => listeners.abort();
}

export type DockActionsController = ReturnType<typeof useDockActionsState>;

export function useDockActionsState(registry: DockActionRegistry) {
  const snapshot = useSyncExternalStore(
    registry.subscribe,
    registry.getSnapshot,
    registry.getSnapshot,
  );
  return {
    ...snapshot,
    trigger: registry.triggerAction,
    triggerSettingChange: registry.triggerSettingChange,
  };
}
