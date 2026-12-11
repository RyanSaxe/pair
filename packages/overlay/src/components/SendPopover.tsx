/**
 * Compact anchored Send popover opened directly from the dock's Send button:
 * summarizes pending notes, included threads, filled interactive inputs, and
 * raw-binary attached files (with progress indicator), renders optional
 * host-supplied sendIntents radio options when configured, provides an optional
 * hairline overall note, and surfaces a quiet wake-offline notice when needed.
 */
import type { ChangeEvent, ReactElement } from "react";
import { useEffect, useRef, useState } from "react";
import {
  Check,
  Copy,
  FileText,
  Paperclip,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import type {
  Attachment,
  DeliveryReceipt,
  FeedbackState,
  InputDescriptor,
  SendIntentOption,
} from "@pair/protocol/overlay-types";
import { listChangedFilledInputs, partitionReviewQueue } from "../actions.ts";
import { formatAnchorLabel } from "../anchors.ts";
import { copyTextSafely } from "../clipboard.ts";
import type { DockPlace } from "../hooks/useDockPosition.ts";
import { useModalFocus } from "../hooks/useModalFocus.ts";
import { useTextareaAutosize } from "../hooks/useTextareaAutosize.ts";
import { useViewportTick } from "../hooks/useViewportTick.ts";
import { sendPopoverStyle } from "../popoverLayout.ts";
import { countDistinctItemRoutes, groupItemsByRoute } from "../route.ts";
import {
  UNDO_DELETE_DURATION_MS,
  latestWakeFailure,
  type UndoDeleteToast,
  type WakeFailureSummary,
} from "../state/status.ts";
import { attachmentUrl, type WakeRetryRequest } from "../transport.ts";
import { isCoarsePointer } from "../viewport.ts";

const INLINE_COPY_CONFIRM_MS = 1500;

export interface SendPopoverProps {
  apiBase: string;
  dockPlace: DockPlace;
  dockFolded: boolean;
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

function formatInputValue(
  value: unknown,
  options?: Readonly<Record<string, string>>,
): string {
  return typeof value === "string"
    ? (options?.[value] ?? value)
    : JSON.stringify(value);
}

function formatInputEntry(
  key: string,
  value: unknown,
  meta?: InputDescriptor,
): { label: string; display: string } {
  const label = meta?.label || key;
  if (Array.isArray(value)) {
    const joined = value
      .map((item) => formatInputValue(item, meta?.options))
      .join(" · ");
    return { label, display: joined || (meta?.emptyText ?? "None selected") };
  }
  return { label, display: formatInputValue(value, meta?.options) };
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
          ? "Wake unavailable"
          : "Last wake failed"}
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

function NoteRowThumbs(props: {
  attachments: readonly Attachment[];
  apiBase: string;
}): ReactElement | null {
  const images = props.attachments.filter((a) => a.kind !== "file");
  if (images.length === 0) return null;
  return (
    <span className="send-row-thumbs">
      {images.map((att) => (
        <img
          key={att.id}
          className="send-row-thumb"
          src={attachmentUrl(att, props.apiBase)}
          alt={att.fileName || "Attachment"}
        />
      ))}
    </span>
  );
}

function SendNoteRow(props: {
  note: FeedbackState["notes"][number];
  num: number;
  apiBase: string;
  onSelectNote: (noteId: string) => void;
  onDeleteNote: (noteId: string) => void;
}): ReactElement {
  const { note, num } = props;
  const anchorLabel = formatAnchorLabel(note.anchor);
  const hasQuoteSub =
    note.text.trim().length > 0 && note.anchor.kind !== "page";
  return (
    <div className="send-row">
      <span className="sh-num">{num}</span>
      <button
        type="button"
        className="send-row-main"
        onClick={() => props.onSelectNote(note.id)}
      >
        <span className="send-row-title-line">
          <span className="send-row-text">{note.text || anchorLabel}</span>
          {note.draft && <span className="send-draft-tag">Draft</span>}
        </span>
        {hasQuoteSub && <span className="send-row-sub">{anchorLabel}</span>}
        <NoteRowThumbs attachments={note.attachments} apiBase={props.apiBase} />
      </button>
      <button
        type="button"
        className="icon-btn danger"
        aria-label="Delete note"
        onClick={() => props.onDeleteNote(note.id)}
      >
        <Trash2 size={13} />
      </button>
    </div>
  );
}

function SendThreadRow(props: {
  thread: FeedbackState["threads"][number];
  num: number;
  onSelectThread?: (threadId: string) => void;
  onToggleThreadInclude: (threadId: string, include: boolean) => void;
}): ReactElement {
  const { thread, num } = props;
  const included = thread.includeInReview;
  const anchorLabel = formatAnchorLabel(thread.anchor);
  const firstMsg = thread.messages[0]?.markdown.trim() ?? "";
  const hasQuoteSub = firstMsg.length > 0 && thread.anchor.kind !== "page";
  return (
    <div className={included ? "send-row ask" : "send-row ask excluded"}>
      <span className="sh-num">{num}</span>
      <button
        type="button"
        className="send-row-main"
        onClick={() => props.onSelectThread?.(thread.id)}
      >
        <span className="send-row-title-line">
          <span className="send-row-text">{firstMsg || anchorLabel}</span>
        </span>
        {hasQuoteSub && <span className="send-row-sub">{anchorLabel}</span>}
      </button>
      <button
        type="button"
        className="icon-btn"
        aria-label={
          included ? "Exclude thread from review" : "Include thread in review"
        }
        onClick={() => props.onToggleThreadInclude(thread.id, !included)}
      >
        {included ? <Check size={13} /> : <Plus size={13} />}
      </button>
    </div>
  );
}

function SendNotesList(props: {
  notes: Array<{ note: FeedbackState["notes"][number]; num: number }>;
  apiBase: string;
  groupByRoute: boolean;
  onSelectNote: (noteId: string) => void;
  onDeleteNote: (noteId: string) => void;
}): ReactElement {
  if (!props.groupByRoute) {
    return (
      <div className="send-list">
        {props.notes.map(({ note, num }) => (
          <SendNoteRow
            key={note.id}
            note={note}
            num={num}
            apiBase={props.apiBase}
            onSelectNote={props.onSelectNote}
            onDeleteNote={props.onDeleteNote}
          />
        ))}
      </div>
    );
  }
  const groups = groupItemsByRoute(
    props.notes,
    (entry) => entry.note.anchor.route,
  );
  return (
    <div className="send-list">
      {groups.map((group) => (
        <div key={group.route} className="send-route-group">
          <div className="send-route-hd">{group.route}</div>
          {group.items.map(({ note, num }) => (
            <SendNoteRow
              key={note.id}
              note={note}
              num={num}
              apiBase={props.apiBase}
              onSelectNote={props.onSelectNote}
              onDeleteNote={props.onDeleteNote}
            />
          ))}
        </div>
      ))}
    </div>
  );
}

function SendThreadsList(props: {
  threads: Array<{ thread: FeedbackState["threads"][number]; num: number }>;
  groupByRoute: boolean;
  onSelectThread?: (threadId: string) => void;
  onToggleThreadInclude: (threadId: string, include: boolean) => void;
}): ReactElement {
  if (!props.groupByRoute) {
    return (
      <div className="send-list">
        {props.threads.map(({ thread, num }) => (
          <SendThreadRow
            key={thread.id}
            thread={thread}
            num={num}
            onSelectThread={props.onSelectThread}
            onToggleThreadInclude={props.onToggleThreadInclude}
          />
        ))}
      </div>
    );
  }
  const groups = groupItemsByRoute(
    props.threads,
    (entry) => entry.thread.anchor.route,
  );
  return (
    <div className="send-list">
      {groups.map((group) => (
        <div key={group.route} className="send-route-group">
          <div className="send-route-hd">{group.route}</div>
          {group.items.map(({ thread, num }) => (
            <SendThreadRow
              key={thread.id}
              thread={thread}
              num={num}
              onSelectThread={props.onSelectThread}
              onToggleThreadInclude={props.onToggleThreadInclude}
            />
          ))}
        </div>
      ))}
    </div>
  );
}

function SendQueueSections(props: {
  notes: Array<{ note: FeedbackState["notes"][number]; num: number }>;
  threads: Array<{
    thread: FeedbackState["threads"][number];
    num: number;
  }>;
  filledInputs: Array<[string, unknown]>;
  apiBase: string;
  hasOtherPayload: boolean;
  inputMeta: ReadonlyMap<string, InputDescriptor>;
  onSelectNote: (noteId: string) => void;
  onSelectThread?: (threadId: string) => void;
  onDeleteNote: (noteId: string) => void;
  onToggleThreadInclude: (threadId: string, include: boolean) => void;
}): ReactElement | null {
  const hasListItems =
    props.notes.length > 0 ||
    props.threads.length > 0 ||
    props.filledInputs.length > 0;
  if (!hasListItems) {
    if (props.hasOtherPayload) return null;
    return (
      <div className="send-empty">
        <span className="send-empty-title">Nothing to send yet</span>
        <span className="send-empty-sub">
          Annotate the page, attach a file, or add a message below.
        </span>
      </div>
    );
  }
  const groupByRoute =
    countDistinctItemRoutes(
      props.notes.map((entry) => entry.note),
      props.threads.map((entry) => entry.thread),
    ) >= 2;
  const includedCount = props.threads.filter(
    (t) => t.thread.includeInReview,
  ).length;
  return (
    <>
      {props.notes.length > 0 && (
        <div className="send-sec">
          <div className="send-sec-hd">
            <span>Notes</span>
            <span>{props.notes.length}</span>
          </div>
          <SendNotesList
            notes={props.notes}
            apiBase={props.apiBase}
            groupByRoute={groupByRoute}
            onSelectNote={props.onSelectNote}
            onDeleteNote={props.onDeleteNote}
          />
        </div>
      )}

      {props.threads.length > 0 && (
        <div className="send-sec">
          <div className="send-sec-hd">
            <span>Threads</span>
            <span>
              {includedCount}/{props.threads.length}
            </span>
          </div>
          <SendThreadsList
            threads={props.threads}
            groupByRoute={groupByRoute}
            onSelectThread={props.onSelectThread}
            onToggleThreadInclude={props.onToggleThreadInclude}
          />
        </div>
      )}

      {props.filledInputs.length > 0 && (
        <div className="send-sec">
          <div className="send-sec-hd">
            <span>Inputs</span>
            <span>{props.filledInputs.length}</span>
          </div>
          <div className="send-list">
            {props.filledInputs.map(([key, value]) => {
              const entry = formatInputEntry(
                key,
                value,
                props.inputMeta.get(key),
              );
              return (
                <div key={key} className="send-input-row">
                  <span className="send-input-label">{entry.label}</span>
                  <span className="send-input-val">{entry.display}</span>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </>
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
      <span>{copied ? "Copied" : "Copy handoff"}</span>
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
  const summaryRef = useRef<HTMLTextAreaElement | null>(null);
  const showField = expanded || props.summary.length > 0;
  useTextareaAutosize(
    summaryRef,
    props.summary,
    showField && !isCoarsePointer(),
  );

  if (!showField) {
    return (
      <button
        type="button"
        className="send-msg-toggle"
        onClick={() => {
          setExpanded(true);
          queueMicrotask(() => summaryRef.current?.focus());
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

function SendComposeSection(props: {
  sendIntents?: readonly SendIntentOption[];
  effectiveIntent: string | undefined;
  summary: string;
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
  onChangeSummary: (value: string) => void;
  onRemoveAttachment: (id: string) => void;
  onClearUploadError?: () => void;
  onUndoDelete?: (noteId: string) => void;
  onSubmit: () => void;
  onRetryWake: (
    req: WakeRetryRequest,
  ) => Promise<DeliveryReceipt | undefined> | void;
}): ReactElement {
  const showIntents =
    !props.isOffline &&
    !props.readOnlyNotes &&
    Boolean(props.sendIntents?.length);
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
      {!props.readOnlyNotes && (
        <OptionalMessageField
          summary={props.summary}
          onChangeSummary={props.onChangeSummary}
        />
      )}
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
  selectedIntent: string | undefined,
): {
  notes: Array<{ note: FeedbackState["notes"][number]; num: number }>;
  threads: ReturnType<typeof partitionReviewQueue>["threads"];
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
  const q = partitionReviewQueue(props.feedback, props.summary, {
    attachmentCount: props.attachments.length,
    hasIntent: Boolean(effectiveIntent),
  });
  const notes = [...q.pending, ...q.drafts].toSorted((a, b) => a.num - b.num);
  const filledInputs = listChangedFilledInputs(props.feedback);
  const isOffline =
    props.liveness === "offline" || props.liveness === "archived";
  const uploading = Boolean(props.uploadState);
  return {
    notes,
    threads: q.threads,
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

export function SendPopover(props: SendPopoverProps): ReactElement {
  useViewportTick(true, { trackPageScroll: false });
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [selectedIntent, setSelectedIntent] = useState<string | undefined>(() =>
    resolveDefaultIntent(props.sendIntents),
  );
  useModalFocus(dialogRef, {
    autoFocus: isCoarsePointer(),
    restoreSelector: '[data-act="send"]',
    lockScroll: false,
  });

  const {
    notes,
    threads,
    filledInputs,
    isOffline,
    uploading,
    canSend,
    effectiveIntent,
  } = deriveSendState(props, selectedIntent);
  const submit = (): void => {
    if (isOffline || props.readOnlyNotes) return;
    void props.onSend(props.summary, effectiveIntent);
  };
  const hasOtherPayload =
    props.attachments.length > 0 ||
    props.summary.trim().length > 0 ||
    Boolean(effectiveIntent);

  return (
    <dialog
      ref={dialogRef}
      open
      className="send-popover"
      aria-label="Send feedback"
      style={sendPopoverStyle({
        dockPlace: props.dockPlace,
        dockFolded: props.dockFolded,
      })}
      tabIndex={-1}
      onKeyDown={(event) => {
        if (
          (event.metaKey || event.ctrlKey) &&
          event.key === "Enter" &&
          canSend
        ) {
          event.preventDefault();
          submit();
        }
      }}
    >
      <div className="send-hd">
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
      <div className="send-body">
        <SendQueueSections
          notes={notes}
          threads={threads}
          filledInputs={filledInputs}
          apiBase={props.apiBase}
          hasOtherPayload={hasOtherPayload}
          inputMeta={props.inputMeta}
          onSelectNote={props.onSelectNote}
          onSelectThread={props.onSelectThread}
          onDeleteNote={props.onDeleteNote}
          onToggleThreadInclude={props.onToggleThreadInclude}
        />
      </div>
      <SendComposeSection
        sendIntents={props.sendIntents}
        effectiveIntent={effectiveIntent}
        summary={props.summary}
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
        onChangeSummary={props.onChangeSummary}
        onRemoveAttachment={props.onRemoveAttachment}
        onClearUploadError={props.onClearUploadError}
        onUndoDelete={props.onUndoDelete}
        onSubmit={submit}
        onRetryWake={props.onRetryWake}
      />
      <SendFooterBar
        uploading={uploading}
        sending={props.sending}
        canSend={canSend}
        isOffline={isOffline}
        handoffText={props.handoffText ?? ""}
        onUploadFiles={props.onUploadFiles}
        onSubmit={submit}
      />
    </dialog>
  );
}
