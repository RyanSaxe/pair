/**
 * Collapsible queue sections (Notes, Threads, Resolved, Answers) listing what
 * the next send includes, grouped by route when comments span several pages.
 */
import type { ReactElement, ReactNode, RefObject } from "react";
import { useRef } from "react";
import { Check, ChevronRight, Plus, Trash2 } from "lucide-react";
import type { Note, Thread } from "@ryansaxe/pair-protocol/overlay-types";
import { formatAnchorLabel } from "../anchors.ts";
import { useDisclosureSet } from "../hooks/useDisclosureSet.ts";
import { useSendNotesMotion } from "../hooks/motion/sendNotesMotion.ts";
import { useOverlayContext } from "../OverlayContext.tsx";
import { countDistinctItemRoutes, groupItemsByRoute } from "../route.ts";
import {
  collectDocumentRouteTitles,
  resolveRouteDisplayTitle,
} from "../store/presentation.ts";
import {
  cleanInputKey,
  formatInputEntry,
  type SendQueueView,
} from "../store/reviewHelpers.ts";
import { AttachmentStrip } from "./AttachmentStrip.tsx";
import { IconButton } from "./OverlayControls.tsx";

function SendList<T>(props: {
  readonly items: readonly T[];
  readonly routeTitles: ReadonlyMap<string, string> | null;
  readonly listRef?: RefObject<HTMLDivElement | null>;
  readonly getRoute: (item: T) => string | undefined;
  readonly renderItem: (item: T) => ReactElement;
}): ReactElement {
  const { items, routeTitles, renderItem } = props;
  return (
    <div ref={props.listRef} className="send-list">
      {routeTitles
        ? groupItemsByRoute(items, props.getRoute).map((group) => (
            <div key={group.route} className="send-route-group">
              <div className="send-route-hd">
                {resolveRouteDisplayTitle(group.route, routeTitles)}
              </div>
              {group.items.map(renderItem)}
            </div>
          ))
        : items.map(renderItem)}
    </div>
  );
}

function SendRow(props: {
  readonly className?: string;
  readonly noteId?: string;
  readonly num: number;
  readonly text: string;
  readonly anchor: Note["anchor"];
  readonly tag?: ReactNode;
  readonly extra?: ReactNode;
  readonly action?: ReactNode;
  readonly onSelect: () => void;
}): ReactElement {
  const anchorLabel = formatAnchorLabel(props.anchor);
  const showSub = props.text.trim().length > 0 && props.anchor.kind !== "page";
  return (
    <div
      className={props.className ?? "send-row"}
      data-send-note-id={props.noteId}
    >
      <span className="sh-num">{props.num}</span>
      <button type="button" className="send-row-main" onClick={props.onSelect}>
        <span className="send-row-title-line">
          <span className="send-row-text">{props.text || anchorLabel}</span>
          {props.tag}
        </span>
        {showSub && <span className="send-row-sub">{anchorLabel}</span>}
        {props.extra}
      </button>
      {props.action}
    </div>
  );
}

function SendNoteRow(props: {
  readonly note: Note;
  readonly num: number;
}): ReactElement {
  const { note } = props;
  const { actions, config, runtime } = useOverlayContext();
  return (
    <SendRow
      noteId={note.id}
      num={props.num}
      text={note.text}
      anchor={note.anchor}
      tag={note.draft && <span className="send-draft-tag">Draft</span>}
      extra={
        <AttachmentStrip
          attachments={note.attachments}
          apiBase={config.apiBase}
          variant="compact"
          fileIconSize={12}
        />
      }
      action={
        <IconButton
          className="icon-btn danger"
          label="Delete note"
          icon={<Trash2 size={13} />}
          onClick={() => runtime.deleteNote(note.id)}
        />
      }
      onSelect={() => actions.openItem("note", note.id)}
    />
  );
}

function SendThreadRow(props: {
  readonly thread: Thread;
  readonly num: number;
  readonly resolvedOnly?: boolean;
}): ReactElement {
  const { thread, resolvedOnly } = props;
  const { actions, runtime } = useOverlayContext();
  const included = !resolvedOnly && thread.includeInReview;
  return (
    <SendRow
      className={included ? "send-row ask" : "send-row ask excluded"}
      num={props.num}
      text={thread.messages[0]?.markdown.trim() ?? ""}
      anchor={thread.anchor}
      action={
        !resolvedOnly && (
          <IconButton
            label={
              included
                ? "Exclude thread from review"
                : "Include thread in review"
            }
            icon={included ? <Check size={13} /> : <Plus size={13} />}
            onClick={() =>
              runtime.toggleThreadInclude(thread.id, !included, true)
            }
          />
        )
      }
      onSelect={() => actions.openItem("thread", thread.id)}
    />
  );
}

