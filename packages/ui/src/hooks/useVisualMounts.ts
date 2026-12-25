/**
 * Effect hooks that lazily load and mount local visual libraries (Pele Mermaid
 * diagrams, ECharts charts, and Observable Plot figures) into DOM containers so
 * pages without visuals never download visual bundles.
 */
import type * as PlotModule from "@observablehq/plot";
import type * as EChartsModule from "echarts";
import { useEffect, type RefObject } from "react";
import { usePageTheme } from "./useArtifactBridge.ts";

const CHART_COLOR_TOKENS = [
  "--pk-accent",
  "--pk-muted",
  "--pk-note",
  "--pk-ok",
  "--pk-warn",
] as const;

function readChartPalette(
  el: HTMLElement,
  theme: "light" | "dark",
): string[] | undefined {
  const probe = document.createElement("span");
  probe.setAttribute("aria-hidden", "true");
  probe.style.cssText =
    "position:absolute;visibility:hidden;pointer-events:none";
  probe.style.colorScheme = theme;
  el.append(probe);
  const colors: string[] = [];
  try {
    const inherited = getComputedStyle(el);
    for (const token of CHART_COLOR_TOKENS) {
      if (!inherited.getPropertyValue(token).trim()) continue;
      probe.style.color = "";
      probe.style.color = `var(${token})`;
      const resolved = getComputedStyle(probe).color.trim();
      if (resolved) colors.push(resolved);
    }
  } finally {
    probe.remove();
  }
  return colors.length > 0 ? colors : undefined;
}

function observeElementResize(
  el: HTMLElement,
  onResize: () => void,
): () => void {
  let rafId = 0;
  let active = true;
  const observer = new ResizeObserver(() => {
    if (rafId) cancelAnimationFrame(rafId);
    rafId = requestAnimationFrame(() => {
      rafId = 0;
      if (active) onResize();
    });
  });
  observer.observe(el);
  return (): void => {
    active = false;
    if (rafId) cancelAnimationFrame(rafId);
    observer.disconnect();
  };
}

function renderMountError(el: HTMLElement, err: unknown): void {
  const pre = document.createElement("pre");
  pre.className = "pk-error-pre";
  pre.textContent = err instanceof Error ? err.message : String(err);
  el.replaceChildren(pre);
}

export function usePeleDiagram(
  ref: RefObject<HTMLDivElement | null>,
  source: string,
): void {
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    let cancelled = false;
    let destroy: (() => void) | null = null;
    el.replaceChildren();
    if (typeof source !== "string" || !source.trim()) {
      renderMountError(el, "Diagram requires a non-empty source string.");
      return undefined;
    }
    void import("pele")
      .then(({ mount }) => {
        if (cancelled) return;
        const mounted = mount(el, source);
        destroy = (): void => {
          mounted.destroy();
        };
      })
      .catch((err: unknown) => {
        if (!cancelled) renderMountError(el, err);
      });
    return (): void => {
      cancelled = true;
      destroy?.();
    };
  }, [ref, source]);
}

export function useECharts(
  ref: RefObject<HTMLDivElement | null>,
  option: EChartsModule.EChartsOption,
): void {
  const theme = usePageTheme();

  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    let cancelled = false;
    let stopResize: (() => void) | null = null;
    let chart: EChartsModule.ECharts | null = null;

    void import("echarts")
      .then((echarts) => {
        if (cancelled) return;
        chart = echarts.init(el, theme === "dark" ? "dark" : undefined, {
          renderer: "svg",
        });
        const fontFamily = getComputedStyle(document.body).fontFamily;
        const palette = readChartPalette(el, theme);
        chart.setOption({
          backgroundColor: "transparent",
          ...(palette ? { color: palette } : {}),
          textStyle: { fontFamily },
          ...option,
        });
        stopResize = observeElementResize(el, () => {
          chart?.resize();
        });
      })
      .catch((err: unknown) => {
        if (!cancelled) renderMountError(el, err);
      });

    return (): void => {
      cancelled = true;
      stopResize?.();
      chart?.dispose();
    };
  }, [ref, option, theme]);
}

export function useObservablePlot(
  ref: RefObject<HTMLDivElement | null>,
  renderPlot: (
    plot: typeof PlotModule,
    width: number,
    theme: "light" | "dark",
  ) => SVGSVGElement | HTMLElement,
): void {
  const theme = usePageTheme();

  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    let cancelled = false;
    let stopResize: (() => void) | null = null;

    void import("@observablehq/plot")
      .then((Plot) => {
        if (cancelled) return;
        const draw = (): void => {
          const width = Math.max(280, Math.round(el.clientWidth || 640));
          el.replaceChildren(renderPlot(Plot, width, theme));
        };
        draw();
        stopResize = observeElementResize(el, draw);
      })
      .catch((err: unknown) => {
        if (!cancelled) renderMountError(el, err);
      });

    return (): void => {
      cancelled = true;
      stopResize?.();
    };
  }, [ref, renderPlot, theme]);
}
