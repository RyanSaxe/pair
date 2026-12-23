/**
 * Collapsible default-closed queue sections (Notes, Threads, Answers) for
 * SendPopover, with plain count labels, route grouping when expanded across
 * multiple routes, item click-to-jump, note deletion, and thread inclusion
 * toggles.
 */
import type { ChangeEvent, ReactElement, ReactNode } from "react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  MOTION_EASE,
  MOTION_EXIT_MS,
  animateHighlightWash,
  animateOpenHeight,
  prefersReducedMotion,
} from "../hooks/useMotionPrimitives.ts";
import {
  Check,
  ChevronRight,
  Copy,
  Paperclip,
  Pencil,
  Plus,
  Trash2,
} from "lucide-react";
import type {
  Attachment,
  FeedbackState,
  InputDescriptor,
} from "@ryansaxe/pair-protocol/overlay-types";
import { cleanInputKey, formatInputEntry } from "../actions.ts";
import { formatAnchorLabel } from "../anchors.ts";
import { copyTextSafely } from "../clipboard.ts";
import {
  countDistinctItemRoutes,
  groupItemsByRoute,
  normalizeRoutePath,
} from "../route.ts";
import {
  formatAnswersCount,
  formatNotesCount,
  formatThreadsCount,
} from "../state/dockPriority.ts";
import { resolveRouteDisplayTitle } from "../state/syncHelpers.ts";
import { AttachmentStrip } from "./AttachmentStrip.tsx";

function readNavLinkLabel(link: Element): string {
  const spanText = link.querySelector("span")?.textContent;
  return (spanText ?? link.textContent ?? "").trim();
}

function collectDocumentRouteTitles(): Map<string, string> {
  const titles = new Map<string, string>();
  if (typeof document === "undefined") return titles;
  for (const link of document.querySelectorAll("nav a[href]")) {
    const href = link.getAttribute("href");
    const label = readNavLinkLabel(link);
    if (href && label && !titles.has(normalizeRoutePath(href))) {
      titles.set(normalizeRoutePath(href), label);
    }
  }
  if (typeof window === "undefined") return titles;
  const curRoute = normalizeRoutePath(window.location.pathname);
  const docTitle = document.title.split(" · ")[0]?.trim();
  if (docTitle && !titles.has(curRoute)) titles.set(curRoute, docTitle);
  return titles;
}

function NoteRowThumbs(props: {
  attachments: readonly Attachment[];
  apiBase: string;
}): ReactElement | null {
  return (
    <AttachmentStrip
      attachments={props.attachments}
      apiBase={props.apiBase}
      variant="compact"
      fileIconSize={12}
    />
  );
}

function SendNoteRow(props: {
  note: FeedbackState["notes"][number];
  num: number;
  apiBase: string;
  onSelectNote: (noteId: string) => void;
  onDeleteNote: (noteId: string) => void;
}): ReactElement {
  const { note, num } = props;
  const anchorLabel = formatAnchorLabel(note.anchor);
  const hasQuoteSub =
    note.text.trim().length > 0 && note.anchor.kind !== "page";
  return (
    <div className="send-row" data-send-note-id={note.id}>
      <span className="sh-num">{num}</span>
      <button
        type="button"
        className="send-row-main"
        onClick={() => props.onSelectNote(note.id)}
      >
        <span className="send-row-title-line">
          <span className="send-row-text">{note.text || anchorLabel}</span>
          {note.draft && <span className="send-draft-tag">Draft</span>}
        </span>
        {hasQuoteSub && <span className="send-row-sub">{anchorLabel}</span>}
        <NoteRowThumbs attachments={note.attachments} apiBase={props.apiBase} />
      </button>
      <button
        type="button"
        className="icon-btn danger"
        aria-label="Delete note"
        onClick={() => props.onDeleteNote(note.id)}
      >
        <Trash2 size={13} />
      </button>
    </div>
  );
}

