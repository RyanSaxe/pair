/**
 * Generic host-extensible dock action & settings section registry and
 * window.__PAIR_OVERLAY_API__ bridge allowing host pages to register custom
 * dock buttons, toggle their active state, push status messages, and register
 * Settings modal tabs without coupling @ryansaxe/pair-overlay to any specific host app.
 */
import type {
  DockActionConfig,
  SettingsFieldConfig,
  SettingsSectionConfig,
  SettingsSelectOption,
} from "@ryansaxe/pair-protocol/overlay-types";
import {
  parseHostModalSpec,
  type HostModalCommand,
  type HostModalSpec,
} from "./hostModalTypes.ts";

export type HostStatusKind = "state" | "activity" | "event";
export type HostStatusTone = "neutral" | "accent" | "ok" | "warn" | "danger";

export interface HostStatusMessage {
  key?: string;
  kind?: HostStatusKind;
  tone?: HostStatusTone;
  text: string;
  actionLabel?: string;
  onAction?: () => void;
  bypassSuppress?: boolean;
}

export interface PairOverlayApi {
  registerDockAction(
    action: DockActionConfig,
    onClick?: (id: string) => void,
  ): void;
  setDockActionActive(id: string, active: boolean): void;
  setDockActionBadge(
    id: string,
    badge: string | number | null | undefined,
  ): void;
  setDockHidden(hidden: boolean): void;
  pushStatus(msg: HostStatusMessage | null): void;
  registerSettingsSection(
    section: SettingsSectionConfig,
    onChange?: (fieldId: string, value: unknown) => void,
  ): void;
  openModal(spec: HostModalSpec): void;
  closeModal(id?: string): void;
}

