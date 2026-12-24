/**
 * Pure review/anchor/popover helpers: anchor scrolling, PopoverTarget
 * resolution, active thread status, structured input formatting, review queue
 * partitioning, send badge counts, and selection open with read-ack dedup.
 */
import {
  isDeliveredReviewerFallback,
  resolveThreadActiveStatus,
  stableJson,
} from "@ryansaxe/pair-protocol/format";
import type {
  Anchor,
  Attachment,
  DeliveryReceipt,
  FeedbackState,
  InputDescriptor,
  Note,
  NoteOutcome,
  ReplyCard,
  SendIntentOption,
  Submission,
  Thread,
} from "@ryansaxe/pair-protocol/overlay-types";
import {
  resolveAnchorGeometry,
  resolveUnclippedAnchorGeometry,
} from "../anchors.ts";
import type { BoxRect } from "../targeting/domTarget.ts";
import { readOptionalTrimmed, toRecord } from "../lib/decode.ts";
import {
  collectTopStickyBars,
  computeItemNumbers,
  OVERLAY_HOST_ID,
  stickyBottomForElement,
} from "../lib/dom.ts";
import { isExplicitPreviewUrl } from "../route.ts";
import type { OverlayTransport } from "../transport.ts";
import { readLayoutViewportSize } from "../viewport.ts";
import {
  applyOptimisticSentState,
  OPTIMISTIC_ID_PREFIX,
  resolveAliasedId,
  stableItemKey,
  type ActiveSelection,
  type OverlayState,
} from "./overlayStore.ts";

export type PopoverTarget =
  | { kind: "new"; mode: "note" | "ask"; anchor: Anchor; rect: BoxRect }
  | { kind: "note"; note: Note; number: number }
  | { kind: "thread"; thread: Thread; number: number };

export const OUTCOME_LABEL: Readonly<Record<NoteOutcome["result"], string>> = {
  changed: "Changed",
  answered: "Answered",
  unchanged: "Kept",
};
export const OUTCOME_DOT_CLASS: Readonly<
  Record<NoteOutcome["result"], string>
> = {
  changed: "status-dot is-ok",
  answered: "status-dot is-accent",
  unchanged: "status-dot",
};

const SCROLLABLE_Y_OVERFLOW = new Set(["auto", "scroll", "overlay"]);
const INPUT_ENVELOPE_KEYS = new Set([
  "value",
  "label",
  "valueLabel",
  "kind",
  "pageId",
]);

function syncTopLayerScrollVars(): void {
  const host = document.getElementById(OVERLAY_HOST_ID);
  if (host?.hasAttribute("popover")) {
    host.style.setProperty("--pair-scroll-x", `${-window.scrollX}px`);
    host.style.setProperty("--pair-scroll-y", `${-window.scrollY}px`);
  }
}

export function findScrollContainer(el: Element | null): HTMLElement | null {
  for (let cur: Element | null = el; cur; cur = cur.parentElement) {
    if (
      cur === document.body ||
      cur === document.documentElement ||
      cur === document.scrollingElement
    ) {
      return null;
    }
    if (
      cur instanceof HTMLElement &&
      cur.scrollHeight > cur.clientHeight + 1 &&
      SCROLLABLE_Y_OVERFLOW.has(window.getComputedStyle(cur).overflowY)
    ) {
      return cur;
    }
  }
  return null;
}

function readScrollSurface(el: Element | null, rect: DOMRect) {
  const container = findScrollContainer(el?.parentElement ?? null);
  if (container) {
    const cRect = container.getBoundingClientRect();
    return {
      container,
      relTop: rect.top - cRect.top,
      viewH: cRect.height,
      scrollTop: container.scrollTop,
      maxScroll: Math.max(0, container.scrollHeight - container.clientHeight),
      safeTop: 16,
      scrollTo: (top: number, behavior: ScrollBehavior) =>
        container.scrollTo({ top, behavior }),
    };
  }
  const vh = readLayoutViewportSize().height;
  const stickyBottom = stickyBottomForElement(collectTopStickyBars(), el);
  return {
    container: null,
    relTop: rect.top,
    viewH: vh,
    scrollTop: window.scrollY,
    maxScroll: Math.max(0, document.documentElement.scrollHeight - vh),
    safeTop: Math.max(16, stickyBottom + 16),
    scrollTo: (top: number, behavior: ScrollBehavior) =>
      window.scrollTo({ top, behavior }),
  };
}

