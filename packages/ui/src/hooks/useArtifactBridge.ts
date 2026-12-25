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
  annotateElement,
  buildPersistedInput,
  getBridge,
  hydrateInput,
  isReadOnlyDocument,
  normalizeFeedbackOptions,
  parseEmbeddedData,
  queueInputMetaSync,
  readInitialRawInput,
  readPageId,
  readSnapshotInputs,
  registeredInputLabels,
  resolveWriteMeta,
  scopeInputKey,
  type ArtifactBridgeGlobal,
  type FeedbackInputKind,
  type FeedbackInputMeta,
  type PersistedInputEnvelope,
  type UseFeedbackStateOptions,
} from "./artifactBridgeRuntime.ts";
import {
  createInputSyncController,
  valuesEqual,
  type InputSyncController,
} from "./inputSyncController.ts";

export {
  annotateElement,
  isReadOnlyDocument,
  scopeInputKey,
  type ArtifactBridgeGlobal,
  type FeedbackInputKind,
  type FeedbackInputMeta,
  type PersistedInputEnvelope,
  type UseFeedbackStateOptions,
};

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

export function useArtifactData(): Record<string, unknown> {
  const [data] = useState<Record<string, unknown>>(parseEmbeddedData);
  return data;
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
