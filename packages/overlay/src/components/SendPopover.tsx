/**
 * Compact anchored Send popover opened directly from the dock's Send button:
 * summarizes pending notes, included threads, filled interactive inputs, and
 * raw-binary attached files (with progress indicator), renders optional
 * host-supplied sendIntents radio options when configured, provides an optional
 * hairline overall note, and surfaces a quiet wake-offline notice when needed.
 */
import type { ChangeEvent, ReactElement, RefObject } from "react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Check, Copy, FileText, Paperclip, Plus, X } from "lucide-react";
import type {
  Attachment,
  DeliveryReceipt,
  FeedbackState,
  InputDescriptor,
  SendIntentOption,
} from "@ryansaxe/pair-protocol/overlay-types";
import { listChangedFilledInputs, partitionReviewQueue } from "../actions.ts";
import { copyTextSafely } from "../clipboard.ts";
import {
  dockSide,
  readSafeInsets,
  type DockPlace,
  type SafeInsets,
} from "../hooks/useDockPosition.ts";
import {
  surfaceSizeKey,
  useDraggableSurface,
} from "../hooks/useDraggableSurface.ts";
import { useTextareaAutosize } from "../hooks/useTextareaAutosize.ts";
import { useResizableSurface } from "../hooks/useResizableSurface.ts";
import { useSheetResize } from "../hooks/useSheetResize.ts";
import { sendPopoverStyle } from "../popoverLayout.ts";
import {
  UNDO_DELETE_DURATION_MS,
  latestWakeFailure,
  type UndoDeleteToast,
  type WakeFailureSummary,
} from "../state/status.ts";
import type { WakeRetryRequest } from "../transport.ts";
import { isCoarsePointer, useVisualViewportSelect } from "../viewport.ts";
import { OverlaySurface } from "./OverlaySurface.tsx";
import { SendQueueSections } from "./SendPopoverSections.tsx";

const INLINE_COPY_CONFIRM_MS = 1500;

interface OptimisticSentSnapshot {
  readonly lastEventId: number;
  readonly submissionCount: number;
  readonly sentNoteIds: ReadonlySet<string>;
  readonly sentThreadUpdatedAt: ReadonlyMap<string, string>;
  readonly sentInputs: Readonly<Record<string, unknown>>;
}

const optimisticSentByArtifact = new Map<string, OptimisticSentSnapshot>();
const manualThreadIncludeByArtifact = new Map<string, Set<string>>();

function getManualIncludes(artifactId: string): Set<string> {
  let set = manualThreadIncludeByArtifact.get(artifactId);
  if (!set) {
    set = new Set();
    manualThreadIncludeByArtifact.set(artifactId, set);
  }
  return set;
}

function isThreadSubmittedWithoutNewActivity(
  thread: FeedbackState["threads"][number],
  submissions: FeedbackState["submissions"],
): boolean {
  for (let i = submissions.length - 1; i >= 0; i -= 1) {
    const sub = submissions[i];
    if (sub && sub.threadIds.includes(thread.id)) {
      return sub.createdAt >= thread.updatedAt;
    }
  }
  return false;
}

function shouldMaskThreadInclude(
  thread: FeedbackState["threads"][number],
  opts: {
    submissions: FeedbackState["submissions"];
    snapshot: OptimisticSentSnapshot | undefined;
    manualIncludes: ReadonlySet<string>;
  },
): boolean {
  if (!thread.includeInReview || opts.manualIncludes.has(thread.id)) {
    return false;
  }
  const snapAt = opts.snapshot?.sentThreadUpdatedAt.get(thread.id);
  if (snapAt !== undefined && snapAt === thread.updatedAt) return true;
  return isThreadSubmittedWithoutNewActivity(thread, opts.submissions);
}

