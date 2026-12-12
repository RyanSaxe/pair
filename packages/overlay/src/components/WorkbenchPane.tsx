/**
 * Right live reading & reply pane of the Split Command Workbench (`.cw-pane`,
 * the ONLY `--raise` surface): editorial Ask/Thread view with bare numbered
 * quick-picks, conversation history, real 3.5s delayed-send Undo toast,
 * per-thread draft borderless bottom composer, and Page/Note/Notification
 * previews.
 */
import type { FormEvent, KeyboardEvent, ReactElement, RefObject } from "react";
import { useEffect, useLayoutEffect, useRef } from "react";
import { Check, CornerDownLeft } from "lucide-react";
import type { SearchHit } from "@ryansaxe/pair-protocol";
import type {
  SnapshotSummary,
  ThreadOption,
} from "@ryansaxe/pair-protocol/overlay-types";
import {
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
import {
  HighlightedProse,
  WorkbenchPaneActions,
} from "./WorkbenchPaneActions.tsx";

export interface WorkbenchPaneProps {
  readonly paneRef: RefObject<HTMLElement | null>;
  readonly composerRef: RefObject<HTMLTextAreaElement | null>;
  readonly item: WorkbenchItem | null;
  readonly scopedNamespace: string | null;
  readonly searchText: string;
  readonly draft: string;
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
  readonly onSubmitReply: () => void;
  readonly onPickOption: (option: ThreadOption) => void;
  readonly onUndoSend: (entryId?: string) => void;
  readonly onRetrySend: (entryId: string) => void;
  readonly onOpenItem: (item: WorkbenchItem) => void;
  readonly onLocateLocal: (kind: "note" | "thread", id: string) => void;
  readonly onResolveThread: (threadId: string, resolved: boolean) => void;
  readonly onDeleteNote?: (noteId: string) => void;
  readonly onMarkNotificationRead: (id: string) => void;
  readonly onTogglePin: (hit: SearchHit) => void;
}

function buildThreadMetaParts(
  item: WorkbenchThreadItem,
  scopedNamespace: string | null,
): string[] {
  const firstAuthor = item.messages[0]?.author === "agent" ? "Agent" : "You";
  const parts: string[] = [firstAuthor];
  const hideNs =
    scopedNamespace !== null &&
    item.namespace.toLowerCase() === scopedNamespace.toLowerCase();
  const sameAsSource =
    item.sourceHref !== null && item.sourceLabel === item.targetTitle;
  if (
    item.targetTitle &&
    !sameAsSource &&
    (!hideNs || item.targetTitle !== item.namespace)
  ) {
    parts.push(item.targetTitle);
  }
  const age = formatShortAge(item.updatedAt);
  if (age) parts.push(age);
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

function EditorialProse(props: { readonly text: string }): ReactElement {
  const normalized = props.text.replaceAll("\r\n", "\n").trim();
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
            <span>{opt.label}</span>
            <span className="ic" aria-hidden="true">
              <Check size={14} />
            </span>
          </button>
        );
      })}
    </div>
  );
}

function MessageEntry(props: {
  readonly author: "reviewer" | "agent";
  readonly text: string;
  readonly createdAt: string;
  readonly pending?: boolean;
  readonly failed?: boolean;
  readonly onRetry?: () => void;
}): ReactElement {
  const who = props.author === "agent" ? "Agent" : "You";
  const age = formatShortAge(props.createdAt);
  return (
    <div className="cw-msg" data-pending={props.pending ? "" : undefined}>
      <div className="cw-msg-who">
        <span>{who}</span>
        {age && <time dateTime={props.createdAt}>{age}</time>}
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
      <EditorialProse text={props.text} />
    </div>
  );
}

