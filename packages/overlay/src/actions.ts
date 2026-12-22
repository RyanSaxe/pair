/**
 * Overlay action helpers: PopoverTarget/ActiveSelection types, anchor
 * scrolling with top-layer scroll sync, optimistic item key aliasing &
 * deferred pin moves, draft persistence, review/send badge summarization,
 * submitted note outcome lookup, review queue partitioning, and popover
 * submission.
 */
import { stableJson } from "@ryansaxe/pair-protocol/format";
import type {
  Anchor,
  Attachment,
  FeedbackState,
  InputDescriptor,
  Note,
  NoteOutcome,
  PinOffset,
  ReplyCard,
  Submission,
  Thread,
  ThreadMessage,
} from "@ryansaxe/pair-protocol/overlay-types";
import {
  resolveAnchorGeometry,
  resolveUnclippedAnchorGeometry,
} from "./anchors.ts";
import type { ExcalidrawScene, SceneElement } from "./drawing/scene.ts";
import type { BoxRect } from "./hooks/commentTargeting.ts";
import { computeItemNumbers } from "./itemNumbers.ts";
import { collectTopStickyBars, stickyBottomForElement } from "./sticky.ts";
import type { OverlayTransport } from "./transport.ts";

export type ActiveSelection =
  | { kind: "new"; mode: "note" | "ask"; anchor: Anchor; rect: BoxRect }
  | { kind: "note"; noteId: string }
  | { kind: "thread"; threadId: string };

export type PopoverTarget =
  | { kind: "new"; mode: "note" | "ask"; anchor: Anchor; rect: BoxRect }
  | { kind: "note"; note: Note; number: number }
  | { kind: "thread"; thread: Thread; number: number };

function syncTopLayerScrollVars(): void {
  const host = document.getElementById("__pair_overlay_host__");
  if (host?.hasAttribute("popover")) {
    host.style.setProperty("--pair-scroll-x", `${-window.scrollX}px`);
    host.style.setProperty("--pair-scroll-y", `${-window.scrollY}px`);
  }
}

const SCROLLABLE_Y_OVERFLOW = new Set(["auto", "scroll", "overlay"]);

export function findScrollContainer(el: Element | null): HTMLElement | null {
  let cur: Element | null = el;
  while (cur) {
    if (
      cur === document.body ||
      cur === document.documentElement ||
      cur === document.scrollingElement
    ) {
      return null;
    }
    if (cur instanceof HTMLElement && cur.scrollHeight > cur.clientHeight + 1) {
      if (SCROLLABLE_Y_OVERFLOW.has(window.getComputedStyle(cur).overflowY)) {
        return cur;
      }
    }
    cur = cur.parentElement;
  }
  return null;
}

function findFallbackScrollContainer(): HTMLElement | null {
  const docEl = document.scrollingElement;
  if (docEl && docEl.scrollHeight > docEl.clientHeight + 1) return null;
  const pairScroll = document.querySelector(".pair-scroll");
  if (
    pairScroll instanceof HTMLElement &&
    pairScroll.scrollHeight > pairScroll.clientHeight + 1
  ) {
    return pairScroll;
  }
  return null;
}

function scrollRectInContainer(container: HTMLElement, rect: DOMRect): void {
  const cRect = container.getBoundingClientRect();
  const relTop = rect.top - cRect.top;
  const safeTop = 16;
  const bottomClipped =
    rect.height < cRect.height * 0.6 &&
    relTop + rect.height > cRect.height - 64;
  if (relTop < safeTop || relTop > cRect.height - 120 || bottomClipped) {
    const desiredTop = Math.max(safeTop, Math.round(cRect.height * 0.32));
    const top = Math.max(0, container.scrollTop + relTop - desiredTop);
    container.scrollTo({ top, behavior: "instant" });
    syncTopLayerScrollVars();
  }
}