function scrollAnchorGeometry(anchor: Anchor): boolean {
  const geom =
    resolveAnchorGeometry(anchor) ?? resolveUnclippedAnchorGeometry(anchor);
  if (!geom) return false;
  const s = readScrollSurface(geom.el, geom.rect);
  const bottomClipped =
    geom.rect.height < s.viewH * 0.6 &&
    s.relTop + geom.rect.height > s.viewH - 64;
  if (s.relTop < s.safeTop || s.relTop > s.viewH - 120 || bottomClipped) {
    const desiredTop = Math.max(s.safeTop, Math.round(s.viewH * 0.32));
    s.scrollTo(Math.max(0, s.scrollTop + s.relTop - desiredTop), "instant");
    syncTopLayerScrollVars();
  }
  return true;
}

export function scrollAnchorToCenter(
  anchor: Anchor,
  requestedBehavior: ScrollBehavior = "smooth",
): { moved: boolean; container: HTMLElement | null } {
  const geom = resolveUnclippedAnchorGeometry(anchor);
  if (!geom) return { moved: false, container: null };
  const behavior: ScrollBehavior =
    requestedBehavior === "smooth" &&
    typeof window !== "undefined" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
      ? "instant"
      : requestedBehavior;
  const s = readScrollSurface(geom.el, geom.rect);
  const safeTop = s.container ? 24 : Math.max(24, s.safeTop + 4);
  const desiredTop = Math.max(
    safeTop,
    Math.round((s.viewH - Math.min(geom.rect.height, s.viewH * 0.44)) / 2),
  );
  const targetTop = Math.max(
    0,
    Math.min(s.maxScroll, Math.round(s.scrollTop + s.relTop - desiredTop)),
  );
  const moved = Math.abs(targetTop - s.scrollTop) >= 8;
  if (moved) {
    s.scrollTo(targetTop, behavior);
    syncTopLayerScrollVars();
  }
  return { moved, container: s.container };
}

export function scrollAnchorIfOffscreen(anchor: Anchor): void {
  if (scrollAnchorGeometry(anchor)) return;
  if (anchor.kind === "page" || typeof anchor.scrollY !== "number") return;
  const docEl = document.scrollingElement;
  const pairScroll =
    docEl && docEl.scrollHeight > docEl.clientHeight + 1
      ? null
      : document.querySelector(".pair-scroll");
  const targetTop = Math.max(0, anchor.scrollY);
  if (
    pairScroll instanceof HTMLElement &&
    pairScroll.scrollHeight > pairScroll.clientHeight + 1
  ) {
    pairScroll.scrollTo({ top: targetTop, behavior: "instant" });
  } else {
    window.scrollTo({ top: targetTop, behavior: "instant" });
  }
  syncTopLayerScrollVars();
  window.requestAnimationFrame(() => {
    window.requestAnimationFrame(() => {
      if (scrollAnchorGeometry(anchor)) {
        window.dispatchEvent(new Event("resize"));
      }
    });
  });
}

export function popoverTargetIdentity(target: PopoverTarget): string {
  if (target.kind === "note") return `note:${stableItemKey(target.note.id)}`;
  if (target.kind === "thread") {
    return `thread:${stableItemKey(target.thread.id)}`;
  }
  const { anchor } = target;
  if (anchor.kind === "text") {
    return `new:text:${anchor.selector}:${anchor.quote}:${anchor.occurrence}`;
  }
  if (anchor.kind === "page") return `new:page:${anchor.route ?? "/"}`;
  if (anchor.kind === "element") return `new:el:${anchor.selector}`;
  return `new:reg:${anchor.hostSelector}:${anchor.relBox.x}:${anchor.relBox.y}`;
}

export function extractCreatedId(
  value: unknown,
  key?: "thread" | "message",
): string | null {
  const rec = toRecord(value);
  const target = rec && key ? toRecord(rec[key]) : rec;
  return target && typeof target.id === "string" ? target.id : null;
}

function findItemById<T extends { id: string }>(
  items: readonly T[],
  id: string,
): T | undefined {
  const direct = items.find((item) => item.id === id);
  if (direct) return direct;
  const resolvedId = resolveAliasedId(id);
  return resolvedId === id
    ? undefined
    : items.find((item) => item.id === resolvedId);
}

export function resolvePopoverTarget(
  active: ActiveSelection | null,
  notes: Note[],
  threads: Thread[],
): PopoverTarget | null {
  if (!active || active.kind === "new") return active;
  const numbers = computeItemNumbers(notes, threads);
  if (active.kind === "note") {
    const note = findItemById(notes, active.noteId);
    return note
      ? { kind: "note", note, number: numbers.get(note.id) ?? 1 }
      : null;
  }
  const thread = findItemById(threads, active.threadId);
  return thread
    ? { kind: "thread", thread, number: numbers.get(thread.id) ?? 1 }
    : null;
}

function normalizeStatusContext(
  context?:
    | string
    | { readonly artifactId?: string; readonly runs?: FeedbackState["runs"] },
) {
  return typeof context === "string"
    ? { artifactId: context }
    : (context ?? {});
}