export interface DockActionRegistry {
  getActions(): readonly DockActionConfig[];
  getSettingsSections(): readonly SettingsSectionConfig[];
  isDockHidden(): boolean;
  getHostStatus(): HostStatusMessage | null;
  subscribe(listener: () => void): () => void;
  registerDockAction(
    action: DockActionConfig,
    onClick?: (id: string) => void,
  ): void;
  setDockActionActive(id: string, active: boolean): void;
  setDockActionBadge(
    id: string,
    badge: string | number | null | undefined,
  ): void;
  setDockHidden(hidden: boolean): void;
  pushStatus(msg: HostStatusMessage | null): void;
  triggerAction(action: DockActionConfig): void;
  registerSettingsSection(
    section: SettingsSectionConfig,
    onChange?: (fieldId: string, value: unknown) => void,
  ): void;
  triggerSettingChange(
    section: SettingsSectionConfig,
    fieldId: string,
    value: unknown,
  ): void;
  openModal(spec: HostModalSpec): void;
  closeModal(id?: string): void;
  subscribeModalCommands(listener: (cmd: HostModalCommand) => void): () => void;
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

function trimmedString(raw: unknown): string {
  return typeof raw === "string" ? raw.trim() : "";
}

function optionalTrimmed(raw: unknown): string | undefined {
  const value = trimmedString(raw);
  return value || undefined;
}

function optionalFiniteNumber(raw: unknown): number | undefined {
  return typeof raw === "number" && Number.isFinite(raw) ? raw : undefined;
}

function parseSafeActionHref(raw: unknown): string | undefined {
  const value = optionalTrimmed(raw);
  if (!value) return undefined;
  if (value.startsWith("/") && !value.startsWith("//")) return value;
  if (/^https?:\/\//i.test(value)) return value;
  return undefined;
}

function normalizeDockBadge(raw: unknown): string | number | undefined {
  if (typeof raw === "number") {
    return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : undefined;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  return undefined;
}

export function parseDockActionConfig(raw: unknown): DockActionConfig | null {
  const rec = toRecord(raw);
  if (!rec) return null;
  const id = trimmedString(rec.id);
  const label = trimmedString(rec.label);
  if (!id || !label) return null;
  const position =
    rec.position === "start" || rec.position === "end"
      ? rec.position
      : undefined;
  const shortcut = optionalTrimmed(rec.shortcut);
  const priority = optionalFiniteNumber(rec.priority);
  const href = parseSafeActionHref(rec.href);
  const badge = normalizeDockBadge(rec.badge);
  const out: DockActionConfig = {
    id,
    label,
    icon: parseIcon(rec.icon),
    svgPath: optionalString(rec.svgPath),
    position,
    active: rec.active === true,
    eventName: optionalString(rec.eventName),
  };
  if (href) out.href = href;
  if (shortcut) out.shortcut = shortcut;
  if (typeof priority === "number") out.priority = priority;
  if (badge !== undefined) out.badge = badge;
  return out;
}

function parseSelectOptions(raw: unknown): SettingsSelectOption[] {
  if (!Array.isArray(raw)) return [];
  const options: SettingsSelectOption[] = [];
  for (const item of raw) {
    const rec = toRecord(item);
    if (!rec) continue;
    const value = typeof rec.value === "string" ? rec.value : "";
    const label = trimmedString(rec.label);
    if (!value || !label) continue;
    options.push({ value, label });
  }
  return options;
}

const VALID_ACTION_TONES = new Set<"neutral" | "accent" | "danger">([
  "neutral",
  "accent",
  "danger",
]);

interface SettingsFieldBase {
  id: string;
  label: string;
  description?: string;
  disabled?: boolean;
}

function parseSelectField(
  base: SettingsFieldBase,
  rec: Record<string, unknown>,
): SettingsFieldConfig | null {
  const options = parseSelectOptions(rec.options);
  if (options.length === 0) return null;
  const value = optionalString(rec.value) || (options[0]?.value ?? "");
  return { ...base, kind: "select", value, options };
}

function parseActionField(
  base: SettingsFieldBase,
  rec: Record<string, unknown>,
): SettingsFieldConfig | null {
  const actionLabel = trimmedString(rec.actionLabel);
  if (!actionLabel) return null;
  const tone = matchEnum(rec.tone, VALID_ACTION_TONES);
  return { ...base, kind: "action", actionLabel, ...(tone ? { tone } : {}) };
}

function parseFieldByKind(
  base: SettingsFieldBase,
  rec: Record<string, unknown>,
): SettingsFieldConfig | null {
  switch (rec.kind) {
    case "toggle":
      return { ...base, kind: "toggle", value: rec.value === true };
    case "select":
      return parseSelectField(base, rec);
    case "action":
      return parseActionField(base, rec);
    case "info":
      return {
        id: base.id,
        label: base.label,
        ...(base.description ? { description: base.description } : {}),
        kind: "info",
        value: optionalString(rec.value) ?? "",
      };
    default:
      return null;
  }
}

export function parseSettingsFieldConfig(
  raw: unknown,
): SettingsFieldConfig | null {
  const rec = toRecord(raw);
  if (!rec) return null;
  const id = trimmedString(rec.id);
  const label = trimmedString(rec.label);
  if (!id || !label) return null;
  const base: SettingsFieldBase = { id, label };
  const description = optionalString(rec.description);
  if (description) base.description = description;
  if (rec.disabled === true) base.disabled = true;
  return parseFieldByKind(base, rec);
}

export function parseSettingsSectionConfig(
  raw: unknown,
): SettingsSectionConfig | null {
  const rec = toRecord(raw);
  if (!rec) return null;
  const id = trimmedString(rec.id);
  const label = trimmedString(rec.label);
  if (!id || !label || !Array.isArray(rec.fields)) return null;
  const fields = rec.fields
    .map(parseSettingsFieldConfig)
    .filter((f): f is SettingsFieldConfig => f !== null);
  const icon = optionalTrimmed(rec.icon);
  const description = optionalTrimmed(rec.description);
  const eventName = optionalTrimmed(rec.eventName);
  return {
    id,
    label,
    ...(icon ? { icon } : {}),
    ...(description ? { description } : {}),
    fields,
    ...(eventName ? { eventName } : {}),
  };
}

export function parseSettingsSections(
  raw: unknown,
): SettingsSectionConfig[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const list = raw
    .map(parseSettingsSectionConfig)
    .filter((item): item is SettingsSectionConfig => item !== null);
  return list.length > 0 ? list : undefined;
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
    ...(rec.bypassSuppress === true ? { bypassSuppress: true } : {}),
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

function applyOptimisticFieldValue(
  fields: readonly SettingsFieldConfig[],
  fieldId: string,
  value: unknown,
): readonly SettingsFieldConfig[] {
  let changed = false;
  const next = fields.map((field) => {
    if (field.id !== fieldId) return field;
    if (field.kind === "toggle" && typeof value === "boolean") {
      changed = true;
      return { ...field, value };
    }
    if (field.kind === "select" && typeof value === "string") {
      changed = true;
      return { ...field, value };
    }
    return field;
  });
  return changed ? next : fields;
}

export function createDockActionRegistry(
  initial?: readonly DockActionConfig[],
  initialSettings?: readonly SettingsSectionConfig[],
): DockActionRegistry {
  let actions: DockActionConfig[] = initial ? [...initial] : [];
  let settingsSections: SettingsSectionConfig[] = initialSettings
    ? initialSettings.map((s) => ({ ...s, fields: [...s.fields] }))
    : [];
  let dockHidden = false;
  let hostStatus: HostStatusMessage | null = null;
  let statusTimer: ReturnType<typeof setTimeout> | null = null;
  const callbacks = new Map<string, (id: string) => void>();
  const settingCallbacks = new Map<
    string,
    (fieldId: string, value: unknown) => void
  >();
  const listeners = new Set<() => void>();
  const modalListeners = new Set<(cmd: HostModalCommand) => void>();

  const emitModalCommand = (cmd: HostModalCommand): void => {
    for (const listener of modalListeners) listener(cmd);
  };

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
    getSettingsSections: () => settingsSections,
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
    setDockActionBadge(
      id: string,
      rawBadge: string | number | null | undefined,
    ): void {
      const badge = normalizeDockBadge(rawBadge);
      let changed = false;
      const next: DockActionConfig[] = [];
      for (const item of actions) {
        if (item.id === id && item.badge !== badge) {
          changed = true;
          if (badge === undefined) {
            const rest = { ...item };
            delete rest.badge;
            next.push(rest);
          } else {
            next.push({ ...item, badge });
          }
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
      const safeHref = parseSafeActionHref(action.href);
      if (safeHref && typeof window !== "undefined") {
        window.location.assign(safeHref);
      }
    },
    registerSettingsSection(
      section: SettingsSectionConfig,
      onChange?: (fieldId: string, value: unknown) => void,
    ): void {
      const copy: SettingsSectionConfig = {
        ...section,
        fields: [...section.fields],
      };
      const idx = settingsSections.findIndex((item) => item.id === section.id);
      if (idx >= 0) {
        settingsSections = settingsSections.map((item, i) =>
          i === idx ? copy : item,
        );
      } else {
        settingsSections = [...settingsSections, copy];
      }
      if (onChange) settingCallbacks.set(section.id, onChange);
      emit();
    },
    triggerSettingChange(
      section: SettingsSectionConfig,
      fieldId: string,
      value: unknown,
    ): void {
      let updated = false;
      const nextSections: SettingsSectionConfig[] = [];
      for (const item of settingsSections) {
        if (item.id !== section.id) {
          nextSections.push(item);
          continue;
        }
        const nextFields = applyOptimisticFieldValue(
          item.fields,
          fieldId,
          value,
        );
        if (nextFields === item.fields) {
          nextSections.push(item);
        } else {
          updated = true;
          nextSections.push({ ...item, fields: nextFields });
        }
      }
      if (updated) {
        settingsSections = nextSections;
        emit();
      }
      const eventName = section.eventName ?? "pair-overlay:setting-change";
      if (typeof window !== "undefined") {
        window.dispatchEvent(
          new CustomEvent(eventName, {
            detail: { sectionId: section.id, fieldId, value },
          }),
        );
      }
      settingCallbacks.get(section.id)?.(fieldId, value);
    },
    openModal(spec: HostModalSpec): void {
      const parsed = parseHostModalSpec(spec);
      if (parsed) emitModalCommand({ kind: "open", spec: parsed });
    },
    closeModal(id?: string): void {
      emitModalCommand({ kind: "close", ...(id ? { id } : {}) });
    },
    subscribeModalCommands(
      listener: (cmd: HostModalCommand) => void,
    ): () => void {
      modalListeners.add(listener);
      return (): void => {
        modalListeners.delete(listener);
      };
    },
  };
}

function applyDockActionPatch(
  id: string,
  detail: Record<string, unknown>,
  registry: DockActionRegistry,
): void {
  if (typeof detail.active === "boolean") {
    registry.setDockActionActive(id, detail.active);
  }
  if ("badge" in detail) {
    registry.setDockActionBadge(id, normalizeDockBadge(detail.badge));
  }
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
  if (id) applyDockActionPatch(id, detail, registry);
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

function handleRegisterSettingsEvent(
  event: Event,
  registry: DockActionRegistry,
): void {
  if (!(event instanceof CustomEvent)) return;
  const parsed = parseSettingsSectionConfig(event.detail);
  if (parsed) registry.registerSettingsSection(parsed);
}

function handleOpenModalEvent(
  event: Event,
  registry: DockActionRegistry,
): void {
  if (!(event instanceof CustomEvent)) return;
  const parsed = parseHostModalSpec(event.detail);
  if (parsed) registry.openModal(parsed);
}

function handleCloseModalEvent(
  event: Event,
  registry: DockActionRegistry,
): void {
  if (!(event instanceof CustomEvent)) return;
  const detail = toRecord(event.detail);
  const id = detail ? optionalTrimmed(detail.id) : undefined;
  registry.closeModal(id);
}

export function installOverlayApi(registry: DockActionRegistry): () => void {
  const api: PairOverlayApi = {
    registerDockAction: (action, onClick) =>
      registry.registerDockAction(action, onClick),
    setDockActionActive: (id, active) =>
      registry.setDockActionActive(id, active),
    setDockActionBadge: (id, badge) => registry.setDockActionBadge(id, badge),
    setDockHidden: (hidden) => registry.setDockHidden(hidden),
    pushStatus: (msg) => registry.pushStatus(msg),
    registerSettingsSection: (section, onChange) =>
      registry.registerSettingsSection(section, onChange),
    openModal: (spec) => registry.openModal(spec),
    closeModal: (id) => registry.closeModal(id),
  };
  Object.defineProperty(window, "__PAIR_OVERLAY_API__", {
    value: api,
    configurable: true,
    writable: true,
  });
  window.dispatchEvent(new CustomEvent("pair-overlay:ready"));
  const onActionEvent = (event: Event): void => {
    handleSetDockActionEvent(event, registry);
  };
  const onHiddenEvent = (event: Event): void => {
    handleSetDockHiddenEvent(event, registry);
  };
  const onStatusEvent = (event: Event): void => {
    handlePushStatusEvent(event, registry);
  };
  const onSettingsEvent = (event: Event): void => {
    handleRegisterSettingsEvent(event, registry);
  };
  const onOpenModal = (event: Event): void => {
    handleOpenModalEvent(event, registry);
  };
  const onCloseModal = (event: Event): void => {
    handleCloseModalEvent(event, registry);
  };
  window.addEventListener("pair-overlay:set-dock-action", onActionEvent);
  window.addEventListener("pair-overlay:set-dock-hidden", onHiddenEvent);
  window.addEventListener("pair-overlay:push-status", onStatusEvent);
  window.addEventListener(
    "pair-overlay:register-settings-section",
    onSettingsEvent,
  );
  window.addEventListener("pair-overlay:open-modal", onOpenModal);
  window.addEventListener("pair-overlay:close-modal", onCloseModal);
  return (): void => {
    window.removeEventListener("pair-overlay:set-dock-action", onActionEvent);
    window.removeEventListener("pair-overlay:set-dock-hidden", onHiddenEvent);
    window.removeEventListener("pair-overlay:push-status", onStatusEvent);
    window.removeEventListener(
      "pair-overlay:register-settings-section",
      onSettingsEvent,
    );
    window.removeEventListener("pair-overlay:open-modal", onOpenModal);
    window.removeEventListener("pair-overlay:close-modal", onCloseModal);
  };
}
