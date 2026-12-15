/**
 * Shadow DOM visual layer for inline Compare mode: fixed left-edge change
 * gutters (clicking jumps to that change) and a floating "In vN" / "Removed
 * since vN" previous-text card anchored to the active change with zero page
 * DOM mutation.
 */
import type { CSSProperties, ReactElement } from "react";
import { useEffect, useRef, useState } from "react";
import { useElementSize } from "../hooks/useElementSize.ts";
import { useViewportTick } from "../hooks/useViewportTick.ts";
import type { CompareChange, WasRun } from "../inlineCompare.ts";
import { isCompactViewport } from "../viewport.ts";

export interface CompareLayerProps {
  readonly active: boolean;
  readonly loading: boolean;
  readonly baseLabel: string;
  readonly changes: readonly CompareChange[];
  readonly activeIndex: number;
  readonly onSelectChange: (index: number) => void;
}

const CARD_GAP_PX = 8;
const CARD_PAD_PX = 12;
const FALLBACK_CARD_SIZE = { w: 360, h: 88 };

function computeWasCardStyle(
  rect: DOMRect,
  cardSize: { w: number; h: number },
): CSSProperties | null {
  const vh = window.innerHeight;
  const vw = window.innerWidth;
  if (rect.bottom < 0 || rect.top > vh) return null;
  const bottomClear = isCompactViewport() ? 132 : 68;
  let top = rect.bottom + CARD_GAP_PX;
  if (top + cardSize.h > vh - bottomClear) {
    top = rect.top - cardSize.h - CARD_GAP_PX;
  }
  const clampedTop = Math.max(
    CARD_PAD_PX,
    Math.min(vh - cardSize.h - CARD_PAD_PX, top),
  );
  const clampedLeft = Math.max(
    CARD_PAD_PX,
    Math.min(rect.left, vw - cardSize.w - CARD_PAD_PX),
  );
  return {
    left: `${Math.round(clampedLeft)}px`,
    top: `${Math.round(clampedTop)}px`,
  };
}

function WasRunsText(props: {
  readonly runs: readonly WasRun[];
}): ReactElement {
  return (
    <p className="cmp-was-body">
      {props.runs.map((run, idx) => {
        const sep = idx > 0 ? " " : "";
        if (run.deleted) {
          return (
            <span key={run.id}>
              {sep}
              <del>{run.text}</del>
            </span>
          );
        }
        return (
          <span key={run.id}>
            {sep}
            {run.text}
          </span>
        );
      })}
    </p>
  );
}

function CompareWasCard(props: {
  readonly change: CompareChange;
  readonly baseLabel: string;
}): ReactElement | null {
  const cardRef = useRef<HTMLElement | null>(null);
  const cardSize = useElementSize(cardRef, FALLBACK_CARD_SIZE);

  if (props.change.kind === "added" || props.change.wasRuns.length === 0) {
    return null;
  }
  const rect = props.change.el.getBoundingClientRect();
  const style = computeWasCardStyle(rect, cardSize);
  if (!style) return null;

  const heading =
    props.change.kind === "removed"
      ? `Removed since ${props.baseLabel}`
      : `In ${props.baseLabel}`;

  return (
    <section
      ref={cardRef}
      className="cmp-was-card"
      aria-label={heading}
      style={style}
    >
      <h4 className="cmp-was-hd">{heading}</h4>
      <WasRunsText runs={props.change.wasRuns} />
    </section>
  );
}

function isHostSidebarOpen(): boolean {
  return (
    typeof document !== "undefined" &&
    document.documentElement.hasAttribute("data-pair-sidebar-open")
  );
}

function useHostSidebarOpen(active: boolean): boolean {
  const [open, setOpen] = useState(isHostSidebarOpen);

  useEffect(() => {
    if (!active) return undefined;
    const sync = (): void => setOpen(isHostSidebarOpen());
    sync();
    window.addEventListener("pair-overlay:sidebar-toggled", sync);
    const observer =
      typeof MutationObserver === "undefined"
        ? null
        : new MutationObserver(sync);
    observer?.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-pair-sidebar-open"],
    });
    return (): void => {
      window.removeEventListener("pair-overlay:sidebar-toggled", sync);
      observer?.disconnect();
    };
  }, [active]);

  return active && open;
}

export function CompareLayer(props: CompareLayerProps): ReactElement | null {
  const sidebarOpen = useHostSidebarOpen(props.active);
  const show =
    props.active && !props.loading && props.changes.length > 0 && !sidebarOpen;
  useViewportTick(show, { trackPageScroll: true });
  if (!show) return null;

  const activeChange = props.changes[props.activeIndex];
  const vh = window.innerHeight;

  return (
    <>
      {props.changes.map((change, idx) => {
        const rect = change.el.getBoundingClientRect();
        if (rect.bottom < -20 || rect.top > vh + 20) return null;
        const left = Math.max(2, Math.round(rect.left - 22));
        return (
          <button
            key={change.id}
            type="button"
            className="cmp-gutter"
            data-kind={change.kind}
            aria-current={idx === props.activeIndex ? "true" : undefined}
            aria-label={`Change ${idx + 1} of ${props.changes.length}`}
            style={{
              left: `${left}px`,
              top: `${Math.round(rect.top)}px`,
              height: `${Math.max(16, Math.round(rect.height))}px`,
            }}
            onClick={() => props.onSelectChange(idx)}
          />
        );
      })}
      {activeChange && (
        <CompareWasCard
          key={activeChange.id}
          change={activeChange}
          baseLabel={props.baseLabel}
        />
      )}
    </>
  );
}
