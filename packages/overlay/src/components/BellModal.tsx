/**
 * Bell Inbox modal matching the Shadow DOM Command Sheet aesthetic:
 * - Updates tab: splits hub notifications into Here vs Elsewhere with Jump ↗
 *   links, Mark read actions, and a Focus mute toggle for Elsewhere updates.
 * - Threads tab: groups threads cleanly into Unread, Replying (Acknowledged),
 *   Waiting, and Resolved, expanding inline with real ThreadMessages +
 *   ReplyFrame and Composer controls.
 */
import type { ReactElement } from "react";
import { useRef, useState } from "react";
import {
  ArrowUpRight,
  Bell,
  BellOff,
  Check,
  ChevronDown,
  ChevronRight,
  RotateCcw,
  Sparkles,
  X,
} from "lucide-react";
import type { NotificationItem } from "@pair/protocol";
import type {
  Attachment,
  DeliveryReceipt,
  FeedbackState,
  Thread,
} from "@pair/protocol/overlay-types";
import { formatAnchorLabel } from "../anchors.ts";
import { useModalFocus } from "../hooks/useModalFocus.ts";
import { computeItemNumbers } from "../itemNumbers.ts";
import {
  groupThreadsByStatus,
  isOriginRelativeHref,
  threadPreviewText,
} from "../state/notifications.ts";
import type { WakeRetryRequest } from "../transport.ts";
import { Composer } from "./Composer.tsx";
import { ThreadMessages } from "./ThreadMessages.tsx";

export interface BellModalProps {
  artifactId: string;
  apiBase: string;
  theme?: "light" | "dark";
  feedback: FeedbackState;
  unreadThreadIds: ReadonlySet<string>;
  hereNotifications: readonly NotificationItem[];
  elsewhereNotifications: readonly NotificationItem[];
  notificationsLoaded: boolean;
  focusMute: boolean;
  onToggleFocusMute: () => void;
  onMarkNotificationRead: (id: string) => void;
  onJumpNotification: (item: NotificationItem) => void;
  onSelectThread: (threadId: string) => void;
  onMarkThreadRead: (threadId: string) => void;
  onResolveThread: (threadId: string, resolved: boolean) => void;
  onAgreeThread?: (threadId: string, messageId: string | null) => void;
  onReplyThread: (
    threadId: string,
    markdown: string,
    attachments: Attachment[],
  ) => void;
  onUploadFile: (file: File) => Promise<Attachment | null>;
  onPreviewAttachment: (att: Attachment) => void;
  onRetryWake?: (
    req: WakeRetryRequest,
  ) => Promise<DeliveryReceipt | undefined> | void;
  onClose: () => void;
}

type BellTab = "updates" | "threads";

const SCRIM_DISMISS_GUARD_MS = 250;

