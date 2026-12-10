/**
 * Compact anchored Send popover opened directly from the dock's Send button:
 * summarizes pending notes, included threads, filled interactive inputs, and
 * raw-binary attached files (with progress indicator), renders optional
 * host-supplied sendIntents radio options when configured, provides an optional
 * hairline overall note, and surfaces a quiet wake-offline notice when needed.
 */
import type { ChangeEvent, ReactElement } from "react";
import { useRef, useState } from "react";
import { Check, FileText, Paperclip, Trash2, X } from "lucide-react";
import type {
  Attachment,
  DeliveryReceipt,
  FeedbackState,
  InputDescriptor,
  SendIntentOption,
} from "@pair/protocol/overlay-types";
import { countChangedFilledInputs, partitionReviewQueue } from "../actions.ts";
import { formatAnchorLabel } from "../anchors.ts";
import { copyTextSafely } from "../clipboard.ts";
import type { DockPlace } from "../hooks/useDockPosition.ts";
import { useModalFocus } from "../hooks/useModalFocus.ts";
import { useTextareaAutosize } from "../hooks/useTextareaAutosize.ts";
import { useViewportTick } from "../hooks/useViewportTick.ts";
import { sendPopoverStyle } from "../popoverLayout.ts";
import { latestWakeFailure, type WakeFailureSummary } from "../state/status.ts";
import type { WakeRetryRequest } from "../transport.ts";
import { isCoarsePointer } from "../viewport.ts";

