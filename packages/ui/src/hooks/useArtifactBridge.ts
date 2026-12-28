/**
 * Browser hooks connecting TSX artifacts and @/ui review blocks to
 * window.__artifact inputs, embedded artifact JSON data, and active page theme.
 */
import {
  useCallback,
  useEffect,
  useEffectEvent,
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

export interface UseArtifactDataOptions<T = Record<string, unknown>> {
  readonly live?: boolean;
  readonly hydrate?: (raw: Record<string, unknown>) => T;
}

interface ArtifactBridgeGlobal {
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
const registeredInputLabels = new Map<string, string>();

function serializeKey(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

function createInputSyncController<T>(initialValue: T): InputSyncController<T> {
  let inFlight = false;
  let dirty = false;
  let currentKey = serializeKey(initialValue);
  let pendingPayload: unknown;
  let pendingSend: ((payload: unknown) => Promise<void>) | null = null;
  let pendingEchoKey: string | null = null;
  const staleKeys = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | null = null;

  const clearTimer = (): void => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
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
          return;
        }
        clearTimer();
        timer = setTimeout(() => {
          timer = null;
          pendingEchoKey = null;
          staleKeys.clear();
        }, SETTLE_WINDOW_MS);
      });
  };

  return {
    write(next, payload, send): void {
      clearTimer();
      staleKeys.add(currentKey);
      currentKey = serializeKey(next);
      staleKeys.delete(currentKey);
      pendingEchoKey = currentKey;
      pendingPayload = payload;
      pendingSend = send;
      dirty = true;
      flush();
    },
    shouldApplyRemote(incoming): boolean {
      if (inFlight || dirty) return false;
      const incomingKey = serializeKey(incoming);
      if (pendingEchoKey !== null) {
        if (incomingKey === pendingEchoKey) {
          pendingEchoKey = null;
          staleKeys.clear();
          clearTimer();
          currentKey = incomingKey;
          return true;
        }
        if (staleKeys.has(incomingKey)) return false;
      }
      currentKey = incomingKey;
      return true;
    },
    dispose: clearTimer,
  };
}

function readPageId(): string | undefined {
  if (typeof document === "undefined") return undefined;
  const q =
    typeof document.querySelector === "function"
      ? (s: string) => document.querySelector(s)
      : () => null;
  for (const el of [
    q('[data-pair-tsx-stage="1"] [data-pair-page-id]'),
    document.getElementById?.("__pair_tsx_root__"),
    q(".pair-doc[data-pair-page-id]"),
    document.body,
  ]) {
    const val = el?.getAttribute("data-pair-page-id")?.trim();
    if (val) return val;
  }
  return undefined;
}

export function scopeInputKey(id: string, pageId?: string): string {
  const effective = pageId ?? readPageId();
  return !effective || id.startsWith(`${effective}::`)
    ? id
    : `${effective}::${id}`;
}

export function isReadOnlyDocument(): boolean {
  if (typeof document === "undefined") return false;
  if (document.documentElement?.getAttribute("data-pair-readonly") === "1") {
    return true;
  }
  if (
    typeof window !== "undefined" &&
    new URLSearchParams(window.location.search).get("__pair_preview") === "1"
  ) {
    return true;
  }
  return Boolean(document.querySelector('[data-pair-readonly="1"]'));
}

function readSnapshotInputs(): Record<string, unknown> | null {
  if (typeof document === "undefined") return null;
  const text = document.getElementById("__pair_snapshot_inputs__")?.textContent;
  if (!text) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    return isPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function buildPersistedInput(value: unknown, meta: FeedbackInputMeta): unknown {
  const fields: Omit<PersistedInputEnvelope, "value"> = {};
  const kind = meta.kind ?? (typeof value === "string" ? "text" : undefined);
  if (meta.label !== undefined) fields.label = meta.label;
  if (meta.valueLabel !== undefined) fields.valueLabel = meta.valueLabel;
  if (kind !== undefined) fields.kind = kind;
  if (meta.pageId !== undefined) fields.pageId = meta.pageId;
  return Object.keys(fields).length === 0 ? value : { value, ...fields };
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
  const registerInput: unknown = Reflect.get(candidate, "registerInput");
  return {
    setInput: (key, value, meta) =>
      Promise.resolve(
        Reflect.apply(
          setInput,
          candidate,
          meta === undefined ? [key, value] : [key, value, meta],
        ),
      ).then(() => undefined),
    getInput: (key) => Reflect.apply(getInput, candidate, [key]),
    annotate: (selector, label) => {
      Reflect.apply(annotate, candidate, [selector, label]);
    },
    registerInput:
      typeof registerInput === "function"
        ? (key, meta) => {
            Reflect.apply(registerInput, candidate, [key, meta]);
          }
        : undefined,
  };
}

export function annotateElement(selector: string, label?: string): void {
  getBridge()?.annotate(selector, label);
}

function matchesInitialKind<T>(raw: unknown, initial: T): raw is T {
  if (raw === undefined) return false;
  if (initial === null || initial === undefined) return true;
  if (typeof initial === "string") return typeof raw === "string";
  if (typeof initial === "number") {
    return typeof raw === "number" && Number.isFinite(raw);
  }
  if (typeof initial === "boolean") return typeof raw === "boolean";
  if (Array.isArray(initial)) return Array.isArray(raw);
  return isPlainObject(initial) && isPlainObject(raw);
}

function hydrateInput<T>(
  raw: unknown,
  initial: T,
  hydrate?: (raw: unknown) => T | undefined,
): T | undefined {
  const unwrapped =
    isPlainObject(raw) &&
    "value" in raw &&
    Object.keys(raw).every((k) => ENVELOPE_KEYS.has(k))
      ? raw.value
      : raw;
  if (hydrate) return hydrate(unwrapped);
  return matchesInitialKind(unwrapped, initial) ? unwrapped : undefined;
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
      return scopedKey !== rawKey && Object.hasOwn(snapshot, rawKey)
        ? snapshot[rawKey]
        : undefined;
    }
  }
  return getBridge()?.getInput(scopedKey);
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
    const register = (): void => getBridge()?.registerInput?.(scopedKey, meta);
    register();
    window.addEventListener("__pair_inputs__", register);
    return (): void => window.removeEventListener("__pair_inputs__", register);
  }, [scopedKey, meta]);
}