const AGENT_REPLIED_SUPPRESSED_STATUSES = new Set([
  "Sent to agent",
  "Woke agent",
  "Waiting for agent…",
]);

export function isWakeDeliveryFailed(
  msg:
    | {
        readonly author: "reviewer" | "agent";
        readonly delivery?: DeliveryReceipt;
      }
    | undefined,
): boolean {
  if (msg?.author !== "reviewer") return false;
  return (
    msg.delivery?.state === "wake_failed" ||
    msg.delivery?.state === "wake_unavailable"
  );
}

export function resolveVisibleStatusText(
  messages: readonly {
    readonly author: "reviewer" | "agent";
    readonly delivery?: DeliveryReceipt;
  }[],
  statusText?: string,
): string | undefined {
  if (!statusText) return undefined;
  const lastMsg = messages.at(-1);
  if (isWakeDeliveryFailed(lastMsg)) return undefined;
  if (
    lastMsg?.author === "agent" &&
    AGENT_REPLIED_SUPPRESSED_STATUSES.has(statusText)
  ) {
    return undefined;
  }
  return statusText;
}

const isFailedReviewerDelivery = (
  author: "reviewer" | "agent" | undefined,
  state: string | undefined,
): boolean =>
  author === "reviewer" &&
  (state === "wake_unavailable" || state === "wake_failed");

function resolveOptimisticOrFailedStatus(thread: Thread):
  | { readonly done: true; readonly status: string | undefined }
  | {
      readonly done: false;
      readonly lastAuthor: "reviewer" | "agent" | undefined;
      readonly lastDeliveryState: string | undefined;
    } {
  if (thread.id.startsWith(OPTIMISTIC_ID_PREFIX)) {
    return { done: true, status: "Sending…" };
  }
  const lastMsg = thread.messages.at(-1);
  const lastAuthor = lastMsg?.author;
  const lastDeliveryState = lastMsg?.delivery?.state;
  if (lastMsg?.id.startsWith(OPTIMISTIC_ID_PREFIX)) {
    return {
      done: true,
      status: isDeliveredReviewerFallback(lastAuthor, lastDeliveryState)
        ? "Sent to agent"
        : undefined,
    };
  }
  if (isFailedReviewerDelivery(lastAuthor, lastDeliveryState)) {
    return { done: true, status: undefined };
  }
  return { done: false, lastAuthor, lastDeliveryState };
}

export function activeThreadStatus(
  target:
    | PopoverTarget
    | { readonly kind: "thread"; readonly thread: Thread }
    | null,
  status?: {
    targetId: string;
    text: string;
    state?: "running" | "done" | "error";
  },
  context?:
    | string
    | { readonly artifactId?: string; readonly runs?: FeedbackState["runs"] },
): string | undefined {
  if (target?.kind !== "thread") return undefined;
  const early = resolveOptimisticOrFailedStatus(target.thread);
  if (early.done) return early.status;
  const { artifactId, runs } = normalizeStatusContext(context);
  return resolveThreadActiveStatus({
    threadId: target.thread.id,
    artifactId,
    lastAuthor: early.lastAuthor,
    lastDeliveryState: early.lastDeliveryState,
    status,
    runs,
  });
}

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

