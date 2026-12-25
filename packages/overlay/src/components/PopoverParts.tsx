/**
 * Popover header, hidden-anchor strip, submitted-note view, and message or
 * composer body. `Popover.tsx` owns placement and the dialog shell.
 */
import type { MouseEvent, ReactElement } from "react";
import {
  Check,
  EyeOff,
  MessageSquare,
  RotateCcw,
  Sparkles,
  Trash2,
} from "lucide-react";
import type { Note, Thread } from "@ryansaxe/pair-protocol/overlay-types";
import { formatAnchorLabel } from "../anchors.ts";
import { tryInPlaceHostNavigation } from "../hostNavigation.ts";
import { isPlainPrimaryClick } from "../lib/dom.ts";
import { renderBlockMarkdown, renderInlineMarkdown } from "../lib/markdown.tsx";
import { useOverlayContext } from "../OverlayContext.tsx";
import {
  clearPendingDraft,
  clearPendingOpen,
  savePendingDraft,
  savePendingOpen,
} from "../pendingOpen.ts";
import {
  anchorMatchesRoute,
  buildArtifactRouteUrl,
  resolveAnchorRoute,
} from "../route.ts";
import {
  findNoteOutcome,
  OUTCOME_DOT_CLASS,
  OUTCOME_LABEL,
} from "../store/reviewHelpers.ts";
import { AttachmentStrip } from "./AttachmentStrip.tsx";
import { Composer } from "./Composer.tsx";
import { Fold, IconButton, InlineError } from "./OverlayControls.tsx";
import { SurfaceHeader } from "./OverlaySurface.tsx";
import type { PopoverModel } from "./popoverModel.ts";
import { ThreadMessages } from "./ThreadMessages.tsx";

