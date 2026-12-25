/**
 * Browser hooks connecting TSX artifacts and @/ui review blocks to
 * window.__artifact inputs, embedded artifact JSON data, and active page theme.
 */
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  detectDocumentTheme,
  subscribeDocumentTheme,
  type PageTheme,
} from "@ryansaxe/pair-protocol/page-theme";
import type { InputDescriptor } from "@ryansaxe/pair-protocol/overlay-types";
import {
  createLiveArtifactDataStore,
  isPlainObject,
  noopSubscribe,
} from "./artifactDataStore.ts";

export type FeedbackInputKind = "decision" | "checklist" | "text";

export interface FeedbackInputMeta {
  label?: string;
  valueLabel?: string;
  kind?: FeedbackInputKind;
  pageId?: string;
}

export interface PersistedInputEnvelope<T = unknown> {
  value: T;
  label?: string;
  valueLabel?: string;
  kind?: FeedbackInputKind;
  pageId?: string;
}

export interface UseFeedbackStateOptions<T> {
  hydrate?: (raw: unknown) => T | undefined;
  label?: string;
  kind?: FeedbackInputKind;
  pageId?: string;
  formatValueLabel?: (value: T) => string;
}

export interface ArtifactBridgeGlobal {
  setInput(key: string, value: unknown, meta?: InputDescriptor): Promise<void>;
  getInput(key: string): unknown;
  annotate(selector: string, label?: string): void;
  registerInput?: (key: string, meta: InputDescriptor) => void;
}

interface InputSyncController<T> {
  write: (
    next: T,
    payload: unknown,
    send: (payload: unknown) => Promise<void>,
  ) => void;
  shouldApplyRemote: (incoming: T) => boolean;
  dispose: () => void;
}

const SETTLE_WINDOW_MS = 2000;
const ENVELOPE_KEYS = new Set([
  "value",
  "label",
  "valueLabel",
  "kind",
  "pageId",
]);

const syncedInputMeta = new Map<string, string>();
const registeredInputLabels = new Map<string, string>();
let pendingInputMeta: Record<string, InputDescriptor> | null = null;

