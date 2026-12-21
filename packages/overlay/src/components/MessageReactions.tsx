import type { ReactElement, RefObject } from "react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Check, Search, SmilePlus } from "lucide-react";
import { useMenuDismiss } from "../hooks/useCommandSheetData.ts";
import {
  readQuickReactions,
  subscribeOverlayPrefs,
} from "../state/overlayPrefs.ts";
import {
  isCoarsePointer,
  readVisualBox,
  subscribeVisualViewport,
} from "../viewport.ts";
import { categories, recentEmojis, rememberEmoji } from "./emoji.ts";

interface ReactionProps {
  message: { id: string; reactions?: readonly string[] };
  onReaction: (messageId: string, emoji: string) => void;
}

function useQuickReactions(): readonly string[] {
  const [quick, setQuick] = useState<readonly string[]>(() =>
    readQuickReactions(),
  );
  useEffect(() => {
    const sync = (): void => setQuick(readQuickReactions());
    sync();
    return subscribeOverlayPrefs(sync);
  }, []);
  return quick;
}
export function Acknowledgment(): ReactElement {
  return (
    <div className="msg-ack">
      <Check size={12} aria-hidden="true" />
      <span>Acknowledged</span>
    </div>
  );
}

export function MessageReactions(props: ReactionProps): ReactElement {
  const [open, setOpen] = useState(false);
  const quickReactions = useQuickReactions();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = (restore: boolean): void => {
    setOpen((wasOpen) => {
      if (wasOpen && restore) {
        trigger.current?.focus({ preventScroll: true });
      }
      return false;
    });
  };
  useMenuDismiss(open, root, close);
  const toggle = (emoji: string): void => {
    close(open);
    props.onReaction(props.message.id, emoji);
  };
  const activeSet = new Set(props.message.reactions ?? []);
  const availableQuick = quickReactions.filter(
    (emoji) => !activeSet.has(emoji),
  );
  return (
    <div className="msg-reactions" ref={root}>
      {props.message.reactions?.map((emoji) => (
        <button
          type="button"
          key={emoji}
          className="reaction-chip"
          aria-pressed="true"
          aria-label={`Remove ${emoji} reaction`}
          onClick={() => toggle(emoji)}
        >
          {emoji}
        </button>
      ))}
      {availableQuick.map((emoji) => (
        <button
          type="button"
          key={emoji}
          className="reaction-quick"
          aria-pressed="false"
          aria-label={`React with ${emoji}`}
          onClick={() => toggle(emoji)}
        >
          {emoji}
        </button>
      ))}
      <button
        ref={trigger}
        type="button"
        className="reaction-trigger"
        aria-label="Add reaction"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <SmilePlus size={15} />
      </button>
      {open && (
        <EmojiPickerPopover
          selected={props.message.reactions}
          onPick={toggle}
          anchor={trigger}
        />
      )}
    </div>
  );
}

export function EmojiPickerPopover(props: {
  anchor: RefObject<HTMLButtonElement | null>;
  selected?: readonly string[];
  onPick: (emoji: string) => void;
}): ReactElement {
  const picker = useRef<HTMLDialogElement>(null);
  const [recent] = useState(recentEmojis);
  const [query, setQuery] = useState("");
  useLayoutEffect(() => {
    const panel = picker.current;
    const anchor = props.anchor.current;
    if (!panel || !anchor) return undefined;
    const showSafely = (): void => {
      try {
        if (typeof panel.showPopover === "function") panel.showPopover();
      } catch {
        // Fallback when Popover API is unavailable
      }
    };
    const hideSafely = (): void => {
      try {
        if (
          typeof panel.hidePopover === "function" &&
          panel.matches(":popover-open")
        ) {
          panel.hidePopover();
        }
      } catch {
        // Ignore already-closed popover
      }
    };
    showSafely();
    const position = (): void => {
      const box = readVisualBox();
      const rect = anchor.getBoundingClientRect();
      const maxH = Math.min(296, Math.max(160, box.height - 16));
      panel.style.maxHeight = `${maxH}px`;
      panel.style.maxWidth = `${Math.max(160, box.width - 16)}px`;
      const panelW = panel.offsetWidth;
      const panelH = Math.min(panel.offsetHeight, maxH);
      const maxLeft = box.left + box.width - 8 - panelW;
      const left = Math.max(
        box.left + 8,
        Math.min(rect.right - panelW, maxLeft),
      );
      const spaceBelow = box.top + box.height - 8 - (rect.bottom + 6);
      const spaceAbove = rect.top - 6 - (box.top + 8);
      const openBelow = spaceBelow >= panelH || spaceBelow >= spaceAbove;
      const rawTop = openBelow ? rect.bottom + 6 : rect.top - panelH - 6;
      const maxTop = box.top + box.height - 8 - panelH;
      panel.style.left = `${left}px`;
      panel.style.top = `${Math.max(box.top + 8, Math.min(rawTop, maxTop))}px`;
    };
    position();
    if (!isCoarsePointer()) {
      panel.querySelector("input")?.focus({ preventScroll: true });
    }
    const root = panel.getRootNode();
    const unsubVv = subscribeVisualViewport(position);
    root.addEventListener("scroll", position, true);
    window.addEventListener("scroll", position, {
      capture: true,
      passive: true,
    });
    return () => {
      unsubVv();
      root.removeEventListener("scroll", position, true);
      window.removeEventListener("scroll", position, true);
      hideSafely();
    };
  }, [props.anchor]);
  const button = (emoji: string): ReactElement => (
    <button
      type="button"
      key={emoji}
      aria-pressed={props.selected?.includes(emoji) ?? false}
      onClick={() => {
        rememberEmoji(emoji);
        props.onPick(emoji);
      }}
    >
      {emoji}
    </button>
  );
  const term = query.trim().toLowerCase();
  const groups = Object.entries(categories)
    .map(([name, entries]) => ({
      name,
      emojis: Object.entries(entries)
        .filter(
          ([emoji, keywords]) => keywords.includes(term) || emoji === term,
        )
        .map(([emoji]) => emoji),
    }))
    .filter((group) => group.emojis.length);
  return (
    <dialog
      className="reaction-picker"
      popover="manual"
      ref={picker}
      aria-label="Choose emoji"
    >
      <fieldset aria-label="Recent">
        <div className="reaction-label">Recent</div>
        <div className="reaction-grid">{recent.map(button)}</div>
      </fieldset>
      <label className="reaction-search">
        <Search size={15} aria-hidden="true" />
        <input
          type="search"
          aria-label="Search emoji"
          placeholder="Search emoji..."
          value={query}
          onInput={(event) => setQuery(event.currentTarget.value)}
        />
      </label>
      <div className="reaction-results" key={term}>
        {groups.map(({ name, emojis }) => (
          <div key={name}>
            <div className="reaction-label">{name}</div>
            <div className="reaction-grid">{emojis.map(button)}</div>
          </div>
        ))}
        {!groups.length && <div className="reaction-label">No emoji found</div>}
      </div>
    </dialog>
  );
}
