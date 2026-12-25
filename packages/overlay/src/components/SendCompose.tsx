/**
 * What sits between the Send queue and its message: a status notice, optional
 * host-supplied intents, file attachments, and undo / wake / error banners.
 */
import type { ReactElement } from "react";
import { useRef } from "react";
import type {
  Attachment,
  SendIntentOption,
} from "@ryansaxe/pair-protocol/overlay-types";
import {
  latestWakeFailure,
  UNDO_DELETE_DURATION_MS,
} from "../console/statusModel.ts";
import { launchEditStage } from "../drawing/stageSession.ts";
import { useScrollIntoViewOnTruth } from "../hooks/useSurfaceLifecycle.ts";
import { useOverlayContext } from "../OverlayContext.tsx";
import type { SendQueueView } from "../store/reviewHelpers.ts";
import { AttachmentStrip } from "./AttachmentStrip.tsx";
import { Fold, InlineError } from "./OverlayControls.tsx";
import { WakeDeliveryBanner } from "./ThreadMessages.tsx";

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

export function SendComposeSection(props: {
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
  if (!hasContent) return null;
  return (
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
  );
}
