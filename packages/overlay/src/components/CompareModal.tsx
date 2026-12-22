/**
 * Desktop-only (>= 900px) dual-iframe revision Compare modal.
 * Renders two live same-origin revision iframes (`__pair_preview=1` keeps the
 * nested overlay hidden) with clean pane headers (version `<select>` +
 * `Open vN ↗` only), Swap, and re-entrancy-guarded percentage Sync scroll.
 */
import type { ReactElement } from "react";
import { useEffect, useRef, useState } from "react";
import { ArrowLeftRight, ArrowUpRight, Link2 } from "lucide-react";
import type {
  OverlayOutlineConfig,
  OverlayRevisionEntry,
} from "@ryansaxe/pair-protocol/overlay-types";
import {
  appendPreviewParam,
  canonicalizeRevisionHref,
  navigateHostOrAssign,
} from "../route.ts";
import { PREVIEW_ESCAPE_MSG } from "../previewBridge.ts";
import { useVisualViewportSelect } from "../viewport.ts";
import { OverlaySurface } from "./OverlaySurface.tsx";
import { SurfaceHeader } from "./SurfaceHeader.tsx";

const COMPARE_MIN_VIEWPORT_WIDTH = 900;
const COMPARE_SCROLL_MSG = "pair-compare-scroll";
const COMPARE_SCROLL_TO_MSG = "pair-compare-scroll-to";

const selectViewportWidth = (snap: { readonly width: number }): number =>
  snap.width;

export interface CompareModalProps {
  readonly outline: OverlayOutlineConfig;
  readonly initialLeftRev?: number;
  readonly initialRightRev?: number;
  readonly onClose: () => void;
}

function pickInitialRevs(opts: {
  readonly revisions: readonly OverlayRevisionEntry[];
  readonly currentRevision: number;
  readonly initialLeft?: number;
  readonly initialRight?: number;
}): { readonly left: number; readonly right: number } {
  const { revisions, currentRevision, initialLeft, initialRight } = opts;
  const latest = revisions[0]?.revision ?? 1;
  const second = revisions[1]?.revision ?? latest;
  const has = (rev: number | undefined): rev is number =>
    rev !== undefined && revisions.some((entry) => entry.revision === rev);
  const right = has(initialRight) ? initialRight : latest;
  const fallbackLeft =
    currentRevision < latest && has(currentRevision) ? currentRevision : second;
  const left = has(initialLeft) ? initialLeft : fallbackLeft;
  return { left, right };
}

function resolveRevisionEntry(
  revisions: readonly OverlayRevisionEntry[],
  rev: number,
): OverlayRevisionEntry | undefined {
  return revisions.find((entry) => entry.revision === rev) ?? revisions[0];
}

function readCompareScrollRatio(data: unknown): number | null {
  if (typeof data !== "object" || data === null) return null;
  if (Reflect.get(data, "type") !== COMPARE_SCROLL_MSG) return null;
  const ratio: unknown = Reflect.get(data, "ratio");
  if (typeof ratio !== "number" || !Number.isFinite(ratio)) return null;
  return Math.min(1, Math.max(0, ratio));
}

function isPreviewEscapeEvent(data: unknown): boolean {
  return (
    typeof data === "object" &&
    data !== null &&
    Reflect.get(data, "type") === PREVIEW_ESCAPE_MSG
  );
}

function postScrollRatio(
  target: Window | null | undefined,
  ratio: number,
): void {
  if (!target) return;
  try {
    target.postMessage({ type: COMPARE_SCROLL_TO_MSG, ratio }, "*");
  } catch {
    // Ignore detached iframe windows
  }
}

function resolveCompareSource(
  source: MessageEventSource | null,
  leftWin: Window | null,
  rightWin: Window | null,
): {
  readonly srcSide: "left" | "right";
  readonly dstSide: "left" | "right";
  readonly dstWin: Window | null;
} | null {
  if (leftWin && source === leftWin) {
    return { srcSide: "left", dstSide: "right", dstWin: rightWin };
  }
  if (rightWin && source === rightWin) {
    return { srcSide: "right", dstSide: "left", dstWin: leftWin };
  }
  return null;
}

function useSyncedCompareFrames(opts: {
  readonly enabled: boolean;
  readonly leftRef: { current: HTMLIFrameElement | null };
  readonly rightRef: { current: HTMLIFrameElement | null };
  readonly onEscape: () => void;
}): void {
  const { enabled, leftRef, rightRef, onEscape } = opts;
  const syncingRef = useRef<"left" | "right" | null>(null);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    const clearGuardSoon = (): void => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        syncingRef.current = null;
      }, 80);
    };

    const onMessage = (event: MessageEvent): void => {
      const matched = resolveCompareSource(
        event.source,
        leftRef.current?.contentWindow ?? null,
        rightRef.current?.contentWindow ?? null,
      );
      if (!matched) return;
      if (isPreviewEscapeEvent(event.data)) {
        onEscape();
        return;
      }
      if (!enabled || syncingRef.current === matched.srcSide) return;
      const ratio = readCompareScrollRatio(event.data);
      if (ratio === null) return;
      syncingRef.current = matched.dstSide;
      clearGuardSoon();
      postScrollRatio(matched.dstWin, ratio);
    };

    window.addEventListener("message", onMessage);
    return (): void => {
      window.removeEventListener("message", onMessage);
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      syncingRef.current = null;
    };
  }, [enabled, leftRef, rightRef, onEscape]);
}

