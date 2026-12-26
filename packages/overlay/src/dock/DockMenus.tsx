import {
  Fragment,
  type MouseEvent,
  type ReactElement,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  useRef,
} from "react";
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
  Sparkles,
  X,
} from "lucide-react";
import type { DockActionConfig } from "@ryansaxe/pair-protocol/overlay-types";
import { formatSendBadgeCount } from "../store/presentation.ts";
import {
  type DockEdgeFlush,
  resolveDockEdgeFlushState,
  resolveDockPlacement,
  resolveDockTargetCoord,
  settledDockSize,
  type SettledExpandedSizes,
  computeOverflowMenuPosition,
  formatShortcutBadge,
} from "./dockGeometry.ts";
import {
  type DockOrientation,
  dockEdgeMargin,
  edgeOfSlot,
  type DockCoord,
  type DockSize,
  type DockSlot,
  type FrameSeamSnapshot,
  computeDockSelectionPillPlacement,
} from "./dockSlots.ts";
import {
  formatHostBadge,
  HostActionIcon,
  type DockOverflowItem,
} from "./dockItems.tsx";
import {
  MOTION_MENU_EXIT_MS,
  useFoldPresence,
} from "../hooks/surfaceMotion.ts";
import { useOverflowMenuLifecycle } from "../hooks/useDockLifecycle.ts";
import { useVisualViewport, type SafeInsets } from "../viewport.ts";
import type { DockDragSession } from "./dockMachine.ts";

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
  readonly tone: "accent" | "warn" | "send" | "muted";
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
  readonly bellHasWarning?: boolean;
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
    countChip("bell", opts.unreadCount, {
      noun: opts.bellHasWarning ? "needs retry" : "unread",
      tone: opts.bellHasWarning ? "warn" : "accent",
    }),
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

export function DockOverflowMenu(props: {
  readonly open: boolean;
  readonly active: boolean;
  readonly items: readonly DockOverflowItem[];
  readonly slot: DockSlot;
  readonly coord: DockCoord;
  readonly size: DockSize;
  readonly safe: SafeInsets;
  readonly triggerRef: RefObject<HTMLButtonElement | null>;
  readonly onClose: () => void;
}): ReactElement {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const measured = useOverflowMenuLifecycle({
    active: props.active,
    menuRef,
    triggerRef: props.triggerRef,
    itemCount: props.items.length,
    onClose: props.onClose,
  });
  const pos = computeOverflowMenuPosition({
    slot: props.slot,
    coord: props.coord,
    dockSize: props.size,
    menuSize: { w: measured.menuW, h: measured.menuH },
    viewport: { w: measured.vw, h: measured.vh },
    safe: props.safe,
    edge: dockEdgeMargin(measured.vw),
    triggerTop: measured.triggerTop,
  });

  return (
    <div
      ref={menuRef}
      className="dock-overflow-menu ov-col ov-gap-2 ink"
      data-side={edgeOfSlot(props.slot)}
      data-open={props.open ? "true" : "false"}
      aria-hidden={!props.open || undefined}
      inert={!props.open || undefined}
      role="menu"
      aria-label="More dock actions"
      style={pos}
    >
      {props.items.map((item) => (
        <button
          key={item.id}
          type="button"
          role="menuitem"
          className={`dock-overflow-item ov-row ov-block ov-fg${item.active ? " on" : ""}`}
          data-act={item.id}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            props.onClose();
            item.onClick();
          }}
        >
          <span className="ic" aria-hidden="true">
            {item.icon}
          </span>
          <span className="ov-truncate ov-fill">{item.label}</span>
          {item.badge && (
            <span
              className="dock-overflow-badge ov-glyph ov-num"
              aria-hidden="true"
            >
              {item.badge}
            </span>
          )}
          {item.shortcut && (
            <kbd className="dock-overflow-kbd ov-fixed ov-fg-3">
              {formatShortcutBadge(item.shortcut)}
            </kbd>
          )}
        </button>
      ))}
    </div>
  );
}

