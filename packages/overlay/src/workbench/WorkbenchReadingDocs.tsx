import type { ReactElement } from "react";
import type { NotificationItem } from "@ryansaxe/pair-protocol";
import type { PageTheme } from "@ryansaxe/pair-protocol/page-theme";
import { Sparkles } from "lucide-react";
import { AttachmentStrip } from "../components/AttachmentStrip.tsx";
import { useLivePagePreview } from "../hooks/useWorkbenchLifecycle.ts";
import { renderBlockMarkdown } from "../lib/markdown.tsx";
import { formatShortAge } from "../state/storeUtils.ts";
import { useWorkbenchContext } from "./useCommandSheet.ts";
import type {
  WorkbenchNoteItem,
  WorkbenchNotificationItem,
  WorkbenchPageItem,
} from "./workbenchModel.ts";
import { cleanPagePreviewSnippet } from "./WorkbenchPaneHeader.tsx";

export const StatusChip = ({
  label,
  review,
}: {
  readonly label: string;
  readonly review?: boolean;
}): ReactElement => (
  <span
    className="cw-status ov-fixed"
    data-attention={review ? "review" : undefined}
  >
    {label}
  </span>
);

/** Every explicitly linked update folded into this row, newest first. */
export function UpdatesList(props: {
  readonly updates: readonly NotificationItem[];
}): ReactElement {
  const { props: sheet } = useWorkbenchContext();
  return (
    <ul className="cw-updates" aria-label="Updates">
      {props.updates.map((update) => (
        <li key={update.id} className="cw-update">
          <button
            type="button"
            className="cw-update-open ov-block"
            onClick={() => sheet.onJumpNotification(update)}
          >
            <span className="ov-row ov-gap-8">
              <span className="cw-update-t ov-truncate ov-fill ov-fg">
                {update.title}
              </span>
              {update.statusLabel && (
                <StatusChip
                  label={update.statusLabel}
                  review={update.attention === "review"}
                />
              )}
              <span className="cw-row-age ov-num ov-fg-3">
                {formatShortAge(update.createdAt)}
              </span>
            </span>
            <span className="cw-update-s ov-fg-2">{update.summary}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

export function NoteReadingDoc(props: {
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

export function PageLivePreview(props: {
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

export function NotificationReadingDoc(props: {
  readonly item: WorkbenchNotificationItem;
}): ReactElement {
  const { item } = props;
  const showSingleStatus =
    item.updates.length === 1 && item.notification.statusLabel;
  return (
    <article className="">
      <div className="cw-notif-hd ov-row ov-gap-8">
        <h2 className="cw-h ov-fg">{item.title}</h2>
        {showSingleStatus && (
          <StatusChip
            label={showSingleStatus}
            review={item.notification.attention === "review"}
          />
        )}
      </div>
      {item.updates.length > 1 ? (
        <UpdatesList updates={item.updates} />
      ) : (
        <p className="cw-prose ov-fg">{item.notification.summary}</p>
      )}
    </article>
  );
}