function ThreadReadingDoc(props: {
  readonly item: WorkbenchThreadItem;
  readonly scopedNamespace: string | null;
  readonly pending: readonly DelayedSendEntry[];
  readonly onPickOption: (option: ThreadOption) => void;
  readonly onRetrySend: (entryId: string) => void;
}): ReactElement {
  const { item } = props;
  const metaParts = buildThreadMetaParts(item, props.scopedNamespace);
  const firstMsg = item.messages[0];
  const showOpeningAsProse =
    item.isAsk &&
    firstMsg !== undefined &&
    firstMsg.text.trim().length > 0 &&
    firstMsg.text.trim() !== item.title.trim();
  const restMessages: readonly WorkbenchMessage[] = showOpeningAsProse
    ? item.messages.slice(1)
    : item.messages;
  const answeredOptionId = findAnsweredOptionId(item, props.pending);

  return (
    <article className="cw-doc">
      <p className="cw-meta">
        <span>{metaParts.join(" · ")}</span>
        {item.sourceHref && item.sourceLabel && (
          <>
            {" · "}
            <a href={item.sourceHref}>{item.sourceLabel} ↗</a>
          </>
        )}
      </p>
      <h2 className="cw-h">{item.title}</h2>
      {item.anchorQuote && (
        <blockquote className="cw-quote">{item.anchorQuote}</blockquote>
      )}
      {showOpeningAsProse && firstMsg && (
        <EditorialProse text={firstMsg.text} />
      )}
      <QuickPickList
        options={item.options}
        answeredOptionId={answeredOptionId}
        onPick={props.onPickOption}
      />
      {restMessages.map((msg) => (
        <MessageEntry
          key={msg.id}
          author={msg.author}
          text={msg.text}
          createdAt={msg.createdAt}
        />
      ))}
      {props.pending.map((entry) => (
        <MessageEntry
          key={entry.id}
          author="reviewer"
          text={entry.text}
          createdAt={entry.createdAt}
          pending={entry.status !== "failed"}
          failed={entry.status === "failed"}
          onRetry={() => props.onRetrySend(entry.id)}
        />
      ))}
    </article>
  );
}

function NoteReadingDoc(props: {
  readonly item: WorkbenchNoteItem;
  readonly searchText: string;
}): ReactElement {
  const { item } = props;
  const age = formatShortAge(item.updatedAt);
  const meta = age ? `Note · ${age}` : "Note";
  return (
    <article className="cw-doc">
      <p className="cw-meta">{meta}</p>
      <h2 className="cw-h">{item.title}</h2>
      {item.anchorQuote && (
        <blockquote className="cw-quote">{item.anchorQuote}</blockquote>
      )}
      {props.searchText ? (
        <HighlightedProse text={item.note.text} query={props.searchText} />
      ) : (
        <div className="cw-prose">{renderBlockMarkdown(item.note.text)}</div>
      )}
      {item.outcome && (
        <div className="cw-msg">
          <div className="cw-msg-who">Agent</div>
          <div className="cw-prose">
            {renderBlockMarkdown(item.outcome.text)}
          </div>
        </div>
      )}
    </article>
  );
}

function PageReadingDoc(props: {
  readonly item: WorkbenchPageItem;
  readonly scopedNamespace: string | null;
  readonly searchText: string;
}): ReactElement {
  const { item, scopedNamespace } = props;
  const hideNs =
    scopedNamespace !== null &&
    item.namespace.toLowerCase() === scopedNamespace.toLowerCase();
  const metaBits: string[] = [];
  if (!hideNs && item.namespace) metaBits.push(item.namespace);
  const age = formatShortAge(item.updatedAt);
  if (age) metaBits.push(age);
  const body = item.snippet || item.subtitle || "";
  return (
    <article className="cw-doc">
      {metaBits.length > 0 && <p className="cw-meta">{metaBits.join(" · ")}</p>}
      <h2 className="cw-h">{item.title}</h2>
      {body && <HighlightedProse text={body} query={props.searchText} />}
    </article>
  );
}