function applyOptimisticSentState(feedback: FeedbackState): FeedbackState {
  const snapshot = optimisticSentByArtifact.get(feedback.artifactId);
  const manualIncludes =
    manualThreadIncludeByArtifact.get(feedback.artifactId) ?? new Set<string>();
  const serverCaughtUp =
    snapshot !== undefined &&
    (feedback.lastEventId > snapshot.lastEventId ||
      feedback.submissions.length > snapshot.submissionCount);

  const notes =
    snapshot && !serverCaughtUp && snapshot.sentNoteIds.size > 0
      ? feedback.notes.map((n) =>
          snapshot.sentNoteIds.has(n.id) && !n.submittedIn
            ? { ...n, submittedIn: "__optimistic__" }
            : n,
        )
      : feedback.notes;

  const threads = feedback.threads.map((thread) =>
    shouldMaskThreadInclude(thread, {
      submissions: feedback.submissions,
      snapshot,
      manualIncludes,
    })
      ? { ...thread, includeInReview: false }
      : thread,
  );

  const submissions =
    snapshot && !serverCaughtUp
      ? [
          ...feedback.submissions,
          {
            id: "__optimistic__",
            eventId: String(snapshot.lastEventId),
            summary: "",
            noteIds: Array.from(snapshot.sentNoteIds),
            threadIds: Array.from(snapshot.sentThreadUpdatedAt.keys()),
            inputs: { ...snapshot.sentInputs },
            createdAt: new Date().toISOString(),
          },
        ]
      : feedback.submissions;

  return { ...feedback, notes, threads, submissions };
}

export interface SendPopoverProps {
  apiBase: string;
  dockPlace: DockPlace;
  dockFolded: boolean;
  dockSafe?: SafeInsets;
  feedback: FeedbackState;
  inputMeta: ReadonlyMap<string, InputDescriptor>;
  summary: string;
  sending: boolean;
  errorMessage?: string | null;
  uploadError?: string | null;
  undoDelete?: UndoDeleteToast | null;
  sendIntents?: readonly SendIntentOption[];
  liveness?: "live" | "offline" | "archived";
  handoffText?: string;
  readOnlyNotes?: boolean;
  attachments: readonly Attachment[];
  uploadState?: { fileName: string; progress: number } | null;
  submitHandlerRef?: RefObject<(() => void) | null>;
  onChangeSummary: (value: string) => void;
  onUploadFiles: (files: readonly File[]) => void;
  onRemoveAttachment: (id: string) => void;
  onClearUploadError?: () => void;
  onUndoDelete?: (noteId: string) => void;
  onClose: () => void;
  onSelectNote: (noteId: string) => void;
  onSelectThread?: (threadId: string) => void;
  onDeleteNote: (noteId: string) => void;
  onToggleThreadInclude: (threadId: string, include: boolean) => void;
  onSend: (summary: string, intent?: string) => Promise<void> | void;
  onRetryWake: (
    req: WakeRetryRequest,
  ) => Promise<DeliveryReceipt | undefined> | void;
}

