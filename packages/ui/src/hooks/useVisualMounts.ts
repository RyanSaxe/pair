/**
 * Effect hooks that lazily load and mount local visual libraries (Pele Mermaid
 * diagrams, ECharts charts, and Observable Plot figures) into DOM containers so
 * pages without visuals never download visual bundles.
 */
import type * as PlotModule from "@observablehq/plot";
import type * as EChartsModule from "echarts";
import { useEffect, type RefObject } from "react";
import { usePageTheme } from "./useArtifactBridge.ts";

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
    let rafId = 0;
    let observer: ResizeObserver | null = null;
    let chart: EChartsModule.ECharts | null = null;

    void import("echarts")
      .then((echarts) => {
        if (cancelled) return;
        chart = echarts.init(el, theme === "dark" ? "dark" : undefined, {
          renderer: "svg",
        });
        const fontFamily = getComputedStyle(document.body).fontFamily;
        const palette =
          theme === "dark"
            ? ["#89b4fa", "#a6adc8", "#cba6f7", "#a6e3a1", "#f9e2af"]
            : ["#1e66f5", "#6c6f85", "#8839ef", "#40a02b", "#df8e1d"];
        chart.setOption({
          backgroundColor: "transparent",
          color: palette,
          textStyle: { fontFamily },
          ...option,
        });
        observer = new ResizeObserver(() => {
          if (rafId) cancelAnimationFrame(rafId);
          rafId = requestAnimationFrame(() => {
            rafId = 0;
            if (!cancelled) chart?.resize();
          });
        });
        observer.observe(el);
      })
      .catch((err: unknown) => {
        if (!cancelled) renderMountError(el, err);
      });

    return (): void => {
      cancelled = true;
      if (rafId) cancelAnimationFrame(rafId);
      observer?.disconnect();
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
    let rafId = 0;
    let observer: ResizeObserver | null = null;

    void import("@observablehq/plot")
      .then((Plot) => {
        if (cancelled) return;
        const draw = (): void => {
          const width = Math.max(280, Math.round(el.clientWidth || 640));
          el.replaceChildren(renderPlot(Plot, width, theme));
        };
        draw();
        observer = new ResizeObserver(() => {
          if (rafId) cancelAnimationFrame(rafId);
          rafId = requestAnimationFrame(() => {
            rafId = 0;
            if (!cancelled) draw();
          });
        });
        observer.observe(el);
      })
      .catch((err: unknown) => {
        if (!cancelled) renderMountError(el, err);
      });

    return (): void => {
      cancelled = true;
      if (rafId) cancelAnimationFrame(rafId);
      observer?.disconnect();
    };
  }, [ref, renderPlot, theme]);
}
