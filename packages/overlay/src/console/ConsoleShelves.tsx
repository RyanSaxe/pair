/**
 * Stacked console shelves: past revision, agent reply, and status notices.
 */
import type { ReactElement } from "react";
import { ArrowUpRight, ChevronLeft, ChevronRight, X } from "lucide-react";
import { useTrackedShelfSlots } from "../hooks/useConsoleLifecycle.ts";
import type { PastRevisionConsoleInfo } from "../store/presentation.ts";
import type { ReplyShelfData } from "./consoleMachine.ts";
import {
  DrainRail,
  FoldShelf,
  StatusActionButtons,
  type ConsoleItemActions,
} from "./consoleParts.tsx";
import type { StatusShelfItem } from "./statusTypes.ts";

function ShelfRow(props: {
  readonly item: StatusShelfItem;
  readonly actions: ConsoleItemActions;
}): ReactElement {
  const { item } = props;
  return (
    <div className="tec-shelf ov-split ov-fixed ov-gap-8" data-tone={item.tone}>
      <div className="tec-left ov-row ov-min0 ov-gap-8">
        <span
          className={
            item.busy ? "tec-dot ov-fixed is-busy" : "tec-dot ov-fixed"
          }
          data-tone={item.tone}
          aria-hidden="true"
        />
        <span className="tec-shelf-title ov-truncate ov-fg">{item.text}</span>
      </div>
      <div className="tec-actions ov-inline ov-fixed">
        <StatusActionButtons item={item} actions={props.actions} />
      </div>
      {item.drainDurationMs ? <DrainRail item={item} /> : null}
    </div>
  );
}

function RevisionStep(props: {
  readonly label: string;
  readonly href?: string | null;
  readonly icon: ReactElement;
  readonly onStatusAction: ConsoleItemActions["onStatusAction"];
}): ReactElement {
  const { href, onStatusAction } = props;
  return (
    <button
      type="button"
      className="tec-rev-step ov-glyph ov-fg-2"
      aria-label={props.label}
      disabled={!href}
      onClick={() => href && onStatusAction({ kind: "navigate_href", href })}
    >
      {props.icon}
    </button>
  );
}

function PastRevisionShelf(props: {
  readonly info: PastRevisionConsoleInfo;
  readonly solo: boolean;
  readonly onStatusAction: ConsoleItemActions["onStatusAction"];
}): ReactElement {
  const { info, solo, onStatusAction } = props;
  return (
    <div
      className={`tec-shelf ov-split ov-fixed ov-gap-8${solo ? " is-solo" : ""}`}
      data-tone="warn"
      data-past-revision="true"
    >
      <div className="tec-left ov-row ov-min0 ov-gap-6">
        <span
          className="tec-dot ov-fixed"
          data-tone="warn"
          aria-hidden="true"
        />
        <div className="ov-inline ov-fixed ov-gap-2">
          <RevisionStep
            label="Older version"
            href={info.prevHref}
            icon={<ChevronLeft size={14} aria-hidden="true" />}
            onStatusAction={onStatusAction}
          />
          <span className="tec-rev-label ov-num ov-nowrap ov-fg">
            v{info.currentRevision} of {info.latestRevision}
          </span>
          <RevisionStep
            label="Newer version"
            href={info.nextHref}
            icon={<ChevronRight size={14} aria-hidden="true" />}
            onStatusAction={onStatusAction}
          />
        </div>
        <span className="tec-rev-ro ov-truncate ov-fg-2">· Read only</span>
      </div>
      <div className="tec-actions ov-inline ov-fixed">
        <button
          type="button"
          className="tec-chip ov-center ov-fixed ov-nowrap ov-fg ov-gap-4 is-warn tec-rev-latest ov-num"
          aria-label={`Open latest v${info.latestRevision}`}
          onClick={() =>
            onStatusAction({ kind: "navigate_href", href: info.latestHref })
          }
        >
          <span>v{info.latestRevision}</span>
          <ArrowUpRight size={12} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

function SecondaryReplyShelf(props: {
  readonly reply: ReplyShelfData;
  readonly onStatusAction: ConsoleItemActions["onStatusAction"];
  readonly onDismiss: () => void;
}): ReactElement {
  const cleanLabel = props.reply.label.replace(/\s*↗\s*$/, "").trim();
  return (
    <div
      className="tec-shelf ov-split ov-fixed ov-gap-8"
      data-tone="accent"
      data-reply-shelf="true"
    >
      <div className="tec-left ov-row ov-min0 ov-gap-8">
        <span
          className="tec-dot ov-fixed"
          data-tone="accent"
          aria-hidden="true"
        />
        <span className="tec-shelf-title ov-truncate ov-fg">Agent replied</span>
      </div>
      <div className="tec-actions ov-inline ov-fixed">
        <div className="tec-fused-pill ov-inline" data-tone="accent">
          <button
            type="button"
            className="tec-fused-main ov-inline ov-nowrap ov-gap-4"
            onClick={() => props.onStatusAction(props.reply.action)}
          >
            <span>{cleanLabel}</span>
            <ArrowUpRight size={12} aria-hidden="true" />
          </button>
          <span className="tec-fused-sep ov-fixed" aria-hidden="true" />
          <button
            type="button"
            className="tec-fused-close ov-glyph"
            aria-label="Dismiss reply notice"
            onClick={props.onDismiss}
          >
            <X size={12} aria-hidden="true" />
          </button>
        </div>
      </div>
    </div>
  );
}

export function ConsoleShelves(props: {
  readonly hasPrimary: boolean;
  readonly shelves: readonly StatusShelfItem[];
  readonly pastRevision: PastRevisionConsoleInfo | null;
  readonly replyShelf: ReplyShelfData | null;
  readonly onDismissReply: (key: string) => void;
  readonly actions: ConsoleItemActions;
}): ReactElement {
  const { slots, activeByKey, prune } = useTrackedShelfSlots(props.shelves);
  return (
    <>
      <FoldShelf
        value={props.pastRevision}
        render={(info) => (
          <PastRevisionShelf
            info={info}
            solo={!props.hasPrimary}
            onStatusAction={props.actions.onStatusAction}
          />
        )}
      />
      <FoldShelf
        value={props.replyShelf}
        render={(reply) => (
          <SecondaryReplyShelf
            reply={reply}
            onStatusAction={props.actions.onStatusAction}
            onDismiss={() => props.onDismissReply(reply.key)}
          />
        )}
      />
      {slots.map((slot) => (
        <FoldShelf
          key={slot.key}
          value={activeByKey.get(slot.key) ?? null}
          animateOnMount={slot.animateOnMount}
          onExited={() => prune(slot.key)}
          render={(item) => <ShelfRow item={item} actions={props.actions} />}
        />
      ))}
    </>
  );
}
