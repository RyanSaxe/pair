/**
 * Pure presentation selectors: console and dock visibility, the live status
 * pill, offline handoff text, and route titles.
 */
import type {
  FeedbackState,
  OverlayConfig,
  OverlayOutlineConfig,
} from "@ryansaxe/pair-protocol/overlay-types";
import {
  buildIdleStatusPill,
  selectStatusPill,
  type StatusBanner,
  type StatusPillModel,
} from "../console/statusModel.ts";
import type { HostStatusMessage } from "../hostBridge.ts";
import { computeItemNumbers } from "../lib/dom.ts";
import { normalizeRoutePath } from "../route.ts";
import { readDefaultCommentMode } from "../state/overlayPrefs.ts";
import { isCoarsePointer } from "../viewport.ts";
import {
  buildPastRevisionConsoleInfo,
  type PastRevisionConsoleInfo,
} from "./outline.ts";
import {
  isDockPopoverSurface,
  MODAL_BLOCKED_SURFACES,
  type OverlayState,
  type OverlaySurface,
  type RawBanner,
} from "./overlayStore.ts";

export type { PastRevisionConsoleInfo } from "./outline.ts";

const DOCK_TOOLTIP_SUPPRESSED_SURFACES = new Set<OverlaySurface["kind"]>([
  "send",
  "outline",
  "compare",
  "comments",
  "sheet",
  "settings",
]);

const CAPTURE_STATUS_PILL: StatusPillModel = {
  tone: "accent",
  text: "Drag to capture region",
  actionLabel: "Cancel",
  action: { kind: "cancel_capture" },
  bypassSuppress: true,
};

function resolveConsoleStatus(
  pill: StatusPillModel | null,
  pickMode: boolean,
  captureMode: boolean,
): StatusPillModel | null {
  if (captureMode) return CAPTURE_STATUS_PILL;
  if (!pickMode) return pill;
  return {
    tone: "accent",
    text: isCoarsePointer()
      ? "Tap anything to comment"
      : "Click anything to comment",
    actionLabel: "Cancel",
    action: { kind: "cancel_pick" },
    bypassSuppress: true,
  };
}

function describeStatus(
  status: StatusPillModel | null,
  past: PastRevisionConsoleInfo | null,
): string {
  if (status) return status.text;
  return past
    ? `v${past.currentRevision} of ${past.latestRevision} · Read only`
    : "";
}

function isConsoleHidden(
  kind: OverlaySurface["kind"],
  layout: {
    readonly sidebarOpen: boolean;
    readonly isSheetMode: boolean;
    readonly suppressed: boolean;
  },
): boolean {
  return (
    layout.suppressed ||
    layout.sidebarOpen ||
    MODAL_BLOCKED_SURFACES.has(kind) ||
    isDockPopoverSurface(kind) ||
    (layout.isSheetMode && kind === "popover")
  );
}

export function deriveOverlayPresentation(input: {
  readonly state: OverlayState;
  readonly statusPill: StatusPillModel | null;
  readonly suppressStatusPill: boolean;
  readonly sidebarOpen: boolean;
  readonly isSheetMode: boolean;
  readonly outline?: OverlayOutlineConfig;
}) {
  const { surface, surfaceFlags, pickMode, captureMode } = input.state;
  const { kind } = surface;
  const shieldActive = pickMode || captureMode;
  const consoleStatus = resolveConsoleStatus(
    input.statusPill,
    pickMode,
    captureMode,
  );
  const pastRevision = shieldActive
    ? null
    : buildPastRevisionConsoleInfo(input.outline);
  return {
    allowShiftCapture: !MODAL_BLOCKED_SURFACES.has(kind) && !pickMode,
    selectionDisabled: surfaceFlags.selectionDisabled || shieldActive,
    allowSelectionBar: surfaceFlags.selectionBarAllowed && !shieldActive,
    consoleStatus,
    pastRevision,
    hideConsole: isConsoleHidden(kind, {
      sidebarOpen: input.sidebarOpen,
      isSheetMode: input.isSheetMode,
      suppressed:
        input.suppressStatusPill &&
        !consoleStatus?.bypassSuppress &&
        !pastRevision,
    }),
    hideDockTooltips: DOCK_TOOLTIP_SUPPRESSED_SURFACES.has(kind),
    liveStatusText: describeStatus(consoleStatus, pastRevision),
  };
}

export const toDataFlag = (active: boolean): "true" | undefined =>
  active ? "true" : undefined;

export const selectViewportLayoutKey = (snap: {
  readonly width: number;
  readonly height: number;
  readonly top: number;
  readonly left: number;
  readonly coarse: boolean;
  readonly keyboardOpen: boolean;
}): string =>
  `${snap.width}x${snap.height}@${snap.left},${snap.top}:${snap.coarse ? 1 : 0}:${snap.keyboardOpen ? 1 : 0}`;

export const resolveDefaultMode = (readOnlyNotes: boolean): "note" | "ask" =>
  readOnlyNotes ? "ask" : readDefaultCommentMode();

