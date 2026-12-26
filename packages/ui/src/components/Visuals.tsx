/**
 * Visual components for @/ui backed by local vendor bundles:
 * Diagram (Pele Mermaid SVG with data-mermaid-source for editable drawing),
 * Chart (ECharts SVG), and Plot (Observable Plot).
 */
import type * as ObservablePlot from "@observablehq/plot";
import type * as echarts from "echarts";
import type { CSSProperties, ReactElement } from "react";
import { useRef } from "react";
import {
  useECharts,
  useObservablePlot,
  usePeleDiagram,
} from "../hooks/useVisualMounts.ts";
import { cx } from "./classNames.ts";

export interface DiagramProps {
  id?: string;
  source: string;
  caption?: string;
  className?: string;
  style?: CSSProperties;
}

export function Diagram(props: DiagramProps): ReactElement {
  const hostRef = useRef<HTMLDivElement | null>(null);
  usePeleDiagram(hostRef, props.source);

  return (
    <figure
      id={props.id}
      className={cx("pk-figure", props.className)}
      data-diagram="mermaid"
      data-mermaid-source={props.source}
      style={props.style}
    >
      <div className="pk-figure-stage" ref={hostRef} />
      {props.caption && (
        <figcaption className="pk-figure-cap">{props.caption}</figcaption>
      )}
    </figure>
  );
}

export interface ChartProps {
  id?: string;
  option: echarts.EChartsOption;
  height?: number | string;
  caption?: string;
  className?: string;
  style?: CSSProperties;
}

function resolveChartHeight(height: number | string | undefined): string {
  if (typeof height === "number" && Number.isFinite(height)) {
    return `${height}px`;
  }
  if (typeof height === "string") {
    const trimmed = height.trim();
    if (trimmed.length > 0) {
      return /^\d+(?:\.\d+)?$/.test(trimmed) ? `${trimmed}px` : trimmed;
    }
  }
  return "280px";
}

export function Chart(props: ChartProps): ReactElement {
  const hostRef = useRef<HTMLDivElement | null>(null);
  useECharts(hostRef, props.option);

  return (
    <figure
      id={props.id}
      className={cx("pk-figure", props.className)}
      data-chart="echarts"
      style={props.style}
    >
      <div
        className="pk-figure-stage"
        ref={hostRef}
        style={{ height: resolveChartHeight(props.height) }}
      />
      {props.caption && (
        <figcaption className="pk-figure-cap">{props.caption}</figcaption>
      )}
    </figure>
  );
}

export interface PlotProps {
  id?: string;
  render: (
    plot: typeof ObservablePlot,
    width: number,
    theme: "light" | "dark",
  ) => SVGSVGElement | HTMLElement;
  caption?: string;
  className?: string;
  style?: CSSProperties;
}

export function Plot(props: PlotProps): ReactElement {
  const hostRef = useRef<HTMLDivElement | null>(null);
  useObservablePlot(hostRef, props.render);

  return (
    <figure
      id={props.id}
      className={cx("pk-figure", props.className)}
      data-plot="observable"
      style={props.style}
    >
      <div className="pk-figure-stage" ref={hostRef} />
      {props.caption && (
        <figcaption className="pk-figure-cap">{props.caption}</figcaption>
      )}
    </figure>
  );
}
