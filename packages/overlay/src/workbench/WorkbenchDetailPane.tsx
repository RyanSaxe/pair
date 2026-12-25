/**
 * The Workbench reading pane: a thread, note, update, or live page preview, with
 * the reply composer for open threads.
 */
import type { ReactElement, RefObject } from "react";
import { useRef } from "react";
import { Sparkles } from "lucide-react";
import type { PageTheme } from "@ryansaxe/pair-protocol/page-theme";
import { AttachmentStrip } from "../components/AttachmentStrip.tsx";
import { Composer } from "../components/Composer.tsx";
import { ThreadNewReplyPill } from "../components/ThreadMessages.tsx";
import { useThreadLiveMotion } from "../hooks/surfaceMotion.ts";
import {
  useDocumentThemeState,
  useDomSearchMatchStepper,
  useLivePagePreview,
  usePaneReturnKey,
} from "../hooks/useWorkbenchLifecycle.ts";
import { renderBlockMarkdown } from "../lib/markdown.tsx";
import { resolveTargetApiBase } from "../transport.ts";
import {
  useWorkbenchContext,
  type WorkbenchContextValue,
} from "./useCommandSheet.ts";
import {
  cleanPagePreviewSnippet,
  type WorkbenchNoteItem,
  type WorkbenchPageItem,
} from "./workbenchModel.ts";
import { WorkbenchPaneHeader } from "./WorkbenchPaneHeader.tsx";
import { UndoToast } from "./WorkbenchRow.tsx";
import {
  deriveThreadLiveState,
  ThreadReadingDoc,
  type ThreadLiveState,
} from "./WorkbenchThreadDoc.tsx";

function NoteReadingDoc(props: {
  readonly item: WorkbenchNoteItem;
}): ReactElement {
  const { item } = props;
  const { props: sheet, handlers } = useWorkbenchContext();
  const { note, outcome, anchorQuote } = item;
  let heading: string | null = null;
  if (!note.text.trim()) heading = item.title;
  else if (note.anchor.kind === "page") heading = "General note";
  return (
    <article className="">
      {heading && <h2 className="cw-h ov-fg">{heading}</h2>}
      {anchorQuote && (
        <blockquote className="cw-quote ov-fg-2">{anchorQuote}</blockquote>
      )}
      <div className="cw-prose ov-fg">{renderBlockMarkdown(note.text)}</div>
      <AttachmentStrip
        attachments={note.attachments}
        apiBase={sheet.apiBase}
        className="atts ov-row ov-gap-8 cw-msg-atts"
        itemClassName="att ov-fixed att-open"
        fileIconSize={12}
        onPreviewAttachment={handlers.previewAttachment}
      />
      {outcome && (
        <div className="cw-msg ov-msg is-agent">
          <div className="cw-msg-who ov-who">
            <Sparkles size={12} className="cw-agent-ic" aria-hidden="true" />
            <b>Agent</b>
          </div>
          <div className="cw-msg-body">
            <div className="cw-prose ov-fg">
              {renderBlockMarkdown(outcome.text)}
            </div>
          </div>
        </div>
      )}
    </article>
  );
}

function PageLivePreview(props: {
  readonly item: WorkbenchPageItem;
  readonly theme: PageTheme;
}): ReactElement {
  const { item, theme } = props;
  const { model, handlers } = useWorkbenchContext();
  const preview = useLivePagePreview({
    href: model.active.pageVersion?.href ?? item.href,
    title: item.title,
    theme,
    searchText: model.data.parsedQuery.searchText,
    snippet: cleanPagePreviewSnippet(item.snippet, item.title),
    matchStep: model.state.matchStep,
    onMatchStateChange: handlers.reportMatches,
    onMoveList: handlers.moveList,
    onReturnToSearch: handlers.focusSearch,
  });
  return (
    <div
      className="cw-live-preview"
      data-loading={preview.loading ? "true" : undefined}
    >
      <div className="cw-preview-progress" aria-hidden={!preview.loading} />
      {preview.frames.map((frame) => {
        const isShown =
          frame.key === preview.shownKey && preview.loadedKeys.has(frame.key);
        return (
          <iframe
            key={frame.key}
            ref={(el) => preview.bindFrameRef(frame.key, el)}
            src={frame.src}
            title={`${frame.title} preview`}
            className="cw-live-preview-frame"
            data-active={isShown ? "true" : undefined}
            sandbox="allow-scripts"
            onLoad={() => preview.handleFrameLoad(frame.key)}
          />
        );
      })}
    </div>
  );
}

function PaneContent(props: {
  readonly live: ThreadLiveState | null;
  readonly apiBase: string;
  readonly theme: PageTheme;
}): ReactElement | null {
  const { live, apiBase, theme } = props;
  const { selected: item, visibleItems } = useWorkbenchContext().model;
  if (!item) {
    return visibleItems.length === 0 ? null : (
      <div className="cw-pane-empty ov-fg-3">
        Select an item to read or reply.
      </div>
    );
  }
  switch (item.kind) {
    case "thread":
      return (
        live && (
          <ThreadReadingDoc
            item={item}
            live={live}
            apiBase={apiBase}
            theme={theme}
          />
        )
      );
    case "note":
      return <NoteReadingDoc item={item} />;
    case "page":
      return <PageLivePreview item={item} theme={theme} />;
    case "notification":
      return (
        <article className="">
          <h2 className="cw-h ov-fg">{item.title}</h2>
          <p className="cw-prose ov-fg">{item.notification.summary}</p>
        </article>
      );
    default:
      return null;
  }
}