export function isEscapeBlockedByNestedControl(
  hostElement: HTMLElement,
  surface: OverlaySurface,
): boolean {
  const sr = hostElement.shadowRoot;
  if (sr?.querySelector(".reaction-picker, .dock-overflow-menu, .tec-drawer")) {
    return true;
  }
  const active = sr?.activeElement;
  return (
    surface.kind === "stage" &&
    active instanceof HTMLInputElement &&
    active.classList.contains("stage-text-input")
  );
}

// ── Handoff, Route Title, & Derived Status Pill Selectors ──

function buildOfflineHandoffText(options: {
  title: string;
  handoffPrompt?: string;
  feedback: FeedbackState;
  summary: string;
}): string {
  if (options.handoffPrompt?.trim()) return options.handoffPrompt;
  const lines = [`# Feedback handoff: ${options.title || "Page"}`];
  if (options.summary.trim()) lines.push("", options.summary.trim());
  const unsent = options.feedback.notes.filter(
    (n) => !n.submittedIn && !n.draft,
  );
  if (unsent.length > 0) {
    lines.push("", "## Notes");
    for (const note of unsent) {
      if (note.text.trim()) lines.push(`- ${note.text.trim()}`);
    }
  }
  return lines.join("\n");
}

function humanizeRouteSlug(route: string): string {
  const raw =
    /\/p\/([^/?#]+)$/.exec(route)?.[1] ??
    route.split("/").findLast((part) => part.length > 0);
  if (!raw) return route;
  let decoded = raw;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    decoded = raw;
  }
  const spaced = decoded.replace(/[-_]+/g, " ").trim();
  return spaced ? spaced.charAt(0).toUpperCase() + spaced.slice(1) : route;
}

export function resolveRouteDisplayTitle(
  route: string,
  routeTitles: ReadonlyMap<string, string>,
): string {
  const normalized = normalizeRoutePath(route);
  const withoutRound = normalized.replace(
    /^(\/s\/[^/]+)\/r\/\d+(\/.*)$/,
    "$1$2",
  );
  const matched = routeTitles.get(normalized) ?? routeTitles.get(withoutRound);
  if (matched) return matched;
  return normalized.startsWith("/s/") || normalized.startsWith("/a/")
    ? humanizeRouteSlug(normalized)
    : route;
}

const readNavLinkLabel = (link: Element): string =>
  (link.querySelector("span")?.textContent ?? link.textContent ?? "").trim();

export function collectDocumentRouteTitles(): Map<string, string> {
  const titles = new Map<string, string>();
  if (typeof document === "undefined") return titles;
  for (const link of document.querySelectorAll("nav a[href]")) {
    const href = link.getAttribute("href");
    const label = readNavLinkLabel(link);
    if (href && label && !titles.has(normalizeRoutePath(href))) {
      titles.set(normalizeRoutePath(href), label);
    }
  }
  if (typeof window === "undefined") return titles;
  const curRoute = normalizeRoutePath(window.location.pathname);
  const docTitle = document.title.split(" · ")[0]?.trim();
  if (docTitle && !titles.has(curRoute)) titles.set(curRoute, docTitle);
  return titles;
}

function resolveStatusBanner(
  raw: RawBanner | null,
  feedback: FeedbackState,
): StatusBanner | null {
  if (!raw || raw.kind !== "thread_reply") return raw;
  const numbers = computeItemNumbers(
    feedback.notes,
    feedback.threads,
    feedback.artifactId,
  );
  return {
    kind: "thread_reply",
    threadId: raw.threadId,
    threadNumber: numbers.get(raw.threadId) ?? 1,
  };
}

export function selectDerivedStatus(opts: {
  readonly state: OverlayState;
  readonly config: OverlayConfig;
  readonly loadedRevision: number;
  readonly readOnlyNotes: boolean;
  readonly hostStatus: HostStatusMessage | null;
}) {
  const { state, config, loadedRevision, readOnlyNotes, hostStatus } = opts;
  const handoffText = buildOfflineHandoffText({
    title: config.title,
    handoffPrompt: config.handoffPrompt,
    feedback: state.feedback,
    summary: state.summary,
  });
  const offlineHandoff =
    config.liveness === "offline" || config.liveness === "archived"
      ? handoffText
      : undefined;
  const effectiveBanner =
    state.banner?.kind === "revision_ready" &&
    state.banner.revision <= loadedRevision
      ? null
      : state.banner;
  const visibleOpenThreadId = state.docVisible
    ? state.effectiveOpenThreadId
    : null;
  return {
    statusPill: selectStatusPill({
      connectionState: state.connectionState,
      sending: state.showSendingPill,
      feedback: state.feedback,
      revision: state.revision,
      loadedRevision,
      openThreadId: visibleOpenThreadId,
      seenThreadReplyKeys: state.seenReplies.threads,
      errorMessage: state.actionError,
      banner: resolveStatusBanner(effectiveBanner, state.feedback),
      undoDelete: state.undoDelete,
      dismissedStates: state.dismissedStates,
      liveness: config.liveness,
      readOnlyNotes,
      handoffText: offlineHandoff,
      hostStatus,
      nowMs: state.calmNowMs,
    }),
    idleStatus: buildIdleStatusPill(
      state.feedback,
      config.liveness,
      state.calmNowMs,
    ),
    handoffText,
    inboxSignal: state.feedback.lastEventId + state.inboxSeq,
    hubsSignal: state.inboxSeq + state.hubsSeq,
  };
}
