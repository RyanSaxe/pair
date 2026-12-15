/**
 * Right live reading & reply pane of the Split Command Workbench (`.cw-pane`,
 * the ONLY `--raise` surface): editorial Ask/Thread view with bare numbered
 * quick-picks, conversation history with clickable attachments, real 3.5s
 * delayed-send Undo toast, per-thread draft composer with file upload & draw,
 * and Page/Note/Notification previews.
 */
import type { ReactElement, RefObject } from "react";
import { useEffect, useRef, useState } from "react";
import { Check, Sparkles, ThumbsUp } from "lucide-react";
import {
  detectDocumentTheme,
  subscribeDocumentTheme,
  type PageTheme,
} from "@ryansaxe/pair-protocol/page-theme";
import type {
  Attachment,
  SnapshotSummary,
  ThreadOption,
} from "@ryansaxe/pair-protocol/overlay-types";
import {
  cleanPagePreviewSnippet,
  formatFullTimestamp,
  formatMessageTimestamp,
  formatShortAge,
  type WorkbenchItem,
  type WorkbenchMessage,
  type WorkbenchNoteItem,
  type WorkbenchNotificationItem,
  type WorkbenchPageItem,
  type WorkbenchThreadItem,
} from "../hooks/workbenchTypes.ts";
import { renderBlockMarkdown } from "../markdown.tsx";
import type { DelayedSendEntry } from "../state/delayedSend.ts";
import { resolveTargetApiBase } from "../transport.ts";
import { ReplyFrame } from "./ReplyFrame.tsx";
import {
  HighlightedProse,
  WorkbenchPaneActions,
} from "./WorkbenchPaneActions.tsx";
import {
  WorkbenchMessageAttachments,
  WorkbenchReplyForm,
} from "./WorkbenchReplyForm.tsx";

export interface WorkbenchPaneProps {
  readonly paneRef: RefObject<HTMLElement | null>;
  readonly composerRef: RefObject<HTMLTextAreaElement | null>;
  readonly apiBase: string;
  readonly item: WorkbenchItem | null;
  readonly hasVisibleItems?: boolean;
  readonly scopedNamespace: string | null;
  readonly searchText: string;
  readonly draft: string;
  readonly attachments: readonly Attachment[];
  readonly uploading: boolean;
  readonly uploadError: string | null;
  readonly pendingForItem: readonly DelayedSendEntry[];
  readonly activeToast: DelayedSendEntry | null;
  readonly overflowMenuOpen: boolean;
  readonly artifactId: string;
  readonly revision: number;
  readonly hasPrevious: boolean;
  readonly revisionHrefTemplate?: string;
  readonly hideRevisionFooter?: boolean;
  readonly snapshots: readonly SnapshotSummary[];
  readonly onToggleOverflow: () => void;
  readonly onCloseOverflow: () => void;
  readonly onDraftChange: (text: string) => void;
  readonly onUploadFiles: (files: readonly File[]) => void;
  readonly onRemoveAttachment: (id: string) => void;
  readonly onPreviewAttachment: (att: Attachment, editable: boolean) => void;
  readonly onEditDrawing: (att: Attachment) => void;
  readonly onOpenDraw: () => void;
  readonly onSubmitReply: () => void;
  readonly onPickOption: (option: ThreadOption) => void;
  readonly onUndoSend: (entryId?: string) => void;
  readonly onRetrySend: (entryId: string) => void;
  readonly onOpenItem: (item: WorkbenchItem) => void;
  readonly onLocateLocal: (kind: "note" | "thread", id: string) => void;
  readonly onResolveThread: (threadId: string, resolved: boolean) => void;
  readonly onAgreeThread?: (
    item: WorkbenchThreadItem,
    messageId: string | null,
  ) => void;
  readonly onDeleteNote?: (noteId: string) => void;
  readonly onMarkNotificationRead: (id: string) => void;
  readonly onTogglePin: (docId: string, currentlyPinned: boolean) => void;
}