export interface SendPopoverProps {
  dockPlace: DockPlace;
  dockFolded: boolean;
  feedback: FeedbackState;
  inputMeta: ReadonlyMap<string, InputDescriptor>;
  summary: string;
  sending: boolean;
  errorMessage?: string | null;
  sendIntents?: readonly SendIntentOption[];
  attachments: readonly Attachment[];
  uploadState?: { fileName: string; progress: number } | null;
  onChangeSummary: (value: string) => void;
  onUploadFiles: (files: readonly File[]) => void;
  onRemoveAttachment: (id: string) => void;
  onClose: () => void;
  onSelectNote: (noteId: string) => void;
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

function WakeOfflineNotice(props: {
  failure: WakeFailureSummary;
  onRetryWake: (
    req: WakeRetryRequest,
  ) => Promise<DeliveryReceipt | undefined> | void;
}): ReactElement {
  const [copied, setCopied] = useState(false);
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
          <button
            type="button"
            className="inline-warn-btn"
            onClick={() => {
              const prompt = failure.receipt.fallbackPrompt;
              if (!prompt) return;
              void copyTextSafely(prompt).then((ok) => {
                if (ok) setCopied(true);
              });
            }}
          >
            {copied ? "Copied" : "Copy prompt"}
          </button>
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

function isFilledVal(val: unknown): boolean {
  if (val === null || val === undefined || val === false) return false;
  if (typeof val === "string") return val.trim().length > 0;
  return !Array.isArray(val) || val.length > 0;
}

function SendFilesSection(props: {
  attachments: readonly Attachment[];
  onRemoveAttachment: (id: string) => void;
}): ReactElement | null {
  if (props.attachments.length === 0) return null;
  return (
    <div className="send-sec">
      <div className="send-sec-hd">
        <span>Files</span>
        <span>{props.attachments.length}</span>
      </div>
      <div className="send-list">
        {props.attachments.map((att) => {
          const sizeText = formatBytes(att.bytes);
          return (
            <div key={att.id} className="send-row">
              <FileText size={14} className="send-file-ic" aria-hidden="true" />
              <span className="send-row-main">
                <span className="send-row-text">
                  {att.fileName}
                  {sizeText ? ` · ${sizeText}` : ""}
                </span>
              </span>
              <button
                type="button"
                className="icon-btn danger"
                aria-label={`Remove ${att.fileName}`}
                onClick={() => props.onRemoveAttachment(att.id)}
              >
                <Trash2 size={13} />
              </button>
            </div>
          );
        })}
      </div>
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

function SendQueueSections(props: {
  pending: Array<{ note: FeedbackState["notes"][number]; num: number }>;
  includedThreads: Array<{
    thread: FeedbackState["threads"][number];
    num: number;
  }>;
  filledInputs: Array<[string, unknown]>;
  attachments: readonly Attachment[];
  inputMeta: ReadonlyMap<string, InputDescriptor>;
  onSelectNote: (noteId: string) => void;
  onDeleteNote: (noteId: string) => void;
  onToggleThreadInclude: (threadId: string, include: boolean) => void;
  onRemoveAttachment: (id: string) => void;
}): ReactElement {
  const isEmpty =
    props.pending.length === 0 &&
    props.includedThreads.length === 0 &&
    props.filledInputs.length === 0 &&
    props.attachments.length === 0;
  if (isEmpty) {
    return (
      <div className="send-empty">
        Add an overall note below, attach a file, or annotate the page first.
      </div>
    );
  }
  return (
    <>
      {props.pending.length > 0 && (
        <div className="send-sec">
          <div className="send-sec-hd">
            <span>Notes</span>
            <span>{props.pending.length}</span>
          </div>
          <div className="send-list">
            {props.pending.map(({ note, num }) => (
              <div key={note.id} className="send-row">
                <span className="sh-num">{num}</span>
                <button
                  type="button"
                  className="send-row-main"
                  onClick={() => props.onSelectNote(note.id)}
                >
                  <span className="send-row-text">
                    {note.text || formatAnchorLabel(note.anchor)}
                  </span>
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
            ))}
          </div>
        </div>
      )}

      {props.includedThreads.length > 0 && (
        <div className="send-sec">
          <div className="send-sec-hd">
            <span>Threads</span>
            <span>{props.includedThreads.length}</span>
          </div>
          <div className="send-list">
            {props.includedThreads.map(({ thread, num }) => (
              <div key={thread.id} className="send-row ask">
                <span className="sh-num">{num}</span>
                <span className="send-row-main">
                  <span className="send-row-text">
                    {thread.messages[0]?.markdown ??
                      formatAnchorLabel(thread.anchor)}
                  </span>
                </span>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label="Exclude thread from review"
                  onClick={() => props.onToggleThreadInclude(thread.id, false)}
                >
                  <Check size={13} />
                </button>
              </div>
            ))}
          </div>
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

      <SendFilesSection
        attachments={props.attachments}
        onRemoveAttachment={props.onRemoveAttachment}
      />
    </>
  );
}

function SendFooterBar(props: {
  draftCount: number;
  uploading: boolean;
  sending: boolean;
  canSend: boolean;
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
      {props.draftCount > 0 && (
        <span className="cs-muted">
          {props.draftCount}{" "}
          {props.draftCount === 1 ? "unfinished draft" : "unfinished drafts"}
        </span>
      )}
      <button
        type="button"
        className="btn lg primary send-submit-btn"
        disabled={!props.canSend}
        onClick={props.onSubmit}
      >
        {props.sending ? "Sending…" : "Send to agent"}
      </button>
    </div>
  );
}

function SendComposeSection(props: {
  sendIntents?: readonly SendIntentOption[];
  effectiveIntent: string | undefined;
  summary: string;
  canSend: boolean;
  sending: boolean;
  uploadState?: { fileName: string; progress: number } | null;
  wakeFailure: WakeFailureSummary | null;
  errorMessage?: string | null;
  onSelectIntent: (id: string) => void;
  onChangeSummary: (value: string) => void;
  onSubmit: () => void;
  onRetryWake: (
    req: WakeRetryRequest,
  ) => Promise<DeliveryReceipt | undefined> | void;
}): ReactElement {
  const summaryRef = useRef<HTMLTextAreaElement | null>(null);
  useTextareaAutosize(summaryRef, props.summary, !isCoarsePointer());
  return (
    <div className="send-compose">
      {props.sendIntents && props.sendIntents.length > 0 && (
        <SendIntentsFieldset
          intents={props.sendIntents}
          selectedIntent={props.effectiveIntent}
          onSelect={props.onSelectIntent}
        />
      )}
      <div className="summary-field">
        <textarea
          ref={summaryRef}
          rows={1}
          placeholder="Overall note…"
          aria-label="Overall note"
          value={props.summary}
          onChange={(e) => props.onChangeSummary(e.target.value)}
          onKeyDown={(e) => {
            if (
              (e.metaKey || e.ctrlKey) &&
              e.key === "Enter" &&
              props.canSend
            ) {
              e.preventDefault();
              props.onSubmit();
            }
          }}
        />
      </div>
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
      {props.wakeFailure && (
        <WakeOfflineNotice
          failure={props.wakeFailure}
          onRetryWake={props.onRetryWake}
        />
      )}
      {props.errorMessage && (
        <div className="inline-error" role="alert">
          <span>{props.errorMessage}</span>
          <button
            type="button"
            className="inline-warn-btn"
            disabled={props.sending}
            onClick={props.onSubmit}
          >
            Retry
          </button>
        </div>
      )}
    </div>
  );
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

  const q = partitionReviewQueue(props.feedback, props.summary);
  const includedThreads = q.threads.filter((t) => t.thread.includeInReview);
  const filledInputs = q.inputs.filter(([, val]) => isFilledVal(val));
  const hasPayload =
    q.pending.length > 0 ||
    includedThreads.length > 0 ||
    props.attachments.length > 0 ||
    countChangedFilledInputs(props.feedback) > 0 ||
    props.summary.trim().length > 0;
  const uploading = Boolean(props.uploadState);
  const canSend = !props.sending && !uploading && hasPayload;
  const effectiveIntent =
    props.sendIntents && props.sendIntents.length > 0
      ? (selectedIntent ?? resolveDefaultIntent(props.sendIntents))
      : undefined;
  const submit = (): void => {
    void props.onSend(props.summary, effectiveIntent);
  };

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
    >
      <div className="send-hd">
        <span className="send-title">Send to agent</span>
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
          pending={q.pending}
          includedThreads={includedThreads}
          filledInputs={filledInputs}
          attachments={props.attachments}
          inputMeta={props.inputMeta}
          onSelectNote={props.onSelectNote}
          onDeleteNote={props.onDeleteNote}
          onToggleThreadInclude={props.onToggleThreadInclude}
          onRemoveAttachment={props.onRemoveAttachment}
        />
      </div>
      <SendComposeSection
        sendIntents={props.sendIntents}
        effectiveIntent={effectiveIntent}
        summary={props.summary}
        canSend={canSend}
        sending={props.sending}
        uploadState={props.uploadState}
        wakeFailure={latestWakeFailure(props.feedback)}
        errorMessage={props.errorMessage}
        onSelectIntent={setSelectedIntent}
        onChangeSummary={props.onChangeSummary}
        onSubmit={submit}
        onRetryWake={props.onRetryWake}
      />
      <SendFooterBar
        draftCount={q.drafts.length}
        uploading={uploading}
        sending={props.sending}
        canSend={canSend}
        onUploadFiles={props.onUploadFiles}
        onSubmit={submit}
      />
    </dialog>
  );
}
