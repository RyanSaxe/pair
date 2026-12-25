/**
 * Send popover opened from the dock's Send button: the review queue, compose
 * extras, an optional message, and the send (or offline handoff) footer.
 */
import type { ReactElement } from "react";
import { useRef, useState } from "react";
import { Paperclip, Pencil, Plus } from "lucide-react";
import type { Attachment } from "@ryansaxe/pair-protocol/overlay-types";
import { edgeOfSlot } from "../dock/dockGeometry.ts";
import { launchBlankStage } from "../drawing/stageSession.ts";
import { useSurfaceInteraction } from "../hooks/surfaceInteraction.ts";
import {
  useFocusOnShow,
  useHandlerRef,
  useUnmountCallback,
} from "../hooks/useSurfaceLifecycle.ts";
import { useTextareaAutosize } from "../hooks/useTextareaAutosize.ts";
import { useOverlayContext } from "../OverlayContext.tsx";
import { sendPopoverStyle } from "../dock/dockAnchor.ts";
import {
  deriveSendQueueView,
  resolveDefaultIntent,
  type SendQueueView,
} from "../store/reviewHelpers.ts";
import { useSurfaceMode } from "../viewport.ts";
import { CopyActionButton, IconButton } from "./OverlayControls.tsx";
import {
  dockPanelFocus,
  OverlaySurface,
  SurfaceHeader,
} from "./OverlaySurface.tsx";
import { SendComposeSection } from "./SendCompose.tsx";
import { SendQueueSections } from "./SendQueue.tsx";

function OptionalMessageField(): ReactElement {
  const { runtime, state, store } = useOverlayContext();
  const { summary } = state;
  const [expanded, setExpanded] = useState(() => summary.length > 0);
  const pendingFocusRef = useRef(false);
  const summaryRef = useRef<HTMLTextAreaElement | null>(null);
  const showField = expanded || summary.length > 0;
  useTextareaAutosize(summaryRef, summary, { autoFocus: false });
  useFocusOnShow(summaryRef, showField, pendingFocusRef);

  if (!showField) {
    return (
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
    );
  }
  return (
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
    bottomPad: bottomClear + dockSafe.bottom + 12,
    onCollapse: actions.closeSurface,
  });
  const [selectedIntent, setSelectedIntent] = useState(() =>
    resolveDefaultIntent(route.sendIntents),
  );
  const view = deriveSendQueueView({
    storeState: state,
    sendIntents: route.sendIntents,
    selectedIntent,
    attachmentsCount: props.attachments.length,
    liveness: ctx.config.liveness,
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
      placement="sheet-bottom"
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
