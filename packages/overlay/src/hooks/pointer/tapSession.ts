/**
 * Page-goes-first taps: a press only opens a comment when the page itself did
 * nothing with it, judged by its own handlers and by DOM mutations.
 */
import {
  hasActiveTextSelection,
  isAriaWidgetOrPopup,
  isExcludedHostTarget,
  isInteractiveCustomControl,
  isMeaningfulMutation,
  isNativeInteractive,
  pickClickTarget,
} from "../../targeting/domTarget.ts";
import type { PointerPoint } from "../../targeting/pointerMachine.ts";
import { createSingleTimer } from "../scheduling.ts";
import {
  capturePressOrigin,
  didScrollSince,
  distanceBetween,
  pickElement,
  pointOf,
  type PointerContext,
  type PressOrigin,
} from "./pointerContext.ts";

/** WebKit can skip the click after a tap, so the release settles it instead. */
const WEBKIT_CLICK_FALLBACK_MS = 45;
const TAP_SLOP_PX = 6;

interface TapSession extends PressOrigin {
  readonly hadSelection: boolean;
  readonly startTarget: Element;
  reacted: boolean;
  /** The event page handlers are running for right now, if any. */
  activeEvent: string | null;
  /** Whether that event's microtasks may still be mutating the page. */
  microtaskOpen: boolean;
}

const isStaticInteractive = (hit: Element): boolean =>
  isNativeInteractive(hit) ||
  isAriaWidgetOrPopup(hit) ||
  isInteractiveCustomControl(hit, pickClickTarget(hit));

export function createTapTracker(
  ctx: PointerContext,
  hover: { readonly clear: () => void; readonly dropDetached: () => void },
) {
  const { readOptions, hostElement, reacted } = ctx;
  const fallbackTimer = createSingleTimer();
  let session: TapSession | null = null;

  const markReacted = (tap: TapSession): void => {
    tap.reacted = true;
    reacted.add(tap.startTarget);
    const block = pickClickTarget(tap.startTarget);
    if (block) reacted.add(block);
  };
  const hasMeaningful = (records: readonly MutationRecord[]): boolean =>
    records.some((rec) => isMeaningfulMutation(rec, hostElement));

  const observer = new MutationObserver((records) => {
    hover.dropDetached();
    if (!session || (session.activeEvent === null && !session.microtaskOpen)) {
      return;
    }
    if (hasMeaningful(records)) markReacted(session);
  });
  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeOldValue: true,
    characterData: true,
    characterDataOldValue: true,
  });

  const isBlocked = (
    tap: TapSession,
    pt: PointerPoint,
    detail: number,
  ): boolean => {
    const opts = readOptions();
    return (
      !opts.commentEnabled ||
      opts.pickMode ||
      opts.captureMode ||
      tap.hadSelection ||
      detail >= 2 ||
      didScrollSince(tap) ||
      hasActiveTextSelection() ||
      opts.hitTestHighlight(pt.x, pt.y) !== null
    );
  };

  const openComment = (tap: TapSession): void => {
    const opts = readOptions();
    const target = tap.startTarget.isConnected
      ? pickClickTarget(tap.startTarget)
      : null;
    if (
      !target ||
      isExcludedHostTarget(target, hostElement, opts.ignoreSelectors) ||
      isInteractiveCustomControl(tap.startTarget, target)
    ) {
      return;
    }
    hover.clear();
    pickElement(target, opts);
  };

  const finalize = (tap: TapSession, event: MouseEvent): void => {
    if (session === tap) session = null;
    fallbackTimer.clear();
    const pt = pointOf(event);
    const { detail } = event;
    window.setTimeout(() => {
      const pageReacted =
        tap.reacted ||
        hasMeaningful(observer.takeRecords()) ||
        tap.activeEvent !== null;
      tap.microtaskOpen = false;
      if (pageReacted) {
        hover.clear();
        markReacted(tap);
      } else if (!isBlocked(tap, pt, detail)) {
        openComment(tap);
      }
    }, 0);
  };

  const onRelease = (tap: TapSession, event: PointerEvent): void => {
    if (
      distanceBetween(pointOf(event), tap) >= TAP_SLOP_PX ||
      didScrollSince(tap)
    ) {
      session = null;
      return;
    }
    fallbackTimer.start(() => {
      if (session === tap) finalize(tap, event);
    }, WEBKIT_CLICK_FALLBACK_MS);
  };

  return {
    isActive: (): boolean => session !== null,
    cancel: (): void => {
      session = null;
    },
    markScrolled: (): void => {
      if (session) session.scrolled = true;
    },
    markCaptured: (): void => {
      if (session) session.reacted = true;
    },
    begin: (event: PointerEvent): void => {
      observer.takeRecords();
      const hit =
        event.target instanceof Element
          ? event.target
          : document.elementFromPoint(event.clientX, event.clientY);
      const { ignoreSelectors } = readOptions();
      const usable =
        hit &&
        !isExcludedHostTarget(hit, hostElement, ignoreSelectors) &&
        !isStaticInteractive(hit);
      session = usable
        ? {
            ...capturePressOrigin(event),
            hadSelection: hasActiveTextSelection(),
            startTarget: hit,
            reacted: false,
            activeEvent: "pointerdown",
            microtaskOpen: false,
          }
        : null;
    },
    /** Capture phase: page handlers for `event` run after this. */
    enterEvent: (event: Event): void => {
      if (!session) return;
      observer.takeRecords();
      // The previous event never bubbled back here, so the page stopped it.
      if (session.activeEvent !== null) markReacted(session);
      session.activeEvent = event.type;
    },
    /** Bubble phase: page handlers for `event` have all run. */
    leaveEvent: (event: Event): void => {
      const tap = session;
      if (!tap) return;
      if (tap.activeEvent === event.type) tap.activeEvent = null;
      if (event.defaultPrevented || hasMeaningful(observer.takeRecords())) {
        tap.reacted = true;
      }
      tap.microtaskOpen = true;
      void Promise.resolve().then(() => {
        if (hasMeaningful(observer.takeRecords())) markReacted(tap);
        tap.microtaskOpen = false;
      });
      if (event.type === "click" && event instanceof MouseEvent) {
        finalize(tap, event);
        return;
      }
      if (event.type === "pointerup" && event instanceof PointerEvent) {
        onRelease(tap, event);
      }
    },
    dispose: (): void => {
      observer.disconnect();
      fallbackTimer.clear();
    },
  };
}
