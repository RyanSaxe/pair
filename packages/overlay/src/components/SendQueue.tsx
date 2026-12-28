/**
 * Collapsible queue sections (Notes, Threads, Resolved, Answers) listing what
 * the next send includes, grouped by route when comments span several pages.
 */
import {
  type ReactElement,
  type ReactNode,
  type RefObject,
  useRef,
  useState,
} from "react";
import { Check, ChevronRight, Pencil, Plus, Trash2 } from "lucide-react";
import type {
  Attachment,
  Note,
  Submission,
  Thread,
} from "@ryansaxe/pair-protocol/overlay-types";
import { formatAnchorLabel } from "../anchors.ts";
import { useDisclosureSet } from "../hooks/useDomPrimitives.ts";
import { useSendNotesMotion } from "../hooks/listMotion.ts";
import { renderBlockMarkdown, renderInlineMarkdown } from "../lib/markdown.tsx";
import { useOverlayContext } from "../OverlayContext.tsx";
import { countDistinctItemRoutes, groupItemsByRoute } from "../route.ts";
import {
  findNoteOutcome,
  OUTCOME_DOT_CLASS,
  OUTCOME_LABEL,
} from "../store/anchorReveal.ts";
import {
  collectDocumentRouteTitles,
  resolveRouteDisplayTitle,
  cleanInputKey,
  formatInputEntry,
  type SendQueueView,
} from "../store/presentation.ts";
import { AttachmentStrip } from "./AttachmentStrip.tsx";
import { Fold, IconButton } from "./OverlayControls.tsx";
import { HoverActionButton, SwipeRow } from "./SwipeRow.tsx";

