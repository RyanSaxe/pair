/**
 * Effect hooks that lazily load and mount local visual libraries (Pele Mermaid
 * diagrams, ECharts charts, and Observable Plot figures) into DOM containers so
 * pages without visuals never download visual bundles.
 */
import type * as PlotModule from "@observablehq/plot";
import type * as EChartsModule from "echarts";
import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { trackSettling } from "../settling.ts";
import { usePageTheme } from "./useArtifactBridge.ts";

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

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
    void trackSettling(
      import("pele")
        .then(({ mount }) => {
          if (cancelled) return;
          const mounted = mount(el, source);
          destroy = (): void => {
            mounted.destroy();
          };
        })
        .catch((err: unknown) => {
          if (!cancelled) renderMountError(el, err);
        }),
    );
    return (): void => {
      cancelled = true;
      destroy?.();
    };
  }, [ref, source]);
}

function applyChartOption(opts: {
  readonly el: HTMLElement;
  readonly chart: EChartsModule.ECharts;
  readonly option: EChartsModule.EChartsOption;
  readonly theme: "light" | "dark";
  readonly initial?: boolean;
}): void {
  const { el, chart, option, theme, initial } = opts;
  const fontFamily = getComputedStyle(document.body).fontFamily;
  const palette = readChartPalette(el, theme);
  const disableAnimation = initial || prefersReducedMotion();
  chart.setOption(
    {
      backgroundColor: "transparent",
      ...(palette ? { color: palette } : {}),
      textStyle: { fontFamily },
      ...option,
      ...(disableAnimation ? { animation: false } : {}),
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
  const optionRef = useRef(option);

  useLayoutEffect(() => {
    optionRef.current = option;
  }, [option]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    let cancelled = false;
    let stopResize: (() => void) | null = null;
    let chart: EChartsModule.ECharts | null = null;

    void trackSettling(
      import("echarts")
        .then((echarts) => {
          if (cancelled) return;
          const sync = (): void => {
            if (cancelled || el.clientWidth <= 0) return;
            if (!chart) {
              chart = echarts.init(el, theme === "dark" ? "dark" : undefined, {
                renderer: "svg",
              });
              chartRef.current = chart;
              applyChartOption({
                el,
                chart,
                option: optionRef.current,
                theme,
                initial: true,
              });
              return;
            }
            chart.resize();
          };
          sync();
          stopResize = observeElementResize(el, sync);
        })
        .catch((err: unknown) => {
          if (!cancelled) renderMountError(el, err);
        }),
    );

    return (): void => {
      cancelled = true;
      stopResize?.();
      chart?.dispose();
      chartRef.current = null;
    };
  }, [ref, theme]);

  useEffect(() => {
    const el = ref.current;
    const chart = chartRef.current;
    if (!el || !chart) return;
    applyChartOption({ el, chart, option, theme });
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

    void trackSettling(
      import("@observablehq/plot")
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
        }),
    );

    return (): void => {
      cancelled = true;
      stopResize?.();
    };
  }, [ref, renderPlot, theme]);
}