function serializeValueKey(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

function valuesEqual(a: unknown, b: unknown): boolean {
  return Object.is(a, b) || serializeValueKey(a) === serializeValueKey(b);
}

function createInputSyncController<T>(
  initialValue: T,
  settleMs = SETTLE_WINDOW_MS,
): InputSyncController<T> {
  let inFlight = false;
  let dirty = false;
  let currentKey = serializeValueKey(initialValue);
  let pendingPayload: unknown = undefined;
  let pendingSend: ((payload: unknown) => Promise<void>) | null = null;
  let pendingEchoKey: string | null = null;
  const staleKeys = new Set<string>();
  let settleTimer: ReturnType<typeof setTimeout> | null = null;

  const clearSettleTimer = (): void => {
    if (settleTimer !== null) {
      clearTimeout(settleTimer);
      settleTimer = null;
    }
  };

  const scheduleSettle = (): void => {
    clearSettleTimer();
    settleTimer = setTimeout(() => {
      settleTimer = null;
      pendingEchoKey = null;
      staleKeys.clear();
    }, settleMs);
  };

  const flush = (): void => {
    if (inFlight || !dirty || !pendingSend) return;
    inFlight = true;
    dirty = false;
    const payload = pendingPayload;
    const send = pendingSend;
    void Promise.resolve()
      .then(() => send(payload))
      .catch(() => undefined)
      .finally(() => {
        inFlight = false;
        if (dirty) {
          flush();
        } else {
          scheduleSettle();
        }
      });
  };

  return {
    write(next, payload, send): void {
      clearSettleTimer();
      staleKeys.add(currentKey);
      const nextKey = serializeValueKey(next);
      currentKey = nextKey;
      staleKeys.delete(nextKey);
      pendingEchoKey = nextKey;
      pendingPayload = payload;
      pendingSend = send;
      dirty = true;
      flush();
    },
    shouldApplyRemote(incoming): boolean {
      if (inFlight || dirty) return false;
      const incomingKey = serializeValueKey(incoming);
      if (pendingEchoKey !== null) {
        if (incomingKey === pendingEchoKey) {
          pendingEchoKey = null;
          staleKeys.clear();
          clearSettleTimer();
          currentKey = incomingKey;
          return true;
        }
        if (staleKeys.has(incomingKey)) return false;
      }
      currentKey = incomingKey;
      return true;
    },
    dispose(): void {
      clearSettleTimer();
    },
  };
}

function readAttrPageId(el: Element | null | undefined): string | undefined {
  const val = el?.getAttribute("data-pair-page-id")?.trim();
  return val || undefined;
}

function readPageId(): string | undefined {
  if (typeof document === "undefined") return undefined;
  const query =
    typeof document.querySelector === "function"
      ? (sel: string) => document.querySelector(sel)
      : () => null;
  return (
    readAttrPageId(query('[data-pair-tsx-stage="1"] [data-pair-page-id]')) ??
    readAttrPageId(document.getElementById?.("__pair_tsx_root__")) ??
    readAttrPageId(query(".pair-doc[data-pair-page-id]")) ??
    readAttrPageId(document.body)
  );
}

export function scopeInputKey(id: string, pageId?: string): string {
  const effectivePageId = pageId ?? readPageId();
  if (!effectivePageId) return id;
  if (id.startsWith(`${effectivePageId}::`)) return id;
  return `${effectivePageId}::${id}`;
}

export function isReadOnlyDocument(): boolean {
  if (typeof document === "undefined") return false;
  if (document.documentElement?.getAttribute("data-pair-readonly") === "1") {
    return true;
  }
  if (typeof window !== "undefined") {
    const params = new URLSearchParams(window.location.search);
    if (params.get("__pair_preview") === "1") return true;
  }
  return Boolean(document.querySelector('[data-pair-readonly="1"]'));
}

function readSnapshotInputs(): Record<string, unknown> | null {
  if (typeof document === "undefined") return null;
  const el = document.getElementById("__pair_snapshot_inputs__");
  if (!el?.textContent) return null;
  try {
    const parsed: unknown = JSON.parse(el.textContent);
    return isPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function unwrapInputValue(raw: unknown): unknown {
  if (!isPlainObject(raw) || !("value" in raw)) return raw;
  const keys = Object.keys(raw);
  if (keys.every((k) => ENVELOPE_KEYS.has(k))) {
    return raw.value;
  }
  return raw;
}

function compactEnvelopeFields(
  meta: FeedbackInputMeta | undefined,
  defaultKind: FeedbackInputKind | undefined,
): Omit<PersistedInputEnvelope, "value"> {
  const fields: Omit<PersistedInputEnvelope, "value"> = {};
  const kind = meta?.kind ?? defaultKind;
  if (meta?.label !== undefined) fields.label = meta.label;
  if (meta?.valueLabel !== undefined) fields.valueLabel = meta.valueLabel;
  if (kind !== undefined) fields.kind = kind;
  if (meta?.pageId !== undefined) fields.pageId = meta.pageId;
  return fields;
}

function buildPersistedInput(
  value: unknown,
  meta?: FeedbackInputMeta,
): unknown {
  const defaultKind: FeedbackInputKind | undefined =
    typeof value === "string" ? "text" : undefined;
  const fields = compactEnvelopeFields(meta, defaultKind);
  if (Object.keys(fields).length === 0) return value;
  return { value, ...fields };
}

function wrapRegisterInput(
  candidate: object,
): ((key: string, meta: InputDescriptor) => void) | undefined {
  const registerInput: unknown = Reflect.get(candidate, "registerInput");
  if (typeof registerInput !== "function") return undefined;
  return (key: string, meta: InputDescriptor): void => {
    Reflect.apply(registerInput, candidate, [key, meta]);
  };
}

function getBridge(): ArtifactBridgeGlobal | null {
  if (typeof window === "undefined") return null;
  const candidate: unknown = Reflect.get(window, "__artifact");
  if (typeof candidate !== "object" || candidate === null) return null;
  const setInput: unknown = Reflect.get(candidate, "setInput");
  const getInput: unknown = Reflect.get(candidate, "getInput");
  const annotate: unknown = Reflect.get(candidate, "annotate");
  if (
    typeof setInput !== "function" ||
    typeof getInput !== "function" ||
    typeof annotate !== "function"
  ) {
    return null;
  }
  return {
    setInput: (
      key: string,
      value: unknown,
      meta?: InputDescriptor,
    ): Promise<void> => {
      const args = meta === undefined ? [key, value] : [key, value, meta];
      return Promise.resolve(Reflect.apply(setInput, candidate, args)).then(
        () => undefined,
      );
    },
    getInput: (key: string): unknown =>
      Reflect.apply(getInput, candidate, [key]),
    annotate: (selector: string, label?: string): void => {
      Reflect.apply(annotate, candidate, [selector, label]);
    },
    registerInput: wrapRegisterInput(candidate),
  };
}

export function annotateElement(selector: string, label?: string): void {
  const bridge = getBridge();
  if (bridge) bridge.annotate(selector, label);
}

function readConfigApiBase(): string | null {
  if (typeof document === "undefined") return null;
  const el = document.getElementById("__pair_config__");
  if (!el?.textContent) return null;
  try {
    const parsed: unknown = JSON.parse(el.textContent);
    if (typeof parsed !== "object" || parsed === null) return null;
    const apiBase: unknown = Reflect.get(parsed, "apiBase");
    return typeof apiBase === "string" && apiBase.length > 0 ? apiBase : null;
  } catch {
    return null;
  }
}

function queueInputMetaSync(key: string, meta: InputDescriptor): void {
  if (isReadOnlyDocument()) return;
  const apiBase = readConfigApiBase();
  if (!apiBase || typeof fetch !== "function") return;
  const fingerprint = JSON.stringify(meta);
  if (syncedInputMeta.get(key) === fingerprint) return;
  syncedInputMeta.set(key, fingerprint);
  const shouldFlush = pendingInputMeta === null;
  pendingInputMeta ??= {};
  pendingInputMeta[key] = meta;
  if (!shouldFlush) return;
  queueMicrotask(() => {
    const batch = pendingInputMeta;
    pendingInputMeta = null;
    if (!batch || Object.keys(batch).length === 0) return;
    void fetch(`${apiBase}/inputs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ inputs: {}, inputMeta: batch }),
    })
      .then((res) => res.text())
      .catch(() => undefined);
  });
}

function matchesPrimitiveKind(raw: unknown, initialValue: unknown): boolean {
  if (typeof initialValue === "string") return typeof raw === "string";
  if (typeof initialValue === "number") {
    return typeof raw === "number" && Number.isFinite(raw);
  }
  if (typeof initialValue === "boolean") return typeof raw === "boolean";
  return false;
}

function matchesInitialKind<T>(raw: unknown, initialValue: T): raw is T {
  if (raw === undefined) return false;
  if (initialValue === null || initialValue === undefined) return true;
  if (matchesPrimitiveKind(raw, initialValue)) return true;
  if (Array.isArray(initialValue)) return Array.isArray(raw);
  if (isPlainObject(initialValue)) return isPlainObject(raw);
  return false;
}

function hydrateInput<T>(
  raw: unknown,
  initialValue: T,
  hydrate?: (raw: unknown) => T | undefined,
): T | undefined {
  const unwrapped = unwrapInputValue(raw);
  if (hydrate) return hydrate(unwrapped);
  return matchesInitialKind(unwrapped, initialValue) ? unwrapped : undefined;
}

function normalizeFeedbackOptions<T>(
  optionsOrHydrate?:
    | ((raw: unknown) => T | undefined)
    | UseFeedbackStateOptions<T>,
): UseFeedbackStateOptions<T> {
  if (typeof optionsOrHydrate === "function") {
    return { hydrate: optionsOrHydrate };
  }
  return optionsOrHydrate ?? {};
}

function readInitialRawInput(
  rawKey: string,
  scopedKey: string,
  readOnly: boolean,
): unknown {
  if (readOnly) {
    const snapshot = readSnapshotInputs();
    if (snapshot !== null) {
      if (Object.hasOwn(snapshot, scopedKey)) return snapshot[scopedKey];
      if (scopedKey !== rawKey && Object.hasOwn(snapshot, rawKey)) {
        return snapshot[rawKey];
      }
      return undefined;
    }
  }
  return getBridge()?.getInput(scopedKey);
}

function resolveWriteMeta<T>(
  next: T,
  scopedKey: string,
  opts: {
    pageId?: string;
    hookOptions: UseFeedbackStateOptions<T>;
    callMeta?: FeedbackInputMeta;
  },
): FeedbackInputMeta {
  const call = opts.callMeta ?? {};
  const hook = opts.hookOptions;
  return {
    label: call.label ?? hook.label ?? registeredInputLabels.get(scopedKey),
    valueLabel: call.valueLabel ?? hook.formatValueLabel?.(next),
    kind: call.kind ?? hook.kind,
    pageId: call.pageId ?? opts.pageId,
  };
}

export interface UseArtifactDataOptions<T = Record<string, unknown>> {
  readonly live?: boolean;
  readonly hydrate?: (raw: Record<string, unknown>) => T;
}

const artifactDataStore = createLiveArtifactDataStore({
  readPageId,
  isReadOnly: isReadOnlyDocument,
});

export function useInputMeta(key: string, meta: InputDescriptor): void {
  const [resolvedPageId] = useState<string | undefined>(() => readPageId());
  const scopedKey = scopeInputKey(key, resolvedPageId);
  useEffect(() => {
    if (meta.label) registeredInputLabels.set(scopedKey, meta.label);
    if (isReadOnlyDocument()) return undefined;
    const register = (): void => {
      getBridge()?.registerInput?.(scopedKey, meta);
    };
    register();
    queueInputMetaSync(scopedKey, meta);
    window.addEventListener("__pair_inputs__", register);
    return (): void => {
      window.removeEventListener("__pair_inputs__", register);
    };
  }, [scopedKey, meta]);
}

export function useFeedbackState<T>(
  key: string,
  initialValue: T,
  optionsOrHydrate?:
    | ((raw: unknown) => T | undefined)
    | UseFeedbackStateOptions<T>,
): [T, (next: T, meta?: FeedbackInputMeta) => void] {
  const hookOptions = normalizeFeedbackOptions(optionsOrHydrate);
  const [mountedPageId] = useState<string | undefined>(
    () => hookOptions.pageId ?? readPageId(),
  );
  const pageId = hookOptions.pageId ?? mountedPageId;
  const scopedKey = scopeInputKey(key, pageId);
  const readOnly = isReadOnlyDocument();
  const initialRef = useRef(initialValue);
  const optionsRef = useRef(hookOptions);

  const [value, setValue] = useState<T>(() => {
    const raw = readInitialRawInput(key, scopedKey, readOnly);
    const hydrated = hydrateInput(raw, initialValue, hookOptions.hydrate);
    return hydrated === undefined ? initialValue : hydrated;
  });

  const [controller] = useState<InputSyncController<T>>(() =>
    createInputSyncController(value),
  );

  useEffect(() => {
    optionsRef.current = hookOptions;
  });

  useEffect(() => {
    if (readOnly && readSnapshotInputs() !== null) {
      return (): void => {
        controller.dispose();
      };
    }
    const onInputs = (): void => {
      const raw = getBridge()?.getInput(scopedKey);
      const hydrated = hydrateInput(
        raw,
        initialRef.current,
        optionsRef.current.hydrate,
      );
      if (hydrated === undefined) return;
      if (!controller.shouldApplyRemote(hydrated)) return;
      setValue((prev) => (valuesEqual(prev, hydrated) ? prev : hydrated));
    };
    window.addEventListener("__pair_inputs__", onInputs);
    return (): void => {
      window.removeEventListener("__pair_inputs__", onInputs);
      controller.dispose();
    };
  }, [scopedKey, readOnly, controller]);

  const update = useCallback(
    (next: T, callMeta?: FeedbackInputMeta): void => {
      if (isReadOnlyDocument()) return;
      setValue(next);
      const bridge = getBridge();
      if (!bridge) return;
      const writeMeta = resolveWriteMeta(next, scopedKey, {
        pageId,
        hookOptions: optionsRef.current,
        callMeta,
      });
      const payload = buildPersistedInput(next, writeMeta);
      controller.write(next, payload, (p) => bridge.setInput(scopedKey, p));
    },
    [scopedKey, pageId, controller],
  );

  return [value, update];
}

/**
 * Reads the embedded JSON object for the active artifact or page. Pass
 * `{ live: true }` to subscribe to `pair:hub-event` updates and refetch
 * `data.json` in place without reloading the document.
 */
export function useArtifactData(
  options?: Omit<UseArtifactDataOptions, "hydrate">,
): Record<string, unknown>;
export function useArtifactData<T>(
  options: UseArtifactDataOptions<T> & {
    readonly hydrate: (raw: Record<string, unknown>) => T;
  },
): T;
export function useArtifactData<T = Record<string, unknown>>(
  options?: UseArtifactDataOptions<T>,
): T | Record<string, unknown> {
  const live = options?.live === true;
  const data = useSyncExternalStore(
    live ? artifactDataStore.subscribe : noopSubscribe,
    artifactDataStore.getSnapshot,
    artifactDataStore.getServerSnapshot,
  );
  return options?.hydrate ? options.hydrate(data) : data;
}

function getPageThemeSnapshot(): PageTheme {
  if (typeof document === "undefined") return "light";
  return detectDocumentTheme();
}

function getServerThemeSnapshot(): PageTheme {
  return "light";
}

function subscribePageTheme(onStoreChange: () => void): () => void {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return (): void => undefined;
  }
  return subscribeDocumentTheme(() => onStoreChange());
}

export function usePageTheme(): PageTheme {
  return useSyncExternalStore(
    subscribePageTheme,
    getPageThemeSnapshot,
    getServerThemeSnapshot,
  );
}