function formatBytes(bytes: number | undefined): string {
  if (bytes === undefined || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function resolveDefaultIntent(
  intents: readonly SendIntentOption[] | undefined,
): string | undefined {
  if (!intents || intents.length === 0) return undefined;
  return (intents.find((opt) => opt.isDefault) ?? intents[0])?.id;
}

function WakeCopyPromptButton(props: { prompt: string }): ReactElement {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);
  useEffect(() => {
    return (): void => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);
  return (
    <button
      type="button"
      className="inline-warn-btn"
      data-copied={copied ? "true" : undefined}
      onClick={() => {
        void copyTextSafely(props.prompt).then((ok) => {
          if (!ok) return;
          setCopied(true);
          if (timerRef.current !== null) window.clearTimeout(timerRef.current);
          timerRef.current = window.setTimeout(() => {
            timerRef.current = null;
            setCopied(false);
          }, INLINE_COPY_CONFIRM_MS);
        });
      }}
    >
      {copied && <Check size={11} aria-hidden="true" />}
      <span>{copied ? "Copied" : "Copy prompt"}</span>
    </button>
  );
}

function WakeOfflineNotice(props: {
  failure: WakeFailureSummary;
  onRetryWake: (
    req: WakeRetryRequest,
  ) => Promise<DeliveryReceipt | undefined> | void;
}): ReactElement {
  const [retrying, setRetrying] = useState(false);
  const { failure } = props;
  return (
    <div className="send-wake-note">
      <span className="status-dot is-warn" aria-hidden="true" />
      <span className="send-wake-text">
        {failure.receipt.state === "wake_unavailable"
          ? "Agent not connected"
          : "Couldn't reach agent"}
      </span>
      <span className="send-wake-actions">
        {failure.receipt.fallbackPrompt && (
          <WakeCopyPromptButton prompt={failure.receipt.fallbackPrompt} />
        )}
        <button
          type="button"
          className="inline-warn-btn"
          disabled={retrying}
          onClick={() => {
            if (retrying) return;
            setRetrying(true);
            void Promise.resolve(props.onRetryWake(failure.retryTarget))
              .catch(() => undefined)
              .finally(() => setRetrying(false));
          }}
        >
          {retrying ? "Retrying…" : "Retry"}
        </button>
      </span>
    </div>
  );
}

function SendAttachmentChips(props: {
  attachments: readonly Attachment[];
  onRemoveAttachment: (id: string) => void;
}): ReactElement | null {
  if (props.attachments.length === 0) return null;
  return (
    <div className="send-att-chips" aria-label="Attached files">
      {props.attachments.map((att) => {
        const sizeText = formatBytes(att.bytes);
        return (
          <span key={att.id} className="att-file-chip send-att-chip">
            <FileText size={13} className="send-file-ic" aria-hidden="true" />
            <span>
              {att.fileName}
              {sizeText ? ` · ${sizeText}` : ""}
            </span>
            <button
              type="button"
              className="att-file-rm"
              aria-label={`Remove ${att.fileName}`}
              onClick={() => props.onRemoveAttachment(att.id)}
            >
              <X size={11} />
            </button>
          </span>
        );
      })}
    </div>
  );
}

function SendIntentsFieldset(props: {
  intents: readonly SendIntentOption[];
  selectedIntent: string | undefined;
  onSelect: (id: string) => void;
}): ReactElement | null {
  if (props.intents.length === 0) return null;
  return (
    <fieldset className="send-intents" aria-label="Send intent">
      {props.intents.map((opt) => {
        const checked = opt.id === props.selectedIntent;
        const inputId = `pair-intent-${opt.id}`;
        return (
          <label
            key={opt.id}
            htmlFor={inputId}
            aria-label={opt.label}
            className={checked ? "send-intent-opt on" : "send-intent-opt"}
          >
            <input
              id={inputId}
              type="radio"
              name="pair-send-intent"
              value={opt.id}
              checked={checked}
              onChange={() => props.onSelect(opt.id)}
            />
            <span className="send-intent-copy">
              <span className="send-intent-label">{opt.label}</span>
              <span className="send-intent-desc">{opt.description}</span>
            </span>
          </label>
        );
      })}
    </fieldset>
  );
}

function OfflineCopyActionButton(props: { handoffText: string }): ReactElement {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);
  useEffect(() => {
    return (): void => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);
  return (
    <button
      type="button"
      className="btn lg primary send-submit-btn"
      data-copied={copied ? "true" : undefined}
      onClick={() => {
        void copyTextSafely(props.handoffText).then((ok) => {
          if (!ok) return;
          setCopied(true);
          if (timerRef.current !== null) window.clearTimeout(timerRef.current);
          timerRef.current = window.setTimeout(() => {
            timerRef.current = null;
            setCopied(false);
          }, INLINE_COPY_CONFIRM_MS);
        });
      }}
    >
      {copied ? (
        <Check size={13} aria-hidden="true" />
      ) : (
        <Copy size={13} aria-hidden="true" />
      )}
      <span>{copied ? "Copied" : "Copy for agent"}</span>
    </button>
  );
}

function SendFooterBar(props: {
  uploading: boolean;
  sending: boolean;
  canSend: boolean;
  isOffline: boolean;
  handoffText: string;
  onUploadFiles: (files: readonly File[]) => void;
  onSubmit: () => void;
}): ReactElement {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const handleFileChange = (event: ChangeEvent<HTMLInputElement>): void => {
    const files = event.target.files ? Array.from(event.target.files) : [];
    if (files.length > 0) props.onUploadFiles(files);
    event.target.value = "";
  };
  return (
    <div className="send-ft">
      <input
        ref={fileInputRef}
        type="file"
        multiple
        hidden
        onChange={handleFileChange}
      />
      <button
        type="button"
        className="icon-btn"
        data-tip="Attach file"
        aria-label="Attach file"
        disabled={props.uploading}
        onClick={() => fileInputRef.current?.click()}
      >
        <Paperclip size={15} />
      </button>
      {props.isOffline ? (
        <OfflineCopyActionButton handoffText={props.handoffText} />
      ) : (
        <button
          type="button"
          className="btn lg primary send-submit-btn"
          disabled={!props.canSend}
          onClick={props.onSubmit}
        >
          {props.sending ? "Sending…" : "Send to agent"}
        </button>
      )}
    </div>
  );
}

function OptionalMessageField(props: {
  summary: string;
  onChangeSummary: (value: string) => void;
}): ReactElement {
  const [expanded, setExpanded] = useState(() => props.summary.length > 0);
  const pendingFocusRef = useRef(false);
  const summaryRef = useRef<HTMLTextAreaElement | null>(null);
  const showField = expanded || props.summary.length > 0;
  useTextareaAutosize(summaryRef, props.summary, {
    autoFocus: false,
  });

  useLayoutEffect(() => {
    if (!showField || !pendingFocusRef.current) return;
    pendingFocusRef.current = false;
    summaryRef.current?.focus({ preventScroll: true });
  }, [showField]);

  if (!showField) {
    return (
      <button
        type="button"
        className="send-msg-toggle"
        onClick={() => {
          pendingFocusRef.current = true;
          setExpanded(true);
        }}
      >
        <Plus size={13} aria-hidden="true" />
        <span>Add a message</span>
      </button>
    );
  }
  return (
    <div className="summary-field">
      <textarea
        ref={summaryRef}
        rows={1}
        placeholder="Add an optional message…"
        aria-label="Optional message"
        value={props.summary}
        onChange={(e) => props.onChangeSummary(e.target.value)}
      />
    </div>
  );
}

function SendComposeBanners(props: {
  isOffline: boolean;
  canSend: boolean;
  uploadState?: { fileName: string; progress: number } | null;
  uploadError?: string | null;
  undoDelete?: UndoDeleteToast | null;
  wakeFailure: WakeFailureSummary | null;
  errorMessage?: string | null;
  sending: boolean;
  onClearUploadError?: () => void;
  onUndoDelete?: (noteId: string) => void;
  onSubmit: () => void;
  onRetryWake: (
    req: WakeRetryRequest,
  ) => Promise<DeliveryReceipt | undefined> | void;
}): ReactElement {
  const undo = props.undoDelete;
  const onUndoDelete = props.onUndoDelete;
  return (
    <>
      {undo && onUndoDelete && (
        <output key={undo.noteId} className="send-undo-row" aria-live="polite">
          <span>Note {undo.noteNumber} deleted</span>
          <button
            type="button"
            className="inline-warn-btn"
            onClick={() => onUndoDelete(undo.noteId)}
          >
            Undo
          </button>
          <span
            className="st-drain"
            aria-hidden="true"
            style={{
              animationDuration: `${UNDO_DELETE_DURATION_MS}ms`,
            }}
          />
        </output>
      )}
      {props.uploadState && (
        <div className="send-upload-progress" aria-live="polite">
          <span className="cs-muted">
            Uploading {props.uploadState.fileName}… {props.uploadState.progress}
            %
          </span>
          <div className="send-upload-bar">
            <div
              className="send-upload-fill"
              style={{ width: `${props.uploadState.progress}%` }}
            />
          </div>
        </div>
      )}
      {!props.isOffline && props.wakeFailure && (
        <WakeOfflineNotice
          failure={props.wakeFailure}
          onRetryWake={props.onRetryWake}
        />
      )}
      {props.uploadError && (
        <div className="inline-error" role="alert">
          <span>{props.uploadError}</span>
          {props.onClearUploadError && (
            <button
              type="button"
              className="inline-warn-btn"
              onClick={props.onClearUploadError}
            >
              Dismiss
            </button>
          )}
        </div>
      )}
      {props.errorMessage && (
        <div className="inline-error" role="alert">
          <span>{props.errorMessage}</span>
          <button
            type="button"
            className="inline-warn-btn"
            disabled={props.sending || !props.canSend}
            onClick={props.onSubmit}
          >
            Retry
          </button>
        </div>
      )}
    </>
  );
}

function hasComposeSectionContent(props: {
  showIntents: boolean;
  readOnlyNotes?: boolean;
  isOffline: boolean;
  attachments: readonly Attachment[];
  uploadState?: { fileName: string; progress: number } | null;
  uploadError?: string | null;
  undoDelete?: UndoDeleteToast | null;
  wakeFailure: WakeFailureSummary | null;
  errorMessage?: string | null;
}): boolean {
  return Boolean(
    props.readOnlyNotes ||
    props.isOffline ||
    props.showIntents ||
    props.attachments.length > 0 ||
    props.undoDelete ||
    props.uploadState ||
    (!props.isOffline && props.wakeFailure) ||
    props.uploadError ||
    props.errorMessage,
  );
}

function SendComposeSection(props: {
  sendIntents?: readonly SendIntentOption[];
  effectiveIntent: string | undefined;
  canSend: boolean;
  sending: boolean;
  isOffline: boolean;
  readOnlyNotes?: boolean;
  attachments: readonly Attachment[];
  uploadState?: { fileName: string; progress: number } | null;
  uploadError?: string | null;
  undoDelete?: UndoDeleteToast | null;
  wakeFailure: WakeFailureSummary | null;
  errorMessage?: string | null;
  onSelectIntent: (id: string) => void;
  onRemoveAttachment: (id: string) => void;
  onClearUploadError?: () => void;
  onUndoDelete?: (noteId: string) => void;
  onSubmit: () => void;
  onRetryWake: (
    req: WakeRetryRequest,
  ) => Promise<DeliveryReceipt | undefined> | void;
}): ReactElement | null {
  const showIntents =
    !props.isOffline &&
    !props.readOnlyNotes &&
    Boolean(props.sendIntents?.length);
  if (!hasComposeSectionContent({ ...props, showIntents })) return null;
  return (
    <div className="send-compose">
      {props.readOnlyNotes && (
        <output className="send-offline-note" aria-live="polite">
          <span className="status-dot" aria-hidden="true" />
          <span>Read-only snapshot · Ask threads remain active.</span>
        </output>
      )}
      {props.isOffline && (
        <output className="send-offline-note" aria-live="polite">
          <span className="status-dot" aria-hidden="true" />
          <span>No live agent connected. Notes stay saved as drafts.</span>
        </output>
      )}
      {showIntents && props.sendIntents && (
        <SendIntentsFieldset
          intents={props.sendIntents}
          selectedIntent={props.effectiveIntent}
          onSelect={props.onSelectIntent}
        />
      )}
      <SendAttachmentChips
        attachments={props.attachments}
        onRemoveAttachment={props.onRemoveAttachment}
      />
      <SendComposeBanners
        isOffline={props.isOffline}
        canSend={props.canSend}
        uploadState={props.uploadState}
        uploadError={props.uploadError}
        undoDelete={props.undoDelete}
        wakeFailure={props.wakeFailure}
        errorMessage={props.errorMessage}
        sending={props.sending}
        onClearUploadError={props.onClearUploadError}
        onUndoDelete={props.onUndoDelete}
        onSubmit={props.onSubmit}
        onRetryWake={props.onRetryWake}
      />
    </div>
  );
}

function deriveSendState(
  props: SendPopoverProps,
  effectiveFeedback: FeedbackState,
  selectedIntent: string | undefined,
): {
  notes: Array<{ note: FeedbackState["notes"][number]; num: number }>;
  threads: ReturnType<typeof partitionReviewQueue>["threads"];
  resolvedThreads: ReturnType<typeof partitionReviewQueue>["resolvedThreads"];
  filledInputs: Array<[string, unknown]>;
  isOffline: boolean;
  uploading: boolean;
  canSend: boolean;
  effectiveIntent: string | undefined;
} {
  const effectiveIntent =
    props.sendIntents && props.sendIntents.length > 0
      ? (selectedIntent ?? resolveDefaultIntent(props.sendIntents))
      : undefined;
  const q = partitionReviewQueue(effectiveFeedback, props.summary, {
    attachmentCount: props.attachments.length,
    hasIntent: Boolean(effectiveIntent),
  });
  const notes = [...q.pending].toSorted((a, b) => a.num - b.num);
  const filledInputs = listChangedFilledInputs(effectiveFeedback);
  const isOffline =
    props.liveness === "offline" || props.liveness === "archived";
  const uploading = Boolean(props.uploadState);
  return {
    notes,
    threads: q.threads,
    resolvedThreads: q.resolvedThreads,
    filledInputs,
    isOffline,
    uploading,
    canSend:
      !props.readOnlyNotes &&
      !isOffline &&
      !props.sending &&
      !uploading &&
      q.canSend,
    effectiveIntent,
  };
}

function resolveSendSheetBottomClear(
  dockPlace: DockPlace,
  dockFolded: boolean,
): number {
  if (dockSide(dockPlace) !== "bottom") return 0;
  return dockFolded ? 56 : 64;
}

function computeSendBodyFlags(opts: {
  attachments: readonly unknown[];
  summary: string;
  effectiveIntent: string | undefined;
  notes: readonly unknown[];
  threads: readonly unknown[];
  filledInputs: readonly unknown[];
  resolvedThreads: readonly unknown[];
}): { hasOtherPayload: boolean; showQueueBody: boolean } {
  const hasOtherPayload =
    opts.attachments.length > 0 ||
    opts.summary.trim().length > 0 ||
    Boolean(opts.effectiveIntent);
  const hasListItems =
    hasSendQueueItems(opts.notes, opts.threads, opts.filledInputs) ||
    opts.resolvedThreads.length > 0;
  return { hasOtherPayload, showQueueBody: hasListItems || !hasOtherPayload };
}

function isSubmitShortcut(event: {
  metaKey: boolean;
  ctrlKey: boolean;
  key: string;
}): boolean {
  return (event.metaKey || event.ctrlKey) && event.key === "Enter";
}

function hasSendQueueItems(
  notes: readonly unknown[],
  threads: readonly unknown[],
  filledInputs: readonly unknown[],
): boolean {
  return notes.length > 0 || threads.length > 0 || filledInputs.length > 0;
}

function recordOptimisticSendSnapshot(
  feedback: FeedbackState,
  notes: ReadonlyArray<{ note: FeedbackState["notes"][number] }>,
  threads: ReadonlyArray<{ thread: FeedbackState["threads"][number] }>,
): void {
  const sentThreadUpdatedAt = new Map<string, string>();
  for (const { thread } of threads) {
    if (thread.includeInReview) {
      sentThreadUpdatedAt.set(thread.id, thread.updatedAt);
    }
  }
  getManualIncludes(feedback.artifactId).clear();
  optimisticSentByArtifact.set(feedback.artifactId, {
    lastEventId: feedback.lastEventId,
    submissionCount: feedback.submissions.length,
    sentNoteIds: new Set(notes.map((entry) => entry.note.id)),
    sentThreadUpdatedAt,
    sentInputs: { ...feedback.inputs },
  });
}

function updateManualThreadInclude(
  artifactId: string,
  threadId: string,
  include: boolean,
): void {
  const manual = getManualIncludes(artifactId);
  if (include) manual.add(threadId);
  else manual.delete(threadId);
}

const selectSurfaceMode = (snap: {
  readonly surfaceMode: "floating" | "sheet";
}): "floating" | "sheet" => snap.surfaceMode;

export function SendPopover(props: SendPopoverProps): ReactElement {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const surfaceMode = useVisualViewportSelect(selectSurfaceMode);
  const onClearUploadErrorRef = useRef(props.onClearUploadError);
  useEffect(() => {
    onClearUploadErrorRef.current = props.onClearUploadError;
  });
  useEffect(
    () => (): void => {
      onClearUploadErrorRef.current?.();
    },
    [],
  );
  const safe = props.dockSafe ?? readSafeInsets();
  const bottomClear = resolveSendSheetBottomClear(
    props.dockPlace,
    props.dockFolded,
  );
  const resize = useResizableSurface("send");
  const drag = useDraggableSurface({
    surfaceRef: dialogRef,
    clampKey: surfaceSizeKey(resize.size),
    pauseClamp: resize.resizing,
  });
  const sheetResize = useSheetResize({
    key: "send",
    edge: "top",
    bottomPad: bottomClear + safe.bottom + 12,
    onCollapse: props.onClose,
  });
  const [selectedIntent, setSelectedIntent] = useState<string | undefined>(() =>
    resolveDefaultIntent(props.sendIntents),
  );
  const [, setOptimisticRev] = useState(0);

  const effectiveFeedback = applyOptimisticSentState(props.feedback);
  const {
    notes,
    threads,
    resolvedThreads,
    filledInputs,
    isOffline,
    uploading,
    canSend,
    effectiveIntent,
  } = deriveSendState(props, effectiveFeedback, selectedIntent);

  const submit = (): void => {
    if (!canSend || isOffline || props.readOnlyNotes) return;
    const artifactId = props.feedback.artifactId;
    const snapNotes = notes;
    const snapThreads = threads;
    const snapFeedback = props.feedback;
    const onFeedbackSent = (event: Event): void => {
      const detail: unknown =
        event instanceof CustomEvent ? event.detail : null;
      const evArtifactId =
        typeof detail === "object" && detail !== null
          ? Reflect.get(detail, "artifactId")
          : null;
      if (evArtifactId === artifactId) {
        recordOptimisticSendSnapshot(snapFeedback, snapNotes, snapThreads);
        setOptimisticRev((n) => n + 1);
      }
    };
    window.addEventListener("pair-overlay:feedback-sent", onFeedbackSent);
    void Promise.resolve(props.onSend(props.summary, effectiveIntent)).finally(
      () => {
        window.removeEventListener(
          "pair-overlay:feedback-sent",
          onFeedbackSent,
        );
      },
    );
  };
  const submitRef = useRef(submit);
  useEffect(() => {
    submitRef.current = submit;
  });

  const { submitHandlerRef } = props;
  useEffect(() => {
    if (!submitHandlerRef) return undefined;
    submitHandlerRef.current = (): void => {
      submitRef.current();
    };
    return (): void => {
      submitHandlerRef.current = null;
    };
  }, [submitHandlerRef, submitRef]);

  const { hasOtherPayload, showQueueBody } = computeSendBodyFlags({
    attachments: props.attachments,
    summary: props.summary,
    effectiveIntent,
    notes,
    threads,
    filledInputs,
    resolvedThreads,
  });
  const floatingStyle = sendPopoverStyle({
    dockPlace: props.dockPlace,
    dockFolded: props.dockFolded,
    dockSafe: props.dockSafe,
    size: resize.size,
  });

  const handleToggleThreadInclude = (
    threadId: string,
    include: boolean,
  ): void => {
    updateManualThreadInclude(props.feedback.artifactId, threadId, include);
    setOptimisticRev((n) => n + 1);
    props.onToggleThreadInclude(threadId, include);
  };

  return (
    <OverlaySurface
      dialogRef={dialogRef}
      className="send-popover"
      stageZIndex="var(--z-panel, 2147483024)"
      placement="sheet-bottom"
      scrim="sheet"
      stageBottomClear={bottomClear}
      floatingStyle={floatingStyle}
      sheetStyle={sheetResize.style}
      drag={drag}
      resizeShift={resize.shift}
      resizeHandles={resize.handles}
      resizing={resize.resizing || sheetResize.dragging}
      sheetGrabber={sheetResize.grabber}
      sheetGrabberEdge="top"
      ariaLabel="Send feedback"
      modalFocus={{
        autoFocus: !isCoarsePointer(),
        focusContainer: !isCoarsePointer(),
        restoreSelector: '[data-act="send"]',
        lockScroll: surfaceMode === "sheet",
      }}
      onDismiss={props.onClose}
      onKeyDown={(event) => {
        if (isSubmitShortcut(event) && canSend) {
          event.preventDefault();
          event.stopPropagation();
          submit();
        }
      }}
    >
      <div className="send-hd" {...drag.handleProps}>
        <span className="send-title">
          {isOffline ? "Feedback drafts" : "Send to agent"}
        </span>
        <button
          type="button"
          className="icon-btn"
          aria-label="Close send popover"
          onClick={props.onClose}
        >
          <X size={15} />
        </button>
      </div>
      <div className="send-scroll">
        {showQueueBody && (
          <div className="send-body">
            <SendQueueSections
              notes={notes}
              threads={threads}
              resolvedThreads={resolvedThreads}
              filledInputs={filledInputs}
              apiBase={props.apiBase}
              hasOtherPayload={hasOtherPayload}
              inputMeta={props.inputMeta}
              onSelectNote={props.onSelectNote}
              onSelectThread={props.onSelectThread}
              onDeleteNote={props.onDeleteNote}
              onToggleThreadInclude={handleToggleThreadInclude}
            />
          </div>
        )}
        <SendComposeSection
          sendIntents={props.sendIntents}
          effectiveIntent={effectiveIntent}
          canSend={canSend}
          sending={props.sending}
          isOffline={isOffline}
          readOnlyNotes={props.readOnlyNotes}
          attachments={props.attachments}
          uploadState={props.uploadState}
          uploadError={props.uploadError}
          undoDelete={props.undoDelete}
          wakeFailure={latestWakeFailure(props.feedback)}
          errorMessage={props.errorMessage}
          onSelectIntent={setSelectedIntent}
          onRemoveAttachment={props.onRemoveAttachment}
          onClearUploadError={props.onClearUploadError}
          onUndoDelete={props.onUndoDelete}
          onSubmit={submit}
          onRetryWake={props.onRetryWake}
        />
      </div>
      {!props.readOnlyNotes && (
        <div className="send-msg-bar">
          <OptionalMessageField
            summary={props.summary}
            onChangeSummary={props.onChangeSummary}
          />
        </div>
      )}
      <SendFooterBar
        uploading={uploading}
        sending={props.sending}
        canSend={canSend}
        isOffline={isOffline}
        handoffText={props.handoffText ?? ""}
        onUploadFiles={props.onUploadFiles}
        onSubmit={submit}
      />
    </OverlaySurface>
  );
}