function shouldIncludeTargetTitle(
  item: WorkbenchThreadItem,
  scopedNamespace: string | null,
): boolean {
  if (!item.targetTitle) return false;
  if (
    item.isAsk &&
    item.sourceHref === null &&
    item.targetTitle === "Question"
  ) {
    return false;
  }
  if (item.sourceHref !== null && item.sourceLabel === item.targetTitle) {
    return false;
  }
  const hideNs =
    scopedNamespace !== null &&
    item.namespace.toLowerCase() === scopedNamespace.toLowerCase();
  return !hideNs || item.targetTitle !== item.namespace;
}

function buildThreadMetaParts(
  item: WorkbenchThreadItem,
  scopedNamespace: string | null,
): string[] {
  const parts: string[] = [];
  if (shouldIncludeTargetTitle(item, scopedNamespace)) {
    parts.push(item.targetTitle);
  }
  if (item.sourceLabel && !parts.includes(item.sourceLabel)) {
    parts.push(item.sourceLabel);
  }
  if (item.resolved) parts.push("Resolved");
  return parts;
}

function keyParagraphs(
  paragraphs: readonly string[],
): Array<{ readonly text: string; readonly key: string }> {
  const out: Array<{ readonly text: string; readonly key: string }> = [];
  let offset = 0;
  for (const p of paragraphs) {
    out.push({ text: p, key: `p:${offset}:${p.slice(0, 16)}` });
    offset += p.length + 2;
  }
  return out;
}

function EditorialProse(props: { readonly text: string }): ReactElement | null {
  const normalized = props.text.replaceAll("\r\n", "\n").trim();
  if (!normalized) return null;
  if (normalized.includes("```")) {
    return <div className="cw-prose">{renderBlockMarkdown(normalized)}</div>;
  }
  const paragraphs = normalized
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
  if (paragraphs.length <= 1) {
    return <div className="cw-prose">{renderBlockMarkdown(normalized)}</div>;
  }
  const keyed = keyParagraphs(paragraphs);
  return (
    <>
      {keyed.map(({ text, key }) => (
        <div key={key} className="cw-prose">
          {renderBlockMarkdown(text)}
        </div>
      ))}
    </>
  );
}

function findAnsweredOptionId(
  item: WorkbenchThreadItem,
  pending: readonly DelayedSendEntry[],
): string | null {
  for (const entry of pending.toReversed()) {
    if (entry.selectedOptionId) return entry.selectedOptionId;
  }
  for (const msg of item.messages.toReversed()) {
    if (msg.selectedOptionId) return msg.selectedOptionId;
  }
  return null;
}

function QuickPickList(props: {
  readonly options: readonly ThreadOption[];
  readonly answeredOptionId: string | null;
  readonly onPick: (option: ThreadOption) => void;
}): ReactElement | null {
  if (props.options.length === 0) return null;
  return (
    <div
      className="cw-picks"
      role="radiogroup"
      aria-label="Options"
      data-answered={props.answeredOptionId ? "" : undefined}
    >
      {props.options.map((opt, idx) => {
        const checked = props.answeredOptionId === opt.id;
        const desc = opt.description?.trim();
        return (
          <button
            key={opt.id}
            type="button"
            aria-pressed={checked}
            data-checked={checked ? "" : undefined}
            className="cw-pick"
            onClick={() => props.onPick(opt)}
          >
            <span className="cw-pick-n">{idx + 1}</span>
            <span className="cw-pick-body">
              <span className="cw-pick-label">{opt.label}</span>
              {desc && <span className="cw-pick-desc">{desc}</span>}
            </span>
            <span className="ic" aria-hidden="true">
              <Check size={14} />
            </span>
          </button>
        );
      })}
    </div>
  );
}

function MessageFooter(props: {
  readonly createdAt: string;
  readonly timeLabel: string;
  readonly fullTime: string;
  readonly failed?: boolean;
  readonly onRetry?: () => void;
}): ReactElement | null {
  if (!props.timeLabel && !props.failed) return null;
  return (
    <div className="cw-msg-foot">
      {props.timeLabel && (
        <time
          className="msg-time"
          dateTime={props.createdAt}
          title={props.fullTime || undefined}
        >
          {props.timeLabel}
        </time>
      )}
      {props.failed && props.onRetry && (
        <span className="cw-msg-err">
          {" · Not delivered · "}
          <button
            type="button"
            className="cw-retry-btn"
            onClick={props.onRetry}
          >
            Retry
          </button>
        </span>
      )}
    </div>
  );
}

