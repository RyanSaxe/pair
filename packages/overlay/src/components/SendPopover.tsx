import { type ReactElement, useRef, useState } from "react";
import type {
  Attachment,
  SendIntentOption,
} from "@ryansaxe/pair-protocol/overlay-types";
import {
  latestWakeFailure,
  UNDO_DELETE_DURATION_MS,
} from "../console/statusModel.ts";
import { launchEditStage, launchBlankStage } from "../drawing/stageSession.ts";
import {
  useScrollIntoViewOnTruth,
  useFocusOnShow,
  useHandlerRef,
  useUnmountCallback,
} from "../hooks/useSurfaceLifecycle.ts";
import { useOverlayContext } from "../OverlayContext.tsx";
import {
  type SendQueueView,
  deriveSendQueueView,
  resolveDefaultIntent,
} from "../store/presentation.ts";
import { AttachmentStrip } from "./AttachmentStrip.tsx";
import {
  Fold,
  InlineError,
  CopyActionButton,
  IconButton,
} from "./OverlayControls.tsx";
import { WakeDeliveryBanner } from "./ThreadMessages.tsx";
import { Paperclip, Pencil, Plus } from "lucide-react";
import { edgeOfSlot } from "../dock/dockGeometry.ts";
import { useSurfaceInteraction } from "../hooks/surfaceInteraction.ts";
import { useTextareaAutosize } from "../hooks/useDomPrimitives.ts";
import { sendPopoverStyle } from "../dock/dockAnchor.ts";
import { useSurfaceMode } from "../viewport.ts";
import {
  dockPanelFocus,
  OverlaySurface,
  SurfaceHeader,
} from "./OverlaySurface.tsx";
import { SendQueueSections } from "./SendQueue.tsx";

function resolveStatusNotice(opts: {
  readonly readOnlyNotes: boolean;
  readonly isOffline: boolean;
  readonly sendDisabledReason?: string;
}): string | null {
  if (opts.readOnlyNotes) {
    return "Read-only snapshot · Ask threads remain active.";
  }
  if (opts.isOffline) {
    return "No live agent connected. Notes stay saved as drafts.";
  }
  return opts.sendDisabledReason ?? null;
}

function SendIntentsFieldset(props: {
  readonly intents: readonly SendIntentOption[];
  readonly selectedIntent: string | undefined;
  readonly onSelect: (id: string) => void;
}): ReactElement {
  return (
    <fieldset className="ov-col ov-gap-5" aria-label="Send intent">
      {props.intents.map((opt) => {
        const checked = opt.id === props.selectedIntent;
        const inputId = `pair-intent-${opt.id}`;
        return (
          <label
            key={opt.id}
            htmlFor={inputId}
            aria-label={opt.label}
            className={
              checked
                ? "send-intent-opt ov-gap-8 on"
                : "send-intent-opt ov-gap-8"
            }
          >
            <input
              id={inputId}
              type="radio"
              name="pair-send-intent"
              value={opt.id}
              checked={checked}
              onChange={() => props.onSelect(opt.id)}
            />
            <span className="send-intent-copy ov-col ov-min0">
              <span className="send-intent-label ov-fg">{opt.label}</span>
              <span className="send-intent-desc ov-fg-2">
                {opt.description}
              </span>
            </span>
          </label>
        );
      })}
    </fieldset>
  );
}

function ErrorFold(props: {
  readonly message: string | null;
  readonly actionLabel: string;
  readonly actionDisabled?: boolean;
  readonly onAction: () => void;
}): ReactElement {
  const elRef = useRef<HTMLDivElement | null>(null);
  useScrollIntoViewOnTruth(elRef, props.message);
  return (
    <Fold
      className="send-banner-fold"
      innerClassName="send-banner-fold-inner"
      open={Boolean(props.message)}
    >
      {props.message && (
        <InlineError {...props} message={props.message} elRef={elRef} />
      )}
    </Fold>
  );
}

function UndoDeleteFold(): ReactElement {
  const { runtime, state } = useOverlayContext();
  const { undoDelete } = state;
  return (
    <Fold
      className="send-banner-fold"
      innerClassName="send-banner-fold-inner"
      open={undoDelete !== null}
    >
      {undoDelete && (
        <output
          key={undoDelete.noteId}
          className="send-undo-row ov-split ov-fg ov-gap-8"
          aria-live="polite"
        >
          <span>Note {undoDelete.noteNumber} deleted</span>
          <button
            type="button"
            className="inline-warn-btn"
            onClick={() => runtime.cancelPendingDelete(undoDelete.noteId)}
          >
            Undo
          </button>
          <span
            className="st-drain"
            aria-hidden="true"
            style={{ animationDuration: `${UNDO_DELETE_DURATION_MS}ms` }}
          />
        </output>
      )}
    </Fold>
  );
}

