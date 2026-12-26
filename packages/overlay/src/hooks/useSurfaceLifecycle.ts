/**
 * Focus, timer, message, and key-binding hooks for individual surfaces, kept
 * under `hooks/` so components stay free of direct effects.
 */
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type RefObject,
} from "react";
import type { HostModalState } from "../overlayConfig.ts";
import { readFiniteNumber, toRecord } from "../lib/decode.ts";
import { copyTextSafely } from "../lib/dom.ts";
import { isEditableNode } from "../overlayShortcuts.ts";
import { PREVIEW_ESCAPE_MSG } from "../previewBridge.ts";
import type { HostModalSurface } from "../store/overlayStore.ts";
import { attachmentUrl } from "../transport.ts";
import { prefersReducedMotion } from "./surfaceMotion.ts";
import {
  readEventDetail,
  createSingleTimer,
  useSingleTimer,
} from "./useDomPrimitives.ts";

/** Publishes the latest `handler` on `targetRef` while the caller is mounted. */
export function useHandlerRef<T>(
  targetRef: RefObject<(() => T) | null>,
  handler: () => T,
): void {
  const latest = useEffectEvent(handler);
  useEffect(() => {
    const bound = (): T => latest();
    targetRef.current = bound;
    return (): void => {
      if (targetRef.current === bound) targetRef.current = null;
    };
  }, [targetRef]);
}

export function useUnmountCallback(fn: () => void): void {
  const latest = useEffectEvent(fn);
  useEffect(() => (): void => latest(), []);
}

export function useCopyFeedback(confirmMs = 1500): {
  readonly copied: boolean;
  readonly copy: (text: string) => Promise<boolean>;
  readonly reset: () => void;
} {
  const [copied, setCopied] = useState(false);
  const timer = useSingleTimer();
  const reset = useCallback((): void => {
    timer.clear();
    setCopied(false);
  }, [timer]);
  const copy = useCallback(
    async (text: string): Promise<boolean> => {
      const ok = await copyTextSafely(text);
      if (!ok) {
        reset();
        return false;
      }
      setCopied(true);
      timer.start(() => setCopied(false), confirmMs);
      return true;
    },
    [confirmMs, reset, timer],
  );
  return { copied, copy, reset };
}

export function useFocusOnShow(
  elRef: RefObject<HTMLElement | null>,
  shown: boolean,
  pendingRef: RefObject<boolean>,
): void {
  useLayoutEffect(() => {
    if (!shown || !pendingRef.current) return;
    pendingRef.current = false;
    elRef.current?.focus({ preventScroll: true });
  }, [elRef, shown, pendingRef]);
}

export function useFocusOnOpen(
  elRef: RefObject<HTMLElement | null>,
  focusOnOpen: boolean,
): void {
  useEffect(() => {
    if (!focusOnOpen) return undefined;
    const rafId = window.requestAnimationFrame(() => {
      elRef.current?.focus({ preventScroll: true });
    });
    return (): void => window.cancelAnimationFrame(rafId);
  }, [elRef, focusOnOpen]);
}

/** Scrolls a new message into view, and again once its fold has opened. */
export function useScrollIntoViewOnTruth(
  elRef: RefObject<HTMLElement | null>,
  message: string | null,
): void {
  useEffect(() => {
    if (!message) return undefined;
    const scroll = (): void =>
      elRef.current?.scrollIntoView({ block: "nearest" });
    const rafId = window.requestAnimationFrame(scroll);
    const timerId = window.setTimeout(scroll, 230);
    return (): void => {
      window.cancelAnimationFrame(rafId);
      window.clearTimeout(timerId);
    };
  }, [elRef, message]);
}

const toHostModalState = (
  values: HostModalSurface["values"],
  attachments: HostModalSurface["attachments"],
  apiBase: string,
): HostModalState => ({
  values,
  attachments: attachments.map((att) => ({
    ...att,
    url: attachmentUrl(att, apiBase),
  })),
});

/**
 * Reports every change of a host modal's values or attachments to the host,
 * and returns a reader of the same state for submitting it.
 */
export function useHostModalDraftSync(
  surface: HostModalSurface,
  apiBase: string,
): () => HostModalState {
  const { spec, values, attachments } = surface;
  const reportDraft = useEffectEvent((state: HostModalState): void =>
    spec.onDraftChange?.(state),
  );
  const didMountRef = useRef(false);
  useEffect(() => {
    const state = toHostModalState(values, attachments, apiBase);
    if (didMountRef.current) reportDraft(state);
    didMountRef.current = true;
  }, [values, attachments, apiBase]);
  return () => toHostModalState(values, attachments, apiBase);
}