function WorkbenchAgreeButton(props: {
  readonly agreed: boolean;
  readonly onClick: () => void;
}): ReactElement {
  return (
    <button
      type="button"
      className={props.agreed ? "msg-agree active" : "msg-agree"}
      aria-pressed={props.agreed}
      aria-label={props.agreed ? "Remove agreement" : "Agree with reply"}
      title={props.agreed ? "Agreed (click to undo)" : "Agree (quiet)"}
      onClick={props.onClick}
    >
      <ThumbsUp size={12} aria-hidden="true" />
      {props.agreed && <span>Agreed</span>}
    </button>
  );
}

function MessageRichFrames(props: {
  readonly targetApiBase: string;
  readonly threadId?: string;
  readonly messageId?: string;
  readonly html?: string;
  readonly tsx?: string;
  readonly theme: PageTheme;
}): ReactElement | null {
  const { threadId, messageId, html, tsx } = props;
  if (!threadId || !messageId) return null;
  const hasTsx = Boolean(tsx?.trim());
  const hasHtml = Boolean(html?.trim());
  if (!hasTsx && !hasHtml) return null;
  return (
    <>
      {hasTsx && (
        <ReplyFrame
          apiBase={props.targetApiBase}
          threadId={threadId}
          messageId={messageId}
          kind="tsx"
          theme={props.theme}
        />
      )}
      {hasHtml && (
        <ReplyFrame
          apiBase={props.targetApiBase}
          threadId={threadId}
          messageId={messageId}
          kind="html"
          theme={props.theme}
        />
      )}
    </>
  );
}

function MessageEntry(props: {
  readonly author: "reviewer" | "agent";
  readonly text: string;
  readonly html?: string;
  readonly tsx?: string;
  readonly threadId?: string;
  readonly messageId?: string;
  readonly theme: PageTheme;
  readonly attachments: readonly Attachment[];
  readonly targetApiBase: string;
  readonly createdAt: string;
  readonly pending?: boolean;
  readonly failed?: boolean;
  readonly agreed?: boolean;
  readonly canAgree?: boolean;
  readonly onToggleAgree?: () => void;
  readonly onRetry?: () => void;
  readonly onPreviewAttachment: (att: Attachment) => void;
}): ReactElement {
  const isAgent = props.author === "agent";
  const timeLabel = formatMessageTimestamp(props.createdAt);
  const fullTime = timeLabel ? formatFullTimestamp(props.createdAt) : "";
  return (
    <div
      className={isAgent ? "cw-msg is-agent" : "cw-msg is-you"}
      data-pending={props.pending ? "" : undefined}
    >
      {isAgent && (
        <div className="cw-msg-who">
          <Sparkles size={13} className="cw-agent-ic" aria-hidden="true" />
          <b>Agent</b>
          {timeLabel && (
            <time
              className="msg-time"
              dateTime={props.createdAt}
              title={fullTime || undefined}
            >
              {timeLabel}
            </time>
          )}
          {props.canAgree && props.onToggleAgree && (
            <WorkbenchAgreeButton
              agreed={Boolean(props.agreed)}
              onClick={props.onToggleAgree}
            />
          )}
        </div>
      )}
      <div className="cw-msg-body">
        <EditorialProse text={props.text} />
        <MessageRichFrames
          targetApiBase={props.targetApiBase}
          threadId={props.threadId}
          messageId={props.messageId}
          html={props.html}
          tsx={props.tsx}
          theme={props.theme}
        />
        <WorkbenchMessageAttachments
          attachments={props.attachments}
          targetApiBase={props.targetApiBase}
          onPreviewAttachment={props.onPreviewAttachment}
        />
      </div>
      {!isAgent && (
        <MessageFooter
          createdAt={props.createdAt}
          timeLabel={timeLabel}
          fullTime={fullTime}
          failed={props.failed}
          onRetry={props.onRetry}
        />
      )}
    </div>
  );
}

