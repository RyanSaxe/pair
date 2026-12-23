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
  | {
      readonly type: "agree";
      readonly messageId?: string;
      readonly text?: string;
      readonly generatedMessageId?: string;
      readonly now: string;
    }
  | { readonly type: "unagree"; readonly now: string }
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
  if (message.author === "reviewer") {
    if (explicitState) return explicitState;
    return message.agreed ? "resolved" : "waiting";
  }
  const hasBody = Boolean(message.text || message.html || message.tsx);
  if (hasBody) {
    return explicitState === "resolved" ? "resolved" : "unread";
  }
  if (explicitState) return explicitState;
  return message.ack ? "waiting" : "unread";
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
  const idx = thread.messages.findIndex((m) => m.id === event.messageId);
  const existing = idx >= 0 ? thread.messages[idx] : undefined;
  if (!existing) {
    throw new Error(`Thread message not found: ${event.messageId}`);
  }
  const updated: ThreadMessage = {
    ...existing,
    ...(event.text === undefined ? {} : { text: event.text }),
    ...(event.html === undefined ? {} : { html: event.html }),
    ...(event.tsx === undefined ? {} : { tsx: event.tsx }),
  };
  return ThreadSchema.parse({
    ...thread,
    messages: replaceMessageAt(thread.messages, idx, updated),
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
  const idx = thread.messages.findIndex((m) => m.id === event.messageId);
  const target = idx >= 0 ? thread.messages[idx] : undefined;
  if (!target) {
    throw new Error(`Thread message not found: ${event.messageId}`);
  }
  const reactions = new Set(target.reactions);
  if (event.type === "add_reaction") {
    reactions.add(emoji);
  } else if (event.type === "remove_reaction") {
    reactions.delete(emoji);
  } else if (!reactions.delete(emoji)) {
    reactions.add(emoji);
  }
  const updatedMessage: ThreadMessage = {
    ...target,
    reactions: [...reactions],
  };
  const markRead =
    thread.state === "unread" &&
    idx === thread.messages.length - 1 &&
    target.author === "agent";
  return ThreadSchema.parse({
    ...thread,
    state: markRead ? "waiting" : thread.state,
    messages: replaceMessageAt(thread.messages, idx, updatedMessage),
    updatedAt: event.now,
  });
}

function findAgreeTargetIndex(
  messages: readonly ThreadMessage[],
  messageId?: string,
): number {
  if (messageId) {
    return messages.findIndex((msg) => msg.id === messageId);
  }
  for (let idx = messages.length - 1; idx >= 0; idx -= 1) {
    if (messages[idx]?.author === "agent") return idx;
  }
  return -1;
}

function applyAgreeMutation(
  thread: Thread,
  event: Extract<ThreadTransitionEvent, { type: "agree" }>,
): Thread {
  const messages = thread.messages;
  const targetIdx = findAgreeTargetIndex(messages, event.messageId);
  let nextMessages: ThreadMessage[];
  if (targetIdx >= 0 && messages[targetIdx]) {
    nextMessages = replaceMessageAt(messages, targetIdx, {
      ...messages[targetIdx],
      agreed: true,
    });
  } else if (event.messageId) {
    nextMessages = [...messages];
  } else if (event.text?.trim()) {
    const agreedMsg = ThreadMessageSchema.parse({
      id: event.generatedMessageId ?? "msg-agreed",
      author: "reviewer",
      agreed: true,
      text: event.text.trim(),
      createdAt: event.now,
    });
    nextMessages = [...messages, agreedMsg];
  } else {
    const lastIdx = messages.length - 1;
    const last = messages[lastIdx];
    nextMessages = last
      ? replaceMessageAt(messages, lastIdx, { ...last, agreed: true })
      : [...messages];
  }
  return ThreadSchema.parse({
    ...thread,
    state: "resolved",
    messages: nextMessages,
    updatedAt: event.now,
  });
}

function applyUnagreeMutation(
  thread: Thread,
  event: Extract<ThreadTransitionEvent, { type: "unagree" }>,
): Thread {
  const nextMessages = thread.messages.map((msg) => {
    const { agreed: _agreed, ...rest } = msg;
    return rest;
  });
  const nextState: ThreadState =
    thread.state === "resolved"
      ? deriveReopenThreadState(nextMessages)
      : thread.state;
  return ThreadSchema.parse({
    ...thread,
    state: nextState,
    messages: nextMessages,
    updatedAt: event.now,
  });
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

function applyPinMutation(
  thread: Thread,
  event: Extract<ThreadTransitionEvent, { type: "pin" }>,
): Thread {
  const changed = (thread.pinned ?? false) !== event.pinned;
  return ThreadSchema.parse({
    ...thread,
    pinned: event.pinned,
    updatedAt: changed ? event.now : thread.updatedAt,
  });
}

function transitionThreadMessage(
  thread: Thread,
  event: ThreadTransitionEvent,
): Thread | null {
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
      return null;
  }
}

function applyMarkRead(thread: Thread, now?: string): Thread {
  return thread.state === "unread"
    ? applyStateChange(thread, "waiting", now ?? thread.updatedAt)
    : thread;
}

function transitionThreadLifecycle(
  thread: Thread,
  event: Exclude<
    ThreadTransitionEvent,
    {
      type:
        | "append_message"
        | "edit_message"
        | "delete_message"
        | "add_reaction"
        | "remove_reaction"
        | "toggle_reaction";
    }
  >,
): Thread {
  switch (event.type) {
    case "resolve":
      return applyStateChange(thread, "resolved", event.now);
    case "reopen":
      return applyStateChange(
        thread,
        deriveReopenThreadState(thread.messages),
        event.now,
      );
    case "agree":
      return applyAgreeMutation(thread, event);
    case "unagree":
      return applyUnagreeMutation(thread, event);
    case "mark_read":
      return applyMarkRead(thread, event.now);
    case "mark_unread":
      return applyStateChange(thread, "unread", event.now);
    case "set_state":
      return applyStateChange(thread, event.state, event.now);
    case "pin":
      return applyPinMutation(thread, event);
    default:
      return thread;
  }
}

export function transitionThread(
  thread: Thread,
  event: ThreadTransitionEvent,
): Thread {
  const messageUpdated = transitionThreadMessage(thread, event);
  if (messageUpdated) return messageUpdated;
  switch (event.type) {
    case "append_message":
    case "edit_message":
    case "delete_message":
    case "add_reaction":
    case "remove_reaction":
    case "toggle_reaction":
      return thread;
    default:
      return transitionThreadLifecycle(thread, event);
  }
}

export function resolveAckMessageId(
  thread: Thread,
  extra?: ThreadExtra,
): string | undefined {
  if (extra?.acknowledgedMessageId) return extra.acknowledgedMessageId;
  const last = thread.messages.at(-1);
  if (
    thread.state === "replying" ||
    (last?.author === "agent" && last.ack === true)
  ) {
    for (let i = thread.messages.length - 1; i >= 0; i -= 1) {
      const msg = thread.messages[i];
      if (msg?.author === "reviewer") return msg.id;
    }
  }
  return undefined;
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

export function resolveThreadIncludeInReview(
  thread: Thread,
  extra: ThreadExtra | undefined,
  legacyLastSentAt?: string,
): boolean {
  if (thread.state === "resolved") return false;
  if (isLegacyAlreadySent(thread, extra, legacyLastSentAt)) return false;
  if (extra?.includeInReview !== undefined) return extra.includeInReview;
  const sentAt = extra?.lastSentAt ?? legacyLastSentAt;
  return sentAt === undefined || thread.updatedAt > sentAt;
}

export function isNewlyResolvedThread(
  thread: Thread,
  extra: ThreadExtra | undefined,
): boolean {
  if (thread.state !== "resolved" || !extra?.resolvedAt) return false;
  return !extra.lastSentAt || extra.resolvedAt > extra.lastSentAt;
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

export function buildAgreedExtraPatch(
  agreedMessageId: string | null | undefined,
  nowIso: string = new Date().toISOString(),
): Record<string, string | undefined> {
  if (agreedMessageId === undefined) return {};
  return {
    agreedMessageId: agreedMessageId ?? undefined,
    agreedAt: agreedMessageId ? nowIso : undefined,
  };
}

export function buildThreadReviewPatch(options: {
  readonly prev: ThreadExtra;
  readonly resolved?: boolean;
  readonly agreedMessageId?: string | null;
  readonly toggleReaction?: boolean;
  readonly includeInReview?: boolean;
  readonly nowIso: string;
  readonly isResolvedNow: boolean;
}): Partial<ThreadExtra> {
  const { resolved, agreedMessageId, toggleReaction, includeInReview, nowIso } =
    options;
  if (resolved === true || typeof agreedMessageId === "string") {
    return { includeInReview: false, resolvedAt: nowIso };
  }
  if (resolved === false || agreedMessageId === null) {
    return { includeInReview: true, resolvedAt: undefined };
  }
  if (includeInReview !== undefined) {
    return { includeInReview };
  }
  if (toggleReaction && !options.isResolvedNow) {
    return { includeInReview: true };
  }
  return {};
}
