/**
 * Lightweight, theme-inheriting layout and content primitives for @/ui:
 * Page, Section, Card, Badge, Button, Callout, Metric, MetricGrid, and Tabs.
 */
import type { ReactElement, ReactNode } from "react";
import { useState } from "react";
import { useTabReveal } from "../hooks/useTabReveal.ts";

export function Page(props: {
  title: string;
  subtitle?: string;
  badge?: string;
  children: ReactNode;
}): ReactElement {
  return (
    <main className="pk-page">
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

export function Section(props: {
  title: string;
  description?: string;
  children: ReactNode;
}): ReactElement {
  return (
    <section className="pk-section">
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

export function Card(props: {
  title?: string;
  subtitle?: string;
  children: ReactNode;
}): ReactElement {
  return (
    <div className="pk-card">
      {props.title && <h3 className="pk-card-title">{props.title}</h3>}
      {props.subtitle && <p className="pk-card-sub">{props.subtitle}</p>}
      {props.children}
    </div>
  );
}

export function Badge(props: {
  tone?: "default" | "accent" | "ok" | "warn" | "danger";
  children: ReactNode;
}): ReactElement {
  return (
    <span className="pk-badge" data-tone={props.tone ?? "default"}>
      {props.children}
    </span>
  );
}

export function Button(props: {
  variant?: "default" | "primary";
  onClick?: () => void;
  children: ReactNode;
}): ReactElement {
  return (
    <button
      type="button"
      className="pk-btn"
      data-variant={props.variant ?? "default"}
      onClick={props.onClick}
    >
      {props.children}
    </button>
  );
}

export function Callout(props: {
  tone?: "accent" | "ok" | "warn" | "danger";
  title?: string;
  children: ReactNode;
}): ReactElement {
  return (
    <aside className="pk-callout" data-tone={props.tone ?? "accent"}>
      {props.title && <div className="pk-callout-title">{props.title}</div>}
      <div>{props.children}</div>
    </aside>
  );
}

export function MetricGrid(props: { children: ReactNode }): ReactElement {
  return <div className="pk-grid">{props.children}</div>;
}

export function Metric(props: {
  label: string;
  value: string | number;
  delta?: string;
}): ReactElement {
  return (
    <div className="pk-metric">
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

export function Tabs(props: {
  tabs: TabSpec[];
  defaultTab?: string;
}): ReactElement {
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
    <div>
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