export function hasWideHtmlContent(html?: string, markdown?: string): boolean {
  return Boolean(
    (html && /<(?:table|pre)\b/i.test(html)) ||
    (markdown && /```/.test(markdown)),
  );
}

export function findNoteOutcome(
  noteId: string,
  submissions: readonly Submission[],
): NoteOutcome | null {
  for (let i = submissions.length - 1; i >= 0; i -= 1) {
    const match = submissions[i]?.reply?.notes?.find(
      (n) => n.noteId === noteId,
    );
    if (match) return match;
  }
  return null;
}

export function countSendItems(
  feedback: FeedbackState,
  attachedFileCount = 0,
): number {
  const unsentNotes = feedback.notes.filter(
    (n) => !n.submittedIn && !n.draft,
  ).length;
  const files =
    Number.isFinite(attachedFileCount) && attachedFileCount > 0
      ? Math.floor(attachedFileCount)
      : 0;
  return unsentNotes + listChangedFilledInputs(feedback).length + files;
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
): {
  pending: Array<{ note: Note; num: number }>;
  drafts: Array<{ note: Note; num: number }>;
  threads: Array<{ thread: Thread; num: number }>;
  resolvedThreads: Array<{ thread: Thread; num: number }>;
  inputs: Array<[string, unknown]>;
  latestReply: ReplyCard | undefined;
  canSend: boolean;
} {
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
  const drafts = notes.filter(({ note }) => note.draft && !note.submittedIn);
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
    drafts,
    threads,
    resolvedThreads,
    inputs: Object.entries(feedback.inputs),
    latestReply: feedback.submissions.toReversed().find((s) => s.reply)?.reply,
    canSend,
  };
}

export interface SendDerivedView {
  readonly notes: Array<{ note: FeedbackState["notes"][number]; num: number }>;
  readonly threads: Array<{
    thread: FeedbackState["threads"][number];
    num: number;
  }>;
  readonly resolvedThreads: Array<{
    thread: FeedbackState["threads"][number];
    num: number;
  }>;
  readonly filledInputs: Array<[string, unknown]>;
  readonly effectiveIntent: string | undefined;
  readonly isOffline: boolean;
  readonly uploading: boolean;
  readonly canSend: boolean;
  readonly hasOtherPayload: boolean;
  readonly showQueueBody: boolean;
}

export function resolveDefaultIntent(
  intents: readonly SendIntentOption[] | undefined,
): string | undefined {
  if (!intents || intents.length === 0) return undefined;
  return (intents.find((opt) => opt.isDefault) ?? intents[0])?.id;
}

function hasQueueListItems(
  notesCount: number,
  q: ReturnType<typeof partitionReviewQueue>,
  inputsCount: number,
): boolean {
  return (
    notesCount > 0 ||
    q.threads.length > 0 ||
    inputsCount > 0 ||
    q.resolvedThreads.length > 0
  );
}

function isReviewSendBlocked(opts: {
  readonly readOnlyNotes?: boolean;
  readonly sendDisabledReason?: string;
  readonly isOffline: boolean;
  readonly sending: boolean;
  readonly uploading: boolean;
}): boolean {
  return (
    Boolean(opts.readOnlyNotes) ||
    Boolean(opts.sendDisabledReason) ||
    opts.isOffline ||
    opts.sending ||
    opts.uploading
  );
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
}): SendDerivedView {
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
  const notes = [...q.pending].toSorted((a, b) => a.num - b.num);
  const filledInputs = listChangedFilledInputs(effectiveFeedback);
  const isOffline = opts.liveness === "offline" || opts.liveness === "archived";
  const hasOtherPayload =
    opts.attachmentsCount > 0 ||
    opts.storeState.summary.trim().length > 0 ||
    Boolean(effectiveIntent);
  const hasListItems = hasQueueListItems(notes.length, q, filledInputs.length);
  const blocked = isReviewSendBlocked({
    readOnlyNotes: opts.readOnlyNotes,
    sendDisabledReason: opts.sendDisabledReason,
    isOffline,
    sending: opts.storeState.sending,
    uploading: opts.uploading,
  });
  return {
    notes,
    threads: q.threads,
    resolvedThreads: q.resolvedThreads,
    filledInputs,
    effectiveIntent,
    isOffline,
    uploading: opts.uploading,
    canSend: !blocked && q.canSend,
    hasOtherPayload,
    showQueueBody: hasListItems || (!hasOtherPayload && !opts.readOnlyNotes),
  };
}

const sentThreadReadAcks = new WeakMap<OverlayTransport, Map<string, string>>();

function claimThreadReadAck(
  transport: OverlayTransport,
  thread: Thread | undefined,
): string | null {
  if (!thread?.unread) return null;
  let acked = sentThreadReadAcks.get(transport);
  if (!acked) {
    acked = new Map();
    sentThreadReadAcks.set(transport, acked);
  }
  const key = thread.messages.at(-1)?.id ?? thread.updatedAt ?? "unread";
  if (acked.get(thread.id) === key) return null;
  acked.set(thread.id, key);
  return key;
}

export function openFeedbackSelection(
  kind: "note" | "thread",
  id: string,
  ctx: {
    notes: Note[];
    threads: Thread[];
    transport: OverlayTransport;
    skipScroll?: boolean;
  },
): {
  selection: ActiveSelection;
  draft: { text: string; attachments: Attachment[] };
} | null {
  if (kind === "note") {
    const note = ctx.notes.find((item) => item.id === id);
    if (!note) return null;
    if (!ctx.skipScroll) scrollAnchorIfOffscreen(note.anchor);
    return {
      selection: { kind: "note", noteId: id },
      draft: { text: note.text, attachments: note.attachments },
    };
  }
  const thread = ctx.threads.find((item) => item.id === id);
  if (thread && !ctx.skipScroll) scrollAnchorIfOffscreen(thread.anchor);
  if (!isExplicitPreviewUrl()) {
    const ackKey = claimThreadReadAck(ctx.transport, thread);
    if (ackKey !== null) {
      void ctx.transport
        .send({ type: "update_thread", threadId: id, unread: false })
        .catch(() => {
          const acked = sentThreadReadAcks.get(ctx.transport);
          if (acked?.get(id) === ackKey) acked.delete(id);
        });
    }
  }
  return {
    selection: { kind: "thread", threadId: id },
    draft: { text: "", attachments: [] },
  };
}
