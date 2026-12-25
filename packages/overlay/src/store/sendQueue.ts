/** What the next review send contains, and how each input value reads. */
import { stableJson } from "@ryansaxe/pair-protocol/format";
import type {
  FeedbackState,
  InputDescriptor,
  SendIntentOption,
} from "@ryansaxe/pair-protocol/overlay-types";
import { readOptionalTrimmed, toRecord } from "../lib/decode.ts";
import { computeItemNumbers } from "../lib/dom.ts";
import { applyOptimisticSentState } from "./optimisticFeedback.ts";
import type { OverlayState } from "./overlayState.ts";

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
  const unsentNotes = feedback.notes.filter((n) => !n.submittedIn && !n.draft);
  return (
    unsentNotes.length +
    listChangedFilledInputs(feedback).length +
    attachedFileCount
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
