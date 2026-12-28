/**
 * Lightweight, theme-inheriting layout and content primitives for @/ui:
 * Page, Section, Card, Badge, Callout, Alert, Metric, MetricGrid, and Tabs.
 */
import type {
  CSSProperties,
  HTMLAttributes,
  KeyboardEvent as ReactKeyboardEvent,
  ReactElement,
  ReactNode,
} from "react";
import { useRef, useState } from "react";
import { scrollTabsByPage, useTabs } from "../hooks/useTabs.ts";
import { cx, Icon } from "./shared.tsx";

interface BoxProps {
  id?: string;
  children?: ReactNode;
  className?: string;
  style?: CSSProperties;
}

export interface PageProps extends Omit<BoxProps, "id"> {
  title: string;
  subtitle?: string;
  badge?: string;
}
export interface SectionProps extends BoxProps {
  title: string;
  description?: string;
}
export interface CardProps extends BoxProps {
  title?: string;
  subtitle?: string;
}
export interface BadgeProps extends HTMLAttributes<HTMLSpanElement> {
  tone?: "default" | "accent" | "ok" | "warn" | "danger";
}
export type AlertTone = NonNullable<BadgeProps["tone"]>;
export interface CalloutProps extends BoxProps {
  tone?: AlertTone;
  title?: string;
  role?: "alert" | "status";
}
export interface AlertProps extends BoxProps {
  title?: string;
  tone?: AlertTone;
}
export type MetricGridProps = Omit<BoxProps, "id">;
export interface MetricProps extends Omit<BoxProps, "id" | "children"> {
  label: string;
  value: string | number;
  delta?: string;
}
export interface TabSpec {
  id: string;
  label: string;
  content: ReactNode;
}
export interface TabsProps extends Omit<BoxProps, "children"> {
  tabs: TabSpec[];
  defaultTab?: string;
}

export function Page(p: PageProps): ReactElement {
  return (
    <main className={cx("pk-page", p.className)} style={p.style}>
      <header className="pk-page-head">
        {p.badge && (
          <div style={{ marginBottom: "8px" }}>
            <Badge tone="accent">{p.badge}</Badge>
          </div>
        )}
        <h1 className="pk-page-title">{p.title}</h1>
        {p.subtitle && <p className="pk-page-sub">{p.subtitle}</p>}
      </header>
      {p.children}
    </main>
  );
}

export function Section(p: SectionProps): ReactElement {
  return (
    <section
      id={p.id}
      className={cx("pk-section", p.className)}
      style={p.style}
    >
      <div className="pk-section-head">
        <h2 className="pk-section-title">{p.title}</h2>
        {p.description && <p className="pk-section-desc">{p.description}</p>}
      </div>
      {p.children}
    </section>
  );
}

export function Card(p: CardProps): ReactElement {
  return (
    <div id={p.id} className={cx("pk-card", p.className)} style={p.style}>
      {p.title && <h3 className="pk-card-title">{p.title}</h3>}
      {p.subtitle && <p className="pk-card-sub">{p.subtitle}</p>}
      {p.children}
    </div>
  );
}

export function Badge({
  tone = "default",
  className,
  ...rest
}: BadgeProps): ReactElement {
  return (
    <span {...rest} className={cx("pk-badge", className)} data-tone={tone} />
  );
}

export function Callout(p: CalloutProps): ReactElement {
  return (
    <aside
      id={p.id}
      role={p.role}
      className={cx("pk-callout", p.className)}
      data-tone={p.tone ?? "accent"}
      style={p.style}
    >
      {p.title && <div className="pk-callout-title">{p.title}</div>}
      <div>{p.children}</div>
    </aside>
  );
}

export function Alert(p: AlertProps): ReactElement {
  const tone = p.tone ?? "default";
  return (
    <Callout
      {...p}
      role={tone === "danger" || tone === "warn" ? "alert" : "status"}
      tone={tone}
      className={cx("pk-alert", p.className)}
    />
  );
}

export function MetricGrid(p: MetricGridProps): ReactElement {
  return (
    <div className={cx("pk-grid", p.className)} style={p.style}>
      {p.children}
    </div>
  );
}

export function Metric(p: MetricProps): ReactElement {
  return (
    <div className={cx("pk-metric", p.className)} style={p.style}>
      <div className="pk-metric-label">{p.label}</div>
      <div className="pk-metric-val">{p.value}</div>
      {p.delta && <div className="pk-metric-delta">{p.delta}</div>}
    </div>
  );
}