function scrollAnchorGeometry(anchor: Anchor): boolean {
  const geom =
    resolveAnchorGeometry(anchor) ?? resolveUnclippedAnchorGeometry(anchor);
  if (!geom) return false;
  const { el, rect } = geom;
  const container = findScrollContainer(el?.parentElement ?? null);
  if (container) {
    scrollRectInContainer(container, rect);
    return true;
  }
  const stickyBottom = stickyBottomForElement(collectTopStickyBars(), el);
  const safeTop = Math.max(16, stickyBottom + 16);
  const bottomClipped =
    rect.height < window.innerHeight * 0.6 &&
    rect.top + rect.height > window.innerHeight - 64;
  if (
    rect.top < safeTop ||
    rect.top > window.innerHeight - 120 ||
    bottomClipped
  ) {
    const desiredTop = Math.max(safeTop, Math.round(window.innerHeight * 0.32));
    const top = Math.max(0, window.scrollY + rect.top - desiredTop);
    window.scrollTo({ top, behavior: "instant" });
    syncTopLayerScrollVars();
  }
  return true;
}

function resolveScrollBehavior(requested: ScrollBehavior): ScrollBehavior {
  if (
    requested === "smooth" &&
    typeof window !== "undefined" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  ) {
    return "instant";
  }
  return requested;
}

export function scrollAnchorToCenter(
  anchor: Anchor,
  requestedBehavior: ScrollBehavior = "smooth",
): { moved: boolean; container: HTMLElement | null } {
  const geom = resolveUnclippedAnchorGeometry(anchor);
  if (!geom) return { moved: false, container: null };
  const behavior = resolveScrollBehavior(requestedBehavior);
  const { el, rect } = geom;
  const container = findScrollContainer(el?.parentElement ?? null);
  if (container) {
    const cRect = container.getBoundingClientRect();
    const relTop = rect.top - cRect.top;
    const focusH = Math.min(rect.height, cRect.height * 0.44);
    const desiredTop = Math.max(24, Math.round((cRect.height - focusH) / 2));
    const maxScroll = Math.max(
      0,
      container.scrollHeight - container.clientHeight,
    );
    const targetTop = Math.max(
      0,
      Math.min(
        maxScroll,
        Math.round(container.scrollTop + relTop - desiredTop),
      ),
    );
    const moved = Math.abs(targetTop - container.scrollTop) >= 8;
    if (moved) {
      container.scrollTo({ top: targetTop, behavior });
      syncTopLayerScrollVars();
    }
    return { moved, container };
  }
  const stickyBottom = stickyBottomForElement(collectTopStickyBars(), el);
  const safeTop = Math.max(24, stickyBottom + 20);
  const focusH = Math.min(rect.height, window.innerHeight * 0.44);
  const desiredTop = Math.max(
    safeTop,
    Math.round((window.innerHeight - focusH) / 2),
  );
  const maxScroll = Math.max(
    0,
    document.documentElement.scrollHeight - window.innerHeight,
  );
  const targetTop = Math.max(
    0,
    Math.min(maxScroll, Math.round(window.scrollY + rect.top - desiredTop)),
  );
  const moved = Math.abs(targetTop - window.scrollY) >= 8;
  if (moved) {
    window.scrollTo({ top: targetTop, behavior });
    syncTopLayerScrollVars();
  }
  return { moved, container: null };
}

export function scrollAnchorIfOffscreen(anchor: Anchor): void {
  if (scrollAnchorGeometry(anchor)) return;
  if (anchor.kind === "page" || typeof anchor.scrollY !== "number") return;
  const targetTop = Math.max(0, anchor.scrollY);
  const fallback = findFallbackScrollContainer();
  if (fallback) {
    fallback.scrollTo({ top: targetTop, behavior: "instant" });
  } else {
    window.scrollTo({ top: targetTop, behavior: "instant" });
  }
  syncTopLayerScrollVars();
  // Give virtualized/recycled lists a moment to mount the row at scrollY, then refine.
  window.requestAnimationFrame(() => {
    window.requestAnimationFrame(() => {
      if (scrollAnchorGeometry(anchor)) {
        window.dispatchEvent(new Event("resize"));
      }
    });
  });
}

