import type { ReactElement } from "react";
import { useRef, useState, useLayoutEffect } from "react";
import { Check, SmilePlus } from "lucide-react";
import { useMenuDismiss } from "../hooks/useCommandSheetData.ts";

const choices = ["👍", "👀", "🎉", "❓", "❤️", "🔥"];

interface ReactionProps {
  message: { id: string; reactions?: readonly string[] };
  onReaction: (messageId: string, emoji: string) => void;
}
export function Acknowledgment(props: {
  message: ReactionProps["message"];
  onReaction?: ReactionProps["onReaction"];
}): ReactElement {
  return (
    <div className="msg-ack">
      <Check size={12} aria-hidden="true" />
      <span>Acknowledged</span>
      {props.onReaction && (
        <MessageReactions
          message={props.message}
          onReaction={props.onReaction}
        />
      )}
    </div>
  );
}

export function MessageReactions(props: ReactionProps): ReactElement {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const picker = useRef<HTMLDivElement>(null);
  const close = (restore: boolean): void => {
    setOpen(false);
    if (restore) trigger.current?.focus({ preventScroll: true });
  };
  useMenuDismiss(open, root, close);
  useLayoutEffect(() => {
    if (!open) return;
    picker.current?.scrollIntoView({ block: "nearest" });
    picker.current?.querySelector("button")?.focus({ preventScroll: true });
  }, [open]);
  const toggle = (emoji: string): void => {
    close(true);
    props.onReaction(props.message.id, emoji);
  };
  return (
    <div className="msg-reactions" ref={root}>
      {props.message.reactions?.map((emoji) => (
        <button
          type="button"
          key={emoji}
          className="reaction-chip"
          aria-label={`Remove ${emoji} reaction`}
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
        <div className="reaction-picker" ref={picker}>
          {choices.map((emoji) => (
            <button
              type="button"
              key={emoji}
              aria-pressed={props.message.reactions?.includes(emoji) ?? false}
              onClick={() => toggle(emoji)}
            >
              {emoji}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