function nextTabIndex(key: string, idx: number, count: number): number {
  if (count <= 0) return -1;
  if (key === "ArrowRight") return (idx + 1) % count;
  if (key === "ArrowLeft") return (idx - 1 + count) % count;
  if (key === "Home") return 0;
  return key === "End" ? count - 1 : -1;
}

function TabsNavButton(p: {
  dir: "left" | "right";
  visible: boolean;
  disabled: boolean;
  onClick: () => void;
}): ReactElement | null {
  if (!p.visible) return null;
  const left = p.dir === "left";
  return (
    <button
      type="button"
      className={`pk-tabs-nav ${left ? "pk-tabs-nav-prev" : "pk-tabs-nav-next"}`}
      aria-label={left ? "Scroll tabs left" : "Scroll tabs right"}
      tabIndex={-1}
      disabled={p.disabled}
      onClick={p.onClick}
    >
      <Icon name={left ? "chevronLeft" : "chevronRight"} />
    </button>
  );
}

const flag = (on: boolean): "true" | undefined => (on ? "true" : undefined);

export function Tabs(props: TabsProps): ReactElement {
  const firstId = props.tabs[0]?.id ?? "";
  const [activeId, setActiveId] = useState(props.defaultTab ?? firstId);
  const barRef = useRef<HTMLDivElement | null>(null);
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const inkRef = useRef<HTMLSpanElement | null>(null);
  const panelsRef = useRef<HTMLDivElement | null>(null);
  const tabRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const currentId = props.tabs.find((t) => t.id === activeId)?.id ?? firstId;

  const { overflow, syncOverflow } = useTabs({
    barRef,
    scrollerRef,
    inkRef,
    panelsRef,
    tabRefs,
    tabIds: props.tabs.map((t) => t.id),
    activeId: currentId,
    onSelect: setActiveId,
  });

  const onKeyDown = (
    ev: ReactKeyboardEvent<HTMLButtonElement>,
    idx: number,
  ): void => {
    const nextTab = props.tabs[nextTabIndex(ev.key, idx, props.tabs.length)];
    if (!nextTab) return;
    ev.preventDefault();
    setActiveId(nextTab.id);
    tabRefs.current.get(nextTab.id)?.focus();
  };

  return (
    <div
      id={props.id}
      className={cx("pk-tabs", props.className)}
      style={props.style}
    >
      <div
        ref={barRef}
        className="pk-tabs-bar"
        data-overflowing={flag(overflow.isOverflowing)}
      >
        <TabsNavButton
          dir="left"
          visible={overflow.isOverflowing}
          disabled={!overflow.canScrollLeft}
          onClick={() => scrollTabsByPage(scrollerRef.current, -1)}
        />
        <div
          ref={scrollerRef}
          className="pk-tabs-scroller"
          role="tablist"
          data-fade-left={flag(overflow.canScrollLeft)}
          data-fade-right={flag(overflow.canScrollRight)}
          onScroll={syncOverflow}
        >
          {props.tabs.map((tab, idx) => {
            const selected = tab.id === currentId;
            return (
              <button
                key={tab.id}
                ref={(el) => {
                  if (el) tabRefs.current.set(tab.id, el);
                  else tabRefs.current.delete(tab.id);
                }}
                type="button"
                role="tab"
                className="pk-tab"
                data-label={tab.label}
                aria-selected={selected}
                tabIndex={selected ? 0 : -1}
                onClick={() => setActiveId(tab.id)}
                onKeyDown={(ev) => onKeyDown(ev, idx)}
              >
                {tab.label}
              </button>
            );
          })}
          <span ref={inkRef} className="pk-tabs-ink" aria-hidden="true" />
        </div>
        <TabsNavButton
          dir="right"
          visible={overflow.isOverflowing}
          disabled={!overflow.canScrollRight}
          onClick={() => scrollTabsByPage(scrollerRef.current, 1)}
        />
      </div>
      <div ref={panelsRef} className="pk-tabs-panels">
        {props.tabs.map((tab) => (
          <div
            key={tab.id}
            role="tabpanel"
            data-pair-tab-id={tab.id}
            hidden={tab.id !== currentId}
          >
            {tab.content}
          </div>
        ))}
      </div>
    </div>
  );
}
