/**
 * Lightweight, theme-inheriting layout and content primitives for @/ui:
 * Page, Section, Card, Badge, Callout, Metric, MetricGrid, and Tabs.
 */
import type {
  CSSProperties,
  HTMLAttributes,
  ReactElement,
  ReactNode,
} from "react";
import { useState } from "react";
import { useTabReveal } from "../hooks/useTabReveal.ts";
import { cx } from "./classNames.ts";

export interface PageProps {
  title: string;
  subtitle?: string;
  badge?: string;
  children?: ReactNode;
  className?: string;
  style?: CSSProperties;
}

export function Page(props: PageProps): ReactElement {
  return (
    <main className={cx("pk-page", props.className)} style={props.style}>
      <header className="pk-page-head">
        {props.badge && (
          <div style={{ marginBottom: "8px" }}>
            <Badge tone="accent">{props.badge}</Badge>
          </div>
        )}
        <h1 className="pk-page-title">{props.title}</h1>
        {props.subtitle && <p className="pk-page-sub">{props.subtitle}</p>}
      </header>
      {props.children}
    </main>
  );
}

export interface SectionProps {
  id?: string;
  title: string;
  description?: string;
  children?: ReactNode;
  className?: string;
  style?: CSSProperties;
}

export function Section(props: SectionProps): ReactElement {
  return (
    <section
      id={props.id}
      className={cx("pk-section", props.className)}
      style={props.style}
    >
      <div className="pk-section-head">
        <h2 className="pk-section-title">{props.title}</h2>
        {props.description && (
          <p className="pk-section-desc">{props.description}</p>
        )}
      </div>
      {props.children}
    </section>
  );
}

export interface CardProps {
  id?: string;
  title?: string;
  subtitle?: string;
  children?: ReactNode;
  className?: string;
  style?: CSSProperties;
}

export function Card(props: CardProps): ReactElement {
  return (
    <div
      id={props.id}
      className={cx("pk-card", props.className)}
      style={props.style}
    >
      {props.title && <h3 className="pk-card-title">{props.title}</h3>}
      {props.subtitle && <p className="pk-card-sub">{props.subtitle}</p>}
      {props.children}
    </div>
  );
}

export interface BadgeProps extends HTMLAttributes<HTMLSpanElement> {
  tone?: "default" | "accent" | "ok" | "warn" | "danger";
}

export function Badge(props: BadgeProps): ReactElement {
  const { tone = "default", className, children, ...rest } = props;
  return (
    <span {...rest} className={cx("pk-badge", className)} data-tone={tone}>
      {children}
    </span>
  );
}

export interface CalloutProps {
  id?: string;
  tone?: "accent" | "ok" | "warn" | "danger";
  title?: string;
  children?: ReactNode;
  className?: string;
  style?: CSSProperties;
}

export function Callout(props: CalloutProps): ReactElement {
  return (
    <aside
      id={props.id}
      className={cx("pk-callout", props.className)}
      data-tone={props.tone ?? "accent"}
      style={props.style}
    >
      {props.title && <div className="pk-callout-title">{props.title}</div>}
      <div>{props.children}</div>
    </aside>
  );
}

export interface MetricGridProps {
  children?: ReactNode;
  className?: string;
  style?: CSSProperties;
}

export function MetricGrid(props: MetricGridProps): ReactElement {
  return (
    <div className={cx("pk-grid", props.className)} style={props.style}>
      {props.children}
    </div>
  );
}

export interface MetricProps {
  label: string;
  value: string | number;
  delta?: string;
  className?: string;
  style?: CSSProperties;
}

export function Metric(props: MetricProps): ReactElement {
  return (
    <div className={cx("pk-metric", props.className)} style={props.style}>
      <div className="pk-metric-label">{props.label}</div>
      <div className="pk-metric-val">{props.value}</div>
      {props.delta && <div className="pk-metric-delta">{props.delta}</div>}
    </div>
  );
}

export interface TabSpec {
  id: string;
  label: string;
  content: ReactNode;
}

export interface TabsProps {
  id?: string;
  tabs: TabSpec[];
  defaultTab?: string;
  className?: string;
  style?: CSSProperties;
}

export function Tabs(props: TabsProps): ReactElement {
  const [activeId, setActiveId] = useState(
    props.defaultTab ?? props.tabs[0]?.id ?? "",
  );
  const tabIds = props.tabs.map((tab) => tab.id);
  useTabReveal(tabIds, setActiveId);
  const resolvedActiveId =
    props.tabs.find((tab) => tab.id === activeId)?.id ??
    props.tabs[0]?.id ??
    "";

  return (
    <div id={props.id} className={props.className} style={props.style}>
      <div className="pk-tabs-bar" role="tablist">
        {props.tabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            className="pk-tab"
            aria-selected={tab.id === resolvedActiveId}
            onClick={() => setActiveId(tab.id)}
          >
            {tab.label}
          </button>
        ))}
      </div>
      {props.tabs.map((tab) => (
        <div
          key={tab.id}
          role="tabpanel"
          data-pair-tab-id={tab.id}
          hidden={tab.id !== resolvedActiveId}
        >
          {tab.content}
        </div>
      ))}
    </div>
  );
}