export function useOutlineStepShortcuts(
  prevHref: string | null,
  nextHref: string | null,
  onNavigate: (href: string) => void,
): void {
  const navigate = useEffectEvent(onNavigate);
  useEffect(() => {
    const hrefByKey = new Map([
      ["[", prevHref],
      ["]", nextHref],
    ]);
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const href = hrefByKey.get(event.key);
      if (!href || isEditableNode(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
      navigate(href);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return (): void => window.removeEventListener("keydown", onKeyDown, true);
  }, [prevHref, nextHref]);
}

// ── Compare panes ──

const COMPARE_SCROLL_MSG = "pair-compare-scroll";
const COMPARE_SCROLL_TO_MSG = "pair-compare-scroll-to";

export function useCompareMinWidthClose(
  vpWidth: number,
  minWidth: number,
  onClose: () => void,
): void {
  const close = useEffectEvent(onClose);
  useEffect(() => {
    if (vpWidth > 0 && vpWidth < minWidth) close();
  }, [vpWidth, minWidth]);
}

function readScrollRatio(data: Record<string, unknown> | null): number | null {
  if (data?.type !== COMPARE_SCROLL_MSG) return null;
  const ratio = readFiniteNumber(data.ratio);
  return ratio === null ? null : Math.min(1, Math.max(0, ratio));
}

/**
 * Mirrors one revision iframe's scroll ratio onto the other. The pane being
 * scrolled by us stays muted for a moment so its echo doesn't bounce back.
 */
export function useSyncedCompareFrames(opts: {
  readonly enabled: boolean;
  readonly leftRef: RefObject<HTMLIFrameElement | null>;
  readonly rightRef: RefObject<HTMLIFrameElement | null>;
  readonly onEscape: () => void;
}): void {
  const { enabled, leftRef, rightRef } = opts;
  const escape = useEffectEvent(opts.onEscape);
  useEffect(() => {
    let mutedPane = -1;
    const unmuteTimer = createSingleTimer();
    const onMessage = (event: MessageEvent): void => {
      const panes = [leftRef.current, rightRef.current];
      const from = panes.findIndex((p) => p?.contentWindow === event.source);
      if (!event.source || from < 0) return;
      const data = toRecord(event.data);
      if (data?.type === PREVIEW_ESCAPE_MSG) {
        escape();
        return;
      }
      const ratio = readScrollRatio(data);
      if (!enabled || mutedPane === from || ratio === null) return;
      mutedPane = 1 - from;
      unmuteTimer.start(() => {
        mutedPane = -1;
      }, 80);
      panes[mutedPane]?.contentWindow?.postMessage(
        { type: COMPARE_SCROLL_TO_MSG, ratio },
        "*",
      );
    };
    window.addEventListener("message", onMessage);
    return (): void => {
      window.removeEventListener("message", onMessage);
      unmuteTimer.clear();
    };
  }, [enabled, leftRef, rightRef]);
}

// ── Lightbox, dropdown, and navigation progress ──

const ZOOM_IN_KEYS = new Set(["+", "="]);
const ZOOM_OUT_KEYS = new Set(["-", "0"]);

function resolveZoomWidth(img: HTMLImageElement | null): number | null {
  if (!img) return null;
  const { width } = img.getBoundingClientRect();
  const hasDetail = img.naturalWidth > width * 1.15;
  return Math.max(320, hasDetail ? img.naturalWidth : Math.round(width * 1.8));
}

export function useLightboxZoom(imgRef: RefObject<HTMLImageElement | null>): {
  readonly zoomed: boolean;
  readonly style: CSSProperties | undefined;
  readonly toggle: () => void;
} {
  const [zoomWidth, setZoomWidth] = useState<number | null>(null);
  const zoomed = zoomWidth !== null;
  const setZoomed = (next: boolean): void => {
    if (next !== zoomed) {
      setZoomWidth(next ? resolveZoomWidth(imgRef.current) : null);
    }
  };
  const onKeyDown = useEffectEvent((event: KeyboardEvent): void => {
    const zoomIn = ZOOM_IN_KEYS.has(event.key);
    if (!zoomIn && !ZOOM_OUT_KEYS.has(event.key)) return;
    event.preventDefault();
    setZoomed(zoomIn);
  });
  useEffect(() => {
    const listener = (event: KeyboardEvent): void => onKeyDown(event);
    window.addEventListener("keydown", listener);
    return (): void => window.removeEventListener("keydown", listener);
  }, []);
  return {
    zoomed,
    style: zoomed
      ? { width: `${zoomWidth}px`, maxWidth: "none", maxHeight: "none" }
      : undefined,
    toggle: () => setZoomed(!zoomed),
  };
}

export function useDropdownKeyboardFocus(
  open: boolean,
  menuRef: RefObject<HTMLElement | null>,
  targetRef: RefObject<"selected" | "last" | null>,
): void {
  useEffect(() => {
    const target = targetRef.current;
    if (!open || !target || !menuRef.current) return;
    targetRef.current = null;
    const items = Array.from(
      menuRef.current.querySelectorAll<HTMLButtonElement>("button.cw-fm-row"),
    );
    const selected = items.find((btn) => btn.hasAttribute("data-selected"));
    (target === "last" ? items.at(-1) : (selected ?? items[0]))?.focus();
  }, [open, menuRef, targetRef]);
}

type NavProgressPhase = "idle" | "loading" | "completing";

interface NavProgressState {
  readonly phase: NavProgressPhase;
  readonly seq: number;
}

const NAV_SHOW_DELAY_MS = 150;
const NAV_COMPLETE_MS = 320;
const INITIAL_NAV_PROGRESS: NavProgressState = { phase: "idle", seq: 0 };

function readBarTransform(el: HTMLElement | null): string {
  if (!el) return "scaleX(0.2)";
  const raw = window.getComputedStyle(el).transform;
  return raw && raw !== "none" ? raw : "scaleX(0.2)";
}

export function useNavProgressState(
  barRef: RefObject<HTMLDivElement | null>,
): NavProgressState {
  const [state, setState] = useState<NavProgressState>(INITIAL_NAV_PROGRESS);
  const fromTransformRef = useRef("scaleX(0.2)");

  useEffect(() => {
    const showTimer = createSingleTimer();
    const safetyTimer = createSingleTimer();
    const begin = (): void => {
      setState((prev) => ({ phase: "loading", seq: prev.seq + 1 }));
    };
    const stop = (): void => {
      showTimer.clear();
      safetyTimer.clear();
      setState((prev) => {
        if (prev.phase !== "loading") return prev;
        if (prefersReducedMotion()) return { phase: "idle", seq: prev.seq };
        fromTransformRef.current = readBarTransform(barRef.current);
        return { phase: "completing", seq: prev.seq };
      });
    };
    const onPending = (event: Event): void => {
      const detail = readEventDetail(event);
      if (detail?.pending !== true) {
        stop();
        return;
      }
      if (detail.immediate === true) {
        showTimer.clear();
        begin();
      } else {
        showTimer.start(begin, NAV_SHOW_DELAY_MS);
      }
      safetyTimer.start(stop, 30_000);
    };
    window.addEventListener("pair-overlay:nav-pending", onPending);
    window.addEventListener("pair-overlay:route-changed", stop);
    return (): void => {
      showTimer.clear();
      safetyTimer.clear();
      window.removeEventListener("pair-overlay:nav-pending", onPending);
      window.removeEventListener("pair-overlay:route-changed", stop);
    };
  }, [barRef]);

  useLayoutEffect(() => {
    if (state.phase !== "completing") return undefined;
    const finish = (): void =>
      setState((prev) =>
        prev.phase === "completing" && prev.seq === state.seq
          ? { phase: "idle", seq: prev.seq }
          : prev,
      );
    const el = barRef.current;
    const timer = window.setTimeout(finish, NAV_COMPLETE_MS + 40);
    if (!el || typeof el.animate !== "function") {
      return (): void => window.clearTimeout(timer);
    }
    const parseScaleX = (raw: string): number => {
      const m = /matrix\(\s*([0-9.eE+-]+)/.exec(raw);
      if (m?.[1]) return Number.parseFloat(m[1]) || 0.15;
      const s = /scaleX\(\s*([0-9.eE+-]+)/.exec(raw);
      if (s?.[1]) return Number.parseFloat(s[1]) || 0.15;
      return 0.15;
    };
    const startScale = Math.max(
      0.08,
      Math.min(1, parseScaleX(fromTransformRef.current)),
    );
    const endScale = Math.min(1, startScale + 0.14);
    const anim = el.animate(
      [
        { transform: `scaleX(${startScale})`, opacity: 1 },
        { transform: `scaleX(${endScale})`, opacity: 0 },
      ],
      { duration: NAV_COMPLETE_MS, easing: "ease-out", fill: "forwards" },
    );
    anim.addEventListener("finish", finish, { once: true });
    return (): void => {
      window.clearTimeout(timer);
      anim.cancel();
    };
  }, [barRef, state.phase, state.seq]);

  return state;
}