function ThreadMetaLine(props: {
  readonly item: WorkbenchThreadItem;
  readonly scopedNamespace: string | null;
}): ReactElement | null {
  const metaParts = buildThreadMetaParts(props.item, props.scopedNamespace);
  if (metaParts.length === 0) return null;
  return (
    <p className="cw-meta">
      <span>{metaParts.join(" · ")}</span>
    </p>
  );
}

function PaneMetaBar(props: {
  readonly item: WorkbenchItem;
  readonly scopedNamespace: string | null;
}): ReactElement | null {
  const { item, scopedNamespace } = props;
  if (item.kind === "thread") {
    return <ThreadMetaLine item={item} scopedNamespace={scopedNamespace} />;
  }
  if (item.kind === "note") {
    const age = formatShortAge(item.updatedAt);
    return <p className="cw-meta">{age ? `Note · ${age}` : "Note"}</p>;
  }
  const hideNs =
    scopedNamespace !== null &&
    item.namespace.toLowerCase() === scopedNamespace.toLowerCase();
  const metaBits: string[] = [];
  if (!hideNs && item.namespace) metaBits.push(item.namespace);
  const age = formatShortAge(item.updatedAt);
  if (age) metaBits.push(age);
  return metaBits.length > 0 ? (
    <p className="cw-meta">{metaBits.join(" · ")}</p>
  ) : null;
}

function isPureAckWorkbenchMessage(msg: WorkbenchMessage): boolean {
  if (msg.author !== "agent") return false;
  return (
    msg.text.trim().length === 0 &&
    !msg.html?.trim() &&
    !msg.tsx?.trim() &&
    msg.attachments.length === 0
  );
}

function findLastAgentMessageId(
  messages: readonly WorkbenchMessage[],
): string | null {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (msg?.author === "agent" && !isPureAckWorkbenchMessage(msg)) {
      return msg.id;
    }
  }
  return null;
}

function canAgreeAgentMessage(options: {
  msg: WorkbenchMessage | undefined;
  lastAgentId: string | null;
  agreedMessageId: string | undefined;
  hideQuestionAgree: boolean;
}): boolean {
  const { msg, lastAgentId, agreedMessageId, hideQuestionAgree } = options;
  if (!msg || msg.author !== "agent") return false;
  if (agreedMessageId === msg.id) return true;
  if (hideQuestionAgree) return false;
  return msg.id === lastAgentId;
}

function OpeningAskProse(props: {
  readonly msg: WorkbenchMessage;
  readonly threadId: string;
  readonly targetApiBase: string;
  readonly theme: PageTheme;
  readonly agreed: boolean;
  readonly canAgree: boolean;
  readonly onToggleAgree?: () => void;
  readonly onPreviewAttachment: (att: Attachment) => void;
}): ReactElement {
  const timeLabel = formatMessageTimestamp(props.msg.createdAt);
  const fullTime = timeLabel ? formatFullTimestamp(props.msg.createdAt) : "";
  return (
    <div className="cw-msg is-agent cw-ask-lead">
      <div className="cw-msg-who">
        <Sparkles size={13} className="cw-agent-ic" aria-hidden="true" />
        <b>Agent</b>
        {timeLabel && (
          <time
            className="msg-time"
            dateTime={props.msg.createdAt}
            title={fullTime || undefined}
          >
            {timeLabel}
          </time>
        )}
        {props.canAgree && props.onToggleAgree && (
          <WorkbenchAgreeButton
            agreed={props.agreed}
            onClick={props.onToggleAgree}
          />
        )}
      </div>
      <div className="cw-msg-body">
        <EditorialProse text={props.msg.text} />
        <MessageRichFrames
          targetApiBase={props.targetApiBase}
          threadId={props.threadId}
          messageId={props.msg.id}
          html={props.msg.html}
          tsx={props.msg.tsx}
          theme={props.theme}
        />
        <WorkbenchMessageAttachments
          attachments={props.msg.attachments}
          targetApiBase={props.targetApiBase}
          onPreviewAttachment={props.onPreviewAttachment}
        />
      </div>
    </div>
  );
}