function NotificationReadingDoc(props: {
  readonly item: WorkbenchNotificationItem;
  readonly scopedNamespace: string | null;
}): ReactElement {
  const { item, scopedNamespace } = props;
  const hideNs =
    scopedNamespace !== null &&
    item.namespace.toLowerCase() === scopedNamespace.toLowerCase();
  const metaBits: string[] = [];
  if (!hideNs && item.namespace) metaBits.push(item.namespace);
  const age = formatShortAge(item.updatedAt);
  if (age) metaBits.push(age);
  return (
    <article className="cw-doc">
      {metaBits.length > 0 && <p className="cw-meta">{metaBits.join(" · ")}</p>}
      <h2 className="cw-h">{item.title}</h2>
      <p className="cw-prose">{item.notification.summary}</p>
    </article>
  );
}

function syncComposerHeight(
  el: HTMLTextAreaElement | null,
  draft: string,
): void {
  if (!el) return;
  el.style.height = "auto";
  const lineH = Math.max(27, draft.split("\n").length * 21 + 6);
  el.style.height = `${Math.min(84, Math.max(el.scrollHeight, lineH))}px`;
}

function PaneReplyForm(props: {
  readonly composerRef: RefObject<HTMLTextAreaElement | null>;
  readonly draft: string;
  readonly onDraftChange: (text: string) => void;
  readonly onSubmit: () => void;
}): ReactElement {
  const canSend = props.draft.trim().length > 0;
  const { composerRef, draft } = props;

  useLayoutEffect(() => {
    syncComposerHeight(composerRef.current, draft);
  }, [composerRef, draft]);

  const handleSubmit = (ev: FormEvent<HTMLFormElement>): void => {
    ev.preventDefault();
    if (canSend) props.onSubmit();
  };

  const handleKeyDown = (ev: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (ev.nativeEvent.isComposing) return;
    if (ev.key === "Enter" && !ev.shiftKey) {
      ev.preventDefault();
      if (canSend) props.onSubmit();
    }
  };

  return (
    <form className="cw-reply" onSubmit={handleSubmit}>
      <textarea
        ref={props.composerRef}
        rows={1}
        placeholder="Reply…"
        aria-label="Reply"
        value={props.draft}
        onChange={(ev) => props.onDraftChange(ev.currentTarget.value)}
        onKeyDown={handleKeyDown}
      />
      <button
        type="submit"
        className="cw-send"
        data-ready={canSend ? "" : undefined}
        disabled={!canSend}
        aria-label="Send reply"
      >
        <CornerDownLeft size={14} aria-hidden="true" />
      </button>
    </form>
  );
}

function PaneReadingContent(props: WorkbenchPaneProps): ReactElement {
  const { item } = props;
  if (!item) {
    return (
      <div className="cw-pane-empty">Select an item to read or reply.</div>
    );
  }
  if (item.kind === "thread") {
    return (
      <ThreadReadingDoc
        item={item}
        scopedNamespace={props.scopedNamespace}
        pending={props.pendingForItem}
        onPickOption={props.onPickOption}
        onRetrySend={props.onRetrySend}
      />
    );
  }
  if (item.kind === "note") {
    return <NoteReadingDoc item={item} searchText={props.searchText} />;
  }
  if (item.kind === "page") {
    return (
      <PageReadingDoc
        item={item}
        scopedNamespace={props.scopedNamespace}
        searchText={props.searchText}
      />
    );
  }
  return (
    <NotificationReadingDoc
      item={item}
      scopedNamespace={props.scopedNamespace}
    />
  );
}

export function WorkbenchPane(props: WorkbenchPaneProps): ReactElement {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const pendingCount = props.pendingForItem.length;

  useEffect(() => {
    const el = scrollRef.current;
    if (!el || pendingCount === 0) return;
    el.scrollTop = el.scrollHeight;
  }, [pendingCount]);

  const showComposer =
    props.item !== null && props.item.kind === "thread" && !props.item.resolved;

  return (
    <section
      ref={props.paneRef}
      className="cw-pane"
      aria-label="Reading pane"
      tabIndex={-1}
    >
      {props.item && (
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
      )}
      <div ref={scrollRef} className="cw-scroll">
        <PaneReadingContent {...props} />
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
        <PaneReplyForm
          composerRef={props.composerRef}
          draft={props.draft}
          onDraftChange={props.onDraftChange}
          onSubmit={props.onSubmitReply}
        />
      )}
    </section>
  );
}