function SendThreadRow(props: {
  thread: FeedbackState["threads"][number];
  num: number;
  onSelectThread?: (threadId: string) => void;
  onToggleThreadInclude: (threadId: string, include: boolean) => void;
}): ReactElement {
  const { thread, num } = props;
  const included = thread.includeInReview;
  const anchorLabel = formatAnchorLabel(thread.anchor);
  const firstMsg = thread.messages[0]?.markdown.trim() ?? "";
  const hasQuoteSub = firstMsg.length > 0 && thread.anchor.kind !== "page";
  return (
    <div className={included ? "send-row ask" : "send-row ask excluded"}>
      <span className="sh-num">{num}</span>
      <button
        type="button"
        className="send-row-main"
        onClick={() => props.onSelectThread?.(thread.id)}
      >
        <span className="send-row-title-line">
          <span className="send-row-text">{firstMsg || anchorLabel}</span>
        </span>
        {hasQuoteSub && <span className="send-row-sub">{anchorLabel}</span>}
      </button>
      <button
        type="button"
        className="icon-btn"
        aria-label={
          included ? "Exclude thread from review" : "Include thread in review"
        }
        onClick={() => props.onToggleThreadInclude(thread.id, !included)}
      >
        {included ? <Check size={13} /> : <Plus size={13} />}
      </button>
    </div>
  );
}

interface SendNoteRowSnap {
  readonly clone: HTMLElement;
  readonly height: number;
  readonly index: number;
}

interface PrevSendNoteSnap {
  readonly ids: Set<string>;
  readonly rows: Map<string, SendNoteRowSnap>;
}

function collapseDeletedNoteGhost(
  listEl: HTMLElement,
  info: SendNoteRowSnap,
): void {
  const { clone, height, index } = info;
  if (height <= 0 || typeof clone.animate !== "function") return;
  clone.removeAttribute("data-send-note-id");
  clone.setAttribute("data-send-note-ghost", "1");
  clone.setAttribute("aria-hidden", "true");
  clone.style.pointerEvents = "none";
  clone.style.overflow = "hidden";
  const rows = listEl.querySelectorAll<HTMLElement>("[data-send-note-id]");
  const before = rows[index] ?? null;
  if (before && before.parentNode) {
    before.parentNode.insertBefore(clone, before);
  } else {
    listEl.appendChild(clone);
  }
  const anim = clone.animate(
    [
      { height: `${height}px`, opacity: 1 },
      { height: "0px", paddingTop: "0px", paddingBottom: "0px", opacity: 0 },
    ],
    { duration: MOTION_EXIT_MS, easing: MOTION_EASE },
  );
  const cleanup = (): void => {
    if (clone.parentNode) clone.remove();
  };
  anim.addEventListener("finish", cleanup, { once: true });
  anim.addEventListener("cancel", cleanup, { once: true });
}

function snapshotNoteRows(listEl: HTMLElement): PrevSendNoteSnap {
  const ids = new Set<string>();
  const rows = new Map<string, SendNoteRowSnap>();
  Array.from(
    listEl.querySelectorAll<HTMLElement>("[data-send-note-id]"),
  ).forEach((el, index) => {
    const id = el.getAttribute("data-send-note-id");
    if (!id) return;
    ids.add(id);
    const clone = el.cloneNode(true);
    if (clone instanceof HTMLElement) {
      rows.set(id, { clone, height: el.getBoundingClientRect().height, index });
    }
  });
  return { ids, rows };
}

function animateSendNoteDiff(
  listEl: HTMLElement,
  prev: PrevSendNoteSnap,
  nextSnap: PrevSendNoteSnap,
): void {
  for (const [id, info] of prev.rows.entries()) {
    if (!nextSnap.ids.has(id)) collapseDeletedNoteGhost(listEl, info);
  }
  for (const el of listEl.querySelectorAll<HTMLElement>(
    "[data-send-note-id]",
  )) {
    const id = el.getAttribute("data-send-note-id");
    if (id && !prev.ids.has(id)) {
      animateOpenHeight(el, { durationMs: 200, translateY: -3 });
      animateHighlightWash(el, 800);
    }
  }
}

function useSendNotesMotion(
  listRef: React.RefObject<HTMLDivElement | null>,
  noteIdsKey: string,
): void {
  const prevRef = useRef<PrevSendNoteSnap | null>(null);

  useLayoutEffect(() => {
    const listEl = listRef.current;
    if (!listEl || noteIdsKey.length < 0) return;
    for (const ghost of listEl.querySelectorAll("[data-send-note-ghost]")) {
      ghost.remove();
    }
    const prev = prevRef.current;
    const nextSnap = snapshotNoteRows(listEl);
    if (prev && !prefersReducedMotion()) {
      animateSendNoteDiff(listEl, prev, nextSnap);
    }
    prevRef.current = nextSnap;
  }, [listRef, noteIdsKey]);
}

