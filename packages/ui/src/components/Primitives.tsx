/**
 * Lightweight, theme-inheriting layout and content primitives for @/ui:
 * Page, Section, Card, Badge, Callout, Metric, MetricGrid, and Tabs.
 */
import type {
  CSSProperties,
  HTMLAttributes,
  KeyboardEvent as ReactKeyboardEvent,
  ReactElement,
  ReactNode,
} from "react";
import { useCallback, useEffect, useRef, useState } from "react";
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
  tone?: "default" | "accent" | "ok" | "warn" | "danger";
  title?: string;
  role?: "alert" | "status";
  children?: ReactNode;
  className?: string;
  style?: CSSProperties;
}

export function Callout(props: CalloutProps): ReactElement {
  return (
    <aside
      id={props.id}
      role={props.role}
      className={cx("pk-callout", props.className)}
      data-tone={props.tone ?? "accent"}
      style={props.style}
    >
      {props.title && <div className="pk-callout-title">{props.title}</div>}
      <div>{props.children}</div>
    </aside>
  );
}

export type AlertTone = NonNullable<CalloutProps["tone"]>;

export interface AlertProps {
  id?: string;
  title?: string;
  tone?: AlertTone;
  children?: ReactNode;
  className?: string;
  style?: CSSProperties;
}