export function popoverKey(target: PopoverTarget): string {
  if (target.kind === "note") return `note:${target.note.id}`;
  if (target.kind === "thread") return `thread:${target.thread.id}`;
  return "new";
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

export function extractCreatedId(
  value: unknown,
  key?: "thread" | "message",
): string | null {
  if (typeof value !== "object" || value === null) return null;
  const target: unknown = key ? Reflect.get(value, key) : value;
  if (typeof target !== "object" || target === null) return null;
  const id: unknown = Reflect.get(target, "id");
  return typeof id === "string" ? id : null;
}

export function activeItemId(active: ActiveSelection | null): string | null {
  if (active?.kind === "note") return active.noteId;
  return active?.kind === "thread" ? active.threadId : null;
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
  if (!active) return null;
  if (active.kind === "new") return active;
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

function matchesArtifactRunningStatus(
  thread: Thread,
  status: { targetId: string; state?: "running" | "done" | "error" },
  artifactId: string | undefined,
): boolean {
  return (
    artifactId !== undefined &&
    status.state === "running" &&
    status.targetId === artifactId &&
    thread.messages.at(-1)?.author === "reviewer"
  );
}

function resolveRunningThreadRunText(
  threadId: string,
  runs?: FeedbackState["runs"],
): string | undefined {
  const run = runs?.[`thread:${threadId}`];
  if (!run || run.state !== "running") return undefined;
  for (let i = run.steps.length - 1; i >= 0; i -= 1) {
    const text = run.steps[i]?.text.trim();
    if (text) return text;
  }
  return run.label.trim() || "Working";
}

function deliveredReviewerFallback(thread: Thread): string | undefined {
  const last = thread.messages.at(-1);
  if (last?.author !== "reviewer") return undefined;
  const state = last.delivery?.state;
  if (state === "delivered" || state === "waking") return "Sent to agent";
  return undefined;
}

function resolveDirectStatusText(
  thread: Thread,
  status:
    | { targetId: string; text: string; state?: "running" | "done" | "error" }
    | undefined,
  artifactId?: string,
): string | undefined {
  if (!status) return undefined;
  if (status.state !== undefined && status.state !== "running") {
    return undefined;
  }
  if (thread.messages.at(-1)?.author === "agent") {
    return undefined;
  }
  if (
    status.targetId === thread.id ||
    matchesArtifactRunningStatus(thread, status, artifactId)
  ) {
    return status.text;
  }
  return undefined;
}

function normalizeStatusContext(
  context?:
    | string
    | {
        readonly artifactId?: string;
        readonly runs?: FeedbackState["runs"];
      },
): { readonly artifactId?: string; readonly runs?: FeedbackState["runs"] } {
  if (typeof context === "string") return { artifactId: context };
  return context ?? {};
}

function isThreadStatusDone(
  threadId: string,
  status?: { targetId: string; state?: "running" | "done" | "error" },
  runs?: FeedbackState["runs"],
): boolean {
  if (runs?.[`thread:${threadId}`]?.state === "done") return true;
  return status?.targetId === threadId && status.state === "done";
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
  if (target.thread.id.startsWith("opt-")) return "Sending…";
  const lastMsg = target.thread.messages.at(-1);
  if (lastMsg?.author === "reviewer" && lastMsg.id.startsWith("opt-")) {
    return deliveredReviewerFallback(target.thread);
  }
  const { artifactId, runs } = normalizeStatusContext(context);
  const runText = resolveRunningThreadRunText(target.thread.id, runs);
  if (runText) return runText;
  if (isThreadStatusDone(target.thread.id, status, runs)) return undefined;
  return (
    resolveDirectStatusText(target.thread, status, artifactId) ??
    deliveredReviewerFallback(target.thread)
  );
}

const INPUT_ENVELOPE_KEYS = new Set([
  "value",
  "label",
  "valueLabel",
  "kind",
  "pageId",
]);

export interface ParsedInputEnvelope {
  readonly value: unknown;
  readonly label?: string;
  readonly valueLabel?: string;
  readonly kind?: string;
  readonly pageId?: string;
}

function optTrimmedString(obj: object, key: string): string | undefined {
  const val: unknown = Reflect.get(obj, key);
  return typeof val === "string" && val.trim().length > 0
    ? val.trim()
    : undefined;
}

export function parseInputEnvelope(raw: unknown): ParsedInputEnvelope | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return null;
  }
  if (!("value" in raw)) return null;
  const keys = Object.keys(raw);
  if (!keys.every((k) => INPUT_ENVELOPE_KEYS.has(k))) return null;
  return {
    value: Reflect.get(raw, "value"),
    label: optTrimmedString(raw, "label"),
    valueLabel: optTrimmedString(raw, "valueLabel"),
    kind: optTrimmedString(raw, "kind"),
    pageId: optTrimmedString(raw, "pageId"),
  };
}