function SendNotesList(props: {
  notes: Array<{ note: FeedbackState["notes"][number]; num: number }>;
  apiBase: string;
  groupByRoute: boolean;
  routeTitles: ReadonlyMap<string, string>;
  onSelectNote: (noteId: string) => void;
  onDeleteNote: (noteId: string) => void;
}): ReactElement {
  const listRef = useRef<HTMLDivElement | null>(null);
  const noteIdsKey = props.notes.map(({ note }) => note.id).join("\0");
  useSendNotesMotion(listRef, noteIdsKey);
  if (!props.groupByRoute) {
    return (
      <div ref={listRef} className="send-list">
        {props.notes.map(({ note, num }) => (
          <SendNoteRow
            key={note.id}
            note={note}
            num={num}
            apiBase={props.apiBase}
            onSelectNote={props.onSelectNote}
            onDeleteNote={props.onDeleteNote}
          />
        ))}
      </div>
    );
  }
  const groups = groupItemsByRoute(
    props.notes,
    (entry) => entry.note.anchor.route,
  );
  return (
    <div ref={listRef} className="send-list">
      {groups.map((group) => (
        <div key={group.route} className="send-route-group">
          <div className="send-route-hd">
            {resolveRouteDisplayTitle(group.route, props.routeTitles)}
          </div>
          {group.items.map(({ note, num }) => (
            <SendNoteRow
              key={note.id}
              note={note}
              num={num}
              apiBase={props.apiBase}
              onSelectNote={props.onSelectNote}
              onDeleteNote={props.onDeleteNote}
            />
          ))}
        </div>
      ))}
    </div>
  );
}

function SendThreadsList(props: {
  threads: Array<{ thread: FeedbackState["threads"][number]; num: number }>;
  groupByRoute: boolean;
  routeTitles: ReadonlyMap<string, string>;
  onSelectThread?: (threadId: string) => void;
  onToggleThreadInclude: (threadId: string, include: boolean) => void;
}): ReactElement {
  if (!props.groupByRoute) {
    return (
      <div className="send-list">
        {props.threads.map(({ thread, num }) => (
          <SendThreadRow
            key={thread.id}
            thread={thread}
            num={num}
            onSelectThread={props.onSelectThread}
            onToggleThreadInclude={props.onToggleThreadInclude}
          />
        ))}
      </div>
    );
  }
  const groups = groupItemsByRoute(
    props.threads,
    (entry) => entry.thread.anchor.route,
  );
  return (
    <div className="send-list">
      {groups.map((group) => (
        <div key={group.route} className="send-route-group">
          <div className="send-route-hd">
            {resolveRouteDisplayTitle(group.route, props.routeTitles)}
          </div>
          {group.items.map(({ thread, num }) => (
            <SendThreadRow
              key={thread.id}
              thread={thread}
              num={num}
              onSelectThread={props.onSelectThread}
              onToggleThreadInclude={props.onToggleThreadInclude}
            />
          ))}
        </div>
      ))}
    </div>
  );
}

function CollapsibleSendSection(props: {
  id: string;
  title: string;
  countLabel: string;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}): ReactElement {
  return (
    <div
      className="send-sec"
      data-section={props.id}
      data-open={props.open ? "true" : "false"}
    >
      <button
        type="button"
        className="send-sec-hd send-sec-toggle"
        aria-expanded={props.open}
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
        aria-hidden={!props.open || undefined}
        inert={!props.open || undefined}
      >
        <div className="send-sec-fold-inner">
          <div className="send-sec-panel">{props.children}</div>
        </div>
      </div>
    </div>
  );
}