function PaneReplyBox(props: {
  readonly itemKey: string;
  readonly apiBase: string;
  readonly composerRef: RefObject<HTMLTextAreaElement | null>;
}): ReactElement {
  const { itemKey: key } = props;
  const { props: sheet, model, handlers } = useWorkbenchContext();
  const { uploadingCount, uploadError } = model.state;
  const { draft, attachments } = model.active;
  const { dispatch } = sheet.workbenchStore;
  return (
    <div className="cw-reply ov-col ov-fixed ov-gap-6">
      {(uploadingCount > 0 || uploadError) && (
        <div
          className={
            uploadError
              ? "cw-reply-status ov-fg-3 is-err"
              : "cw-reply-status ov-fg-3"
          }
        >
          {uploadError ?? "Uploading…"}
        </div>
      )}
      <Composer
        mode="ask"
        value={draft}
        placeholder="Reply…"
        submitLabel="Send reply"
        attachments={attachments}
        apiBase={props.apiBase}
        textareaRef={props.composerRef}
        disabled={uploadingCount > 0}
        focusOnOpen={false}
        onChange={(text) => dispatch({ type: "set_draft", key, text })}
        onSubmit={handlers.sendDraft}
        onUploadFiles={handlers.uploadFiles}
        onRemoveAttachment={(attachmentId) =>
          dispatch({ type: "remove_attachment", key, attachmentId })
        }
        onPreviewAttachment={(att) => handlers.previewAttachment(att, true)}
        onEditDrawing={handlers.editDrawing}
        onOpenDraw={handlers.openDraw}
      />
    </div>
  );
}

/** What the pane shows, scrolls to, and searches for the selected item. */
function derivePane({ props, model }: WorkbenchContextValue) {
  const { selected: item, active } = model;
  const base = {
    itemKey: item?.key ?? "",
    isPreview: item?.kind === "page",
    thread: null,
    live: null,
    messages: [],
    unsentCount: 0,
    opensAtLatest: false,
    apiBase: props.apiBase,
  };
  if (item?.kind !== "thread") return base;
  const { messages } = item;
  const live = deriveThreadLiveState(item, props.feedback, active.pending);
  const hasActivity = active.pending.length > 0 || Boolean(live.statusText);
  return {
    ...base,
    thread: item,
    live,
    messages,
    unsentCount: live.unsent.length,
    opensAtLatest: hasActivity || messages.length > 1,
    apiBase: resolveTargetApiBase(props.apiBase, item.targetId),
  };
}

export function WorkbenchDetailPane(refs: {
  readonly paneRef: RefObject<HTMLElement | null>;
  readonly composerRef: RefObject<HTMLTextAreaElement | null>;
}): ReactElement {
  const ctx = useWorkbenchContext();
  const { props, model, handlers } = ctx;
  const { selected: item } = model;
  const { undoDelete } = props;
  const { searchText } = model.data.parsedQuery;
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const theme = useDocumentThemeState();
  const pane = derivePane(ctx);
  const { itemKey, isPreview, thread, live, messages, apiBase } = pane;

  const threadMotion = useThreadLiveMotion({
    scrollRef,
    threadKey: itemKey,
    messages,
    pendingCount: pane.unsentCount,
    statusText: live?.statusText,
    visible: ctx.paneVisible,
    scrollToBottomOnOpen: pane.opensAtLatest && !searchText,
  });
  useDomSearchMatchStepper({
    scrollRef,
    enabled: !isPreview && item !== null,
    itemKey,
    query: searchText,
    contentVersion: messages.length + pane.unsentCount,
    matchStep: model.state.matchStep,
    onMatchStateChange: handlers.reportMatches,
  });
  usePaneReturnKey(refs.paneRef, handlers.focusSearch);

  return (
    <section
      ref={refs.paneRef}
      className="cw-pane ov-col ov-min0"
      aria-label="Reading pane"
      tabIndex={-1}
    >
      {item && <WorkbenchPaneHeader item={item} />}
      <div
        ref={scrollRef}
        className={
          isPreview
            ? "cw-scroll ov-scroll is-live-preview"
            : "cw-scroll ov-scroll"
        }
      >
        <PaneContent live={live} apiBase={apiBase} theme={theme} />
      </div>
      <ThreadNewReplyPill
        visible={threadMotion.hasNewBelow}
        onClick={threadMotion.jumpToLatest}
      />
      {undoDelete && (
        <UndoToast
          label={`Note ${undoDelete.noteNumber} deleted`}
          onUndo={() => {
            undoDelete.undo();
            handlers.focusSearchHome();
          }}
        />
      )}
      {thread && !thread.resolved && (
        <PaneReplyBox
          itemKey={thread.key}
          apiBase={apiBase}
          composerRef={refs.composerRef}
        />
      )}
    </section>
  );
}
