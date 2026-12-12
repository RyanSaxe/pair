/**
 * Expandable editorial accordion row for notes and threads inside the Floating
 * Command Sheet. Renders calm collapsed rows and expands in place with full
 * markdown/HTML conversation, inline Claude-style reply composer, submitted
 * outcome cards above folded original notes, Locate on page, Resolve, and
 * Delete controls.
 */
import type { ReactElement } from "react";
import { useState } from "react";
import {
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronRight,
  FileText,
  MessageSquare,
  RotateCcw,
  Sparkles,
  Trash2,
} from "lucide-react";
import type {
  Attachment,
  DeliveryReceipt,
  Note,
  NoteOutcome,
  Thread,
} from "@ryansaxe/pair-protocol/overlay-types";
import { OUTCOME_DOT_CLASS, OUTCOME_LABEL } from "../actions.ts";
import { formatAnchorLabel } from "../anchors.ts";
import { renderBlockMarkdown, renderInlineMarkdown } from "../markdown.tsx";
import { normalizeRoutePath } from "../route.ts";
import { attachmentUrl, type WakeRetryRequest } from "../transport.ts";
import { Composer } from "./Composer.tsx";
import { ThreadMessages } from "./ThreadMessages.tsx";

export type SheetAccordionItem =
  | { kind: "thread"; thread: Thread; number: number; unread: boolean }
  | { kind: "note"; note: Note; number: number; outcome: NoteOutcome | null };

export interface CommandSheetItemProps {
  item: SheetAccordionItem;
  expanded: boolean;
  selected?: boolean;
  apiBase: string;
  theme?: "light" | "dark";
  showRoutes: boolean;
  statusText?: string;
  onToggleExpand: () => void;
  onLocate: () => void;
  onDeleteNote?: (noteId: string) => void;
  onResolveThread: (threadId: string, resolved: boolean) => void;
  onAgreeThread?: (threadId: string, messageId: string | null) => void;
  onReplyThread: (
    threadId: string,
    markdown: string,
    attachments: Attachment[],
  ) => void;
  onUploadImage: (file: File) => Promise<Attachment | null>;
  onPreviewAttachment: (att: Attachment) => void;
  onRetryWake?: (
    req: WakeRetryRequest,
  ) => Promise<DeliveryReceipt | undefined> | void;
}

