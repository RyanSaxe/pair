/**
 * One ledger of thread read acknowledgements per transport, so opening a
 * thread and receiving a reply in it never clear the same message twice.
 */
import type { OverlayTransport } from "../transport.ts";
import { isExplicitPreviewUrl } from "../route.ts";

const ackedByTransport = new WeakMap<OverlayTransport, Map<string, string>>();

export const shouldSendThreadReadAck = (options: {
  readonly threadId: string;
  readonly messageId: string;
  readonly isUnread: boolean;
  readonly ackedByThread: ReadonlyMap<string, string>;
}): boolean =>
  options.isUnread &&
  options.ackedByThread.get(options.threadId) !== options.messageId;

/** Tells the hub a thread was read up to its latest message; retries later. */
export function ackThreadRead(
  transport: OverlayTransport,
  read: {
    readonly threadId: string;
    readonly messageId: string;
    readonly isUnread: boolean;
  },
): void {
  const { threadId, messageId } = read;
  const ackedByThread =
    ackedByTransport.get(transport) ?? new Map<string, string>();
  ackedByTransport.set(transport, ackedByThread);
  if (
    isExplicitPreviewUrl() ||
    !shouldSendThreadReadAck({ ...read, ackedByThread })
  ) {
    return;
  }
  ackedByThread.set(threadId, messageId);
  void transport
    .send({ type: "update_thread", threadId, unread: false })
    .catch(() => {
      if (ackedByThread.get(threadId) === messageId) {
        ackedByThread.delete(threadId);
      }
    });
}

export const latestMessageKey = (
  thread:
    | {
        readonly messages: readonly { readonly id: string }[];
        readonly updatedAt?: string;
      }
    | undefined,
): string => thread?.messages.at(-1)?.id ?? thread?.updatedAt ?? "unread";