function ComposeBanners(props: {
  readonly view: SendQueueView;
  readonly wakeFailure: ReturnType<typeof latestWakeFailure>;
  readonly onSubmit: () => void;
}): ReactElement {
  const { view, wakeFailure } = props;
  const { runtime, sendUploads, state } = useOverlayContext();
  const { uploadState } = sendUploads;
  return (
    <>
      <UndoDeleteFold />
      <Fold
        className="send-banner-fold"
        innerClassName="send-banner-fold-inner"
        open={uploadState !== null}
      >
        {uploadState && (
          <div className="ov-col ov-gap-4" aria-live="polite">
            <span className="send-upload-label ov-truncate ov-num ov-fg-2">
              Uploading {uploadState.fileName}… {uploadState.progress}%
            </span>
            <div className="send-upload-bar">
              <div
                className="send-upload-fill"
                style={{ width: `${uploadState.progress}%` }}
              />
            </div>
          </div>
        )}
      </Fold>
      <Fold
        className="send-banner-fold"
        innerClassName="send-banner-fold-inner"
        open={Boolean(wakeFailure)}
      >
        {wakeFailure && (
          <WakeDeliveryBanner
            receipt={wakeFailure.receipt}
            retryTarget={wakeFailure.retryTarget}
            onRetryWake={runtime.retryWake}
            className="send-wake-note ov-row ov-fg-2 ov-gap-6"
            textClassName="ov-truncate ov-fill ov-fg"
            actionsClassName="ov-inline ov-fixed ov-gap-4"
            savedPrefix={false}
          />
        )}
      </Fold>
      <ErrorFold
        message={sendUploads.uploadError}
        actionLabel="Dismiss"
        onAction={sendUploads.clearUploadError}
      />
      <ErrorFold
        message={state.sheetError}
        actionLabel="Retry"
        actionDisabled={state.sending || !view.canSend}
        onAction={props.onSubmit}
      />
    </>
  );
}

function SendComposeSection(props: {
  readonly view: SendQueueView;
  readonly attachments: readonly Attachment[];
  readonly onSelectIntent: (id: string) => void;
  readonly onSubmit: () => void;
}): ReactElement | null {
  const { view } = props;
  const { actions, config, route, sendUploads, state } = useOverlayContext();
  const { readOnlyNotes, sendDisabledReason } = route;
  const wakeFailure = view.isOffline ? null : latestWakeFailure(state.feedback);
  const intents =
    view.isOffline || readOnlyNotes ? [] : (route.sendIntents ?? []);
  const notice = resolveStatusNotice({
    readOnlyNotes,
    isOffline: view.isOffline,
    sendDisabledReason,
  });
  const hasContent = [
    notice,
    intents.length,
    props.attachments.length,
    state.undoDelete,
    sendUploads.uploadState,
    wakeFailure,
    sendUploads.uploadError,
    state.sheetError,
  ].some(Boolean);
  return (
    <Fold
      className="send-compose-fold"
      innerClassName="send-compose-fold-inner"
      open={hasContent}
      animateOnMount
    >
      <div className="send-compose ov-col">
        {notice && (
          <output
            className="send-offline-note ov-row ov-fg-2"
            data-send-disabled-notice={
              notice === sendDisabledReason ? "1" : undefined
            }
            aria-live="polite"
          >
            <span className="status-dot" aria-hidden="true" />
            <span>{notice}</span>
          </output>
        )}
        {intents.length > 0 && (
          <SendIntentsFieldset
            intents={intents}
            selectedIntent={view.effectiveIntent}
            onSelect={props.onSelectIntent}
          />
        )}
        <AttachmentStrip
          variant="editable"
          attachments={props.attachments}
          apiBase={config.apiBase}
          className="atts ov-row ov-gap-6 send-att-chips"
          ariaLabel="Attached files"
          showBytes
          onEditDrawing={(att) =>
            launchEditStage(att, { kind: "send" }, actions.stageEnv())
          }
          onRemoveAttachment={sendUploads.removeAttachment}
        />
        <ComposeBanners
          view={view}
          wakeFailure={wakeFailure}
          onSubmit={props.onSubmit}
        />
      </div>
    </Fold>
  );
}

function OptionalMessageField(): ReactElement {
  const { runtime, state, store } = useOverlayContext();
  const { summary } = state;
  const [expanded, setExpanded] = useState(() => summary.length > 0);
  const pendingFocusRef = useRef(false);
  const summaryRef = useRef<HTMLTextAreaElement | null>(null);
  const showField = expanded || summary.length > 0;
  useTextareaAutosize(summaryRef, summary, { autoFocus: false });
  useFocusOnShow(summaryRef, showField, pendingFocusRef);

  return (
    <>
      <div
        className="send-msg-fold"
        data-open={showField ? "false" : "true"}
        aria-hidden={showField || undefined}
        inert={showField || undefined}
      >
        <div className="send-msg-fold-inner">
          <button
            type="button"
            className="send-msg-toggle ov-inline ov-fg-2 ov-gap-6"
            onClick={() => {
              pendingFocusRef.current = true;
              setExpanded(true);
            }}
          >
            <Plus size={13} aria-hidden="true" />
            <span>Add a message</span>
          </button>
        </div>
      </div>
      <div
        className="send-msg-fold"
        data-open={showField ? "true" : "false"}
        aria-hidden={!showField || undefined}
        inert={!showField || undefined}
      >
        <div className="send-msg-fold-inner">
          <div className="summary-field">
            <textarea
              ref={summaryRef}
              rows={1}
              placeholder="Add an optional message…"
              aria-label="Optional message"
              value={summary}
              onChange={(e) => {
                store.patch({ sheetError: null });
                runtime.setSummary(e.target.value);
              }}
            />
          </div>
        </div>
      </div>
    </>
  );
}

