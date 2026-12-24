/**
 * External-system synchronization, DOM focus, animation, and subscription
 * hooks encapsulated under `hooks/` so product UI components stay free of
 * direct `useEffect` / `useLayoutEffect` calls.
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type RefObject,
} from "react";
import type { ThemeMode, ThemePresetId } from "@ryansaxe/pair-protocol";
import type {
  Attachment,
  OverlayOutlineConfig,
} from "@ryansaxe/pair-protocol/overlay-types";
import type { HostModalState } from "../hostBridge.ts";
import { copyTextSafely, ensureWindowGuard } from "../lib/dom.ts";
import { isEditableNode } from "../overlayShortcuts.ts";
import { PREVIEW_ESCAPE_MSG } from "../previewBridge.ts";
import {
  readOverlayPrefs,
  subscribeOverlayPrefs,
} from "../state/overlayPrefs.ts";
import {
  isDockPopoverSurface,
  type OverlaySurface,
} from "../store/overlayStore.ts";
import {
  applyOverlayThemeToDom,
  markOutlinePageSeen,
  parseThemeConfigResponse,
  readInitialOverlayTheme,
} from "../store/presentation.ts";
import type { OverlaySyncRuntime } from "../store/syncEffects.ts";
import { attachmentUrl } from "../transport.ts";
import {
  animateHighlightWash,
  animateOpenHeight,
  MOTION_EASE,
  MOTION_EXIT_MS,
  prefersReducedMotion,
} from "./surfaceMotion.ts";

// ── Root Overlay Sync, Guard, Outline Seen, & Route Dismiss ──

export function useOverlaySyncRuntime(
  runtime: OverlaySyncRuntime,
  live: {
    loadedRevision: number;
    onAnnotate: (selector: string, label: string) => void;
  },
): void {
  useEffect(() => {
    runtime.updateLiveContext(live);
  });
  useEffect(() => runtime.start(), [runtime]);
}

export function useWindowEscapeGuard(
  hostId: string,
  onEscape: () => boolean,
): void {
  const ref = useRef(onEscape);
  useEffect(() => {
    ref.current = onEscape;
  });
  useEffect(() => {
    const guard = ensureWindowGuard(hostId);
    guard.onEscape = (): boolean => ref.current();
    return (): void => {
      guard.onEscape = null;
    };
  }, [hostId]);
}

export function useMarkOutlineSeen(
  outline: OverlayOutlineConfig | undefined,
): void {
  useEffect(() => {
    markOutlinePageSeen(outline);
  }, [outline]);
}

export function useCloseDockPopoverOnRouteChange(
  currentRoute: string,
  surfaceKind: OverlaySurface["kind"],
  onClose: () => void,
): void {
  const prevRouteRef = useRef(currentRoute);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });
  useEffect(() => {
    if (prevRouteRef.current === currentRoute) return;
    prevRouteRef.current = currentRoute;
    if (isDockPopoverSurface(surfaceKind)) onCloseRef.current();
  }, [currentRoute, surfaceKind]);
}

// ── Shared Copy Feedback, Unmount, & Ref Bindings ──

export function useCopyFeedback(confirmMs = 1500): {
  readonly copied: boolean;
  readonly copy: (text: string) => Promise<boolean>;
  readonly reset: () => void;
} {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);
  useEffect(
    () => (): void => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    },
    [],
  );
  const reset = useCallback((): void => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setCopied(false);
  }, []);
  const copy = useCallback(
    async (text: string): Promise<boolean> => {
      const ok = await copyTextSafely(text);
      if (!ok) {
        reset();
        return false;
      }
      setCopied(true);
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        setCopied(false);
      }, confirmMs);
      return true;
    },
    [confirmMs, reset],
  );
  return { copied, copy, reset };
}

export function useUnmountCallback(fn: (() => void) | undefined): void {
  const ref = useRef(fn);
  useEffect(() => {
    ref.current = fn;
  });
  useEffect(
    () => (): void => {
      ref.current?.();
    },
    [],
  );
}

export function useSubmitHandlerBinding(
  targetRef: RefObject<(() => void) | null> | undefined,
  handler: () => void,
): void {
  const handlerRef = useRef(handler);
  useEffect(() => {
    handlerRef.current = handler;
  });
  useEffect(() => {
    if (!targetRef) return undefined;
    targetRef.current = (): void => handlerRef.current();
    return (): void => {
      targetRef.current = null;
    };
  }, [targetRef]);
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

export function useScrollIntoViewOnTruth(
  elRef: RefObject<HTMLElement | null>,
  message: string | null | undefined,
): void {
  useEffect(() => {
    if (!message) return undefined;
    const scroll = (): void => {
      const el = elRef.current;
      if (el && typeof el.scrollIntoView === "function") {
        el.scrollIntoView({ block: "nearest" });
      }
    };
    const rafId = window.requestAnimationFrame(scroll);
    const timerId = window.setTimeout(scroll, 230);
    return (): void => {
      window.cancelAnimationFrame(rafId);
      window.clearTimeout(timerId);
    };
  }, [elRef, message]);
}

// ── Send Popover Row Deletion / Insertion Motion ──

interface SendNoteRowSnap {
  readonly clone: HTMLElement;
  readonly height: number;
  readonly index: number;
}

interface PrevSendNoteSnap {
  readonly ids: Set<string>;
  readonly rows: Map<string, SendNoteRowSnap>;
}

function collapseDeletedNoteGhost(
  listEl: HTMLElement,
  info: SendNoteRowSnap,
): void {
  const { clone, height, index } = info;
  if (height <= 0 || typeof clone.animate !== "function") return;
  clone.removeAttribute("data-send-note-id");
  clone.setAttribute("data-send-note-ghost", "1");
  clone.setAttribute("aria-hidden", "true");
  clone.style.pointerEvents = "none";
  clone.style.overflow = "hidden";
  const rows = listEl.querySelectorAll<HTMLElement>("[data-send-note-id]");
  const before = rows[index] ?? null;
  if (before?.parentNode) before.parentNode.insertBefore(clone, before);
  else listEl.appendChild(clone);
  const anim = clone.animate(
    [
      { height: `${height}px`, opacity: 1 },
      { height: "0px", paddingTop: "0px", paddingBottom: "0px", opacity: 0 },
    ],
    { duration: MOTION_EXIT_MS, easing: MOTION_EASE },
  );
  const cleanup = (): void => {
    if (clone.parentNode) clone.remove();
  };
  anim.addEventListener("finish", cleanup, { once: true });
  anim.addEventListener("cancel", cleanup, { once: true });
}

function snapshotNoteRows(listEl: HTMLElement): PrevSendNoteSnap {
  const ids = new Set<string>();
  const rows = new Map<string, SendNoteRowSnap>();
  Array.from(
    listEl.querySelectorAll<HTMLElement>("[data-send-note-id]"),
  ).forEach((el, index) => {
    const id = el.getAttribute("data-send-note-id");
    if (!id) return;
    ids.add(id);
    const clone = el.cloneNode(true);
    if (clone instanceof HTMLElement) {
      rows.set(id, { clone, height: el.getBoundingClientRect().height, index });
    }
  });
  return { ids, rows };
}

function animateSendNoteDiff(
  listEl: HTMLElement,
  prev: PrevSendNoteSnap,
  nextSnap: PrevSendNoteSnap,
): void {
  for (const [id, info] of prev.rows.entries()) {
    if (!nextSnap.ids.has(id)) collapseDeletedNoteGhost(listEl, info);
  }
  for (const el of listEl.querySelectorAll<HTMLElement>(
    "[data-send-note-id]",
  )) {
    const id = el.getAttribute("data-send-note-id");
    if (id && !prev.ids.has(id)) {
      animateOpenHeight(el, { durationMs: 200, translateY: -3 });
      animateHighlightWash(el, 800);
    }
  }
}

export function useSendNotesMotion(
  listRef: RefObject<HTMLDivElement | null>,
  noteIdsKey: string,
): void {
  const prevRef = useRef<PrevSendNoteSnap | null>(null);
  useLayoutEffect(() => {
    const listEl = listRef.current;
    if (!listEl || noteIdsKey.length < 0) return;
    for (const ghost of listEl.querySelectorAll("[data-send-note-ghost]")) {
      ghost.remove();
    }
    const prev = prevRef.current;
    const nextSnap = snapshotNoteRows(listEl);
    if (prev && !prefersReducedMotion()) {
      animateSendNoteDiff(listEl, prev, nextSnap);
    }
    prevRef.current = nextSnap;
  }, [listRef, noteIdsKey]);
}

// ── Settings Theme Sync & Overlay Prefs External Store ──

export function useOverlayPrefsSnapshot() {
  return useSyncExternalStore(
    subscribeOverlayPrefs,
    readOverlayPrefs,
    readOverlayPrefs,
  );
}

export function useThemeConfigSync(options: {
  hubBase: string;
  hostElement: HTMLElement;
}): {
  preset: ThemePresetId;
  mode: ThemeMode;
  saving: boolean;
  error: string | null;
  patchTheme: (patch: { preset?: ThemePresetId; mode?: ThemeMode }) => void;
} {
  const { hubBase, hostElement } = options;
  const [themeState, setThemeState] = useState(() =>
    readInitialOverlayTheme(hostElement),
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reqSeqRef = useRef(0);
  const lastConfirmedRef = useRef(themeState);
  const configUrl = `${hubBase}/api/config`;

  useEffect(() => {
    let active = true;
    void fetch(configUrl, { headers: { Accept: "application/json" } })
      .then((res) => (res.ok ? res.json() : null))
      .then((raw: unknown) => {
        if (!active || reqSeqRef.current > 0) return;
        const parsed = parseThemeConfigResponse(raw);
        if (parsed) {
          const next = { preset: parsed.preset, mode: parsed.mode };
          lastConfirmedRef.current = next;
          setThemeState(next);
          applyOverlayThemeToDom(parsed, hostElement);
        }
      })
      .catch(() => undefined);
    return (): void => {
      active = false;
    };
  }, [configUrl, hostElement]);

  const patchTheme = (patch: {
    preset?: ThemePresetId;
    mode?: ThemeMode;
  }): void => {
    const seq = ++reqSeqRef.current;
    setError(null);
    setThemeState((prev) => ({
      preset: patch.preset ?? prev.preset,
      mode: patch.mode ?? prev.mode,
    }));
    setSaving(true);
    void fetch(configUrl, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ theme: patch }),
    })
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const raw: unknown = await res.json();
        if (seq !== reqSeqRef.current) return;
        const parsed = parseThemeConfigResponse(raw);
        if (parsed) {
          const confirmed = { preset: parsed.preset, mode: parsed.mode };
          lastConfirmedRef.current = confirmed;
          setThemeState(confirmed);
          applyOverlayThemeToDom(parsed, hostElement);
        }
      })
      .catch(() => {
        if (seq !== reqSeqRef.current) return;
        setThemeState(lastConfirmedRef.current);
        setError("Could not save appearance settings. Check connection.");
      })
      .finally(() => {
        if (seq === reqSeqRef.current) setSaving(false);
      });
  };

  return { ...themeState, saving, error, patchTheme };
}

// ── HostModal, Outline, Compare, Lightbox, Dropdown, & NavProgress Hooks ──

export function useHostModalDraftSync(opts: {
  readonly values: Readonly<Record<string, string | boolean>>;
  readonly attachments: readonly Attachment[];
  readonly apiBase: string;
  readonly onDraftChange?: (state: HostModalState) => void;
}): void {
  const syncRef = useRef(opts.onDraftChange);
  useEffect(() => {
    syncRef.current = opts.onDraftChange;
  }, [opts.onDraftChange]);
  const didMountRef = useRef(false);
  useEffect(() => {
    if (!didMountRef.current) {
      didMountRef.current = true;
      return;
    }
    syncRef.current?.({
      values: opts.values,
      attachments: opts.attachments.map((att) => ({
        ...att,
        url: attachmentUrl(att, opts.apiBase),
      })),
    });
  }, [opts.values, opts.attachments, opts.apiBase]);
}

export function useOutlineStepShortcuts(
  prevHref: string | null,
  nextHref: string | null,
  onNavigate: (href: string) => void,
): void {
  const navRef = useRef(onNavigate);
  useEffect(() => {
    navRef.current = onNavigate;
  });
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (isEditableNode(event.target)) return;
      if (event.key === "[" && prevHref) {
        event.preventDefault();
        event.stopPropagation();
        navRef.current(prevHref);
      } else if (event.key === "]" && nextHref) {
        event.preventDefault();
        event.stopPropagation();
        navRef.current(nextHref);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return (): void => window.removeEventListener("keydown", onKeyDown, true);
  }, [prevHref, nextHref]);
}

const COMPARE_SCROLL_MSG = "pair-compare-scroll";
const COMPARE_SCROLL_TO_MSG = "pair-compare-scroll-to";

function readCompareScrollRatio(data: unknown): number | null {
  if (typeof data !== "object" || data === null) return null;
  if (Reflect.get(data, "type") !== COMPARE_SCROLL_MSG) return null;
  const ratio: unknown = Reflect.get(data, "ratio");
  if (typeof ratio !== "number" || !Number.isFinite(ratio)) return null;
  return Math.min(1, Math.max(0, ratio));
}

export function useCompareMinWidthClose(
  vpWidth: number,
  minWidth: number,
  onClose: () => void,
): void {
  useEffect(() => {
    if (vpWidth > 0 && vpWidth < minWidth) onClose();
  }, [vpWidth, minWidth, onClose]);
}

function resolveCompareSide(
  source: MessageEventSource | null,
  leftWin: Window | null,
  rightWin: Window | null,
): {
  readonly src: "left" | "right";
  readonly dst: "left" | "right";
  readonly win: Window | null;
} | null {
  if (leftWin && source === leftWin) {
    return { src: "left", dst: "right", win: rightWin };
  }
  if (rightWin && source === rightWin) {
    return { src: "right", dst: "left", win: leftWin };
  }
  return null;
}

const isPreviewEscapeData = (data: unknown): boolean =>
  typeof data === "object" &&
  data !== null &&
  Reflect.get(data, "type") === PREVIEW_ESCAPE_MSG;

function postCompareScroll(target: Window | null, ratio: number): void {
  if (!target) return;
  try {
    target.postMessage({ type: COMPARE_SCROLL_TO_MSG, ratio }, "*");
  } catch {
    // Ignore detached iframe windows
  }
}

export function useSyncedCompareFrames(opts: {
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
      const side = resolveCompareSide(
        event.source,
        leftRef.current?.contentWindow ?? null,
        rightRef.current?.contentWindow ?? null,
      );
      if (!side) return;
      if (isPreviewEscapeData(event.data)) {
        onEscape();
        return;
      }
      if (!enabled || syncingRef.current === side.src) return;
      const ratio = readCompareScrollRatio(event.data);
      if (ratio === null) return;
      syncingRef.current = side.dst;
      clearGuardSoon();
      postCompareScroll(side.win, ratio);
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

export function useLightboxZoom(imgRef: RefObject<HTMLImageElement | null>): {
  readonly zoomed: boolean;
  readonly style: CSSProperties | undefined;
  readonly toggle: () => void;
} {
  const [zoomed, setZoomed] = useState(false);
  const [zoomWidth, setZoomWidth] = useState<number | null>(null);
  const zoomIn = useCallback((): void => {
    const img = imgRef.current;
    if (img) {
      const rectW = img.getBoundingClientRect().width;
      const targetW =
        img.naturalWidth > rectW * 1.15
          ? img.naturalWidth
          : Math.round(rectW * 1.8);
      setZoomWidth(Math.max(320, targetW));
    }
    setZoomed(true);
  }, [imgRef]);
  const zoomOut = useCallback((): void => {
    setZoomed(false);
    setZoomWidth(null);
  }, []);
  const toggle = useCallback((): void => {
    if (zoomed) zoomOut();
    else zoomIn();
  }, [zoomed, zoomIn, zoomOut]);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "+" || event.key === "=") {
        event.preventDefault();
        if (!zoomed) zoomIn();
      } else if (event.key === "-" || event.key === "0") {
        event.preventDefault();
        if (zoomed) zoomOut();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return (): void => window.removeEventListener("keydown", onKeyDown);
  }, [zoomed, zoomIn, zoomOut]);
  const style: CSSProperties | undefined =
    zoomed && zoomWidth
      ? { width: `${zoomWidth}px`, maxWidth: "none", maxHeight: "none" }
      : undefined;
  return { zoomed, style, toggle };
}

export function useDropdownKeyboardFocus(
  open: boolean,
  menuRef: RefObject<HTMLElement | null>,
  targetRef: RefObject<"selected" | "last" | null>,
): void {
  useEffect(() => {
    if (!open || !targetRef.current || !menuRef.current) return;
    const target = targetRef.current;
    targetRef.current = null;
    const items = Array.from(
      menuRef.current.querySelectorAll<HTMLButtonElement>("button.cw-fm-row"),
    );
    if (items.length === 0) return;
    if (target === "last") {
      items.at(-1)?.focus();
      return;
    }
    const selected = items.find((btn) => btn.hasAttribute("data-selected"));
    (selected ?? items[0])?.focus();
  }, [open, menuRef, targetRef]);
}

export function useNavProgressVisible(): boolean {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    let showTimer: number | null = null;
    let safetyTimer: number | null = null;
    const clear = (): void => {
      if (showTimer !== null) window.clearTimeout(showTimer);
      if (safetyTimer !== null) window.clearTimeout(safetyTimer);
      showTimer = null;
      safetyTimer = null;
    };
    const stop = (): void => {
      clear();
      setVisible(false);
    };
    const onPending = (evt: Event): void => {
      const detail: unknown = evt instanceof CustomEvent ? evt.detail : null;
      const pending =
        typeof detail === "object" &&
        detail !== null &&
        Reflect.get(detail, "pending") === true;
      if (!pending) {
        stop();
        return;
      }
      clear();
      showTimer = window.setTimeout(() => {
        showTimer = null;
        setVisible(true);
      }, 80);
      safetyTimer = window.setTimeout(stop, 10_000);
    };
    window.addEventListener("pair-overlay:nav-pending", onPending);
    window.addEventListener("pair-overlay:route-changed", stop);
    return (): void => {
      clear();
      window.removeEventListener("pair-overlay:nav-pending", onPending);
      window.removeEventListener("pair-overlay:route-changed", stop);
    };
  }, []);
  return visible;
}