function ComparePane(props: {
  readonly side: "left" | "right";
  readonly rev: number;
  readonly total: number;
  readonly latestRevision: number;
  readonly revisions: readonly OverlayRevisionEntry[];
  readonly iframeRef: { current: HTMLIFrameElement | null };
  readonly onChangeRev: (rev: number) => void;
  readonly onOpenRev: (href: string) => void;
}): ReactElement {
  const entry = resolveRevisionEntry(props.revisions, props.rev);
  const openHref = entry
    ? canonicalizeRevisionHref(entry.href, {
        revision: entry.revision,
        isLatest: entry.revision === props.latestRevision,
      })
    : "/";
  const iframeSrc = appendPreviewParam(openHref);
  const sideLabel = props.side === "left" ? "Left" : "Right";

  return (
    <section className="compare-pane" aria-label={`${sideLabel} revision`}>
      <div className="compare-pane-hd">
        <select
          className="compare-rev-select"
          aria-label={`${sideLabel} revision`}
          value={props.rev}
          onChange={(event) =>
            props.onChangeRev(Number(event.currentTarget.value))
          }
        >
          {props.revisions.map((item) => (
            <option key={item.revision} value={item.revision}>
              v{item.revision} of {props.total}
            </option>
          ))}
        </select>
        <a
          className="compare-open-link"
          href={openHref}
          onClick={(event) => {
            event.preventDefault();
            props.onOpenRev(openHref);
          }}
        >
          <span>Open v{props.rev}</span>
          <ArrowUpRight size={12} aria-hidden="true" />
        </a>
      </div>
      <div className="compare-frame-wrap">
        <iframe
          ref={props.iframeRef}
          className="compare-iframe"
          title={`${sideLabel} preview v${props.rev}`}
          src={iframeSrc}
          sandbox="allow-scripts"
        />
      </div>
    </section>
  );
}

export function CompareModal(props: CompareModalProps): ReactElement | null {
  const { outline, onClose } = props;
  const vpWidth = useVisualViewportSelect(selectViewportWidth);
  const activePage = outline.pages.find((p) => p.current) ?? outline.pages[0];
  const revisions = (activePage?.revisions ?? []).toSorted(
    (a, b) => b.revision - a.revision,
  );
  const latestRevision = activePage?.latestRevision ?? outline.latestRevision;
  const totalRevs = Math.max(latestRevision, revisions.length);

  const initial = pickInitialRevs({
    revisions,
    currentRevision: outline.currentRevision,
    initialLeft: props.initialLeftRev,
    initialRight: props.initialRightRev,
  });
  const [leftRev, setLeftRev] = useState(initial.left);
  const [rightRev, setRightRev] = useState(initial.right);
  const [syncScroll, setSyncScroll] = useState(true);

  const leftRef = useRef<HTMLIFrameElement | null>(null);
  const rightRef = useRef<HTMLIFrameElement | null>(null);

  useEffect(() => {
    if (vpWidth > 0 && vpWidth < COMPARE_MIN_VIEWPORT_WIDTH) {
      onClose();
    }
  }, [vpWidth, onClose]);

  useSyncedCompareFrames({
    enabled: syncScroll,
    leftRef,
    rightRef,
    onEscape: onClose,
  });

  const handleSwap = (): void => {
    const prevLeft = leftRev;
    setLeftRev(rightRev);
    setRightRev(prevLeft);
  };

  const handleOpenRev = (href: string): void => {
    onClose();
    navigateHostOrAssign(href);
  };

  if (revisions.length < 2) return null;

  return (
    <OverlaySurface
      className="compare-modal"
      stageClassName="compare-scrim"
      stageZIndex="var(--z-modal, 2147483030)"
      placement="center"
      scrim="always"
      ariaModal
      ariaLabel="Compare revisions"
      modalFocus={{
        autoFocus: true,
        focusContainer: true,
        restoreSelector: '[data-act="outline"]',
        lockScroll: true,
      }}
      onDismiss={onClose}
    >
      <SurfaceHeader
        className="compare-hd"
        title={<span className="compare-title">Compare revisions</span>}
        actions={
          <div className="compare-hd-controls">
            <button
              type="button"
              className="compare-ctl-btn"
              onClick={handleSwap}
            >
              <ArrowLeftRight size={13} aria-hidden="true" />
              <span>Swap</span>
            </button>
            <button
              type="button"
              className={
                syncScroll ? "compare-ctl-btn is-active" : "compare-ctl-btn"
              }
              aria-pressed={syncScroll}
              onClick={() => setSyncScroll((prev) => !prev)}
            >
              <Link2 size={13} aria-hidden="true" />
              <span>Sync scroll: {syncScroll ? "On" : "Off"}</span>
            </button>
          </div>
        }
        closeLabel="Close compare"
        onClose={onClose}
      />
      <div className="compare-grid">
        <ComparePane
          side="left"
          rev={leftRev}
          total={totalRevs}
          latestRevision={latestRevision}
          revisions={revisions}
          iframeRef={leftRef}
          onChangeRev={setLeftRev}
          onOpenRev={handleOpenRev}
        />
        <ComparePane
          side="right"
          rev={rightRev}
          total={totalRevs}
          latestRevision={latestRevision}
          revisions={revisions}
          iframeRef={rightRef}
          onChangeRev={setRightRev}
          onOpenRev={handleOpenRev}
        />
      </div>
    </OverlaySurface>
  );
}