function formatRelativeAge(iso: string): string {
  const diffMs = Date.now() - Date.parse(iso);
  if (!Number.isFinite(diffMs) || diffMs < 60_000) return "just now";
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h`;
  return `${Math.floor(hrs / 24)}d`;
}

function summarizeTitle(text: string, fallback: string): string {
  const line =
    text
      .split("\n")
      .map((s) => s.trim())
      .find((s) => s.length > 0) ?? fallback;
  return line.length > 72 ? `${line.slice(0, 71).trimEnd()}…` : line;
}

function threadStatusLabel(thread: Thread): string {
  if (thread.resolved) return "Resolved";
  const last = thread.messages.at(-1);
  if (last?.author === "agent") {
    return `Agent · ${formatRelativeAge(last.createdAt)}`;
  }
  return `${thread.messages.length} msg`;
}

function noteStatusLabel(note: Note, outcome: NoteOutcome | null): string {
  if (outcome) return OUTCOME_LABEL[outcome.result];
  if (note.submittedIn) return "Sent";
  return note.draft ? "Draft" : "Ready";
}

function noteFooterLabel(note: Note): string {
  if (note.submittedIn) return "Addressed in latest update";
  return note.draft ? "Auto-saved draft" : "Ready to send";
}

function rowMeta(item: SheetAccordionItem): {
  title: string;
  subtitle: string;
  status: string;
  route?: string;
} {
  if (item.kind === "thread") {
    const anchor = formatAnchorLabel(item.thread.anchor);
    const first = item.thread.messages[0]?.markdown ?? "";
    const last = item.thread.messages.at(-1);
    return {
      title: summarizeTitle(anchor.replaceAll(/^[“”]+|[“”]+$/g, ""), first),
      subtitle: last?.markdown ?? first,
      status: threadStatusLabel(item.thread),
      route: item.thread.anchor.route,
    };
  }
  const anchor = formatAnchorLabel(item.note.anchor);
  return {
    title: summarizeTitle(item.note.text, anchor),
    subtitle: anchor,
    status: noteStatusLabel(item.note, item.outcome),
    route: item.note.anchor.route,
  };
}

function RowIcon(props: { item: SheetAccordionItem }): ReactElement {
  const { item } = props;
  if (item.kind === "thread") {
    if (item.thread.resolved) {
      return <Check size={14} className="cs-ic ok" aria-hidden="true" />;
    }
    return <Sparkles size={14} className="cs-ic ask" aria-hidden="true" />;
  }
  if (item.note.submittedIn) {
    return <Check size={14} className="cs-ic ok" aria-hidden="true" />;
  }
  return <MessageSquare size={14} className="cs-ic note" aria-hidden="true" />;
}

function ExpandedThreadBody(props: {
  thread: Thread;
  apiBase: string;
  theme?: "light" | "dark";
  statusText?: string;
  onLocate: () => void;
  onResolve: () => void;
  onToggleAgree?: (messageId: string) => void;
  onReply: (markdown: string, attachments: Attachment[]) => void;
  onUploadImage: (file: File) => Promise<Attachment | null>;
  onPreviewAttachment: (att: Attachment) => void;
  onRetryWake?: (
    req: WakeRetryRequest,
  ) => Promise<DeliveryReceipt | undefined> | void;
}): ReactElement {
  const { thread } = props;
  const [replyText, setReplyText] = useState("");
  const [replyAtts, setReplyAtts] = useState<Attachment[]>([]);

  const submitReply = (): void => {
    const trimmed = replyText.trim();
    if (!trimmed && replyAtts.length === 0) return;
    props.onReply(trimmed, replyAtts);
    setReplyText("");
    setReplyAtts([]);
  };

  return (
    <div className="cs-expanded">
      <div className="cs-quote-bar">
        <span className="cs-quote-text">
          {formatAnchorLabel(thread.anchor, true)}
        </span>
        {thread.anchor.kind !== "page" && (
          <button
            type="button"
            className="cs-locate-btn"
            onClick={props.onLocate}
          >
            <span>Locate on page</span>
            <ArrowUpRight size={12} />
          </button>
        )}
      </div>
      <ThreadMessages
        threadId={thread.id}
        messages={thread.messages}
        acknowledgedMessageId={thread.acknowledgedMessageId}
        agreedMessageId={thread.agreedMessageId}
        statusText={props.statusText}
        apiBase={props.apiBase}
        theme={props.theme}
        onToggleAgree={props.onToggleAgree}
        onPreviewAttachment={props.onPreviewAttachment}
        onRetryWake={props.onRetryWake}
      />
      {thread.resolved ? (
        <div className="cs-item-ft">
          <span className="cs-muted">Resolved</span>
          <span className="cs-ft-actions">
            <button
              type="button"
              className="btn-link"
              onClick={props.onResolve}
            >
              <RotateCcw size={12} />
              <span>Reopen</span>
            </button>
            {thread.anchor.kind !== "page" && (
              <button
                type="button"
                className="btn-link"
                onClick={props.onLocate}
              >
                <span>Beside pin</span>
                <ArrowUpRight size={12} />
              </button>
            )}
          </span>
        </div>
      ) : (
        <Composer
          mode="ask"
          value={replyText}
          placeholder="Reply…"
          submitLabel="Reply"
          attachments={replyAtts}
          apiBase={props.apiBase}
          autoFocus={false}
          onChange={setReplyText}
          onSubmit={submitReply}
          onUploadImage={(file) => {
            void props.onUploadImage(file).then((att) => {
              if (att) setReplyAtts((prev) => [...prev, att]);
            });
          }}
          onRemoveAttachment={(id) =>
            setReplyAtts((prev) => prev.filter((a) => a.id !== id))
          }
          onPreviewAttachment={props.onPreviewAttachment}
          rightSlot={
            <span className="cs-ft-actions">
              <button
                type="button"
                className="btn-link"
                onClick={props.onResolve}
              >
                <Check size={13} />
                <span>Resolve</span>
              </button>
              {thread.anchor.kind !== "page" && (
                <button
                  type="button"
                  className="btn-link"
                  onClick={props.onLocate}
                >
                  <span>Beside pin</span>
                  <ArrowUpRight size={12} />
                </button>
              )}
            </span>
          }
        />
      )}
    </div>
  );
}

function ExpandedNoteBody(props: {
  note: Note;
  outcome: NoteOutcome | null;
  apiBase: string;
  onLocate: () => void;
  onDelete?: () => void;
  onPreviewAttachment: (att: Attachment) => void;
}): ReactElement {
  const { note, outcome } = props;
  const dotCls = outcome
    ? OUTCOME_DOT_CLASS[outcome.result]
    : "status-dot is-ok";
  return (
    <div className="cs-expanded">
      <div className="cs-quote-bar">
        <span className="cs-quote-text">
          {formatAnchorLabel(note.anchor, true)}
        </span>
        {note.anchor.kind !== "page" && (
          <button
            type="button"
            className="cs-locate-btn"
            onClick={props.onLocate}
          >
            <span>Locate on page</span>
            <ArrowUpRight size={12} />
          </button>
        )}
      </div>
      {outcome ? (
        <>
          <div className="note-outcome-card" data-result={outcome.result}>
            <div className="note-outcome-hd">
              <span className={dotCls} aria-hidden="true" />
              <b>Agent · {OUTCOME_LABEL[outcome.result]}</b>
            </div>
            <div className="note-outcome-text">
              {renderInlineMarkdown(outcome.text)}
            </div>
          </div>
          <details className="orig-note-fold">
            <summary>Original note</summary>
            <div className="orig-note-content">
              {renderBlockMarkdown(note.text)}
            </div>
          </details>
        </>
      ) : (
        <div className="orig-note-content">
          {renderBlockMarkdown(note.text)}
        </div>
      )}
      {note.attachments.length > 0 && (
        <div className="sh-atts">
          {note.attachments.map((att) =>
            att.kind === "file" ? (
              <a
                key={att.id}
                href={attachmentUrl(att, props.apiBase)}
                target="_blank"
                rel="noopener noreferrer"
                className="att-file-chip"
              >
                <FileText size={13} aria-hidden="true" />
                <span>{att.fileName}</span>
              </a>
            ) : (
              <button
                key={att.id}
                type="button"
                className="sh-att"
                aria-label="Preview attachment"
                onClick={() => props.onPreviewAttachment(att)}
              >
                <img
                  src={attachmentUrl(att, props.apiBase)}
                  alt={att.fileName || "Attachment"}
                />
              </button>
            ),
          )}
        </div>
      )}
      <div className="cs-item-ft">
        <span className="cs-muted">{noteFooterLabel(note)}</span>
        {props.onDelete && (
          <button
            type="button"
            className="btn-link danger"
            aria-label="Delete note"
            onClick={props.onDelete}
          >
            <Trash2 size={12} />
            <span>Delete</span>
          </button>
        )}
      </div>
    </div>
  );
}

function ExpandedItemSlot(props: CommandSheetItemProps): ReactElement | null {
  const { item, expanded } = props;
  if (!expanded) return null;
  if (item.kind === "thread") {
    return (
      <ExpandedThreadBody
        thread={item.thread}
        apiBase={props.apiBase}
        theme={props.theme}
        statusText={props.statusText}
        onLocate={props.onLocate}
        onResolve={() =>
          props.onResolveThread(item.thread.id, !item.thread.resolved)
        }
        onToggleAgree={
          props.onAgreeThread
            ? (msgId): void => {
                const next =
                  item.thread.agreedMessageId === msgId ? null : msgId;
                props.onAgreeThread?.(item.thread.id, next);
              }
            : undefined
        }
        onReply={(md, atts) => props.onReplyThread(item.thread.id, md, atts)}
        onUploadImage={props.onUploadImage}
        onPreviewAttachment={props.onPreviewAttachment}
        onRetryWake={props.onRetryWake}
      />
    );
  }
  return (
    <ExpandedNoteBody
      note={item.note}
      outcome={item.outcome}
      apiBase={props.apiBase}
      onLocate={props.onLocate}
      onDelete={
        props.onDeleteNote
          ? () => props.onDeleteNote?.(item.note.id)
          : undefined
      }
      onPreviewAttachment={props.onPreviewAttachment}
    />
  );
}

function RowMetaBadge(props: {
  isUnread: boolean;
  status: string;
  expanded: boolean;
}): ReactElement {
  return (
    <span className="cs-row-meta">
      {props.isUnread && (
        <span className="status-dot is-accent" aria-label="Unread reply" />
      )}
      <span>{props.status}</span>
      {props.expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
    </span>
  );
}

export function CommandSheetItem(props: CommandSheetItemProps): ReactElement {
  const { item, expanded } = props;
  const meta = rowMeta(item);
  const isUnread = item.kind === "thread" && item.unread;
  const routeBadge =
    props.showRoutes && meta.route ? normalizeRoutePath(meta.route) : null;

  return (
    <div
      className={expanded ? "cs-row expanded" : "cs-row"}
      data-kind={item.kind}
      data-unread={isUnread ? "true" : undefined}
      data-selected={props.selected ? "true" : undefined}
    >
      <button
        type="button"
        className="cs-row-hd"
        aria-expanded={expanded}
        onClick={props.onToggleExpand}
      >
        <span className="cs-row-ic">
          <RowIcon item={item} />
        </span>
        <span className="cs-row-main">
          <span className="cs-row-title-line">
            <span className="cs-row-num">#{item.number}</span>
            <span className="cs-row-title">{meta.title}</span>
            {routeBadge && <span className="sh-route">{routeBadge}</span>}
          </span>
          {!expanded && meta.subtitle && (
            <span className="cs-row-sub">
              {renderInlineMarkdown(meta.subtitle)}
            </span>
          )}
        </span>
        <RowMetaBadge
          isUnread={isUnread}
          status={meta.status}
          expanded={expanded}
        />
      </button>
      <ExpandedItemSlot {...props} />
    </div>
  );
}