function isOpeningAskProse(
  item: WorkbenchThreadItem,
  firstMsg: WorkbenchMessage | undefined,
): firstMsg is WorkbenchMessage {
  return (
    item.isAsk &&
    firstMsg !== undefined &&
    firstMsg.text.trim().length > 0 &&
    firstMsg.text.trim() !== item.title.trim()
  );
}

function ThreadReadingDoc(props: {
  readonly item: WorkbenchThreadItem;
  readonly targetApiBase: string;
  readonly theme: PageTheme;
  readonly pending: readonly DelayedSendEntry[];
  readonly onPickOption: (option: ThreadOption) => void;
  readonly onAgreeMessage?: (messageId: string | null) => void;
  readonly onRetrySend: (entryId: string) => void;
  readonly onPreviewAttachment: (att: Attachment) => void;
}): ReactElement {
  const { item, onAgreeMessage } = props;
  const firstMsg = item.messages[0];
  const openingMsg = isOpeningAskProse(item, firstMsg) ? firstMsg : null;
  const restMessages: readonly WorkbenchMessage[] = openingMsg
    ? item.messages.slice(1)
    : item.messages;
  const answeredOptionId = findAnsweredOptionId(item, props.pending);
  const lastAgentId = findLastAgentMessageId(item.messages);
  const hasQuickPicks = item.options.length > 0;
  const makeAgreeToggle = (msgId: string): (() => void) | undefined =>
    onAgreeMessage
      ? () => onAgreeMessage(item.agreedMessageId === msgId ? null : msgId)
      : undefined;

  return (
    <article className="cw-doc">
      {item.isAsk && <h2 className="cw-h">{item.title}</h2>}
      {item.anchorQuote && (
        <blockquote className="cw-quote">{item.anchorQuote}</blockquote>
      )}
      {openingMsg && (
        <OpeningAskProse
          msg={openingMsg}
          threadId={item.threadId}
          targetApiBase={props.targetApiBase}
          theme={props.theme}
          agreed={item.agreedMessageId === openingMsg.id}
          canAgree={canAgreeAgentMessage({
            msg: openingMsg,
            lastAgentId,
            agreedMessageId: item.agreedMessageId,
            hideQuestionAgree: hasQuickPicks,
          })}
          onToggleAgree={makeAgreeToggle(openingMsg.id)}
          onPreviewAttachment={props.onPreviewAttachment}
        />
      )}
      <QuickPickList
        options={item.options}
        answeredOptionId={answeredOptionId}
        onPick={props.onPickOption}
      />
      <div className="cw-thread">
        {restMessages.map((msg) =>
          isPureAckWorkbenchMessage(msg) ? (
            <output key={msg.id} className="msg-ack">
              <Check size={12} aria-hidden="true" />
              <span>Acknowledged</span>
            </output>
          ) : (
            <MessageEntry
              key={msg.id}
              author={msg.author}
              text={msg.text}
              html={msg.html}
              tsx={msg.tsx}
              threadId={item.threadId}
              messageId={msg.id}
              theme={props.theme}
              attachments={msg.attachments}
              targetApiBase={props.targetApiBase}
              createdAt={msg.createdAt}
              agreed={item.agreedMessageId === msg.id}
              canAgree={canAgreeAgentMessage({
                msg,
                lastAgentId,
                agreedMessageId: item.agreedMessageId,
                hideQuestionAgree: hasQuickPicks && msg.id === firstMsg?.id,
              })}
              onToggleAgree={makeAgreeToggle(msg.id)}
              onPreviewAttachment={props.onPreviewAttachment}
            />
          ),
        )}
        {props.pending.map((entry) => (
          <MessageEntry
            key={entry.id}
            author="reviewer"
            text={entry.text}
            theme={props.theme}
            attachments={entry.attachments ?? []}
            targetApiBase={props.targetApiBase}
            createdAt={entry.createdAt}
            pending={entry.status !== "failed"}
            failed={entry.status === "failed"}
            onRetry={() => props.onRetrySend(entry.id)}
            onPreviewAttachment={props.onPreviewAttachment}
          />
        ))}
      </div>
    </article>
  );
}