function SendList<T>(props: {
  readonly items: readonly T[];
  readonly routeTitles: ReadonlyMap<string, string> | null;
  readonly listRef?: RefObject<HTMLDivElement | null>;
  readonly getRoute: (item: T) => string | undefined;
  readonly renderItem: (item: T) => ReactElement;
}): ReactElement {
  const { items, routeTitles, renderItem } = props;
  return (
    <div ref={props.listRef} className="send-list ov-col">
      {routeTitles
        ? groupItemsByRoute(items, props.getRoute).map((group) => (
            <div key={group.route} className="send-route-group ov-col">
              <div className="send-route-hd ov-truncate ov-fg-3">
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
      className={props.className ?? "send-row ov-gap-8"}
      data-send-note-id={props.noteId}
    >
      <span className="sh-num ov-num ov-fixed">{props.num}</span>
      <button
        type="button"
        className="send-row-main ov-col ov-fill ov-gap-2"
        onClick={props.onSelect}
      >
        <span className="ov-row ov-min0 ov-gap-6">
          <span className="send-row-text ov-truncate ov-min0 ov-fg">
            {props.text || anchorLabel}
          </span>
          {props.tag}
        </span>
        {showSub && (
          <span className="send-row-sub ov-truncate ov-fg-3">
            {anchorLabel}
          </span>
        )}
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
  const openNote = (): void => actions.openItem("note", note.id);
  const deleteNote = (): void => runtime.deleteNote(note.id);
  return (
    <SwipeRow
      rowId={`send-note:${note.id}`}
      layout="inline"
      dataAttrs={{ "data-send-note-id": note.id }}
      actions={[
        {
          key: "delete",
          label: "Delete",
          ariaLabel: "Delete note",
          tone: "danger",
          icon: <Trash2 size={14} />,
          onAction: deleteNote,
        },
      ]}
      onFullSwipe={deleteNote}
      hoverActions={
        <>
          <HoverActionButton
            label="Edit note"
            tip="Edit"
            icon={<Pencil size={13} />}
            onClick={openNote}
          />
          <HoverActionButton
            label="Delete note"
            tip="Delete"
            icon={<Trash2 size={13} />}
            danger
            onClick={deleteNote}
          />
        </>
      }
    >
      <SendRow
        num={props.num}
        text={note.text}
        anchor={note.anchor}
        tag={
          note.draft && (
            <span className="send-draft-tag ov-fixed ov-fg-2">Draft</span>
          )
        }
        extra={
          <AttachmentStrip
            attachments={note.attachments}
            apiBase={config.apiBase}
            variant="compact"
            fileIconSize={12}
          />
        }
        onSelect={openNote}
      />
    </SwipeRow>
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
      className={`send-row ov-gap-8 ask${included ? "" : " excluded"}`}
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
      className="send-sec ov-col"
      data-section={props.id}
      data-open={open ? "true" : "false"}
    >
      <button
        type="button"
        className="send-sec-hd ov-split ov-fg-2 ov-gap-8 send-sec-toggle ov-block"
        aria-expanded={open}
        onClick={props.onToggle}
      >
        <span className="ov-inline ov-min0 ov-gap-6">
          <ChevronRight
            size={13}
            className="send-sec-chev ov-fixed ov-fg-3"
            aria-hidden="true"
          />
          <span className="send-sec-title ov-fg">{props.title}</span>
        </span>
        <span className="send-sec-count ov-num ov-fixed ov-fg-3">
          {props.countLabel}
        </span>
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
    <div className="send-list ov-col">
      {props.inputs.map(([key, value]) => {
        const entry = formatInputEntry(
          key,
          value,
          inputMeta.get(key) ?? inputMeta.get(cleanInputKey(key)),
        );
        return (
          <div key={key} className="send-input-row ov-col ov-gap-2">
            <span className="send-input-label ov-fg-2">{entry.label}</span>
            <span className="send-input-val ov-fg">{entry.display}</span>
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
}): ReactElement {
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
  const routeTitles = resolveRouteTitles(view);
  const showEmpty = !view.hasListItems && !view.hasOtherPayload;
  return (
    <>
      <Fold
        className="send-sec-wrap-fold"
        innerClassName="send-sec-wrap-fold-inner"
        open={notes.length > 0}
        exitMs={220}
      >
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
      </Fold>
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
          <div className="send-list ov-col">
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
      <Fold
        className="send-sec-wrap-fold"
        innerClassName="send-sec-wrap-fold-inner"
        open={showEmpty}
      >
        <div className="send-empty ov-col ov-fg-3 ov-gap-2">
          <span className="send-empty-title ov-fg-2">Nothing to send yet</span>
        </div>
      </Fold>
    </>
  );
}

export function SubmittedNoteView(props: {
  readonly note: Note;
  readonly submissions: readonly Submission[];
  readonly readOnlyNotes: boolean;
  readonly apiBase: string;
  readonly onPreviewAttachment: (att: Attachment, editable: boolean) => void;
  readonly onDeleteNote: () => void;
}): ReactElement {
  const { note, submissions, readOnlyNotes, apiBase } = props;
  const [origOpen, setOrigOpen] = useState(false);
  const outcome = findNoteOutcome(note.id, submissions);
  let footerLabel = "Sent in review";
  if (outcome) footerLabel = "Addressed in latest update";
  else if (readOnlyNotes) footerLabel = "Read-only snapshot";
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
          <div
            className="orig-note-fold ov-fg-2"
            data-open={origOpen ? "true" : "false"}
          >
            <button
              type="button"
              className="orig-note-toggle ov-inline ov-gap-4"
              aria-expanded={origOpen}
              onClick={() => setOrigOpen((prev) => !prev)}
            >
              <ChevronRight
                size={12}
                className="orig-note-chev"
                aria-hidden="true"
              />
              <span>Original note</span>
            </button>
            <Fold
              className="orig-note-body-fold"
              innerClassName="orig-note-body-inner"
              open={origOpen}
            >
              <div className="orig-note-content ov-fg">
                {renderBlockMarkdown(note.text)}
              </div>
            </Fold>
          </div>
        </>
      ) : (
        <div className="orig-note-content ov-fg">
          {renderBlockMarkdown(note.text)}
        </div>
      )}
      <AttachmentStrip
        attachments={note.attachments}
        apiBase={apiBase}
        className="sh-atts ov-row ov-gap-6"
        itemClassName="sh-att"
        onPreviewAttachment={(att) => props.onPreviewAttachment(att, false)}
      />
      <div className="submitted-note-ft ov-split ov-fg-3 ov-gap-8">
        <span>{footerLabel}</span>
        {!readOnlyNotes && (
          <button
            type="button"
            className="btn-link ov-inline ov-fg-2 ov-gap-4 danger"
            onClick={props.onDeleteNote}
          >
            Remove
          </button>
        )}
      </div>
    </div>
  );
}