function formatRelativeAge(iso: string): string {
  const diffMs = Date.now() - Date.parse(iso);
  if (!Number.isFinite(diffMs) || diffMs < 60_000) return "just now";
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h`;
  return `${Math.floor(hrs / 24)}d`;
}

function resolveSafeNotificationHref(item: NotificationItem): string {
  if (isOriginRelativeHref(item.href)) return item.href;
  if (isOriginRelativeHref(item.fallbackHref)) return item.fallbackHref;
  return "/";
}

function NotificationRow(props: {
  item: NotificationItem;
  isHere: boolean;
  onMarkRead: (id: string) => void;
  onJump: (item: NotificationItem) => void;
}): ReactElement {
  const { item, isHere } = props;
  const safeHref = resolveSafeNotificationHref(item);

  return (
    <div
      className={item.unread ? "bell-row unread" : "bell-row"}
      data-notification-id={item.id}
    >
      <div className="bell-row-main">
        <div className="bell-row-title-line">
          {item.unread && (
            <span className="status-dot is-accent" aria-label="Unread" />
          )}
          <span className="cs-row-title">{item.title}</span>
          <span className="bell-age">{formatRelativeAge(item.createdAt)}</span>
        </div>
        <div className="cs-row-sub">{item.summary}</div>
      </div>
      <div className="bell-row-actions">
        {item.unread && (
          <button
            type="button"
            className="btn-link"
            onClick={() => props.onMarkRead(item.id)}
          >
            Mark read
          </button>
        )}
        {isHere ? (
          <button
            type="button"
            className="cs-jump-link strong"
            onClick={() => props.onJump(item)}
          >
            <span>Jump</span>
            <ArrowUpRight size={12} />
          </button>
        ) : (
          <a
            href={safeHref}
            className="cs-jump-link strong"
            onClick={() => {
              if (item.unread) props.onMarkRead(item.id);
            }}
          >
            <span>Jump</span>
            <ArrowUpRight size={12} />
          </a>
        )}
      </div>
    </div>
  );
}

function UpdatesSection(props: {
  label: string;
  items: readonly NotificationItem[];
  isHere: boolean;
  muted?: boolean;
  onMarkRead: (id: string) => void;
  onJump: (item: NotificationItem) => void;
}): ReactElement | null {
  if (props.items.length === 0) return null;
  return (
    <div className={props.muted ? "bell-sec is-muted" : "bell-sec"}>
      <div className="cs-group-label">
        <span>{props.label}</span>
        {props.muted && <span className="bell-muted-tag">Muted</span>}
      </div>
      {props.items.map((item) => (
        <NotificationRow
          key={item.id}
          item={item}
          isHere={props.isHere}
          onMarkRead={props.onMarkRead}
          onJump={props.onJump}
        />
      ))}
    </div>
  );
}

function UpdatesTabBody(props: {
  here: readonly NotificationItem[];
  elsewhere: readonly NotificationItem[];
  loaded: boolean;
  focusMute: boolean;
  onToggleFocusMute: () => void;
  onMarkRead: (id: string) => void;
  onJump: (item: NotificationItem) => void;
}): ReactElement {
  const hasAny = props.here.length > 0 || props.elsewhere.length > 0;
  return (
    <>
      <div className="bell-toolbar">
        <span className="cs-muted">
          {props.focusMute
            ? "Focus mode on · Elsewhere muted"
            : "Showing updates across all targets"}
        </span>
        <button
          type="button"
          className={props.focusMute ? "bell-focus-btn on" : "bell-focus-btn"}
          aria-pressed={props.focusMute}
          onClick={props.onToggleFocusMute}
        >
          {props.focusMute ? <BellOff size={12} /> : <Bell size={12} />}
          <span>Focus</span>
        </button>
      </div>
      {hasAny ? (
        <>
          <UpdatesSection
            label="Here"
            items={props.here}
            isHere
            onMarkRead={props.onMarkRead}
            onJump={props.onJump}
          />
          <UpdatesSection
            label="Elsewhere"
            items={props.elsewhere}
            isHere={false}
            muted={props.focusMute}
            onMarkRead={props.onMarkRead}
            onJump={props.onJump}
          />
        </>
      ) : (
        <div className="cs-empty">
          {props.loaded ? "No updates yet." : "Loading updates…"}
        </div>
      )}
    </>
  );
}

function BellThreadExpandedBody(props: {
  thread: Thread;
  apiBase: string;
  theme?: "light" | "dark";
  statusText?: string;
  onLocate: () => void;
  onResolve: () => void;
  onAgree?: (messageId: string | null) => void;
  onReply: (markdown: string, attachments: Attachment[]) => void;
  onUploadFile: (file: File) => Promise<Attachment | null>;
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
        onToggleAgree={
          props.onAgree
            ? (msgId): void => {
                const next = thread.agreedMessageId === msgId ? null : msgId;
                props.onAgree?.(next);
              }
            : undefined
        }
        onPreviewAttachment={props.onPreviewAttachment}
        onRetryWake={props.onRetryWake}
      />
      {thread.resolved ? (
        <div className="cs-item-ft">
          <span className="cs-muted">Resolved</span>
          <button type="button" className="btn-link" onClick={props.onResolve}>
            <RotateCcw size={12} />
            <span>Reopen</span>
          </button>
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
            void props.onUploadFile(file).then((att) => {
              if (att) setReplyAtts((prev) => [...prev, att]);
            });
          }}
          onRemoveAttachment={(id) =>
            setReplyAtts((prev) => prev.filter((a) => a.id !== id))
          }
          onPreviewAttachment={props.onPreviewAttachment}
          rightSlot={
            <button
              type="button"
              className="btn-link"
              onClick={props.onResolve}
            >
              <Check size={13} />
              <span>Resolve</span>
            </button>
          }
        />
      )}
    </div>
  );
}

function BellThreadRow(props: {
  thread: Thread;
  number: number;
  bucketLabel: string;
  isUnread: boolean;
  expanded: boolean;
  apiBase: string;
  theme?: "light" | "dark";
  statusText?: string;
  onToggleExpand: () => void;
  onLocate: () => void;
  onResolve: () => void;
  onAgree?: (messageId: string | null) => void;
  onReply: (markdown: string, attachments: Attachment[]) => void;
  onUploadFile: (file: File) => Promise<Attachment | null>;
  onPreviewAttachment: (att: Attachment) => void;
  onRetryWake?: (
    req: WakeRetryRequest,
  ) => Promise<DeliveryReceipt | undefined> | void;
}): ReactElement {
  const { thread, expanded } = props;
  const anchorLabel = formatAnchorLabel(thread.anchor);
  const title = anchorLabel.replaceAll(/^[“”]+|[“”]+$/g, "") || "Thread";
  const preview = threadPreviewText(thread, title);

  return (
    <div className={expanded ? "cs-row expanded" : "cs-row"}>
      <button
        type="button"
        className="cs-row-hd"
        aria-expanded={expanded}
        onClick={props.onToggleExpand}
      >
        <span className="cs-row-ic">
          {thread.resolved ? (
            <Check size={14} className="cs-ic ok" aria-hidden="true" />
          ) : (
            <Sparkles size={14} className="cs-ic ask" aria-hidden="true" />
          )}
        </span>
        <span className="cs-row-main">
          <span className="cs-row-title-line">
            <span className="cs-row-num">#{props.number}</span>
            <span className="cs-row-title">{title}</span>
          </span>
          {!expanded && <span className="cs-row-sub">{preview}</span>}
        </span>
        <span className="cs-row-meta">
          {props.isUnread && (
            <span className="status-dot is-accent" aria-label="Unread" />
          )}
          <span>{props.bucketLabel}</span>
          {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        </span>
      </button>
      {expanded && (
        <BellThreadExpandedBody
          thread={thread}
          apiBase={props.apiBase}
          theme={props.theme}
          statusText={props.statusText}
          onLocate={props.onLocate}
          onResolve={props.onResolve}
          onAgree={props.onAgree}
          onReply={props.onReply}
          onUploadFile={props.onUploadFile}
          onPreviewAttachment={props.onPreviewAttachment}
          onRetryWake={props.onRetryWake}
        />
      )}
    </div>
  );
}

interface ThreadBucketDef {
  readonly key: string;
  readonly title: string;
  readonly statusLabel: string;
  readonly threads: readonly Thread[];
}

function ThreadsTabBody(props: {
  bellProps: BellModalProps;
  expandedId: string | null;
  onToggleExpand: (thread: Thread) => void;
}): ReactElement {
  const { bellProps } = props;
  const groups = groupThreadsByStatus(
    bellProps.feedback.threads,
    bellProps.unreadThreadIds,
    bellProps.feedback.status?.targetId,
  );
  const numbers = computeItemNumbers(
    bellProps.feedback.notes,
    bellProps.feedback.threads,
    bellProps.feedback.artifactId,
  );
  const buckets: ThreadBucketDef[] = [
    {
      key: "unread",
      title: "Unread",
      statusLabel: "Unread",
      threads: groups.unread,
    },
    {
      key: "replying",
      title: "Replying",
      statusLabel: "Acknowledged",
      threads: groups.replying,
    },
    {
      key: "waiting",
      title: "Waiting",
      statusLabel: "Waiting",
      threads: groups.waiting,
    },
    {
      key: "replied",
      title: "Replied",
      statusLabel: "Replied",
      threads: groups.replied,
    },
    {
      key: "resolved",
      title: "Resolved",
      statusLabel: "Resolved",
      threads: groups.resolved,
    },
  ];
  const visibleBuckets = buckets.filter((b) => b.threads.length > 0);
  if (visibleBuckets.length === 0) {
    return <div className="cs-empty">No threads on this target yet.</div>;
  }

  return (
    <>
      {visibleBuckets.map((bucket) => (
        <div key={bucket.key} className="bell-sec">
          <div className="cs-group-label">
            <span>{bucket.title}</span>
            <span className="cs-tab-cnt">{bucket.threads.length}</span>
          </div>
          {bucket.threads.map((thread) => {
            const statusText =
              bellProps.feedback.status?.targetId === thread.id
                ? bellProps.feedback.status.text
                : undefined;
            return (
              <BellThreadRow
                key={thread.id}
                thread={thread}
                number={numbers.get(thread.id) ?? 1}
                bucketLabel={bucket.statusLabel}
                isUnread={bellProps.unreadThreadIds.has(thread.id)}
                expanded={props.expandedId === thread.id}
                apiBase={bellProps.apiBase}
                theme={bellProps.theme}
                statusText={statusText}
                onToggleExpand={() => props.onToggleExpand(thread)}
                onLocate={() => bellProps.onSelectThread(thread.id)}
                onResolve={() =>
                  bellProps.onResolveThread(thread.id, !thread.resolved)
                }
                onAgree={
                  bellProps.onAgreeThread
                    ? (msgId): void =>
                        bellProps.onAgreeThread?.(thread.id, msgId)
                    : undefined
                }
                onReply={(md, atts) =>
                  bellProps.onReplyThread(thread.id, md, atts)
                }
                onUploadFile={bellProps.onUploadFile}
                onPreviewAttachment={bellProps.onPreviewAttachment}
                onRetryWake={bellProps.onRetryWake}
              />
            );
          })}
        </div>
      ))}
    </>
  );
}

export function BellModal(props: BellModalProps): ReactElement {
  const [tab, setTab] = useState<BellTab>(() =>
    props.hereNotifications.length === 0 &&
    props.elsewhereNotifications.length === 0 &&
    props.feedback.threads.length > 0
      ? "threads"
      : "updates",
  );
  const [expandedThreadId, setExpandedThreadId] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const openedAtRef = useModalFocus(dialogRef, {
    autoFocus: true,
    restoreSelector: '[data-act="bell"]',
  });

  const updatesCount =
    props.hereNotifications.length + props.elsewhereNotifications.length;
  const threadsCount = props.feedback.threads.length;

  return (
    <div
      className="sheet-scrim"
      role="presentation"
      onClick={(e) => {
        if (
          e.target === e.currentTarget &&
          performance.now() - openedAtRef.current >= SCRIM_DISMISS_GUARD_MS
        ) {
          props.onClose();
        }
      }}
    >
      <dialog
        ref={dialogRef}
        open
        className="sheet bell-sheet"
        aria-modal="true"
        aria-label="Inbox and threads"
        tabIndex={-1}
      >
        <div className="bell-hd">
          <span className="bell-title">
            <Bell size={15} aria-hidden="true" />
            <span>Inbox</span>
          </span>
          <button
            type="button"
            className="icon-btn"
            aria-label="Close inbox"
            onClick={props.onClose}
          >
            <X size={15} />
          </button>
        </div>

        <div className="cs-tabs" role="tablist" aria-label="Inbox views">
          <button
            type="button"
            role="tab"
            className={tab === "updates" ? "cs-tab active" : "cs-tab"}
            aria-selected={tab === "updates"}
            onClick={() => setTab("updates")}
          >
            <span>Updates</span>
            <span className="cs-tab-cnt">{updatesCount}</span>
          </button>
          <button
            type="button"
            role="tab"
            className={tab === "threads" ? "cs-tab active" : "cs-tab"}
            aria-selected={tab === "threads"}
            onClick={() => setTab("threads")}
          >
            <span>Threads</span>
            <span className="cs-tab-cnt">{threadsCount}</span>
          </button>
        </div>

        <div className="cs-body">
          {tab === "updates" ? (
            <UpdatesTabBody
              here={props.hereNotifications}
              elsewhere={props.elsewhereNotifications}
              loaded={props.notificationsLoaded}
              focusMute={props.focusMute}
              onToggleFocusMute={props.onToggleFocusMute}
              onMarkRead={props.onMarkNotificationRead}
              onJump={props.onJumpNotification}
            />
          ) : (
            <ThreadsTabBody
              bellProps={props}
              expandedId={expandedThreadId}
              onToggleExpand={(thread) => {
                const opening = expandedThreadId !== thread.id;
                setExpandedThreadId(opening ? thread.id : null);
                if (opening && props.unreadThreadIds.has(thread.id)) {
                  props.onMarkThreadRead(thread.id);
                }
              }}
            />
          )}
        </div>
      </dialog>
    </div>
  );
}