const keepSelection = {
  onPointerDown: (event: ReactPointerEvent<HTMLButtonElement>): void => {
    if (event.pointerType === "mouse") event.preventDefault();
  },
  onMouseDown: (event: MouseEvent<HTMLButtonElement>): void =>
    event.preventDefault(),
};

export function DockSelectionPill(props: {
  readonly open?: boolean;
  readonly slot: DockSlot;
  readonly folded: boolean;
  readonly coord: DockCoord;
  readonly size: DockSize;
  readonly safe: SafeInsets;
  readonly readOnlyNotes?: boolean;
  readonly onChoose: (mode: "note" | "ask") => void;
  readonly onCancel?: () => void;
}): ReactElement {
  const isOpen = props.open !== false;
  const vp = useVisualViewport();
  const { style, direction } = computeDockSelectionPillPlacement({
    slot: props.slot,
    folded: props.folded,
    coord: props.coord,
    size: props.size,
    safe: props.safe,
    viewport: { w: vp.width, h: vp.height },
    kb: vp.keyboardOpen ? vp.kb : 0,
  });
  const choice = (
    mode: "note" | "ask",
    label: string,
    icon: ReactElement,
  ): ReactElement => (
    <>
      <button
        type="button"
        className="sel-dock-btn ov-inline ov-nowrap ov-fg ov-gap-6"
        data-act={`sel-${mode}`}
        {...keepSelection}
        onClick={() => props.onChoose(mode)}
      >
        <span className="ic">{icon}</span>
        <span className="lb">{label}</span>
      </button>
      <span className="sel-dock-sep ov-fixed" aria-hidden="true" />
    </>
  );

  return (
    <div
      className="sel-dock-pill ov-inline ov-gap-2 ink"
      role="toolbar"
      aria-label="Annotate selection"
      data-direction={direction}
      data-open={isOpen ? "true" : "false"}
      aria-hidden={!isOpen || undefined}
      inert={!isOpen || undefined}
      style={style}
    >
      {!props.readOnlyNotes &&
        choice("note", "Note", <MessageSquare size={14} />)}
      {choice("ask", "Ask", <Sparkles size={14} />)}
      <button
        type="button"
        className="sel-dock-x ov-glyph ov-fg-2"
        aria-label="Clear selection"
        {...keepSelection}
        onClick={props.onCancel}
      >
        <X size={15} />
      </button>
    </div>
  );
}

/** Outline of where the dock lands if the drag ends now. */
export function DockDragPreviewGhost(props: {
  readonly drag: DockDragSession;
  readonly seamSnapshot: FrameSeamSnapshot | null;
  readonly folded: boolean;
  readonly compact: boolean;
  readonly viewport: DockSize;
  readonly safe: SafeInsets;
  readonly settled: SettledExpandedSizes;
}): ReactElement | null {
  const { drag, folded, compact, seamSnapshot } = props;
  const seamEdge = seamSnapshot ? drag.previewSeamEdge : null;
  const active = drag.active && Boolean(seamEdge || drag.previewSlot);
  const ghostSpec = active
    ? (() => {
        const target = { seamEdge, effectiveSlot: drag.previewSlot ?? "rm" };
        const { orientation } = resolveDockPlacement(target);
        const size = settledDockSize(
          { orientation, folded, compact },
          props.settled,
        );
        const pos = resolveDockTargetCoord({
          ...target,
          seamSnapshot,
          size,
          viewport: props.viewport,
          safe: props.safe,
        });
        return {
          folded,
          edgeFlush: resolveDockEdgeFlushState({ ...target, dragging: false }),
          pos,
          size,
        };
      })()
    : null;
  const presence = useFoldPresence(ghostSpec, MOTION_MENU_EXIT_MS, {
    animateOnMount: true,
  });
  if (!presence.mounted || !presence.value) return null;
  const { value } = presence;
  return (
    <div
      className={value.folded ? "dock-snap-ghost is-min" : "dock-snap-ghost"}
      data-edge-flush={value.edgeFlush}
      data-open={presence.open ? "true" : "false"}
      aria-hidden="true"
      style={{
        left: value.pos.x,
        top: value.pos.y,
        width: value.size.w,
        height: value.size.h,
      }}
    />
  );
}
