/**
 * Effect hooks that lazily load and mount local visual libraries (Pele Mermaid
 * diagrams, ECharts charts, and Observable Plot figures) into DOM containers.
 */
import type * as PlotModule from "@observablehq/plot";
import type * as EChartsModule from "echarts";
import { useEffect, useEffectEvent, useRef, type RefObject } from "react";
import { trackSettling } from "../settling.ts";
import { usePageTheme } from "./useArtifactBridge.ts";
import { prefersReducedMotion } from "./useCompactMedia.ts";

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
      probe.style.color = `var(${token})`;
      const resolved = getComputedStyle(probe).color.trim();
      if (resolved) colors.push(resolved);
    }
  } finally {
    probe.remove();
  }
  return colors.length > 0 ? colors : undefined;
}

function observeResize(el: HTMLElement, onResize: () => void): () => void {
  let rafId = 0;
  let active = true;
  const ro = new ResizeObserver(() => {
    if (rafId) cancelAnimationFrame(rafId);
    rafId = requestAnimationFrame(() => {
      rafId = 0;
      if (active) onResize();
    });
  });
  ro.observe(el);
  return (): void => {
    active = false;
    if (rafId) cancelAnimationFrame(rafId);
    ro.disconnect();
  };
}

function renderMountError(el: HTMLElement, err: unknown): void {
  const pre = document.createElement("pre");
  pre.className = "pk-error-pre";
  pre.textContent = err instanceof Error ? err.message : String(err);
  el.replaceChildren(pre);
}

function mountAsyncVisual<M>(
  el: HTMLElement,
  loader: () => Promise<M>,
  setup: (mod: M, isCancelled: () => boolean) => (() => void) | void,
): () => void {
  let cancelled = false;
  let cleanup: (() => void) | undefined;
  void trackSettling(
    loader()
      .then((mod) => {
        if (!cancelled) cleanup = setup(mod, () => cancelled) ?? undefined;
      })
      .catch((err: unknown) => {
        if (!cancelled) renderMountError(el, err);
      }),
  );
  return (): void => {
    cancelled = true;
    cleanup?.();
  };
}

export function usePeleDiagram(
  ref: RefObject<HTMLDivElement | null>,
  source: string,
): void {
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    el.replaceChildren();
    if (typeof source !== "string" || !source.trim()) {
      renderMountError(el, "Diagram requires a non-empty source string.");
      return undefined;
    }
    return mountAsyncVisual(
      el,
      () => import("pele"),
      ({ mount }) => {
        const mounted = mount(el, source);
        return () => mounted.destroy();
      },
    );
  }, [ref, source]);
}

function applyChartOption(
  el: HTMLElement,
  chart: EChartsModule.ECharts,
  opts: {
    readonly option: EChartsModule.EChartsOption;
    readonly theme: "light" | "dark";
    readonly initial?: boolean;
  },
): void {
  const palette = readChartPalette(el, opts.theme);
  chart.setOption(
    {
      backgroundColor: "transparent",
      ...(palette ? { color: palette } : {}),
      textStyle: { fontFamily: getComputedStyle(document.body).fontFamily },
      ...opts.option,
      ...(opts.initial || prefersReducedMotion() ? { animation: false } : {}),
    },
    { notMerge: true },
  );
}

export function useECharts(
  ref: RefObject<HTMLDivElement | null>,
  option: EChartsModule.EChartsOption,
): void {
  const theme = usePageTheme();
  const chartRef = useRef<EChartsModule.ECharts | null>(null);
  const readOption = useEffectEvent(() => option);

  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    return mountAsyncVisual(
      el,
      () => import("echarts"),
      (echarts, isCancelled) => {
        let chart: EChartsModule.ECharts | null = null;
        const sync = (): void => {
          if (isCancelled() || el.clientWidth <= 0) return;
          if (!chart) {
            chart = echarts.init(el, theme === "dark" ? "dark" : undefined, {
              renderer: "svg",
            });
            chartRef.current = chart;
            applyChartOption(el, chart, {
              option: readOption(),
              theme,
              initial: true,
            });
            return;
          }
          chart.resize();
        };
        sync();
        const stopResize = observeResize(el, sync);
        return (): void => {
          stopResize();
          chart?.dispose();
          chartRef.current = null;
        };
      },
    );
  }, [ref, theme]);

  useEffect(() => {
    const el = ref.current;
    const chart = chartRef.current;
    if (el && chart) applyChartOption(el, chart, { option, theme });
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
    return mountAsyncVisual(
      el,
      () => import("@observablehq/plot"),
      (Plot) => {
        const draw = (): void => {
          el.replaceChildren(
            renderPlot(
              Plot,
              Math.max(280, Math.round(el.clientWidth || 640)),
              theme,
            ),
          );
        };
        draw();
        return observeResize(el, draw);
      },
    );
  }, [ref, renderPlot, theme]);
}
