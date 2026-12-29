import {
  ReactionSchema,
  ThreadMessageSchema,
  ThreadSchema,
  type Thread,
  type ThreadMessage,
  type ThreadState,
} from "./domain.ts";
import type { ThreadExtra } from "./overlay.ts";

export type ThreadTransitionEvent =
  | {
      readonly type: "append_message";
      readonly message: ThreadMessage;
      readonly state?: ThreadState;
      readonly now?: string;
    }
  | {
      readonly type: "edit_message";
      readonly messageId: string;
      readonly text?: string;
      readonly html?: string;
      readonly tsx?: string;
      readonly now: string;
    }
  | {
      readonly type: "delete_message";
      readonly messageId: string;
      readonly now: string;
    }
  | {
      readonly type: "add_reaction";
      readonly messageId: string;
      readonly emoji: string;
      readonly now: string;
    }
  | {
      readonly type: "remove_reaction";
      readonly messageId: string;
      readonly emoji: string;
      readonly now: string;
    }
  | {
      readonly type: "toggle_reaction";
      readonly messageId: string;
      readonly emoji: string;
      readonly now: string;
    }
  | { readonly type: "resolve"; readonly now: string }
  | { readonly type: "reopen"; readonly now: string }
  | { readonly type: "mark_read"; readonly now?: string }
  | { readonly type: "mark_unread"; readonly now: string }
  | {
      readonly type: "set_state";
      readonly state: ThreadState;
      readonly now: string;
    }
  | { readonly type: "pin"; readonly pinned: boolean; readonly now: string };

export function deriveInitialThreadState(
  author: "reviewer" | "agent",
): ThreadState {
  return author === "reviewer" ? "waiting" : "unread";
}

export function deriveReopenThreadState(
  messages: readonly Pick<ThreadMessage, "author">[],
): "unread" | "waiting" {
  return messages.at(-1)?.author === "agent" ? "unread" : "waiting";
}

function deriveAppendMessageState(
  message: ThreadMessage,
  explicitState?: ThreadState,
): ThreadState {
  if (message.author === "reviewer") return explicitState ?? "waiting";
  if (message.text || message.html || message.tsx) {
    return explicitState === "resolved" ? "resolved" : "unread";
  }
  return explicitState ?? (message.ack ? "waiting" : "unread");
}

function findMessageEntry(
  thread: Thread,
  messageId: string,
): { readonly index: number; readonly message: ThreadMessage } {
  const index = thread.messages.findIndex((m) => m.id === messageId);
  const message = index >= 0 ? thread.messages[index] : undefined;
  if (!message) throw new Error(`Thread message not found: ${messageId}`);
  return { index, message };
}

function replaceMessageAt(
  messages: readonly ThreadMessage[],
  index: number,
  replacement: ThreadMessage,
): ThreadMessage[] {
  const next = [...messages];
  next[index] = replacement;
  return next;
}

function applyStateChange(
  thread: Thread,
  nextState: ThreadState,
  now: string,
): Thread {
  const preserveTimestamp =
    thread.state === nextState ||
    (thread.state === "unread" && nextState === "waiting");
  return ThreadSchema.parse({
    ...thread,
    state: nextState,
    updatedAt: preserveTimestamp ? thread.updatedAt : now,
  });
}

function applyAppendMessage(
  thread: Thread,
  event: Extract<ThreadTransitionEvent, { type: "append_message" }>,
): Thread {
  const validatedMsg = ThreadMessageSchema.parse(event.message);
  return ThreadSchema.parse({
    ...thread,
    state: deriveAppendMessageState(validatedMsg, event.state),
    messages: [...thread.messages, validatedMsg],
    updatedAt: event.now ?? validatedMsg.createdAt,
  });
}

function applyEditMessage(
  thread: Thread,
  event: Extract<ThreadTransitionEvent, { type: "edit_message" }>,
): Thread {
  const { index, message } = findMessageEntry(thread, event.messageId);
  const updated: ThreadMessage = {
    ...message,
    ...(event.text === undefined ? {} : { text: event.text }),
    ...(event.html === undefined ? {} : { html: event.html }),
    ...(event.tsx === undefined ? {} : { tsx: event.tsx }),
  };
  return ThreadSchema.parse({
    ...thread,
    messages: replaceMessageAt(thread.messages, index, updated),
    updatedAt: event.now,
  });
}

function applyDeleteMessage(
  thread: Thread,
  event: Extract<ThreadTransitionEvent, { type: "delete_message" }>,
): Thread {
  if (thread.messages.length <= 1) {
    throw new Error("Cannot delete the only message in a thread.");
  }
  const nextMessages = thread.messages.filter((m) => m.id !== event.messageId);
  if (nextMessages.length === thread.messages.length) {
    throw new Error(`Thread message not found: ${event.messageId}`);
  }
  return ThreadSchema.parse({
    ...thread,
    messages: nextMessages,
    updatedAt: event.now,
  });
}

function applyReactionMutation(
  thread: Thread,
  event: Extract<
    ThreadTransitionEvent,
    { type: "add_reaction" | "remove_reaction" | "toggle_reaction" }
  >,
): Thread {
  const emoji = ReactionSchema.parse(event.emoji);
  const { index, message } = findMessageEntry(thread, event.messageId);
  const reactions = new Set(message.reactions);
  if (event.type === "add_reaction") reactions.add(emoji);
  else if (event.type === "remove_reaction") reactions.delete(emoji);
  else if (!reactions.delete(emoji)) reactions.add(emoji);
  const markRead =
    thread.state === "unread" &&
    index === thread.messages.length - 1 &&
    message.author === "agent";
  return ThreadSchema.parse({
    ...thread,
    state: markRead ? "waiting" : thread.state,
    messages: replaceMessageAt(thread.messages, index, {
      ...message,
      reactions: [...reactions],
    }),
    updatedAt: event.now,
  });
}