function resolveNoteHeading(item: WorkbenchNoteItem): string | null {
  if (item.note.text.trim().length === 0) return item.title;
  return item.note.anchor.kind === "page" ? "General note" : null;
}

function NoteReadingDoc(props: {
  readonly item: WorkbenchNoteItem;
  readonly targetApiBase: string;
  readonly searchText: string;
  readonly onPreviewAttachment: (att: Attachment) => void;
}): ReactElement {
  const { item } = props;
  const heading = resolveNoteHeading(item);
  return (
    <article className="cw-doc">
      {heading && <h2 className="cw-h">{heading}</h2>}
      {item.anchorQuote && (
        <blockquote className="cw-quote">{item.anchorQuote}</blockquote>
      )}
      {props.searchText ? (
        <HighlightedProse text={item.note.text} query={props.searchText} />
      ) : (
        <div className="cw-prose">{renderBlockMarkdown(item.note.text)}</div>
      )}
      <WorkbenchMessageAttachments
        attachments={item.note.attachments}
        targetApiBase={props.targetApiBase}
        onPreviewAttachment={props.onPreviewAttachment}
      />
      {item.outcome && (
        <div className="cw-msg is-agent">
          <div className="cw-msg-who">
            <Sparkles size={12} className="cw-agent-ic" aria-hidden="true" />
            <b>Agent</b>
          </div>
          <div className="cw-msg-body">
            <div className="cw-prose">
              {renderBlockMarkdown(item.outcome.text)}
            </div>
          </div>
        </div>
      )}
    </article>
  );
}

function PageReadingDoc(props: {
  readonly item: WorkbenchPageItem;
  readonly searchText: string;
}): ReactElement {
  const { item } = props;
  const cleanedSnippet = cleanPagePreviewSnippet(item.snippet, item.title);
  const subtitle = item.subtitle?.trim() ?? "";
  const showSubtitle =
    subtitle.length > 0 &&
    subtitle.toLowerCase() !== item.title.trim().toLowerCase() &&
    subtitle.toLowerCase() !== cleanedSnippet.toLowerCase();
  const body = cleanedSnippet || (showSubtitle ? "" : subtitle);
  return (
    <article className="cw-doc">
      <h2 className="cw-h">{item.title}</h2>
      {showSubtitle && <p className="cw-meta">{subtitle}</p>}
      {body && <HighlightedProse text={body} query={props.searchText} />}
    </article>
  );
}

function NotificationReadingDoc(props: {
  readonly item: WorkbenchNotificationItem;
}): ReactElement {
  const { item } = props;
  return (
    <article className="cw-doc">
      <h2 className="cw-h">{item.title}</h2>
      <p className="cw-prose">{item.notification.summary}</p>
    </article>
  );
}

function PaneReadingContent(
  props: WorkbenchPaneProps & {
    readonly targetApiBase: string;
    readonly theme: PageTheme;
  },
): ReactElement {
  const { item } = props;
  if (!item) {
    return (
      <div className="cw-pane-empty">
        {props.hasVisibleItems === false
          ? "Nothing waiting for you."
          : "Select an item to read or reply."}
      </div>
    );
  }
  if (item.kind === "thread") {
    return (
      <ThreadReadingDoc
        item={item}
        targetApiBase={props.targetApiBase}
        theme={props.theme}
        pending={props.pendingForItem}
        onPickOption={props.onPickOption}
        onAgreeMessage={
          props.onAgreeThread
            ? (msgId) => props.onAgreeThread?.(item, msgId)
            : undefined
        }
        onRetrySend={props.onRetrySend}
        onPreviewAttachment={(att) => props.onPreviewAttachment(att, false)}
      />
    );
  }
  if (item.kind === "note") {
    return (
      <NoteReadingDoc
        item={item}
        targetApiBase={props.targetApiBase}
        searchText={props.searchText}
        onPreviewAttachment={(att) => props.onPreviewAttachment(att, false)}
      />
    );
  }
  if (item.kind === "page") {
    return <PageReadingDoc item={item} searchText={props.searchText} />;
  }
  return <NotificationReadingDoc item={item} />;
}

