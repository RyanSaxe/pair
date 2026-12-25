/**
 * The tucked dock's grip: up to four live count chips, or a quiet chevron.
 */
import { Fragment, type MouseEvent, type ReactElement } from "react";
import {
  Bell,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  LayoutGrid,
  MessageSquare,
  Minus,
  Send,
} from "lucide-react";
import type { DockActionConfig } from "@ryansaxe/pair-protocol/overlay-types";
import { formatSendBadgeCount } from "../store/reviewHelpers.ts";
import type { DockEdgeFlush } from "./dockGeometry.ts";
import type { DockOrientation } from "./dockSlots.ts";
import { formatHostBadge, HostActionIcon } from "./hostActionIcon.tsx";

const MAX_SUMMARY_CHIPS = 4;

const COUNT_ICONS = {
  hubs: LayoutGrid,
  bell: Bell,
  send: Send,
  comments: MessageSquare,
} as const;

interface DockSummaryChip {
  readonly id: string;
  readonly icon: keyof typeof COUNT_ICONS | { host: DockActionConfig["icon"] };
  readonly badge: string;
  readonly label: string;
  readonly tone: "accent" | "send" | "muted";
}

type SummaryCount = Omit<DockSummaryChip, "badge" | "label"> & {
  readonly badge: string | undefined;
  readonly noun: string;
};

const countChip = (
  icon: keyof typeof COUNT_ICONS,
  value: number,
  rest: Pick<SummaryCount, "noun" | "tone">,
): SummaryCount => ({
  id: icon,
  icon,
  badge: formatSendBadgeCount(value),
  ...rest,
});

export function buildDockSummaryChips(opts: {
  readonly dockActions?: readonly DockActionConfig[];
  readonly hubsUpdateCount: number;
  readonly unreadCount: number;
  readonly reviewCount: number;
  readonly pageCommentCount: number;
}): readonly DockSummaryChip[] {
  const hostChips = (opts.dockActions ?? []).map((action): SummaryCount => ({
    id: `host:${action.id}`,
    icon: { host: action.icon },
    badge: formatHostBadge(action.badge),
    noun: action.label.toLowerCase(),
    tone: "accent",
  }));
  return [
    ...hostChips,
    countChip("hubs", opts.hubsUpdateCount, {
      noun: "hub updates",
      tone: "accent",
    }),
    countChip("bell", opts.unreadCount, { noun: "unread", tone: "accent" }),
    countChip("send", opts.reviewCount, { noun: "to send", tone: "send" }),
    countChip("comments", opts.pageCommentCount, {
      noun: "comments",
      tone: "muted",
    }),
  ]
    .flatMap(({ badge, noun, ...chip }) =>
      badge && badge !== "0"
        ? [{ ...chip, badge, label: `${badge} ${noun}` }]
        : [],
    )
    .slice(0, MAX_SUMMARY_CHIPS);
}

export const buildDockSummaryKey = (
  chips: readonly DockSummaryChip[],
): string =>
  chips.length === 0
    ? "quiet"
    : chips.map((c) => `${c.id}:${c.badge}`).join("|");

function SummaryIcon(props: {
  readonly icon: DockSummaryChip["icon"];
}): ReactElement {
  const { icon } = props;
  if (typeof icon === "object") {
    return <HostActionIcon icon={icon.host} size={11} />;
  }
  const Icon = COUNT_ICONS[icon];
  return <Icon size={11} aria-hidden="true" />;
}

function QuietChevron(props: {
  readonly orientation: DockOrientation;
  readonly edgeFlush: DockEdgeFlush;
}): ReactElement {
  const { orientation, edgeFlush } = props;
  let Chevron = edgeFlush === "left" ? ChevronRight : ChevronLeft;
  if (orientation === "horizontal") {
    Chevron = edgeFlush === "top" ? ChevronDown : ChevronUp;
  }
  return (
    <span className="dock-quiet-chev ov-center ov-fg-3" aria-hidden="true">
      <Chevron size={13} aria-hidden="true" />
    </span>
  );
}

function TuckedSummary(props: {
  readonly orientation: DockOrientation;
  readonly edgeFlush: DockEdgeFlush;
  readonly chips: readonly DockSummaryChip[];
}): ReactElement {
  const { orientation, edgeFlush, chips } = props;
  if (chips.length === 0) {
    return <QuietChevron orientation={orientation} edgeFlush={edgeFlush} />;
  }
  if (orientation === "horizontal") {
    return (
      <span
        className="dock-summary-row ov-inline ov-min0 ov-nowrap ov-gap-8"
        aria-hidden="true"
      >
        {chips.map((chip) => (
          <span
            key={chip.id}
            className="dock-sum-chip ov-inline ov-num ov-fg-2"
            data-tone={chip.tone}
          >
            <SummaryIcon icon={chip.icon} />
            <span>{chip.badge}</span>
          </span>
        ))}
      </span>
    );
  }
  return (
    <>
      {chips.map((chip, idx) => (
        <Fragment key={chip.id}>
          {idx > 0 && <span className="dock-v-sep" aria-hidden="true" />}
          <span
            className="dock-v-chip ov-row ov-num ov-fg-2 ov-gap-2"
            data-tone={chip.tone}
            aria-hidden="true"
          >
            <SummaryIcon icon={chip.icon} />
            <span>{chip.badge}</span>
          </span>
        </Fragment>
      ))}
    </>
  );
}

export function DockGripButton(props: {
  readonly folded: boolean;
  readonly orientation: DockOrientation;
  readonly edgeFlush: DockEdgeFlush;
  readonly chips: readonly DockSummaryChip[];
  readonly onFoldClick: (e: MouseEvent<HTMLButtonElement>) => void;
}): ReactElement {
  const { folded, orientation, edgeFlush, chips } = props;
  const tabClass = orientation === "horizontal" ? "is-h-tab" : "is-v-tab";
  const summary = chips.map((c) => c.label).join(", ");
  const expandLabel = summary ? `Expand tools (${summary})` : "Expand tools";
  return (
    <button
      type="button"
      className={folded ? `pill grip ${tabClass}` : "pill grip"}
      data-tip={folded ? "Expand tools · H" : "Minimize tools · H"}
      aria-label={folded ? expandLabel : "Minimize tools"}
      onMouseDown={(event) => event.preventDefault()}
      onClick={props.onFoldClick}
    >
      {folded ? (
        <TuckedSummary
          orientation={orientation}
          edgeFlush={edgeFlush}
          chips={chips}
        />
      ) : (
        <span className="ic">
          <Minus size={14} aria-hidden="true" />
        </span>
      )}
    </button>
  );
}