function SendResolvedThreadsList(props: {
  threads: Array<{ thread: FeedbackState["threads"][number]; num: number }>;
  onSelectThread?: (threadId: string) => void;
}): ReactElement {
  return (
    <div className="send-list">
      {props.threads.map(({ thread, num }) => {
        const anchorLabel = formatAnchorLabel(thread.anchor);
        const firstMsg = thread.messages[0]?.markdown.trim() ?? "";
        return (
          <div key={thread.id} className="send-row ask excluded">
            <span className="sh-num">{num}</span>
            <button
              type="button"
              className="send-row-main"
              onClick={() => props.onSelectThread?.(thread.id)}
            >
              <span className="send-row-title-line">
                <span className="send-row-text">{firstMsg || anchorLabel}</span>
              </span>
              {firstMsg.length > 0 && thread.anchor.kind !== "page" && (
                <span className="send-row-sub">{anchorLabel}</span>
              )}
            </button>
          </div>
        );
      })}
    </div>
  );
}

export function SendQueueSections(props: {
  notes: Array<{ note: FeedbackState["notes"][number]; num: number }>;
  threads: Array<{
    thread: FeedbackState["threads"][number];
    num: number;
  }>;
  resolvedThreads?: Array<{
    thread: FeedbackState["threads"][number];
    num: number;
  }>;
  filledInputs: Array<[string, unknown]>;
  apiBase: string;
  hasOtherPayload: boolean;
  inputMeta: ReadonlyMap<string, InputDescriptor>;
  onSelectNote: (noteId: string) => void;
  onSelectThread?: (threadId: string) => void;
  onDeleteNote: (noteId: string) => void;
  onToggleThreadInclude: (threadId: string, include: boolean) => void;
}): ReactElement | null {
  const [notesOpen, setNotesOpen] = useState(false);
  const [threadsOpen, setThreadsOpen] = useState(false);
  const [resolvedOpen, setResolvedOpen] = useState(false);
  const [answersOpen, setAnswersOpen] = useState(false);
  const resolvedThreads = props.resolvedThreads ?? [];
  const totalCount =
    props.notes.length +
    props.threads.length +
    resolvedThreads.length +
    props.filledInputs.length;

  if (totalCount === 0) {
    if (props.hasOtherPayload) return null;
    return (
      <div className="send-empty">
        <span className="send-empty-title">Nothing to send yet</span>
      </div>
    );
  }
  const allThreads = [...props.threads, ...resolvedThreads].map(
    (entry) => entry.thread,
  );
  const groupByRoute =
    countDistinctItemRoutes(
      props.notes.map((entry) => entry.note),
      allThreads,
    ) >= 2;
  const routeTitles = groupByRoute
    ? collectDocumentRouteTitles()
    : new Map<string, string>();
  const includedCount = props.threads.filter(
    (t) => t.thread.includeInReview,
  ).length;
  return (
    <>
      {props.notes.length > 0 && (
        <CollapsibleSendSection
          id="notes"
          title="Notes"
          countLabel={formatNotesCount(props.notes.length)}
          open={notesOpen}
          onToggle={() => setNotesOpen((prev) => !prev)}
        >
          <SendNotesList
            notes={props.notes}
            apiBase={props.apiBase}
            groupByRoute={groupByRoute}
            routeTitles={routeTitles}
            onSelectNote={props.onSelectNote}
            onDeleteNote={props.onDeleteNote}
          />
        </CollapsibleSendSection>
      )}

      {props.threads.length > 0 && (
        <CollapsibleSendSection
          id="threads"
          title="Threads"
          countLabel={formatThreadsCount(includedCount, props.threads.length)}
          open={threadsOpen}
          onToggle={() => setThreadsOpen((prev) => !prev)}
        >
          <SendThreadsList
            threads={props.threads}
            groupByRoute={groupByRoute}
            routeTitles={routeTitles}
            onSelectThread={props.onSelectThread}
            onToggleThreadInclude={props.onToggleThreadInclude}
          />
        </CollapsibleSendSection>
      )}

      {resolvedThreads.length > 0 && (
        <CollapsibleSendSection
          id="resolved"
          title="Resolved"
          countLabel={`${resolvedThreads.length}`}
          open={resolvedOpen}
          onToggle={() => setResolvedOpen((prev) => !prev)}
        >
          <SendResolvedThreadsList
            threads={resolvedThreads}
            onSelectThread={props.onSelectThread}
          />
        </CollapsibleSendSection>
      )}

      {props.filledInputs.length > 0 && (
        <CollapsibleSendSection
          id="answers"
          title="Answers"
          countLabel={formatAnswersCount(props.filledInputs.length)}
          open={answersOpen}
          onToggle={() => setAnswersOpen((prev) => !prev)}
        >
          <div className="send-list">
            {props.filledInputs.map(([key, value]) => {
              const meta =
                props.inputMeta.get(key) ??
                props.inputMeta.get(cleanInputKey(key));
              const entry = formatInputEntry(key, value, meta);
              return (
                <div key={key} className="send-input-row">
                  <span className="send-input-label">{entry.label}</span>
                  <span className="send-input-val">{entry.display}</span>
                </div>
              );
            })}
          </div>
        </CollapsibleSendSection>
      )}
    </>
  );
}

