/** Sends, retries, and attaches files to replies in the selected thread. */
import type { ThreadOption } from "@ryansaxe/pair-protocol/overlay-types";
import type { CommandSheetProps, SheetModel } from "./useCommandSheet.ts";
import type {
  PendingWorkbenchReply,
  WorkbenchThreadItem,
} from "./workbenchModel.ts";

export function createReplyActions(
  props: CommandSheetProps,
  model: SheetModel,
  markThreadNotificationsRead: (threadId: string) => void,
) {
  const { workbenchStore: store, artifactId } = props;
  const { client, state, selected, active, isHubsView } = model;

  const deliverReply = async (
    entry: PendingWorkbenchReply,
  ): Promise<boolean> => {
    const { targetId, threadId, text, selectedOptionId, attachments } = entry;
    const isLocal = targetId === artifactId;
    const { ok, notFound } = await client.sendCrossTargetReply(artifactId, {
      targetId,
      threadId,
      text,
      selectedOptionId,
      attachments,
    });
    if (!ok) {
      // A thread the hub has not saved yet still goes through this page.
      if (!notFound || !isLocal || selectedOptionId) return false;
      props.onReplyThread(threadId, text, [...(attachments ?? [])]);
    }
    markThreadNotificationsRead(threadId);
    if (isLocal) props.onMarkThreadRead(threadId);
    return true;
  };
  const commitReply = (entry: PendingWorkbenchReply): void => {
    void deliverReply(entry)
      .catch(() => false)
      .then((ok) =>
        store.dispatch({
          type: "set_reply_status",
          id: entry.id,
          status: ok ? "done" : "failed",
        }),
      );
  };
  const sendThreadReply = (
    { key, targetId, threadId }: WorkbenchThreadItem,
    reply: Pick<
      PendingWorkbenchReply,
      "text" | "selectedOptionId" | "attachments"
    >,
  ): void => {
    store.dispatch({ type: "add_sticky_key", key });
    const entry: PendingWorkbenchReply = {
      ...reply,
      id: `wb-send-${store.getState().pendingSeq + 1}`,
      targetId,
      threadId,
      status: "sending",
      createdAt: new Date().toISOString(),
    };
    store.dispatch({ type: "enqueue_reply", entry });
    commitReply(entry);
  };

  return {
    pickOption: (option: ThreadOption): void => {
      if (isHubsView || selected?.kind !== "thread") return;
      sendThreadReply(selected, {
        text: option.label,
        selectedOptionId: option.id,
      });
    },
    sendDraft: (): void => {
      if (selected?.kind !== "thread") return;
      const { attachments } = active;
      const text = active.draft.trim();
      if (!text && attachments.length === 0) return;
      store.dispatch({ type: "clear_draft", key: selected.key });
      sendThreadReply(selected, { text, attachments });
    },
    retryReply: (id: string): void => {
      const failed = state.pendingReplies.find(
        (entry) => entry.id === id && entry.status === "failed",
      );
      if (!failed) return;
      store.dispatch({ type: "set_reply_status", id, status: "sending" });
      commitReply(failed);
    },
    uploadFiles: (files: readonly File[]): void => {
      if (selected?.kind !== "thread" || files.length === 0) return;
      const { key, targetId } = selected;
      store.dispatch({
        type: "upload_delta",
        delta: files.length,
        clearError: true,
      });
      for (const file of files) {
        void props
          .onUploadFile(targetId, file)
          .catch(() => null)
          .then((attachment) => {
            if (attachment) {
              store.dispatch({ type: "add_attachment", key, attachment });
            } else {
              store.patch({ uploadError: `Could not upload ${file.name}.` });
            }
            store.dispatch({ type: "upload_delta", delta: -1 });
          });
      }
    },
  };
}
