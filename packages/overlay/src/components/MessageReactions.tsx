/**
 * Zero-effect message emoji reactions bar and floating viewport-clamped emoji
 * picker popover. Reactions stay quiet and separate from thread Resolve.
 */
import type { ReactElement, RefObject } from "react";
import { useRef, useState, useSyncExternalStore } from "react";
import { Search, SmilePlus } from "lucide-react";
import { useEmojiPickerPosition } from "../hooks/useAnnotationLifecycle.ts";
import { usePopupMenu } from "../hooks/useDismiss.ts";
import {
  readQuickReactions,
  subscribeOverlayPrefs,
} from "../state/overlayPrefs.ts";
import { categories, recentEmojis, rememberEmoji } from "./emoji.ts";

interface ReactionProps {
  message: { id: string; reactions?: readonly string[] };
  onReaction: (messageId: string, emoji: string) => void;
}

export function MessageReactions(props: ReactionProps): ReactElement {
  const quickReactions = useSyncExternalStore(
    subscribeOverlayPrefs,
    readQuickReactions,
    readQuickReactions,
  );
  const {
    open,
    rootRef,
    triggerRef,
    close,
    toggle: toggleMenu,
  } = usePopupMenu();
  const toggle = (emoji: string): void => {
    close(open);
    props.onReaction(props.message.id, emoji);
  };
  const activeSet = new Set(props.message.reactions ?? []);
  const availableQuick = quickReactions.filter((e) => !activeSet.has(e));
  return (
    <div className="msg-reactions ov-row ov-min0" ref={rootRef}>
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
        ref={triggerRef}
        type="button"
        aria-label="Add reaction"
        aria-expanded={open}
        onClick={toggleMenu}
      >
        <SmilePlus size={15} />
      </button>
      {open && (
        <EmojiPickerPopover
          selected={props.message.reactions}
          onPick={toggle}
          anchor={triggerRef}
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
  useEmojiPickerPosition(picker, props.anchor);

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
        .filter(([emoji, kw]) => kw.includes(term) || emoji === term)
        .map(([emoji]) => emoji),
    }))
    .filter((group) => group.emojis.length > 0);

  return (
    <dialog
      className="reaction-picker ov-fg"
      popover="manual"
      ref={picker}
      aria-label="Choose emoji"
    >
      <fieldset aria-label="Recent">
        <div className="reaction-label ov-fg-2">Recent</div>
        <div className="reaction-grid ov-gap-2">{recent.map(button)}</div>
      </fieldset>
      <label className="reaction-search ov-row ov-fg-3">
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
            <div className="reaction-label ov-fg-2">{name}</div>
            <div className="reaction-grid ov-gap-2">{emojis.map(button)}</div>
          </div>
        ))}
        {groups.length === 0 && (
          <div className="reaction-label ov-fg-2">No emoji found</div>
        )}
      </div>
    </dialog>
  );
}