function SendFooterBar(props: {
  readonly view: SendQueueView;
  readonly onSubmit: () => void;
}): ReactElement {
  const { view } = props;
  const { actions, handoffText, route, sendUploads, state } =
    useOverlayContext();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  return (
    <div className="send-ft ov-split">
      <input
        ref={fileInputRef}
        type="file"
        multiple
        hidden
        onChange={(event) => {
          const files = Array.from(event.target.files ?? []);
          if (files.length > 0) sendUploads.uploadFiles(files);
          event.target.value = "";
        }}
      />
      <div className="ov-inline ov-gap-2">
        <IconButton
          tip
          label="Attach file"
          icon={<Paperclip size={15} />}
          disabled={view.uploading}
          onClick={() => fileInputRef.current?.click()}
        />
        {!route.readOnlyNotes && (
          <IconButton
            tip
            label="Draw"
            icon={<Pencil size={15} />}
            disabled={view.uploading || state.sending}
            onClick={() =>
              launchBlankStage({ kind: "send" }, actions.stageEnv().dispatch)
            }
          />
        )}
      </div>
      {view.isOffline ? (
        <CopyActionButton
          text={handoffText}
          label="Copy for agent"
          className="btn lg primary send-submit-btn"
          iconSize={13}
          showIdleIcon
        />
      ) : (
        <button
          type="button"
          className="btn lg primary send-submit-btn"
          disabled={!view.canSend}
          title={route.sendDisabledReason}
          onMouseDown={(event) => event.preventDefault()}
          onClick={props.onSubmit}
        >
          {state.sending ? "Sending…" : "Send to agent"}
        </button>
      )}
    </div>
  );
}

export function SendPopover(props: {
  readonly attachments: readonly Attachment[];
}): ReactElement {
  const ctx = useOverlayContext();
  const { actions, route, sendUploads, state } = ctx;
  const { dockSlot, dockFolded, dockSafe } = ctx;
  const { readOnlyNotes } = route;
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const surfaceMode = useSurfaceMode();
  useUnmountCallback(sendUploads.clearUploadError);

  const openClear = dockFolded ? 56 : 64;
  const bottomClear = edgeOfSlot(dockSlot) === "bottom" ? openClear : 0;
  const interaction = useSurfaceInteraction({
    key: "send",
    surfaceRef: dialogRef,
  });
  const [selectedIntent, setSelectedIntent] = useState(() =>
    resolveDefaultIntent(route.sendIntents),
  );
  const view = deriveSendQueueView({
    storeState: state,
    sendIntents: route.sendIntents,
    selectedIntent,
    attachmentsCount: props.attachments.length,
    liveness: state.liveness,
    readOnlyNotes,
    sendDisabledReason: route.sendDisabledReason,
    uploading: sendUploads.uploadState !== null,
  });
  const submit = (): void => {
    if (!view.canSend || view.isOffline || readOnlyNotes) return;
    void actions.sendReview(state.summary, view.effectiveIntent);
  };
  useHandlerRef(ctx.sendSubmitRef, submit);

  return (
    <OverlaySurface
      dialogRef={dialogRef}
      className="send-popover"
      stageZIndex="var(--z-panel, 2147483024)"
      placement="sheet-top"
      scrim="sheet"
      stageBottomClear={bottomClear}
      floatingStyle={sendPopoverStyle({
        dockSlot,
        dockFolded,
        dockSafe,
        size: interaction.size,
      })}
      interaction={interaction}
      ariaLabel="Send feedback"
      modalFocus={dockPanelFocus("send", surfaceMode)}
      onDismiss={actions.closeSurface}
      onKeyDown={(event) => {
        if (
          (event.metaKey || event.ctrlKey) &&
          event.key === "Enter" &&
          view.canSend
        ) {
          event.preventDefault();
          event.stopPropagation();
          submit();
        }
      }}
    >
      <SurfaceHeader
        className="send-hd"
        title={
          <span className="send-title">
            {view.isOffline ? "Feedback drafts" : "Send"}
          </span>
        }
        closeLabel="Close send popover"
        onClose={actions.closeSurface}
      />
      <div className="send-scroll ov-col ov-scroll">
        {view.showQueueBody && (
          <div className="send-body ov-col">
            <SendQueueSections view={view} />
          </div>
        )}
        <SendComposeSection
          view={view}
          attachments={props.attachments}
          onSelectIntent={setSelectedIntent}
          onSubmit={submit}
        />
      </div>
      {!readOnlyNotes && (
        <div className="send-msg-bar ov-col">
          <OptionalMessageField />
        </div>
      )}
      <SendFooterBar view={view} onSubmit={submit} />
    </OverlaySurface>
  );
}
