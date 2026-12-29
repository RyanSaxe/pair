/**
 * Visual components for @/ui backed by local vendor bundles:
 * Diagram (Pele Mermaid SVG), Chart (ECharts SVG), and Plot (Observable Plot).
 */
import type * as ObservablePlot from "@observablehq/plot";
import type * as echarts from "echarts";
import type { CSSProperties, ReactElement, RefObject } from "react";
import { useRef } from "react";
import {
  useECharts,
  useObservablePlot,
  usePeleDiagram,
} from "../hooks/useVisualMounts.ts";
import { cx } from "./shared.tsx";

interface BaseVisualProps {
  id?: string;
  caption?: string;
  className?: string;
  style?: CSSProperties;
}

export interface DiagramProps extends BaseVisualProps {
  source: string;
}

export interface ChartProps extends BaseVisualProps {
  option: echarts.EChartsOption;
  height?: number | string;
}

export interface PlotProps extends BaseVisualProps {
  render: (
    plot: typeof ObservablePlot,
    width: number,
    theme: "light" | "dark",
  ) => SVGSVGElement | HTMLElement;
}

function VisualFigure(
  props: BaseVisualProps & {
    readonly hostRef: RefObject<HTMLDivElement | null>;
    readonly stageStyle?: CSSProperties;
    readonly dataAttrs: Readonly<Record<string, string>>;
  },
): ReactElement {
  return (
    <figure
      id={props.id}
      className={cx("pk-figure", props.className)}
      style={props.style}
      {...props.dataAttrs}
    >
      <div
        className="pk-figure-stage"
        ref={props.hostRef}
        style={props.stageStyle}
      />
      {props.caption && (
        <figcaption className="pk-figure-cap">{props.caption}</figcaption>
      )}
    </figure>
  );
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

export function Diagram(props: DiagramProps): ReactElement {
  const hostRef = useRef<HTMLDivElement | null>(null);
  usePeleDiagram(hostRef, props.source);
  return (
    <VisualFigure
      {...props}
      hostRef={hostRef}
      dataAttrs={{
        "data-diagram": "mermaid",
        "data-mermaid-source": props.source,
      }}
    />
  );
}

export function Chart(props: ChartProps): ReactElement {
  const hostRef = useRef<HTMLDivElement | null>(null);
  useECharts(hostRef, props.option);
  return (
    <VisualFigure
      {...props}
      hostRef={hostRef}
      stageStyle={{ height: resolveChartHeight(props.height) }}
      dataAttrs={{ "data-chart": "echarts" }}
    />
  );
}

export function Plot(props: PlotProps): ReactElement {
  const hostRef = useRef<HTMLDivElement | null>(null);
  useObservablePlot(hostRef, props.render);
  return (
    <VisualFigure
      {...props}
      hostRef={hostRef}
      dataAttrs={{ "data-plot": "observable" }}
    />
  );
}
