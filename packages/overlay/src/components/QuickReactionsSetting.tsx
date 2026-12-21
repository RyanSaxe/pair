/**
 * Two optional one-click quick-reaction emoji slots for SettingsModal
 * (defaulting to Slot 1 = 👍, Slot 2 = empty). Reuses the shared
 * EmojiPickerPopover from MessageReactions.tsx.
 */
import type { ReactElement } from "react";
import { useRef, useState } from "react";
import { Plus, X } from "lucide-react";
import { useMenuDismiss } from "../hooks/useCommandSheetData.ts";
import { EmojiPickerPopover } from "./MessageReactions.tsx";

function updateQuickSlot(
  current: readonly string[],
  slotIndex: 0 | 1,
  emoji: string | null,
): readonly string[] {
  const slots: [string | null, string | null] = [
    current[0] ?? null,
    current[1] ?? null,
  ];
  slots[slotIndex] = emoji;
  const out: string[] = [];
  for (const item of slots) {
    if (item && !out.includes(item)) out.push(item);
  }
  return out;
}

function QuickReactionSlotControl(props: {
  readonly slotIndex: 0 | 1;
  readonly emoji: string | null;
  readonly allSelected: readonly string[];
  readonly onChange: (emoji: string | null) => void;
}): ReactElement {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const close = (restore: boolean): void => {
    setOpen((wasOpen) => {
      if (wasOpen && restore) {
        triggerRef.current?.focus({ preventScroll: true });
      }
      return false;
    });
  };
  useMenuDismiss(open, rootRef, close);
  const label = `Quick reaction ${props.slotIndex + 1}`;
  return (
    <div className="settings-qr-slot" ref={rootRef}>
      <button
        ref={triggerRef}
        type="button"
        className="settings-qr-btn"
        data-qr-slot={String(props.slotIndex + 1)}
        aria-label={
          props.emoji ? `${label}: ${props.emoji} (change)` : `${label}: none`
        }
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
      >
        {props.emoji ? (
          <span className="settings-qr-emoji">{props.emoji}</span>
        ) : (
          <span className="settings-qr-empty">
            <Plus size={13} aria-hidden="true" />
            <span>None</span>
          </span>
        )}
      </button>
      {props.emoji && (
        <button
          type="button"
          className="settings-qr-clear"
          aria-label={`Clear ${label}`}
          onClick={() => {
            close(false);
            props.onChange(null);
          }}
        >
          <X size={12} aria-hidden="true" />
        </button>
      )}
      {open && (
        <EmojiPickerPopover
          anchor={triggerRef}
          selected={props.allSelected}
          onPick={(picked) => {
            close(true);
            props.onChange(picked);
          }}
        />
      )}
    </div>
  );
}

export function QuickReactionsSetting(props: {
  readonly quickReactions: readonly string[];
  readonly onChange: (next: readonly string[]) => void;
}): ReactElement {
  const slot1 = props.quickReactions[0] ?? null;
  const slot2 = props.quickReactions[1] ?? null;
  return (
    <div className="settings-group">
      <span className="settings-group-label">Quick reactions</span>
      <div className="settings-qr-row">
        <QuickReactionSlotControl
          slotIndex={0}
          emoji={slot1}
          allSelected={props.quickReactions}
          onChange={(emoji) =>
            props.onChange(updateQuickSlot(props.quickReactions, 0, emoji))
          }
        />
        <QuickReactionSlotControl
          slotIndex={1}
          emoji={slot2}
          allSelected={props.quickReactions}
          onChange={(emoji) =>
            props.onChange(updateQuickSlot(props.quickReactions, 1, emoji))
          }
        />
      </div>
      <span className="settings-group-hint">
        Shown on agent messages for one-click reactions. Leave empty to use only
        the picker.
      </span>
    </div>
  );
}
