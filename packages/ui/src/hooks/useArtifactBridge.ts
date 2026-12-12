/**
 * Browser hooks connecting TSX artifacts and @/ui review blocks to
 * window.__artifact inputs (with runtime-kind default hydration via
 * defaultHydrate), structured input descriptors, embedded artifact JSON data,
 * and active page theme.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import {
  detectDocumentTheme,
  subscribeDocumentTheme,
  type PageTheme,
} from "@ryansaxe/pair-protocol/page-theme";
import type { InputDescriptor } from "@ryansaxe/pair-protocol/overlay-types";

export { detectDocumentTheme };

export interface ArtifactBridgeGlobal {
  setInput(key: string, value: unknown, meta?: InputDescriptor): Promise<void>;
  getInput(key: string): unknown;
  annotate(selector: string, label?: string): void;
  registerInput?: (key: string, meta: InputDescriptor) => void;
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

const syncedInputMeta = new Map<string, string>();
let pendingInputMeta: Record<string, InputDescriptor> | null = null;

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

export function useInputMeta(key: string, meta: InputDescriptor): void {
  useEffect(() => {
    const register = (): void => {
      getBridge()?.registerInput?.(key, meta);
    };
    register();
    queueInputMetaSync(key, meta);
    window.addEventListener("__pair_inputs__", register);
    return (): void => {
      window.removeEventListener("__pair_inputs__", register);
    };
  }, [key, meta]);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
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

function defaultHydrate<T>(raw: unknown, initialValue: T): T | undefined {
  if (!matchesInitialKind(raw, initialValue)) return undefined;
  return raw;
}

export function useFeedbackState<T>(
  key: string,
  initialValue: T,
  hydrate?: (raw: unknown) => T | undefined,
): [T, (next: T) => void] {
  const initialRef = useRef(initialValue);

  const [value, setValue] = useState<T>(() => {
    const raw = getBridge()?.getInput(key);
    const hydrated = hydrate ? hydrate(raw) : defaultHydrate(raw, initialValue);
    return hydrated === undefined ? initialValue : hydrated;
  });

  useEffect(() => {
    const onInputs = (): void => {
      const raw = getBridge()?.getInput(key);
      const hydrated = hydrate
        ? hydrate(raw)
        : defaultHydrate(raw, initialRef.current);
      if (hydrated === undefined) return;
      setValue((prev) => (Object.is(prev, hydrated) ? prev : hydrated));
    };
    window.addEventListener("__pair_inputs__", onInputs);
    return (): void => {
      window.removeEventListener("__pair_inputs__", onInputs);
    };
  }, [key, hydrate]);

  const update = useCallback(
    (next: T): void => {
      setValue(next);
      void getBridge()?.setInput(key, next);
    },
    [key],
  );

  return [value, update];
}

function parseEmbeddedData(): Record<string, unknown> {
  if (typeof document === "undefined") return {};
  const el = document.getElementById("__pair_data__");
  if (!el?.textContent) return {};
  try {
    const parsed: unknown = JSON.parse(el.textContent);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      !Array.isArray(parsed)
    ) {
      return { ...parsed };
    }
    return {};
  } catch {
    return {};
  }
}

export function useArtifactData(): Record<string, unknown> {
  const [data] = useState<Record<string, unknown>>(parseEmbeddedData);
  return data;
}

function readInitialTheme(): PageTheme {
  if (typeof document === "undefined") return "light";
  return detectDocumentTheme();
}

export function usePageTheme(): PageTheme {
  const [theme, setTheme] = useState<PageTheme>(readInitialTheme);

  useEffect(() => subscribeDocumentTheme(setTheme), []);

  return theme;
}