function SendSection(props: {
  readonly id: string;
  readonly title: string;
  readonly countLabel: string;
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly children: ReactNode;
}): ReactElement {
  const { open } = props;
  return (
    <div
      className="send-sec"
      data-section={props.id}
      data-open={open ? "true" : "false"}
    >
      <button
        type="button"
        className="send-sec-hd send-sec-toggle"
        aria-expanded={open}
        onClick={props.onToggle}
      >
        <span className="send-sec-left">
          <ChevronRight
            size={13}
            className="send-sec-chev"
            aria-hidden="true"
          />
          <span className="send-sec-title">{props.title}</span>
        </span>
        <span className="send-sec-count">{props.countLabel}</span>
      </button>
      <div
        className="send-sec-fold"
        aria-hidden={!open || undefined}
        inert={!open || undefined}
      >
        <div className="send-sec-fold-inner">
          <div className="send-sec-panel">{props.children}</div>
        </div>
      </div>
    </div>
  );
}

function AnswerRows(props: {
  readonly inputs: SendQueueView["filledInputs"];
}): ReactElement {
  const { inputMeta } = useOverlayContext().state;
  return (
    <div className="send-list">
      {props.inputs.map(([key, value]) => {
        const entry = formatInputEntry(
          key,
          value,
          inputMeta.get(key) ?? inputMeta.get(cleanInputKey(key)),
        );
        return (
          <div key={key} className="send-input-row">
            <span className="send-input-label">{entry.label}</span>
            <span className="send-input-val">{entry.display}</span>
          </div>
        );
      })}
    </div>
  );
}

const countOf = (count: number, noun: string): string =>
  count === 1 ? `1 ${noun}` : `${count} ${noun}s`;

function formatThreadsCount(threads: SendQueueView["threads"]): string {
  const included = threads.filter((t) => t.thread.includeInReview).length;
  return included === threads.length
    ? `${included} included`
    : `${included} of ${threads.length} included`;
}

/** Titles for the route headings, or null when one route needs no grouping. */
function resolveRouteTitles(
  view: SendQueueView,
): ReadonlyMap<string, string> | null {
  const routeCount = countDistinctItemRoutes(
    view.notes.map((entry) => entry.note),
    [...view.threads, ...view.resolvedThreads].map((entry) => entry.thread),
  );
  return routeCount >= 2 ? collectDocumentRouteTitles() : null;
}

export function SendQueueSections(props: {
  readonly view: SendQueueView;
}): ReactElement | null {
  const { view } = props;
  const { notes, threads, resolvedThreads, filledInputs } = view;
  const { openIds, toggle } = useDisclosureSet();
  const disclosure = (id: string) => ({
    id,
    open: openIds.has(id),
    onToggle: () => toggle(id),
  });
  const notesListRef = useRef<HTMLDivElement | null>(null);
  useSendNotesMotion(notesListRef, notes.map(({ note }) => note.id).join("\0"));
  if (!view.hasListItems) {
    return view.hasOtherPayload ? null : (
      <div className="send-empty">
        <span className="send-empty-title">Nothing to send yet</span>
      </div>
    );
  }
  const routeTitles = resolveRouteTitles(view);
  return (
    <>
      {notes.length > 0 && (
        <SendSection
          {...disclosure("notes")}
          title="Notes"
          countLabel={countOf(notes.length, "note")}
        >
          <SendList
            items={notes}
            routeTitles={routeTitles}
            listRef={notesListRef}
            getRoute={(entry) => entry.note.anchor.route}
            renderItem={({ note, num }) => (
              <SendNoteRow key={note.id} note={note} num={num} />
            )}
          />
        </SendSection>
      )}
      {threads.length > 0 && (
        <SendSection
          {...disclosure("threads")}
          title="Threads"
          countLabel={formatThreadsCount(threads)}
        >
          <SendList
            items={threads}
            routeTitles={routeTitles}
            getRoute={(entry) => entry.thread.anchor.route}
            renderItem={({ thread, num }) => (
              <SendThreadRow key={thread.id} thread={thread} num={num} />
            )}
          />
        </SendSection>
      )}
      {resolvedThreads.length > 0 && (
        <SendSection
          {...disclosure("resolved")}
          title="Resolved"
          countLabel={`${resolvedThreads.length}`}
        >
          <div className="send-list">
            {resolvedThreads.map(({ thread, num }) => (
              <SendThreadRow
                key={thread.id}
                thread={thread}
                num={num}
                resolvedOnly
              />
            ))}
          </div>
        </SendSection>
      )}
      {filledInputs.length > 0 && (
        <SendSection
          {...disclosure("answers")}
          title="Answers"
          countLabel={countOf(filledInputs.length, "answer")}
        >
          <AnswerRows inputs={filledInputs} />
        </SendSection>
      )}
    </>
  );
}
