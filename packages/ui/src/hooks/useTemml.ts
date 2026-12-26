/**
 * Lazy-loads the bundled offline `temml` vendor module once per page so
 * `vendor/kit.js` stays well under its 12 KB gzip budget while <Formula>
 * renders MathML with zero external requests.
 */
import type { RefObject } from "react";
import { useEffect, useState } from "react";
import type TemmlNamespace from "temml";
import type { FormulaTone } from "../formulaTex.ts";
import { trackSettling } from "../settling.ts";

export type TemmlRenderer = Pick<typeof TemmlNamespace, "renderToString">;

function parseToneAttr(target: EventTarget | null): FormulaTone | null {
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

export function useFormulaStageHover(
  stageRef: RefObject<HTMLDivElement | null>,
  enabled: boolean,
  onHoverTone: (tone: FormulaTone | null) => void,
): void {
  useEffect(() => {
    const el = stageRef.current;
    if (!enabled || !el) return undefined;
    const controller = new AbortController();
    el.addEventListener(
      "mouseover",
      (event: MouseEvent): void => {
        onHoverTone(parseToneAttr(event.target));
      },
      { signal: controller.signal },
    );
    el.addEventListener(
      "mouseleave",
      (): void => {
        onHoverTone(null);
      },
      { signal: controller.signal },
    );
    return (): void => {
      controller.abort();
    };
  }, [stageRef, enabled, onHoverTone]);
}

let cachedTemml: TemmlRenderer | null = null;
let temmlLoadPromise: Promise<TemmlRenderer> | null = null;

function loadTemml(): Promise<TemmlRenderer> {
  if (cachedTemml) return Promise.resolve(cachedTemml);
  temmlLoadPromise ??= import("temml").then((mod) => {
    const renderer: TemmlRenderer = mod.default;
    cachedTemml = renderer;
    return renderer;
  });
  return temmlLoadPromise;
}

export function useTemml(): {
  temml: TemmlRenderer | null;
  loadError: string | null;
} {
  const [temml, setTemml] = useState<TemmlRenderer | null>(() => cachedTemml);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    if (temml) return undefined;
    let active = true;
    void trackSettling(
      loadTemml()
        .then((loaded) => {
          if (active) setTemml(loaded);
        })
        .catch((err: unknown) => {
          if (active) {
            setLoadError(err instanceof Error ? err.message : String(err));
          }
        }),
    );
    return (): void => {
      active = false;
    };
  }, [temml]);

  return { temml, loadError };
}