export function unwrapInputValue(raw: unknown): unknown {
  const envelope = parseInputEnvelope(raw);
  return envelope ? envelope.value : raw;
}

export function cleanInputKey(key: string): string {
  const sep = key.indexOf("::");
  if (sep < 0) return key;
  const cleaned = key.slice(sep + 2).trim();
  return cleaned || key;
}

function readObjectDisplayLabel(obj: object): string | null {
  for (const field of ["valueLabel", "label", "title", "name"]) {
    const val: unknown = Reflect.get(obj, field);
    if (typeof val === "string" && val.trim().length > 0) return val.trim();
  }
  return null;
}

function formatObjectInputValue(
  value: object,
  options?: Readonly<Record<string, string>>,
): string {
  const nested = parseInputEnvelope(value);
  if (nested) {
    return nested.valueLabel ?? formatInputValue(nested.value, options);
  }
  const direct = readObjectDisplayLabel(value);
  if (direct) return direct;
  return Object.entries(value)
    .map(([k, v]) => {
      const formatted = formatInputValue(v, options);
      return formatted ? `${k}: ${formatted}` : "";
    })
    .filter((part) => part.length > 0)
    .join(" · ");
}

export function formatInputValue(
  value: unknown,
  options?: Readonly<Record<string, string>>,
): string {
  if (typeof value === "string") return options?.[value] ?? value;
  if (typeof value === "number") return String(value);
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (Array.isArray(value)) {
    return value
      .map((item) => formatInputValue(item, options))
      .filter((item) => item.length > 0)
      .join(" · ");
  }
  if (typeof value === "object" && value !== null) {
    return formatObjectInputValue(value, options);
  }
  return "";
}

function resolveInputLabel(
  key: string,
  envelopeLabel: string | undefined,
  meta?: InputDescriptor,
): string {
  if (envelopeLabel) return envelopeLabel;
  return meta?.label || cleanInputKey(key);
}

export function formatInputEntry(
  key: string,
  rawValue: unknown,
  meta?: InputDescriptor,
): { label: string; display: string } {
  const envelope = parseInputEnvelope(rawValue);
  const label = resolveInputLabel(key, envelope?.label, meta);
  if (envelope?.valueLabel) {
    return { label, display: envelope.valueLabel };
  }
  const value = envelope ? envelope.value : rawValue;
  const formatted = formatInputValue(value, meta?.options);
  return { label, display: formatted || (meta?.emptyText ?? "None selected") };
}

export function isFilledInputValue(raw: unknown): boolean {
  const value = unwrapInputValue(raw);
  if (value === null || value === undefined || value === false) return false;
  if (typeof value === "string") return value.trim().length > 0;
  if (Array.isArray(value)) return value.length > 0;
  return true;
}

export function listChangedFilledInputs(
  feedback: FeedbackState,
): Array<[string, unknown]> {
  const prevInputs = feedback.submissions.at(-1)?.inputs ?? {};
  const changed: Array<[string, unknown]> = [];
  for (const [key, value] of Object.entries(feedback.inputs)) {
    if (!isFilledInputValue(value)) continue;
    if (
      stableJson(unwrapInputValue(value)) !==
      stableJson(unwrapInputValue(prevInputs[key]))
    ) {
      changed.push([key, value]);
    }
  }
  return changed;
}

export function countChangedFilledInputs(feedback: FeedbackState): number {
  return listChangedFilledInputs(feedback).length;
}

