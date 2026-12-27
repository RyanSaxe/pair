/**
 * Lazy-loads the bundled offline `temml` vendor module once per page so
 * `vendor/kit.js` stays well under its 12 KB gzip budget while <Formula>
 * renders MathML with zero external requests.
 */
import { useSyncExternalStore } from "react";
import type TemmlNamespace from "temml";
import type { FormulaTone } from "../formulaTex.ts";
import { trackSettling } from "../settling.ts";

export type TemmlRenderer = Pick<typeof TemmlNamespace, "renderToString">;

export interface TemmlState {
  readonly temml: TemmlRenderer | null;
  readonly loadError: string | null;
}

export function parseToneAttr(target: EventTarget | null): FormulaTone | null {
  if (!(target instanceof Element)) return null;
  const raw = target.closest("[data-tone]")?.getAttribute("data-tone");
  if (
    raw === "blue" ||
    raw === "amber" ||
    raw === "green" ||
    raw === "rose" ||
    raw === "violet" ||
    raw === "teal"
  ) {
    return raw;
  }
  return null;
}

const INITIAL_TEMML_STATE: TemmlState = { temml: null, loadError: null };
let temmlState: TemmlState = INITIAL_TEMML_STATE;
let temmlLoadPromise: Promise<TemmlRenderer> | null = null;
const temmlListeners = new Set<() => void>();

function emitTemmlState(next: TemmlState): void {
  temmlState = next;
  for (const listener of temmlListeners) listener();
}

function ensureTemmlLoading(): void {
  if (temmlState.temml || temmlLoadPromise) return;
  const pending = import("temml")
    .then((mod) => {
      const renderer: TemmlRenderer = mod.default;
      emitTemmlState({ temml: renderer, loadError: null });
      return renderer;
    })
    .catch((err: unknown) => {
      temmlLoadPromise = null;
      emitTemmlState({
        temml: null,
        loadError: err instanceof Error ? err.message : String(err),
      });
      throw err;
    });
  temmlLoadPromise = pending;
  void trackSettling(pending.catch(() => null));
}

function subscribeTemml(onStoreChange: () => void): () => void {
  temmlListeners.add(onStoreChange);
  ensureTemmlLoading();
  return (): void => {
    temmlListeners.delete(onStoreChange);
  };
}

function getTemmlSnapshot(): TemmlState {
  return temmlState;
}

function getTemmlServerSnapshot(): TemmlState {
  return INITIAL_TEMML_STATE;
}

export function useTemml(): TemmlState {
  return useSyncExternalStore(
    subscribeTemml,
    getTemmlSnapshot,
    getTemmlServerSnapshot,
  );
}
