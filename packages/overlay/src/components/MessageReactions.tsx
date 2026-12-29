import { readStorageJson, writeStorageJson } from "../state/storeUtils.ts";
import {
  type ReactElement,
  type RefObject,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Search, SmilePlus } from "lucide-react";
import {
  MOTION_FOLD_EXIT_MS,
  useFoldPresence,
} from "../hooks/surfaceMotion.ts";
import { useEmojiPickerPosition } from "../hooks/usePinLifecycle.ts";
import { usePopupMenu } from "../hooks/useDomPrimitives.ts";
import {
  readQuickReactions,
  subscribeOverlayPrefs,
} from "../state/overlayPrefs.ts";

const categories = {
  Reactions: {
    "👍": "thumbs up yes agree",
    "👎": "thumbs down no disagree",
    "👀": "eyes look review",
    "🎉": "party celebrate tada",
    "❤️": "red heart love",
    "🔥": "fire hot",
    "👏": "clap applause",
    "💯": "100 hundred perfect",
    "✨": "sparkles shine",
    "🙏": "thanks please pray",
    "🙌": "hooray celebrate hands",
    "🤝": "handshake deal agree",
    "💪": "strong muscle",
    "👌": "ok perfect",
    "🤞": "fingers crossed luck",
    "🫶": "heart hands",
    "⭐": "star favorite",
    "🏆": "trophy win",
    "💜": "purple heart",
    "💚": "green heart",
    "💙": "blue heart",
    "🤍": "white heart",
    "💥": "boom impact",
    "⚡": "lightning fast",
  },
  Status: {
    "✅": "check done yes pass",
    "❌": "cross no fail",
    "❓": "question unclear",
    "❗": "important exclamation",
    "⚠️": "warning caution",
    "🚨": "alert urgent",
    "🟢": "green ready go",
    "🟡": "yellow pending",
    "🔴": "red blocked",
    "🚧": "construction in progress wip",
    "⏳": "hourglass waiting",
    "⏸️": "pause hold",
    "🛑": "stop blocker",
    "🔄": "retry refresh loop",
    "🔜": "soon next",
    "🆕": "new",
    "🆗": "ok approved",
    "☑️": "check box",
    "🎯": "target goal",
    "📌": "pin priority",
    "🔒": "lock private",
    "🔓": "unlock open",
    "💤": "sleep later",
    "🏁": "finish complete",
  },
  "Work / Dev": {
    "🚀": "rocket ship launch deploy",
    "🐛": "bug issue",
    "🛠️": "tools fix build",
    "💡": "idea light bulb",
    "🔍": "search investigate review",
    "🧪": "test experiment",
    "💻": "laptop code dev",
    "📱": "phone mobile",
    "🎨": "art design",
    "📝": "note write docs",
    "📋": "clipboard list",
    "📦": "package release",
    "🔧": "wrench repair",
    "⚙️": "gear settings config",
    "🧹": "broom cleanup",
    "🧩": "puzzle piece",
    "📈": "chart growth up",
    "📉": "chart down",
    "🔗": "link",
    "💬": "comment discuss",
    "📣": "announcement",
    "🗓️": "calendar schedule",
    "🧠": "brain smart",
    "☕": "coffee break",
  },
  Faces: {
    "😀": "grin happy",
    "😊": "smile blush",
    "😂": "laugh tears joy",
    "🤣": "rolling laugh lol",
    "😍": "heart eyes love",
    "🥳": "party celebrate",
    "🤔": "thinking consider",
    "🧐": "monocle curious review",
    "😅": "sweat nervous",
    "😬": "grimace awkward",
    "😮": "wow surprise",
    "🤯": "mind blown",
    "😉": "wink",
    "😎": "cool sunglasses",
    "🥰": "love hearts",
    "🤩": "star struck",
    "😢": "sad tear",
    "😭": "cry sob",
    "🙃": "upside down",
    "😐": "neutral",
    "😕": "confused",
    "😱": "shock scream",
    "😴": "sleep tired",
    "🤦": "facepalm",
  },
};

const defaults = ["👍", "👀", "🎉", "❓", "❤️", "🔥"];
const recentKey = "pair-overlay:recent-emojis";
const catalog = new Set(Object.values(categories).flatMap(Object.keys));

function recentEmojis(): string[] {
  const saved = readStorageJson("local", recentKey);
  if (Array.isArray(saved)) {
    const valid = saved.filter(
      (value): value is string =>
        typeof value === "string" && catalog.has(value),
    );
    return [...new Set([...valid, ...defaults])].slice(0, defaults.length);
  }
  return defaults;
}

function rememberEmoji(emoji: string): void {
  const recent = recentEmojis().filter((item) => item !== emoji);
  writeStorageJson(
    "local",
    recentKey,
    [emoji, ...recent].slice(0, defaults.length),
  );
}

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
  const pickerPresence = useFoldPresence(
    open ? true : null,
    MOTION_FOLD_EXIT_MS,
    { animateOnMount: true },
  );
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
      {pickerPresence.mounted && (
        <EmojiPickerPopover
          open={pickerPresence.open}
          active={open}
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
  open?: boolean;
  active?: boolean;
  selected?: readonly string[];
  onPick: (emoji: string) => void;
}): ReactElement {
  const picker = useRef<HTMLDialogElement>(null);
  const [recent, setRecent] = useState(recentEmojis);
  const [query, setQuery] = useState("");
  const isOpen = props.open ?? true;
  const isActive = props.active ?? isOpen;
  useEmojiPickerPosition(picker, props.anchor, isActive);

  const button = (emoji: string): ReactElement => (
    <button
      type="button"
      key={emoji}
      aria-pressed={props.selected?.includes(emoji) ?? false}
      onClick={() => {
        rememberEmoji(emoji);
        setRecent(recentEmojis());
        setQuery("");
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
      data-open={isOpen ? "true" : "false"}
      aria-hidden={!isActive || undefined}
      inert={!isActive || undefined}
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