function formatOriginRouteLabel(route: string, pageId?: string): string {
  if (pageId) return pageId;
  const match = /\/p\/([^/?#]+)$/.exec(route);
  if (!match?.[1]) return route;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

function buildHiddenOrigin(
  p: PopoverModel,
): { label: string; href: string } | null {
  const { anchor } = p.meta;
  if (
    anchor.kind === "page" ||
    anchorMatchesRoute(anchor, p.currentRoute, p.artifactId)
  ) {
    return null;
  }
  const route = resolveAnchorRoute(anchor, p.artifactId);
  if (!route) return null;
  const itemId = p.thread?.id ?? p.note?.id;
  const hash = itemId ? `#${p.target.kind}=${encodeURIComponent(itemId)}` : "";
  return {
    label: formatOriginRouteLabel(route, anchor.pageId),
    href: `${buildArtifactRouteUrl(p.artifactId, route)}${hash}`,
  };
}

function saveJumpState({ artifactId, target, draft }: PopoverModel): void {
  if (target.kind !== "new") {
    const id = target.kind === "note" ? target.note.id : target.thread.id;
    savePendingOpen(artifactId, { kind: target.kind, id });
    return;
  }
  savePendingDraft(artifactId, {
    mode: target.mode,
    anchor: target.anchor,
    rect: target.rect,
    draft,
    route: resolveAnchorRoute(target.anchor, artifactId),
  });
}

export function HiddenAnchorStrip(props: { p: PopoverModel }): ReactElement {
  const { p } = props;
  const origin = buildHiddenOrigin(p);
  const handleJump = (ev: MouseEvent<HTMLAnchorElement>): void => {
    if (!origin || !isPlainPrimaryClick(ev.nativeEvent)) return;
    saveJumpState(p);
    if (!tryInPlaceHostNavigation(origin.href).prevented) return;
    ev.preventDefault();
    if (p.target.kind === "new") clearPendingDraft(p.artifactId);
    else clearPendingOpen(p.artifactId);
  };
  return (
    <div className="pop-hidden-strip ov-row ov-fg-3 ov-gap-6">
      <EyeOff size={11} aria-hidden="true" />
      <span className="ov-truncate ov-fill">
        {origin
          ? `Hidden on this page · ${origin.label}`
          : "Quoted item is hidden in the current view"}
      </span>
      {origin && (
        <a
          href={origin.href}
          className="pop-hidden-jump ov-fixed ov-nowrap"
          onClick={handleJump}
        >
          Go to page
        </a>
      )}
    </div>
  );
}

function SubmittedNoteView(props: {
  readonly p: PopoverModel;
  readonly note: Note;
}): ReactElement {
  const { p, note } = props;
  const outcome = findNoteOutcome(note.id, p.submissions);
  const original = (
    <div className="orig-note-content ov-fg">
      {renderBlockMarkdown(note.text)}
    </div>
  );
  let footerLabel = "Sent in review";
  if (outcome) footerLabel = "Addressed in latest update";
  else if (p.readOnlyNotes) footerLabel = "Read-only snapshot";
  return (
    <div className="submitted-note-body ov-col ov-gap-8">
      {outcome ? (
        <>
          <div
            className="note-outcome-card ov-col ov-gap-4"
            data-result={outcome.result}
          >
            <div className="note-outcome-hd ov-row ov-gap-6">
              <span
                className={OUTCOME_DOT_CLASS[outcome.result]}
                aria-hidden="true"
              />
              <b>Agent · {OUTCOME_LABEL[outcome.result]}</b>
            </div>
            <div className="note-outcome-text ov-fg">
              {renderInlineMarkdown(outcome.text)}
            </div>
          </div>
          <details className="orig-note-fold ov-fg-2">
            <summary>Original note</summary>
            {original}
          </details>
        </>
      ) : (
        original
      )}
      <AttachmentStrip
        attachments={note.attachments}
        apiBase={p.apiBase}
        className="sh-atts ov-row ov-gap-6"
        itemClassName="sh-att"
        onPreviewAttachment={(att) => p.previewAttachment(att, false)}
      />
      <div className="submitted-note-ft ov-split ov-fg-3 ov-gap-8">
        <span>{footerLabel}</span>
        {!p.readOnlyNotes && (
          <button
            type="button"
            className="btn-link ov-inline ov-fg-2 ov-gap-4 danger"
            onClick={p.deleteNote}
          >
            Remove
          </button>
        )}
      </div>
    </div>
  );
}

function HeaderActions(props: { p: PopoverModel }): ReactElement {
  const { p } = props;
  const { runtime } = useOverlayContext();
  const { thread } = p;
  return (
    <>
      {thread && (
        <IconButton
          tip
          label={thread.resolved ? "Reopen" : "Resolve"}
          icon={thread.resolved ? <RotateCcw size={14} /> : <Check size={15} />}
          onClick={() => runtime.resolveThread(thread.id, !thread.resolved)}
        />
      )}
      {p.isEditableNote && (
        <IconButton
          tip
          className="icon-btn danger"
          label="Delete note"
          icon={<Trash2 size={14} />}
          onClick={p.deleteNote}
        />
      )}
    </>
  );
}

export function PopoverHeader(props: { p: PopoverModel }): ReactElement {
  const { p } = props;
  return (
    <SurfaceHeader
      className="pop-whisper-hd"
      actionsClassName="pop-whisper-actions ov-gap-2"
      actions={<HeaderActions p={p} />}
      closeLabel="Close"
      onClose={p.close}
    >
      <span className="ctx ov-fg-2 pop-whisper-quote">
        {p.meta.mode === "ask" ? (
          <Sparkles size={13} className="whisper-ic ask" aria-hidden="true" />
        ) : (
          <MessageSquare
            size={13}
            className="whisper-ic note"
            aria-hidden="true"
          />
        )}
        <q>{formatAnchorLabel(p.meta.anchor, true)}</q>
      </span>
      {p.thread?.resolved && (
        <span className="pop-resolved-badge ov-inline ov-fixed ov-nowrap">
          Resolved
        </span>
      )}
    </SurfaceHeader>
  );
}

function AskNowButton(props: { p: PopoverModel }): ReactElement {
  const { p } = props;
  const isEmpty =
    p.draft.text.trim().length === 0 && p.draft.attachments.length === 0;
  return (
    <button
      type="button"
      className="pop-ask-now ov-inline ov-nowrap ov-gap-5"
      disabled={p.submitting || isEmpty}
      data-tip="Ask the agent now"
      onMouseDown={(event) => event.preventDefault()}
      onClick={p.askNow}
    >
      <Sparkles size={12} aria-hidden="true" />
      <span>Ask now</span>
    </button>
  );
}

function PopoverComposer(props: {
  readonly p: PopoverModel;
  readonly fill: boolean;
}): ReactElement {
  const { p } = props;
  const { runtime } = useOverlayContext();
  const { thread, meta, draft } = p;
  return (
    <Composer
      mode={meta.mode}
      value={draft.text}
      placeholder={meta.placeholder}
      submitLabel={meta.submitLabel}
      attachments={draft.attachments}
      apiBase={p.apiBase}
      focusOnOpen={p.popover.autoFocusComposer !== false}
      fill={props.fill}
      includeInReview={thread?.includeInReview}
      onModeChange={
        p.target.kind === "new" && !p.readOnlyNotes
          ? (mode): void => p.edit({ kind: "set_mode", mode })
          : undefined
      }
      onChange={(text) => p.edit({ kind: "set_text", text })}
      onSubmit={p.submit}
      onUploadImage={p.uploadImage}
      onRemoveAttachment={(id) => p.edit({ kind: "remove_attachment", id })}
      onPreviewAttachment={(att) => p.previewAttachment(att, true)}
      onEditDrawing={p.editDrawing}
      onOpenDraw={p.openDraw}
      onToggleIncludeInReview={
        thread && !p.readOnlyNotes
          ? (): void =>
              runtime.toggleThreadInclude(
                thread.id,
                !thread.includeInReview,
                true,
              )
          : undefined
      }
      rightSlot={p.isEditableNote ? <AskNowButton p={p} /> : undefined}
    />
  );
}

function ThreadConversation(props: {
  readonly p: PopoverModel;
  readonly thread: Thread;
}): ReactElement {
  const { p, thread } = props;
  const { commands, runtime } = useOverlayContext();
  return (
    <ThreadMessages
      threadId={thread.id}
      messages={thread.messages}
      options={thread.resolved ? undefined : thread.options}
      acknowledgedMessageId={thread.acknowledgedMessageId}
      statusText={p.statusText}
      highlightQuery={p.popover.highlightQuery}
      apiBase={p.apiBase}
      theme={p.theme}
      onPickOption={(option) => commands.submitThreadOption(thread, option)}
      onReaction={(messageId, emoji) =>
        runtime.toggleReaction(thread.id, messageId, emoji)
      }
      onPreviewAttachment={(att) => p.previewAttachment(att, false)}
      onRetryWake={runtime.retryWake}
    />
  );
}

export function PopoverBody(props: {
  readonly p: PopoverModel;
  readonly fillComposer: boolean;
}): ReactElement {
  const { p } = props;
  const { thread, submittedNote } = p;
  return (
    <div className="pop-body ov-col">
      {thread && <ThreadConversation p={p} thread={thread} />}
      {submittedNote && <SubmittedNoteView p={p} note={submittedNote} />}
      <Fold
        className="pop-notice-fold"
        innerClassName="pop-notice-fold-inner"
        open={p.offlineAskNotice}
      >
        <output
          className="pop-offline-note ov-row ov-fg-2 ov-gap-6"
          aria-live="polite"
        >
          <span className="status-dot" aria-hidden="true" />
          <span>No agent connected · Your question will be saved locally</span>
        </output>
      </Fold>
      {p.errorMessage && (
        <InlineError
          message={p.errorMessage}
          actionLabel="Retry"
          actionDisabled={p.submitting}
          onAction={p.submit}
        />
      )}
      {!thread?.resolved && !submittedNote && (
        <PopoverComposer p={p} fill={props.fillComposer} />
      )}
    </div>
  );
}
