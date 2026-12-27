import type {
  FeedbackState,
  OverlayConfig,
  OverlayOutlineConfig,
  InputDescriptor,
  SendIntentOption,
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
} from "./syncEffects.ts";
import {
  isDockPopoverSurface,
  MODAL_BLOCKED_SURFACES,
  type OverlayState,
  type OverlaySurface,
  type RawBanner,
} from "./overlayStore.ts";
import { stableJson } from "@ryansaxe/pair-protocol/format";
import { readOptionalTrimmed, toRecord } from "../lib/decode.ts";
import { applyOptimisticSentState } from "./optimisticFeedback.ts";

export type { PastRevisionConsoleInfo } from "./syncEffects.ts";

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

function buildToolPill(captureMode: boolean): StatusPillModel {
  if (captureMode) return CAPTURE_STATUS_PILL;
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

function resolveConsoleStatus(
  pill: StatusPillModel | null,
  pickMode: boolean,
  captureMode: boolean,
): StatusPillModel | null {
  if (!captureMode && !pickMode) return pill;
  const toolPill = buildToolPill(captureMode);
  if (pill && (pill.busy || pill.drawerEnabled)) {
    return {
      ...pill,
      bypassSuppress: true,
      shelves: [toolPill, ...(pill.shelves ?? [])],
    };
  }
  return toolPill;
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
    state.liveness === "offline" || state.liveness === "archived"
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
      liveness: state.liveness,
      readOnlyNotes,
      handoffText: offlineHandoff,
      hostStatus,
      nowMs: state.calmNowMs,
    }),
    idleStatus: buildIdleStatusPill(
      state.feedback,
      state.liveness,
      state.calmNowMs,
    ),
    handoffText,
    inboxSignal: state.inboxSeq,
    hubsSignal: state.inboxSeq + state.hubsSeq,
  };
}

const INPUT_ENVELOPE_KEYS = new Set([
  "value",
  "label",
  "valueLabel",
  "kind",
  "pageId",
]);

function parseInputEnvelope(raw: unknown) {
  const rec = toRecord(raw);
  if (!rec || !("value" in rec)) return null;
  if (!Object.keys(rec).every((k) => INPUT_ENVELOPE_KEYS.has(k))) return null;
  return {
    value: rec.value,
    label: readOptionalTrimmed(rec.label),
    valueLabel: readOptionalTrimmed(rec.valueLabel),
  };
}

const unwrapInputValue = (raw: unknown): unknown => {
  const env = parseInputEnvelope(raw);
  return env ? env.value : raw;
};

export function cleanInputKey(key: string): string {
  const sep = key.indexOf("::");
  return sep < 0 ? key : key.slice(sep + 2).trim() || key;
}

function formatObjectInputValue(
  rec: Record<string, unknown>,
  options?: Readonly<Record<string, string>>,
): string {
  const nested = parseInputEnvelope(rec);
  if (nested) {
    return nested.valueLabel ?? formatInputValue(nested.value, options);
  }
  for (const field of ["valueLabel", "label", "title", "name"]) {
    const label = readOptionalTrimmed(rec[field]);
    if (label) return label;
  }
  return Object.entries(rec)
    .map(([k, v]) => {
      const formatted = formatInputValue(v, options);
      return formatted ? `${k}: ${formatted}` : "";
    })
    .filter(Boolean)
    .join(" · ");
}

function formatInputValue(
  value: unknown,
  options?: Readonly<Record<string, string>>,
): string {
  if (typeof value === "string") return options?.[value] ?? value;
  if (typeof value === "number") return String(value);
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (Array.isArray(value)) {
    return value
      .map((item) => formatInputValue(item, options))
      .filter(Boolean)
      .join(" · ");
  }
  const rec = toRecord(value);
  return rec ? formatObjectInputValue(rec, options) : "";
}

export function formatInputEntry(
  key: string,
  rawValue: unknown,
  meta: InputDescriptor = { label: "" },
): { label: string; display: string } {
  const env = parseInputEnvelope(rawValue);
  const label = env?.label || meta.label || cleanInputKey(key);
  if (env?.valueLabel) return { label, display: env.valueLabel };
  const formatted = formatInputValue(env ? env.value : rawValue, meta.options);
  return { label, display: formatted || meta.emptyText || "None selected" };
}

function isFilledInputValue(raw: unknown): boolean {
  const value = unwrapInputValue(raw);
  if (value === null || value === undefined || value === false) return false;
  if (typeof value === "string") return value.trim().length > 0;
  return Array.isArray(value) ? value.length > 0 : true;
}

export function listChangedFilledInputs(
  feedback: FeedbackState,
): Array<[string, unknown]> {
  const prevInputs = feedback.submissions.at(-1)?.inputs ?? {};
  return Object.entries(feedback.inputs).filter(
    ([key, value]) =>
      isFilledInputValue(value) &&
      stableJson(unwrapInputValue(value)) !==
        stableJson(unwrapInputValue(prevInputs[key])),
  );
}

