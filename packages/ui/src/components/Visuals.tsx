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
  option: echarts.EChartsOption;
  height?: number;
  caption?: string;
  className?: string;
  style?: CSSProperties;
}

export function Chart(props: ChartProps): ReactElement {
  const hostRef = useRef<HTMLDivElement | null>(null);
  useECharts(hostRef, props.option);

  return (
    <figure
      className={cx("pk-figure", props.className)}
      data-chart="echarts"
      style={props.style}
    >
      <div
        className="pk-figure-stage"
        ref={hostRef}
        style={{ height: `${props.height ?? 280}px` }}
      />
      {props.caption && (
        <figcaption className="pk-figure-cap">{props.caption}</figcaption>
      )}
    </figure>
  );
}

export interface PlotProps {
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