export function Alert(props: AlertProps): ReactElement {
  const tone = props.tone ?? "default";
  const role = tone === "danger" || tone === "warn" ? "alert" : "status";
  return (
    <Callout
      id={props.id}
      role={role}
      tone={tone}
      title={props.title}
      className={cx("pk-alert", props.className)}
      style={props.style}
    >
      {props.children}
    </Callout>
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

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

function TabsChevronIcon(props: {
  readonly direction: "left" | "right";
}): ReactElement {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
    >
      <path
        d={
          props.direction === "left"
            ? "M10 3.5L5.5 8L10 12.5"
            : "M6 3.5L10.5 8L6 12.5"
        }
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

interface TabsOverflowState {
  readonly isOverflowing: boolean;
  readonly canScrollLeft: boolean;
  readonly canScrollRight: boolean;
}

function measureTabsOverflow(
  bar: HTMLDivElement,
  scroller: HTMLDivElement,
): TabsOverflowState {
  const isOverflowing = scroller.scrollWidth > bar.clientWidth + 1;
  const canScrollLeft = isOverflowing && scroller.scrollLeft > 1;
  const canScrollRight =
    isOverflowing &&
    scroller.scrollLeft + scroller.clientWidth < scroller.scrollWidth - 1;
  return { isOverflowing, canScrollLeft, canScrollRight };
}

function resolveNextTabIndex(
  key: string,
  currentIdx: number,
  count: number,
): number {
  if (count <= 0) return -1;
  if (key === "ArrowRight") return (currentIdx + 1) % count;
  if (key === "ArrowLeft") return (currentIdx - 1 + count) % count;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return -1;
}

function useTabsOverflow(
  barRef: { current: HTMLDivElement | null },
  scrollerRef: { current: HTMLDivElement | null },
  tabCount: number,
): { overflow: TabsOverflowState; syncOverflow: () => void } {
  const [overflow, setOverflow] = useState<TabsOverflowState>({
    isOverflowing: false,
    canScrollLeft: false,
    canScrollRight: false,
  });

  const syncOverflow = useCallback(() => {
    const bar = barRef.current;
    const scroller = scrollerRef.current;
    if (!bar || !scroller) return;
    const next = measureTabsOverflow(bar, scroller);
    setOverflow((prev) =>
      prev.isOverflowing === next.isOverflowing &&
      prev.canScrollLeft === next.canScrollLeft &&
      prev.canScrollRight === next.canScrollRight
        ? prev
        : next,
    );
  }, [barRef, scrollerRef]);

  useEffect(() => {
    if (tabCount < 0) return undefined;
    syncOverflow();
    const bar = barRef.current;
    const scroller = scrollerRef.current;
    if (!bar || !scroller || typeof ResizeObserver === "undefined") {
      return undefined;
    }
    const ro = new ResizeObserver(syncOverflow);
    ro.observe(bar);
    ro.observe(scroller);
    return () => ro.disconnect();
  }, [barRef, scrollerRef, syncOverflow, tabCount]);

  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return undefined;
    const onWheel = (event: WheelEvent): void => {
      const bar = barRef.current;
      if (!bar || event.deltaX !== 0 || event.deltaY === 0) return;
      const state = measureTabsOverflow(bar, scroller);
      const shouldConsume =
        (event.deltaY > 0 && state.canScrollRight) ||
        (event.deltaY < 0 && state.canScrollLeft);
      if (shouldConsume) {
        event.preventDefault();
        scroller.scrollLeft += event.deltaY;
      }
    };
    scroller.addEventListener("wheel", onWheel, { passive: false });
    return () => scroller.removeEventListener("wheel", onWheel);
  }, [barRef, scrollerRef]);

  return { overflow, syncOverflow };
}

function TabsNavButton(props: {
  readonly direction: "left" | "right";
  readonly visible: boolean;
  readonly disabled: boolean;
  readonly onClick: () => void;
}): ReactElement | null {
  if (!props.visible) return null;
  const isLeft = props.direction === "left";
  return (
    <button
      type="button"
      className={
        isLeft ? "pk-tabs-nav pk-tabs-nav-prev" : "pk-tabs-nav pk-tabs-nav-next"
      }
      aria-label={isLeft ? "Scroll tabs left" : "Scroll tabs right"}
      tabIndex={-1}
      disabled={props.disabled}
      onClick={props.onClick}
    >
      <TabsChevronIcon direction={props.direction} />
    </button>
  );
}

function scrollTabsByPage(scroller: HTMLDivElement | null, dir: -1 | 1): void {
  if (!scroller) return;
  const step = Math.max(120, Math.round(scroller.clientWidth * 0.65));
  scroller.scrollBy({
    left: dir * step,
    behavior: prefersReducedMotion() ? "auto" : "smooth",
  });
}

function flagAttr(active: boolean): "true" | undefined {
  return active ? "true" : undefined;
}

export function Tabs(props: TabsProps): ReactElement {
  const firstTabId = props.tabs[0]?.id ?? "";
  const [activeId, setActiveId] = useState(props.defaultTab ?? firstTabId);
  const barRef = useRef<HTMLDivElement | null>(null);
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const tabRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const didMountRef = useRef(false);

  const tabIds = props.tabs.map((tab) => tab.id);
  useTabReveal(tabIds, setActiveId);
  const resolvedActiveId =
    props.tabs.find((tab) => tab.id === activeId)?.id ?? firstTabId;
  const { overflow, syncOverflow } = useTabsOverflow(
    barRef,
    scrollerRef,
    props.tabs.length,
  );

  useEffect(() => {
    if (!didMountRef.current) {
      didMountRef.current = true;
      return;
    }
    const tabEl = tabRefs.current.get(resolvedActiveId);
    if (!tabEl || typeof tabEl.scrollIntoView !== "function") return;
    tabEl.scrollIntoView({
      block: "nearest",
      inline: "nearest",
      behavior: prefersReducedMotion() ? "auto" : "smooth",
    });
  }, [resolvedActiveId]);

  const handleTabKeyDown = (
    event: ReactKeyboardEvent<HTMLButtonElement>,
    idx: number,
  ): void => {
    const nextIdx = resolveNextTabIndex(event.key, idx, props.tabs.length);
    if (nextIdx < 0) return;
    event.preventDefault();
    const nextTab = props.tabs[nextIdx];
    if (!nextTab) return;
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
        data-overflowing={flagAttr(overflow.isOverflowing)}
      >
        <TabsNavButton
          direction="left"
          visible={overflow.isOverflowing}
          disabled={!overflow.canScrollLeft}
          onClick={() => scrollTabsByPage(scrollerRef.current, -1)}
        />
        <div
          ref={scrollerRef}
          className="pk-tabs-scroller"
          role="tablist"
          data-fade-left={flagAttr(overflow.canScrollLeft)}
          data-fade-right={flagAttr(overflow.canScrollRight)}
          onScroll={syncOverflow}
        >
          {props.tabs.map((tab, idx) => {
            const selected = tab.id === resolvedActiveId;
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
                aria-selected={selected}
                tabIndex={selected ? 0 : -1}
                onClick={() => setActiveId(tab.id)}
                onKeyDown={(ev) => handleTabKeyDown(ev, idx)}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
        <TabsNavButton
          direction="right"
          visible={overflow.isOverflowing}
          disabled={!overflow.canScrollRight}
          onClick={() => scrollTabsByPage(scrollerRef.current, 1)}
        />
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