export function countSendItems(
  feedback: FeedbackState,
  attachedFileCount = 0,
): number {
  const q = partitionReviewQueue(feedback, "", {
    attachmentCount: attachedFileCount,
  });
  const includedThreads = q.threads.filter(
    ({ thread }) => thread.includeInReview,
  ).length;
  return (
    q.pending.length +
    includedThreads +
    q.resolvedThreads.length +
    listChangedFilledInputs(feedback).length +
    attachedFileCount
  );
}

export function countEffectiveSendItems(
  storeState: Pick<
    OverlayState,
    "feedback" | "optimisticSent" | "manualThreadIncludes"
  >,
  attachedFileCount = 0,
): number {
  return countSendItems(
    applyOptimisticSentState(
      storeState.feedback,
      storeState.optimisticSent,
      storeState.manualThreadIncludes,
    ),
    attachedFileCount,
  );
}

export function formatSendBadgeCount(count: number): string {
  if (!Number.isFinite(count) || count <= 0) return "";
  const whole = Math.floor(count);
  return whole > 99 ? "99+" : `${whole}`;
}

export function partitionReviewQueue(
  feedback: FeedbackState,
  summary: string,
  options: { attachmentCount?: number; hasIntent?: boolean } = {},
) {
  const numbers = computeItemNumbers(
    feedback.notes,
    feedback.threads,
    feedback.artifactId,
  );
  const notes = feedback.notes.map((note) => ({
    note,
    num: numbers.get(note.id) ?? 1,
  }));
  const pending = notes.filter(({ note }) => !note.draft && !note.submittedIn);
  const numberedThreads = feedback.threads.map((thread) => ({
    thread,
    num: numbers.get(thread.id) ?? 1,
  }));
  const threads = numberedThreads.filter(
    ({ thread }) =>
      !thread.resolved &&
      (thread.includeInReview ||
        !thread.lastSentAt ||
        thread.updatedAt > thread.lastSentAt),
  );
  const resolvedThreads = numberedThreads.filter(
    ({ thread }) =>
      thread.resolved &&
      Boolean(thread.resolvedAt) &&
      (!thread.lastSentAt || (thread.resolvedAt ?? "") > thread.lastSentAt),
  );
  const canSend =
    pending.length > 0 ||
    threads.some(({ thread }) => thread.includeInReview) ||
    resolvedThreads.length > 0 ||
    listChangedFilledInputs(feedback).length > 0 ||
    (options.attachmentCount ?? 0) > 0 ||
    summary.trim().length > 0 ||
    Boolean(options.hasIntent);
  return {
    pending,
    threads,
    resolvedThreads,
    canSend,
  };
}

export type SendQueueView = ReturnType<typeof deriveSendQueueView>;

export function resolveDefaultIntent(
  intents: readonly SendIntentOption[] | undefined,
): string | undefined {
  if (!intents || intents.length === 0) return undefined;
  return (intents.find((opt) => opt.isDefault) ?? intents[0])?.id;
}

export function deriveSendQueueView(opts: {
  readonly storeState: OverlayState;
  readonly sendIntents?: readonly SendIntentOption[];
  readonly selectedIntent: string | undefined;
  readonly attachmentsCount: number;
  readonly liveness?: "live" | "offline" | "archived";
  readonly readOnlyNotes?: boolean;
  readonly sendDisabledReason?: string;
  readonly uploading: boolean;
}) {
  const effectiveFeedback = applyOptimisticSentState(
    opts.storeState.feedback,
    opts.storeState.optimisticSent,
    opts.storeState.manualThreadIncludes,
  );
  const effectiveIntent = opts.sendIntents?.length
    ? (opts.selectedIntent ?? resolveDefaultIntent(opts.sendIntents))
    : undefined;
  const q = partitionReviewQueue(effectiveFeedback, opts.storeState.summary, {
    attachmentCount: opts.attachmentsCount,
    hasIntent: Boolean(effectiveIntent),
  });
  const notes = q.pending.toSorted((a, b) => a.num - b.num);
  const filledInputs = listChangedFilledInputs(effectiveFeedback);
  const isOffline = opts.liveness === "offline" || opts.liveness === "archived";
  const hasOtherPayload =
    opts.attachmentsCount > 0 ||
    opts.storeState.summary.trim().length > 0 ||
    Boolean(effectiveIntent);
  const hasListItems = [notes, q.threads, q.resolvedThreads, filledInputs].some(
    (list) => list.length > 0,
  );
  const blocked = [
    opts.readOnlyNotes,
    opts.sendDisabledReason,
    isOffline,
    opts.storeState.sending,
    opts.uploading,
  ].some(Boolean);
  return {
    notes,
    threads: q.threads,
    resolvedThreads: q.resolvedThreads,
    filledInputs,
    effectiveIntent,
    isOffline,
    uploading: opts.uploading,
    canSend: !blocked && q.canSend,
    hasListItems,
    hasOtherPayload,
    showQueueBody: hasListItems || (!hasOtherPayload && !opts.readOnlyNotes),
  };
}