function normalizeFeedbackOptions<T>(
  optionsOrHydrate?:
    | ((raw: unknown) => T | undefined)
    | UseFeedbackStateOptions<T>,
): UseFeedbackStateOptions<T> {
  return typeof optionsOrHydrate === "function"
    ? { hydrate: optionsOrHydrate }
    : (optionsOrHydrate ?? {});
}

function resolveWriteMeta<T>(
  next: T,
  scopedKey: string,
  opts: {
    pageId?: string;
    hook: UseFeedbackStateOptions<T>;
    call?: FeedbackInputMeta;
  },
): FeedbackInputMeta {
  const call = opts.call ?? {};
  const { hook } = opts;
  return {
    label: call.label ?? hook.label ?? registeredInputLabels.get(scopedKey),
    valueLabel: call.valueLabel ?? hook.formatValueLabel?.(next),
    kind: call.kind ?? hook.kind,
    pageId: call.pageId ?? opts.pageId,
  };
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

  const [value, setValue] = useState<T>(() => {
    const hydrated = hydrateInput(
      readInitialRawInput(key, scopedKey, readOnly),
      initialValue,
      hookOptions.hydrate,
    );
    return hydrated === undefined ? initialValue : hydrated;
  });
  const [controller] = useState<InputSyncController<T>>(() =>
    createInputSyncController(value),
  );

  const onInputs = useEffectEvent((): void => {
    const hydrated = hydrateInput(
      getBridge()?.getInput(scopedKey),
      initialRef.current,
      hookOptions.hydrate,
    );
    if (hydrated === undefined || !controller.shouldApplyRemote(hydrated)) {
      return;
    }
    setValue((prev) =>
      Object.is(prev, hydrated) || serializeKey(prev) === serializeKey(hydrated)
        ? prev
        : hydrated,
    );
  });

  useEffect(() => {
    if (readOnly && readSnapshotInputs() !== null) {
      return (): void => controller.dispose();
    }
    window.addEventListener("__pair_inputs__", onInputs);
    return (): void => {
      window.removeEventListener("__pair_inputs__", onInputs);
      controller.dispose();
    };
  }, [readOnly, controller]);

  const update = useCallback(
    (next: T, callMeta?: FeedbackInputMeta): void => {
      if (isReadOnlyDocument()) return;
      setValue(next);
      const bridge = getBridge();
      if (!bridge) return;
      const hook = normalizeFeedbackOptions(optionsOrHydrate);
      const payload = buildPersistedInput(
        next,
        resolveWriteMeta(next, scopedKey, { pageId, hook, call: callMeta }),
      );
      controller.write(next, payload, (p) => bridge.setInput(scopedKey, p));
    },
    [scopedKey, pageId, controller, optionsOrHydrate],
  );

  return [value, update];
}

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
  const data = useSyncExternalStore(
    options?.live === true ? artifactDataStore.subscribe : noopSubscribe,
    artifactDataStore.getSnapshot,
    artifactDataStore.getServerSnapshot,
  );
  return options?.hydrate ? options.hydrate(data) : data;
}

const subscribePageTheme = (onChange: () => void): (() => void) =>
  typeof window === "undefined" || typeof document === "undefined"
    ? noopSubscribe()
    : subscribeDocumentTheme(onChange);

export function usePageTheme(): PageTheme {
  return useSyncExternalStore(
    subscribePageTheme,
    () => (typeof document === "undefined" ? "light" : detectDocumentTheme()),
    () => "light",
  );
}