type LifecycleEvent = Extract<
  ThreadTransitionEvent,
  {
    type:
      | "resolve"
      | "reopen"
      | "mark_read"
      | "mark_unread"
      | "set_state"
      | "pin";
  }
>;

function applyPin(
  thread: Thread,
  event: Extract<ThreadTransitionEvent, { type: "pin" }>,
): Thread {
  const unchanged = (thread.pinned ?? false) === event.pinned;
  return ThreadSchema.parse({
    ...thread,
    pinned: event.pinned,
    updatedAt: unchanged ? thread.updatedAt : event.now,
  });
}

function applyLifecycleEvent(thread: Thread, event: LifecycleEvent): Thread {
  switch (event.type) {
    case "resolve":
      return applyStateChange(thread, "resolved", event.now);
    case "reopen":
      return applyStateChange(
        thread,
        deriveReopenThreadState(thread.messages),
        event.now,
      );
    case "mark_read":
      return thread.state === "unread"
        ? applyStateChange(thread, "waiting", event.now ?? thread.updatedAt)
        : thread;
    case "mark_unread":
      return applyStateChange(thread, "unread", event.now);
    case "set_state":
      return applyStateChange(thread, event.state, event.now);
    case "pin":
      return applyPin(thread, event);
    default:
      return thread;
  }
}

export function transitionThread(
  thread: Thread,
  event: ThreadTransitionEvent,
): Thread {
  switch (event.type) {
    case "append_message":
      return applyAppendMessage(thread, event);
    case "edit_message":
      return applyEditMessage(thread, event);
    case "delete_message":
      return applyDeleteMessage(thread, event);
    case "add_reaction":
    case "remove_reaction":
    case "toggle_reaction":
      return applyReactionMutation(thread, event);
    default:
      return applyLifecycleEvent(thread, event);
  }
}

export function resolveAckMessageId(
  thread: Thread,
  extra?: ThreadExtra,
): string | undefined {
  if (extra?.acknowledgedMessageId) return extra.acknowledgedMessageId;
  const last = thread.messages.at(-1);
  if (
    thread.state !== "replying" &&
    !(last?.author === "agent" && last.ack === true)
  ) {
    return undefined;
  }
  return thread.messages.findLast((m) => m.author === "reviewer")?.id;
}

function isLegacyAlreadySent(
  thread: Thread,
  extra: ThreadExtra | undefined,
  legacyLastSentAt?: string,
): boolean {
  return (
    extra?.lastSentAt === undefined &&
    legacyLastSentAt !== undefined &&
    thread.updatedAt <= legacyLastSentAt
  );
}

function isResolvedThreadIncluded(
  extra: ThreadExtra | undefined,
  legacyLastSentAt?: string,
): boolean {
  if (extra?.includeInReview !== undefined) return extra.includeInReview;
  const resolvedAt = extra?.resolvedAt;
  if (!resolvedAt) return false;
  const sentAt = extra.lastSentAt ?? legacyLastSentAt;
  return !sentAt || resolvedAt > sentAt;
}

export function resolveThreadIncludeInReview(
  thread: Thread,
  extra: ThreadExtra | undefined,
  legacyLastSentAt?: string,
): boolean {
  if (thread.state === "resolved") {
    return isResolvedThreadIncluded(extra, legacyLastSentAt);
  }
  if (isLegacyAlreadySent(thread, extra, legacyLastSentAt)) return false;
  if (extra?.includeInReview !== undefined) return extra.includeInReview;
  const reviewerMessages = thread.messages.filter(
    (m) => m.author === "reviewer",
  );
  if (reviewerMessages.length === 0) return false;
  const sentAt = extra?.lastSentAt ?? legacyLastSentAt;
  return (
    sentAt === undefined || reviewerMessages.some((m) => m.createdAt > sentAt)
  );
}

export function isNewlyResolvedThread(
  thread: Thread,
  extra: ThreadExtra | undefined,
): boolean {
  return thread.state === "resolved" && isResolvedThreadIncluded(extra);
}

export function buildSubmissionThreadExtras(
  prevExtras: Readonly<Record<string, ThreadExtra>>,
  sentIds: readonly string[],
  sentAt: string,
): Record<string, ThreadExtra> {
  const next: Record<string, ThreadExtra> = { ...prevExtras };
  for (const id of sentIds) {
    next[id] = {
      ...prevExtras[id],
      includeInReview: false,
      lastSentAt: sentAt,
    };
  }
  return next;
}

export function buildThreadReviewPatch(options: {
  readonly prev: ThreadExtra;
  readonly resolved?: boolean;
  readonly toggleReaction?: boolean;
  readonly includeInReview?: boolean;
  readonly nowIso: string;
  readonly isResolvedNow: boolean;
}): Partial<ThreadExtra> {
  if (options.resolved === true) {
    return {
      includeInReview: options.includeInReview ?? true,
      resolvedAt: options.nowIso,
    };
  }
  if (options.resolved === false) {
    return {
      includeInReview: options.includeInReview ?? true,
      resolvedAt: undefined,
    };
  }
  if (options.includeInReview !== undefined) {
    return { includeInReview: options.includeInReview };
  }
  return options.toggleReaction && !options.isResolvedNow
    ? { includeInReview: true }
    : {};
}
