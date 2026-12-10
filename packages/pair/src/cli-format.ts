import type {
  FeedbackBatch,
  FeedbackItem,
  Thread,
  ThreadMessage,
} from "@pair/protocol";

export interface CliOutputSink {
  readonly out: (line: string) => void;
}

function formatAttachmentNames(
  attachments: readonly { readonly name: string }[] | undefined,
): string {
  if (!attachments || attachments.length === 0) return "";
  return ` [attachments: ${attachments.map((a) => a.name).join(", ")}]`;
}

function formatFeedbackItemValue(value: FeedbackItem["value"]): string {
  if (value === undefined) return "";
  return Array.isArray(value) ? value.join(", ") : value;
}

function formatFeedbackItemBody(item: FeedbackItem): string {
  const valText = formatFeedbackItemValue(item.value);
  const label = item.label?.trim() ?? "";
  const text = item.text?.trim() ?? "";
  if (valText) {
    const headline = label ? `${label}: ${valText}` : valText;
    return text ? `${headline} (${text})` : headline;
  }
  const parts = [label, text].filter((part) => part.length > 0);
  return parts.length > 0 ? parts.join(": ") : item.id;
}

function formatFeedbackItemLine(item: FeedbackItem): string {
  const pagePrefix = item.pageId ? `[${item.pageId}] ` : "";
  const body = formatFeedbackItemBody(item);
  const quote = item.anchor?.quote ? ` [on "${item.anchor.quote}"]` : "";
  const attachments = formatAttachmentNames(item.attachments);
  return `  - (${item.kind}) ${pagePrefix}${body}${quote}${attachments}`;
}

function formatFeedbackHeader(batch: FeedbackBatch): string {
  const tags = [`r${batch.revision}`];
  if (batch.intent) tags.push(batch.intent);
  if (batch.outcome) tags.push(batch.outcome);
  const label = batch.summary ?? `${batch.items.length} item(s)`;
  return `feedback ${batch.id} [${tags.join(" ")}] ${label}`;
}

export function printFeedbackBatch(
  io: CliOutputSink,
  batch: FeedbackBatch,
): void {
  io.out(formatFeedbackHeader(batch));
  for (const item of batch.items) {
    io.out(formatFeedbackItemLine(item));
  }
  if (batch.attachments.length > 0) {
    const names = batch.attachments.map((a) => a.name).join(", ");
    io.out(`  attachments: ${names}`);
  }
}

function formatThreadAnchor(thread: Thread): string | null {
  const { anchor } = thread;
  if (anchor.quote) return `${anchor.type} "${anchor.quote}"`;
  if (anchor.selector) return `${anchor.type} ${anchor.selector}`;
  const location = anchor.pageId ?? anchor.route;
  return location ? `${anchor.type} ${location}` : null;
}

function formatThreadMessageBody(msg: ThreadMessage): string {
  const parts: string[] = [];
  if (msg.text) parts.push(msg.text);
  if (msg.html) parts.push("(html)");
  if (msg.tsx) parts.push("(tsx)");
  if (parts.length === 0 && msg.ack) parts.push("(ack)");
  if (msg.agreed) parts.push("[agreed]");
  const attach = formatAttachmentNames(msg.attachments);
  return `${parts.join(" ") || "(empty)"}${attach}`;
}

export function printThreadSummary(io: CliOutputSink, thread: Thread): void {
  const pageSuffix = thread.pageId ? ` ${thread.pageId}` : "";
  io.out(
    `thread ${thread.id} [${thread.state}] (r${thread.revision}${pageSuffix})`,
  );
  const anchorText = formatThreadAnchor(thread);
  if (anchorText) {
    io.out(`  anchor: ${anchorText}`);
  }
  for (const msg of thread.messages) {
    io.out(`  ${msg.author}: ${formatThreadMessageBody(msg)}`);
  }
}

export function printReadOverview(options: {
  readonly io: CliOutputSink;
  readonly feedback: readonly FeedbackBatch[];
  readonly threads: readonly Thread[];
  readonly asJson: boolean;
}): number {
  const { io, feedback, threads, asJson } = options;
  if (asJson) {
    io.out(JSON.stringify({ feedback, threads }, null, 2));
    return 0;
  }
  if (feedback.length === 0 && threads.length === 0) {
    io.out("No pending feedback or threads.");
    return 0;
  }
  for (const batch of feedback) {
    printFeedbackBatch(io, batch);
  }
  for (const thread of threads) {
    printThreadSummary(io, thread);
  }
  return 0;
}
