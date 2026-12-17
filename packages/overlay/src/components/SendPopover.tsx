/**
 * Compact anchored Send popover opened directly from the dock's Send button:
 * summarizes pending notes, included threads, filled interactive inputs, and
 * raw-binary attached files (with progress indicator), renders optional
 * host-supplied sendIntents radio options when configured, provides an optional
 * hairline overall note, and surfaces a quiet wake-offline notice when needed.
 */
import type {
  ChangeEvent,
  CSSProperties,
  ReactElement,
  RefObject,
} from "react";
import { useEffect, useRef, useState } from "react";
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
import type { DockPlace } from "../hooks/useDockPosition.ts";
import {
  composeSurfaceTranslate,
  surfaceSizeKey,
  useDraggableSurface,
} from "../hooks/useDraggableSurface.ts";
import { useModalFocus } from "../hooks/useModalFocus.ts";
import { useTextareaAutosize } from "../hooks/useTextareaAutosize.ts";
import { useResizableSurface } from "../hooks/useResizableSurface.ts";
import { useSheetResize } from "../hooks/useSheetResize.ts";
import { useViewportTick } from "../hooks/useViewportTick.ts";
import {
  resolveCompactSendBottomPad,
  sendPopoverStyle,
} from "../popoverLayout.ts";
import {
  UNDO_DELETE_DURATION_MS,
  latestWakeFailure,
  type UndoDeleteToast,
  type WakeFailureSummary,
} from "../state/status.ts";
import type { WakeRetryRequest } from "../transport.ts";
import { isCoarsePointer } from "../viewport.ts";
import { ResizeHandles } from "./ResizeHandles.tsx";
import { SendQueueSections } from "./SendPopoverSections.tsx";
import { SheetGrabber } from "./SheetGrabber.tsx";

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
  const summaryRef = useRef<HTMLTextAreaElement | null>(null);
  const showField = expanded || props.summary.length > 0;
  useTextareaAutosize(summaryRef, props.summary, {
    autoFocus: showField && !isCoarsePointer(),
  });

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
  const notes = [...q.pending].toSorted((a, b) => a.num - b.num);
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

function useSendKeyboardInset(
  dialogRef: RefObject<HTMLDialogElement | null>,
): void {
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return undefined;
    const sync = (): void => {
      const dlg = dialogRef.current;
      if (!dlg) return;
      const kb = Math.max(
        0,
        Math.round(window.innerHeight - vv.height - vv.offsetTop),
      );
      dlg.style.setProperty("--kb", `${kb}px`);
    };
    sync();
    vv.addEventListener("resize", sync);
    vv.addEventListener("scroll", sync);
    return (): void => {
      vv.removeEventListener("resize", sync);
      vv.removeEventListener("scroll", sync);
    };
  }, [dialogRef]);
}

function buildSendDialogLayout(
  props: SendPopoverProps,
  surfaces: {
    resize: ReturnType<typeof useResizableSurface>;
    sheetResize: ReturnType<typeof useSheetResize>;
    drag: ReturnType<typeof useDraggableSurface>;
  },
): {
  style: CSSProperties;
  resizing: "true" | undefined;
  dragging: "true" | undefined;
} {
  const { resize, sheetResize, drag } = surfaces;
  return {
    style: {
      ...sendPopoverStyle({
        dockPlace: props.dockPlace,
        dockFolded: props.dockFolded,
        size: resize.size,
        sheetExpanded:
          sheetResize.detent === "expanded" || sheetResize.dragging,
      }),
      ...sheetResize.style,
      translate: composeSurfaceTranslate({
        resize: resize.shift,
        drag: drag.offset,
      }),
    },
    resizing: resize.resizing || sheetResize.dragging ? "true" : undefined,
    dragging: drag.draggingAttr,
  };
}

function hasSendQueueItems(
  notes: readonly unknown[],
  threads: readonly unknown[],
  filledInputs: readonly unknown[],
): boolean {
  return notes.length > 0 || threads.length > 0 || filledInputs.length > 0;
}

export function SendPopover(props: SendPopoverProps): ReactElement {
  useViewportTick(true, { trackPageScroll: false, trackVisualViewport: true });
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  useSendKeyboardInset(dialogRef);
  const resize = useResizableSurface("send");
  const drag = useDraggableSurface({
    surfaceRef: dialogRef,
    clampKey: surfaceSizeKey(resize.size),
    pauseClamp: resize.resizing,
  });
  const sheetResize = useSheetResize({
    key: "send",
    edge: "top",
    bottomPad: resolveCompactSendBottomPad(props.dockFolded),
    onCollapse: props.onClose,
  });
  const [selectedIntent, setSelectedIntent] = useState<string | undefined>(() =>
    resolveDefaultIntent(props.sendIntents),
  );
  useModalFocus(dialogRef, {
    autoFocus: !isCoarsePointer(),
    focusContainer: !isCoarsePointer(),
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
    if (!canSend || isOffline || props.readOnlyNotes) return;
    void props.onSend(props.summary, effectiveIntent);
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

  const hasOtherPayload =
    props.attachments.length > 0 ||
    props.summary.trim().length > 0 ||
    Boolean(effectiveIntent);

  const hasListItems = hasSendQueueItems(notes, threads, filledInputs);
  const showQueueBody = hasListItems || !hasOtherPayload;
  const dialogLayout = buildSendDialogLayout(props, {
    resize,
    sheetResize,
    drag,
  });

  return (
    <dialog
      ref={dialogRef}
      open
      className="send-popover"
      data-resizing={dialogLayout.resizing}
      data-dragging={dialogLayout.dragging}
      aria-label="Send feedback"
      style={dialogLayout.style}
      tabIndex={-1}
      onKeyDown={(event) => {
        if (
          (event.metaKey || event.ctrlKey) &&
          event.key === "Enter" &&
          canSend
        ) {
          event.preventDefault();
          event.stopPropagation();
          submit();
        }
      }}
    >
      <SheetGrabber control={sheetResize.grabber} />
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
        )}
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
      </div>
      <SendFooterBar
        uploading={uploading}
        sending={props.sending}
        canSend={canSend}
        isOffline={isOffline}
        handoffText={props.handoffText ?? ""}
        onUploadFiles={props.onUploadFiles}
        onSubmit={submit}
      />
      <ResizeHandles control={resize.handles} />
    </dialog>
  );
}
