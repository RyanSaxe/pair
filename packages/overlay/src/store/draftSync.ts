/**
 * Bidirectional sync of local thread reply drafts (text + attachments) between
 * `overlayStore.popoverDrafts` (keyed by `threadId`) and `workbenchStore`
 * (`drafts` / `draftAttachments` keyed by `thread:${artifactId}:${threadId}`).
 */
import type { Attachment } from "@ryansaxe/pair-protocol/overlay-types";
import type { WorkbenchStore } from "../workbench/workbenchStore.ts";
import {
  EMPTY_DRAFT,
  type OverlayStore,
  type PopoverDraft,
} from "./overlayStore.ts";

const NEW_ASK_PREFIX = "new-ask:";

const sameAttachments = (
  a: readonly Attachment[],
  b: readonly Attachment[],
): boolean =>
  a === b ||
  (a.length === b.length && a.every((att, i) => att.id === b[i]?.id));

const sameDraft = (
  a: PopoverDraft | undefined,
  b: PopoverDraft | undefined,
): boolean => {
  const left = a ?? EMPTY_DRAFT;
  const right = b ?? EMPTY_DRAFT;
  return (
    left.text === right.text &&
    sameAttachments(left.attachments, right.attachments)
  );
};

interface WbDraftSnapshot {
  readonly drafts: Readonly<Record<string, string>>;
  readonly atts: Readonly<Record<string, readonly Attachment[]>>;
}

function readWbDraft(snap: WbDraftSnapshot, key: string): PopoverDraft {
  return {
    text: snap.drafts[key] ?? "",
    attachments: [...(snap.atts[key] ?? [])],
  };
}

function listChangedWbKeys(
  prev: WbDraftSnapshot,
  next: WbDraftSnapshot,
): string[] {
  return Array.from(
    new Set([
      ...Object.keys(prev.drafts),
      ...Object.keys(next.drafts),
      ...Object.keys(prev.atts),
      ...Object.keys(next.atts),
    ]),
  );
}

export function bindBidirectionalThreadDraftSync(opts: {
  readonly artifactId: string;
  readonly overlayStore: OverlayStore;
  readonly workbenchStore: WorkbenchStore;
}): () => void {
  const { artifactId, overlayStore, workbenchStore } = opts;
  const keyPrefix = `thread:${artifactId}:`;
  let prevPopoverDrafts = overlayStore.getState().popoverDrafts;
  let prevWb: WbDraftSnapshot = {
    drafts: workbenchStore.getState().drafts,
    atts: workbenchStore.getState().draftAttachments,
  };
  let syncing = false;

  const syncFromOverlay = (): void => {
    const next = overlayStore.getState().popoverDrafts;
    if (syncing || next === prevPopoverDrafts) {
      prevPopoverDrafts = next;
      return;
    }
    const prev = prevPopoverDrafts;
    prevPopoverDrafts = next;
    syncing = true;
    try {
      for (const threadId of new Set([...prev.keys(), ...next.keys()])) {
        if (threadId.startsWith(NEW_ASK_PREFIX)) continue;
        const after = next.get(threadId);
        if (sameDraft(prev.get(threadId), after)) continue;
        const draft = after ?? EMPTY_DRAFT;
        workbenchStore.dispatch({
          type: "sync_draft",
          key: `${keyPrefix}${threadId}`,
          text: draft.text,
          attachments: draft.attachments,
        });
      }
      const wb = workbenchStore.getState();
      prevWb = { drafts: wb.drafts, atts: wb.draftAttachments };
    } finally {
      syncing = false;
    }
  };

  const syncFromWorkbench = (): void => {
    const wb = workbenchStore.getState();
    const nextWb: WbDraftSnapshot = {
      drafts: wb.drafts,
      atts: wb.draftAttachments,
    };
    if (
      syncing ||
      (nextWb.drafts === prevWb.drafts && nextWb.atts === prevWb.atts)
    ) {
      prevWb = nextWb;
      return;
    }
    const oldWb = prevWb;
    prevWb = nextWb;
    syncing = true;
    try {
      for (const wbKey of listChangedWbKeys(oldWb, nextWb)) {
        if (!wbKey.startsWith(keyPrefix)) continue;
        const before = readWbDraft(oldWb, wbKey);
        const after = readWbDraft(nextWb, wbKey);
        if (sameDraft(before, after)) continue;
        overlayStore.dispatch({
          type: "set_popover_draft",
          key: wbKey.slice(keyPrefix.length),
          draft: after,
        });
      }
      prevPopoverDrafts = overlayStore.getState().popoverDrafts;
    } finally {
      syncing = false;
    }
  };

  const unsubOverlay = overlayStore.subscribe(syncFromOverlay);
  const unsubWorkbench = workbenchStore.subscribe(syncFromWorkbench);
  return (): void => {
    unsubOverlay();
    unsubWorkbench();
  };
}