function useWorkbenchAutoScroll(
  scrollRef: RefObject<HTMLDivElement | null>,
  itemKey: string,
  scrollToBottom: boolean,
): void {
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !itemKey) return;
    el.scrollTop = scrollToBottom ? el.scrollHeight : 0;
  }, [scrollRef, itemKey, scrollToBottom]);
}

function derivePaneState(props: WorkbenchPaneProps): {
  itemKey: string;
  scrollToBottom: boolean;
  showComposer: boolean;
  targetApiBase: string;
} {
  const item = props.item;
  const threadItem = item?.kind === "thread" ? item : null;
  return {
    itemKey: item?.key ?? "",
    scrollToBottom:
      props.pendingForItem.length > 0 || (threadItem?.messages.length ?? 0) > 1,
    showComposer: threadItem !== null && !threadItem.resolved,
    targetApiBase: threadItem
      ? resolveTargetApiBase(props.apiBase, threadItem.targetId)
      : props.apiBase,
  };
}

export function WorkbenchPane(props: WorkbenchPaneProps): ReactElement {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [theme, setTheme] = useState<PageTheme>(detectDocumentTheme);
  useEffect(() => subscribeDocumentTheme(setTheme), []);
  const { itemKey, scrollToBottom, showComposer, targetApiBase } =
    derivePaneState(props);
  useWorkbenchAutoScroll(scrollRef, itemKey, scrollToBottom);

  return (
    <section
      ref={props.paneRef}
      className="cw-pane"
      aria-label="Reading pane"
      tabIndex={-1}
    >
      {props.item && (
        <div className="cw-pane-bar">
          <PaneMetaBar
            item={props.item}
            scopedNamespace={props.scopedNamespace}
          />
          <WorkbenchPaneActions
            item={props.item}
            artifactId={props.artifactId}
            revision={props.revision}
            hasPrevious={props.hasPrevious}
            revisionHrefTemplate={props.revisionHrefTemplate}
            hideRevisionFooter={props.hideRevisionFooter}
            snapshots={props.snapshots}
            menuOpen={props.overflowMenuOpen}
            onToggleMenu={props.onToggleOverflow}
            onCloseMenu={props.onCloseOverflow}
            onOpenItem={props.onOpenItem}
            onLocateLocal={props.onLocateLocal}
            onResolveThread={props.onResolveThread}
            onDeleteNote={props.onDeleteNote}
            onMarkNotificationRead={props.onMarkNotificationRead}
            onTogglePin={props.onTogglePin}
          />
        </div>
      )}
      <div ref={scrollRef} className="cw-scroll">
        <PaneReadingContent
          {...props}
          targetApiBase={targetApiBase}
          theme={theme}
        />
      </div>
      {props.activeToast && (
        <output className="cw-toast">
          <span>{props.activeToast.toastLabel}</span>
          <button
            type="button"
            onClick={() => props.onUndoSend(props.activeToast?.id)}
          >
            Undo
          </button>
        </output>
      )}
      {showComposer && (
        <WorkbenchReplyForm
          composerRef={props.composerRef}
          draft={props.draft}
          attachments={props.attachments}
          targetApiBase={targetApiBase}
          uploading={props.uploading}
          uploadError={props.uploadError}
          onDraftChange={props.onDraftChange}
          onUploadFiles={props.onUploadFiles}
          onRemoveAttachment={props.onRemoveAttachment}
          onPreviewAttachment={props.onPreviewAttachment}
          onEditDrawing={props.onEditDrawing}
          onOpenDraw={props.onOpenDraw}
          onSubmit={props.onSubmitReply}
        />
      )}
    </section>
  );
}