const SEND_COPY_CONFIRM_MS = 1500;

export function WakeCopyPromptButton(props: { prompt: string }): ReactElement {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);
  useEffect(() => {
    return (): void => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);
  return (
    <button
      type="button"
      className="inline-warn-btn"
      data-copied={copied ? "true" : undefined}
      onClick={() => {
        void copyTextSafely(props.prompt).then((ok) => {
          if (!ok) return;
          setCopied(true);
          if (timerRef.current !== null) window.clearTimeout(timerRef.current);
          timerRef.current = window.setTimeout(() => {
            timerRef.current = null;
            setCopied(false);
          }, SEND_COPY_CONFIRM_MS);
        });
      }}
    >
      {copied && <Check size={11} aria-hidden="true" />}
      <span>{copied ? "Copied" : "Copy prompt"}</span>
    </button>
  );
}

function OfflineCopyActionButton(props: { handoffText: string }): ReactElement {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);
  useEffect(() => {
    return (): void => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);
  return (
    <button
      type="button"
      className="btn lg primary send-submit-btn"
      data-copied={copied ? "true" : undefined}
      onClick={() => {
        void copyTextSafely(props.handoffText).then((ok) => {
          if (!ok) return;
          setCopied(true);
          if (timerRef.current !== null) window.clearTimeout(timerRef.current);
          timerRef.current = window.setTimeout(() => {
            timerRef.current = null;
            setCopied(false);
          }, SEND_COPY_CONFIRM_MS);
        });
      }}
    >
      {copied ? (
        <Check size={13} aria-hidden="true" />
      ) : (
        <Copy size={13} aria-hidden="true" />
      )}
      <span>{copied ? "Copied" : "Copy for agent"}</span>
    </button>
  );
}

export function SendFooterBar(props: {
  uploading: boolean;
  sending: boolean;
  canSend: boolean;
  isOffline: boolean;
  readOnlyNotes?: boolean;
  sendDisabledReason?: string;
  handoffText: string;
  onUploadFiles: (files: readonly File[]) => void;
  onOpenDraw?: () => void;
  onSubmit: () => void;
}): ReactElement {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const handleFileChange = (event: ChangeEvent<HTMLInputElement>): void => {
    const files = event.target.files ? Array.from(event.target.files) : [];
    if (files.length > 0) props.onUploadFiles(files);
    event.target.value = "";
  };
  return (
    <div className="send-ft">
      <input
        ref={fileInputRef}
        type="file"
        multiple
        hidden
        onChange={handleFileChange}
      />
      <div className="send-ft-tools">
        <button
          type="button"
          className="icon-btn"
          data-tip="Attach file"
          aria-label="Attach file"
          disabled={props.uploading}
          onClick={() => fileInputRef.current?.click()}
        >
          <Paperclip size={15} />
        </button>
        {props.onOpenDraw && !props.readOnlyNotes && (
          <button
            type="button"
            className="icon-btn"
            data-tip="Draw"
            aria-label="Draw"
            disabled={props.uploading || props.sending}
            onClick={props.onOpenDraw}
          >
            <Pencil size={15} />
          </button>
        )}
      </div>
      {props.isOffline ? (
        <OfflineCopyActionButton handoffText={props.handoffText} />
      ) : (
        <button
          type="button"
          className="btn lg primary send-submit-btn"
          disabled={!props.canSend}
          title={props.sendDisabledReason}
          onClick={props.onSubmit}
        >
          {props.sending ? "Sending…" : "Send to agent"}
        </button>
      )}
    </div>
  );
}