export function hasWideHtmlContent(html?: string, markdown?: string): boolean {
  if (html && /<(?:table|pre)\b/i.test(html)) return true;
  if (markdown && /```/.test(markdown)) return true;
  return false;
}

export function findNoteOutcome(
  noteId: string,
  submissions: readonly Submission[],
): NoteOutcome | null {
  for (let i = submissions.length - 1; i >= 0; i -= 1) {
    const outcomes = submissions[i]?.reply?.notes;
    if (!outcomes) continue;
    const match = outcomes.find((item) => item.noteId === noteId);
    if (match) return match;
  }
  return null;
}

export const MAX_SEND_BADGE_COUNT = 99;

export function countSendItems(
  feedback: FeedbackState,
  attachedFileCount = 0,
): number {
  const unsentNotes = feedback.notes.filter(
    (n) => !n.submittedIn && !n.draft,
  ).length;
  const changedAnswers = countChangedFilledInputs(feedback);
  const files =
    Number.isFinite(attachedFileCount) && attachedFileCount > 0
      ? Math.floor(attachedFileCount)
      : 0;
  return unsentNotes + changedAnswers + files;
}

export function formatSendBadgeCount(count: number): string {
  if (!Number.isFinite(count) || count <= 0) return "";
  const whole = Math.floor(count);
  return whole > MAX_SEND_BADGE_COUNT ? `${MAX_SEND_BADGE_COUNT}+` : `${whole}`;
}

function isThreadNewlyResolved(thread: Thread): boolean {
  if (!thread.resolved || !thread.resolvedAt) return false;
  return !thread.lastSentAt || thread.resolvedAt > thread.lastSentAt;
}

function isThreadRelevantForSend(thread: Thread): boolean {
  if (thread.resolved) return false;
  if (thread.includeInReview) return true;
  return !thread.lastSentAt || thread.updatedAt > thread.lastSentAt;
}

function hasSendableReview(input: {
  noteCount: number;
  includedThreadCount: number;
  resolvedThreadCount: number;
  feedback: FeedbackState;
  summary: string;
  options?: { attachmentCount?: number; hasIntent?: boolean };
}): boolean {
  return (
    input.noteCount > 0 ||
    input.includedThreadCount > 0 ||
    input.resolvedThreadCount > 0 ||
    countChangedFilledInputs(input.feedback) > 0 ||
    (input.options?.attachmentCount ?? 0) > 0 ||
    input.summary.trim().length > 0 ||
    Boolean(input.options?.hasIntent)
  );
}

export function partitionReviewQueue(
  feedback: FeedbackState,
  summary: string,
  options?: { attachmentCount?: number; hasIntent?: boolean },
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
  const threads = numberedThreads.filter(({ thread }) =>
    isThreadRelevantForSend(thread),
  );
  const resolvedThreads = numberedThreads.filter(({ thread }) =>
    isThreadNewlyResolved(thread),
  );
  const included = threads.filter(({ thread }) => thread.includeInReview);
  const inputs = Object.entries(feedback.inputs);
  const latestReply = feedback.submissions
    .toReversed()
    .find((s) => s.reply)?.reply;
  const canSend = hasSendableReview({
    noteCount: pending.length,
    includedThreadCount: included.length,
    resolvedThreadCount: resolvedThreads.length,
    feedback,
    summary,
    options,
  });
  return {
    pending,
    drafts,
    threads,
    resolvedThreads,
    inputs,
    latestReply,
    canSend,
  };
}

export function upsertAttachment(
  list: Attachment[],
  next: Attachment,
  replaceId?: string,
): Attachment[] {
  if (!replaceId) return [...list, next];
  return list.map((item) => (item.id === replaceId ? next : item));
}

const sentThreadReadAcks = new WeakMap<OverlayTransport, Map<string, string>>();

function claimThreadReadAck(
  transport: OverlayTransport,
  thread: Thread | undefined,
): string | null {
  if (!thread || !thread.unread) return null;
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

function rollbackThreadReadAck(
  transport: OverlayTransport,
  threadId: string,
  key: string,
): void {
  const acked = sentThreadReadAcks.get(transport);
  if (acked?.get(threadId) === key) acked.delete(threadId);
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
  const ackKey = claimThreadReadAck(ctx.transport, thread);
  if (ackKey !== null) {
    void ctx.transport
      .send({
        type: "update_thread",
        threadId: id,
        unread: false,
      })
      .catch(() => rollbackThreadReadAck(ctx.transport, id, ackKey));
  }
  return {
    selection: { kind: "thread", threadId: id },
    draft: { text: "", attachments: [] },
  };
}

const stableItemKeys = new Map<string, string>();
const resolvedItemIds = new Map<string, string>();
const deferredPinMoves = new Map<
  string,
  { kind: "note" | "thread"; offset: PinOffset }
>();

export function stableItemKey(id: string): string {
  const existing = stableItemKeys.get(id);
  if (existing) return existing;
  stableItemKeys.set(id, id);
  return id;
}

export function resolveAliasedId(id: string): string {
  return resolvedItemIds.get(id) ?? id;
}

export function getDeferredPinOffset(id: string): PinOffset | undefined {
  return deferredPinMoves.get(id)?.offset;
}

export function deferPinMove(
  kind: "note" | "thread",
  id: string,
  offset: PinOffset,
): void {
  deferredPinMoves.set(id, { kind, offset });
}

export function aliasItemKey(
  fromId: string,
  toId: string,
  onFlushMove?: (
    kind: "note" | "thread",
    id: string,
    offset: PinOffset,
  ) => void,
): void {
  resolvedItemIds.set(fromId, toId);
  if (!stableItemKeys.has(toId)) {
    stableItemKeys.set(toId, stableItemKey(fromId));
  }
  const deferred = deferredPinMoves.get(fromId);
  if (deferred && onFlushMove) {
    deferredPinMoves.delete(fromId);
    onFlushMove(deferred.kind, toId, deferred.offset);
  }
}

function reconcilePendingNotes(
  prev: readonly Note[],
  next: readonly Note[],
  pending: readonly Note[],
): void {
  const prevIds = new Set(prev.map((n) => n.id));
  const incoming = next.filter((n) => !prevIds.has(n.id));
  if (incoming.length === 0) return;
  const used = new Set<string>();
  const optNotes = [...prev.filter((n) => n.id.startsWith("opt-")), ...pending];
  for (const opt of optNotes) {
    if (resolvedItemIds.has(opt.id)) continue;
    const match = incoming.find(
      (n) =>
        !used.has(n.id) &&
        n.text === opt.text &&
        n.anchor.kind === opt.anchor.kind,
    );
    if (match) {
      used.add(match.id);
      aliasItemKey(opt.id, match.id);
    }
  }
}

function reconcilePendingThreads(
  prev: readonly Thread[],
  next: readonly Thread[],
  pending: readonly Thread[],
): void {
  const prevIds = new Set(prev.map((t) => t.id));
  const incoming = next.filter((t) => !prevIds.has(t.id));
  if (incoming.length === 0) return;
  const used = new Set<string>();
  const optThreads = [
    ...prev.filter((t) => t.id.startsWith("opt-")),
    ...pending,
  ];
  for (const opt of optThreads) {
    if (resolvedItemIds.has(opt.id)) continue;
    const firstMd = opt.messages[0]?.markdown;
    const match = incoming.find(
      (t) =>
        !used.has(t.id) &&
        t.anchor.kind === opt.anchor.kind &&
        t.messages[0]?.markdown === firstMd,
    );
    if (match) {
      used.add(match.id);
      aliasItemKey(opt.id, match.id);
    }
  }
}

function sceneElementBounds(el: SceneElement): {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
} {
  if (el.type === "freedraw" && el.points && el.points.length > 0) {
    let minX = Number.POSITIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (const pt of el.points) {
      minX = Math.min(minX, el.x + pt[0]);
      minY = Math.min(minY, el.y + pt[1]);
      maxX = Math.max(maxX, el.x + pt[0]);
      maxY = Math.max(maxY, el.y + pt[1]);
    }
    return { minX: minX - 4, minY: minY - 4, maxX: maxX + 4, maxY: maxY + 4 };
  }
  if (el.type === "text") {
    return {
      minX: el.x - 2,
      minY: el.y - 2,
      maxX: el.x + Math.max(24, el.width) + 2,
      maxY: el.y + Math.max(20, el.height) + 2,
    };
  }
  const pad = el.type === "arrow" ? 12 + Math.abs(el.curveOffset ?? 0) : 4;
  return {
    minX: Math.min(el.x, el.x + el.width) - pad,
    minY: Math.min(el.y, el.y + el.height) - pad,
    maxX: Math.max(el.x, el.x + el.width) + pad,
    maxY: Math.max(el.y, el.y + el.height) + pad,
  };
}

export function cropRegionSceneForExport(
  scene: ExcalidrawScene,
): ExcalidrawScene {
  const bg = scene.backgroundRect;
  if (!scene.backgroundDataUrl || !bg || bg.w < 1 || bg.h < 1) return scene;
  let minX = bg.x;
  let minY = bg.y;
  let maxX = bg.x + bg.w;
  let maxY = bg.y + bg.h;
  for (const el of scene.elements) {
    const b = sceneElementBounds(el);
    minX = Math.min(minX, b.minX);
    minY = Math.min(minY, b.minY);
    maxX = Math.max(maxX, b.maxX);
    maxY = Math.max(maxY, b.maxY);
  }
  const cMinX = Math.max(0, Math.floor(minX));
  const cMinY = Math.max(0, Math.floor(minY));
  const cMaxX = Math.min(Math.round(scene.canvasWidth), Math.ceil(maxX));
  const cMaxY = Math.min(Math.round(scene.canvasHeight), Math.ceil(maxY));
  const nextW = Math.max(1, cMaxX - cMinX);
  const nextH = Math.max(1, cMaxY - cMinY);
  if (
    cMinX === 0 &&
    cMinY === 0 &&
    nextW === Math.round(scene.canvasWidth) &&
    nextH === Math.round(scene.canvasHeight)
  ) {
    return scene;
  }
  return {
    ...scene,
    canvasWidth: nextW,
    canvasHeight: nextH,
    backgroundRect: { x: bg.x - cMinX, y: bg.y - cMinY, w: bg.w, h: bg.h },
    elements: scene.elements.map((el) => ({
      ...el,
      x: el.x - cMinX,
      y: el.y - cMinY,
    })),
  };
}

function matchThreadOptimisticMessages(
  incoming: readonly ThreadMessage[],
  optMsgs: readonly ThreadMessage[],
): void {
  const used = new Set<string>();
  for (const opt of optMsgs) {
    if (resolvedItemIds.has(opt.id)) continue;
    const match = incoming.find(
      (m) =>
        !used.has(m.id) &&
        m.author === opt.author &&
        m.markdown === opt.markdown,
    );
    if (match) {
      used.add(match.id);
      aliasItemKey(opt.id, match.id);
    }
  }
}

function reconcilePendingThreadMessages(
  prev: readonly Thread[],
  next: readonly Thread[],
  pendingMap?: ReadonlyMap<string, readonly ThreadMessage[]>,
): void {
  const prevById = new Map(prev.map((t) => [t.id, t]));
  for (const nextThread of next) {
    const prevMsgs = prevById.get(nextThread.id)?.messages ?? [];
    const prevMsgIds = new Set(prevMsgs.map((m) => m.id));
    const incoming = nextThread.messages.filter((m) => !prevMsgIds.has(m.id));
    if (incoming.length === 0) continue;
    const optMsgs = [
      ...prevMsgs.filter((m) => m.id.startsWith("opt-")),
      ...(pendingMap?.get(nextThread.id) ?? []),
    ];
    if (optMsgs.length > 0) matchThreadOptimisticMessages(incoming, optMsgs);
  }
}

export function reconcileOptimisticAliases(
  prev: FeedbackState,
  next: FeedbackState,
  pending?: {
    notes: readonly Note[];
    threads: readonly Thread[];
    threadMessages?: ReadonlyMap<string, readonly ThreadMessage[]>;
  },
): void {
  reconcilePendingNotes(prev.notes, next.notes, pending?.notes ?? []);
  reconcilePendingThreads(prev.threads, next.threads, pending?.threads ?? []);
  reconcilePendingThreadMessages(
    prev.threads,
    next.threads,
    pending?.threadMessages,
  );
}
