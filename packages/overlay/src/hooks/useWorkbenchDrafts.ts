/**
 * Per-thread draft text & attachment state controller for the Split Command
 * Workbench, including multi-file uploads, Undo draft restoration, and
 * DrawingStage / Lightbox origin payload construction.
 */
import { useCallback, useState } from "react";
import type { Attachment } from "@ryansaxe/pair-protocol/overlay-types";
import type { SheetStageOriginInput } from "../drawing/stageSession.ts";
import type {
  SheetInitialTab,
  SheetPendingReplyDraft,
} from "../store/overlayStore.ts";
import type { WorkbenchItem } from "./workbenchTypes.ts";

export interface SheetLightboxPayload {
  readonly attachment: Attachment;
  readonly editable: boolean;
  readonly initialTab: SheetInitialTab;
  readonly initialThreadId?: string;
  readonly targetId: string;
  readonly pendingReplyDraft?: SheetPendingReplyDraft;
}

export interface WorkbenchDraftsController {
  readonly currentDraft: string;
  readonly currentAttachments: readonly Attachment[];
  readonly uploading: boolean;
  readonly uploadError: string | null;
  readonly getDraftForKey: (key: string) => string;
  readonly getAttachmentsForKey: (key: string) => readonly Attachment[];
  readonly setDraftForSelected: (text: string) => void;
  readonly clearDraftForKey: (key: string) => void;
  readonly restoreDraftForKey: (
    key: string,
    text: string,
    attachments: readonly Attachment[],
  ) => void;
  readonly clearUploadError: () => void;
  readonly uploadFiles: (files: readonly File[]) => void;
  readonly removeAttachment: (id: string) => void;
  readonly buildDrawOrigin: (
    initialTab: SheetInitialTab,
  ) => SheetStageOriginInput | null;
  readonly buildLightboxPayload: (
    att: Attachment,
    editable: boolean,
    ctx: { initialTab: SheetInitialTab; artifactId: string },
  ) => SheetLightboxPayload | null;
}

const EMPTY_ATTACHMENTS: readonly Attachment[] = [];

function buildInitialDrafts(
  pending: SheetPendingReplyDraft | undefined,
): Record<string, string> {
  return pending ? { [pending.threadKey]: pending.text } : {};
}

function buildInitialAttachments(
  pending: SheetPendingReplyDraft | undefined,
): Record<string, Attachment[]> {
  return pending ? { [pending.threadKey]: pending.attachments } : {};
}

export function useWorkbenchDrafts(options: {
  readonly selected: WorkbenchItem | null;
  readonly pendingReplyDraft?: SheetPendingReplyDraft;
  readonly onUploadFile: (
    targetId: string,
    file: File,
  ) => Promise<Attachment | null>;
}): WorkbenchDraftsController {
  const { selected, pendingReplyDraft, onUploadFile } = options;
  const [drafts, setDrafts] = useState<Record<string, string>>(() =>
    buildInitialDrafts(pendingReplyDraft),
  );
  const [draftAttachments, setDraftAttachments] = useState<
    Record<string, Attachment[]>
  >(() => buildInitialAttachments(pendingReplyDraft));
  const [uploadingCount, setUploadingCount] = useState(0);
  const [uploadError, setUploadError] = useState<string | null>(null);

  const selectedKey = selected?.key ?? null;
  const currentDraft = selectedKey ? (drafts[selectedKey] ?? "") : "";
  const currentAttachments = selectedKey
    ? (draftAttachments[selectedKey] ?? EMPTY_ATTACHMENTS)
    : EMPTY_ATTACHMENTS;

  const getDraftForKey = useCallback(
    (key: string): string => drafts[key] ?? "",
    [drafts],
  );

  const getAttachmentsForKey = useCallback(
    (key: string): readonly Attachment[] => draftAttachments[key] ?? [],
    [draftAttachments],
  );

  const setDraftForSelected = useCallback(
    (text: string): void => {
      if (!selectedKey) return;
      setDrafts((prev) => ({ ...prev, [selectedKey]: text }));
    },
    [selectedKey],
  );

  const clearDraftForKey = useCallback((key: string): void => {
    setDrafts((prev) => ({ ...prev, [key]: "" }));
    setDraftAttachments((prev) => ({ ...prev, [key]: [] }));
    setUploadError(null);
  }, []);

  const restoreDraftForKey = useCallback(
    (key: string, text: string, attachments: readonly Attachment[]): void => {
      setDrafts((prev) => ({ ...prev, [key]: text }));
      setDraftAttachments((prev) => ({ ...prev, [key]: [...attachments] }));
    },
    [],
  );

  const clearUploadError = useCallback((): void => {
    setUploadError(null);
  }, []);

  const uploadFiles = useCallback(
    (files: readonly File[]): void => {
      if (selected?.kind !== "thread" || files.length === 0) return;
      const threadKey = selected.key;
      const targetId = selected.targetId;
      setUploadError(null);
      setUploadingCount((n) => n + files.length);
      for (const file of files) {
        void onUploadFile(targetId, file)
          .then((att) => {
            if (!att) {
              setUploadError(`Could not upload ${file.name}.`);
              return;
            }
            setDraftAttachments((prev) => ({
              ...prev,
              [threadKey]: [...(prev[threadKey] ?? []), att],
            }));
          })
          .catch(() => {
            setUploadError(`Could not upload ${file.name}.`);
          })
          .finally(() => {
            setUploadingCount((n) => Math.max(0, n - 1));
          });
      }
    },
    [onUploadFile, selected],
  );

  const removeAttachment = useCallback(
    (id: string): void => {
      if (!selectedKey) return;
      setDraftAttachments((prev) => ({
        ...prev,
        [selectedKey]: (prev[selectedKey] ?? []).filter((a) => a.id !== id),
      }));
    },
    [selectedKey],
  );

  const buildDrawOrigin = useCallback(
    (initialTab: SheetInitialTab): SheetStageOriginInput | null => {
      if (selected?.kind !== "thread") return null;
      return {
        initialTab,
        threadKey: selected.key,
        threadId: selected.threadId,
        targetId: selected.targetId,
        draftText: currentDraft,
        attachments: [...currentAttachments],
      };
    },
    [selected, currentDraft, currentAttachments],
  );

  const buildLightboxPayload = useCallback(
    (
      att: Attachment,
      editable: boolean,
      ctx: { initialTab: SheetInitialTab; artifactId: string },
    ): SheetLightboxPayload | null => {
      if (!selected) return null;
      const thread = selected.kind === "thread" ? selected : null;
      return {
        attachment: att,
        editable,
        initialTab: ctx.initialTab,
        initialThreadId: thread?.threadId,
        targetId: thread ? thread.targetId : ctx.artifactId,
        pendingReplyDraft: thread
          ? {
              threadKey: thread.key,
              text: currentDraft,
              attachments: [...currentAttachments],
            }
          : undefined,
      };
    },
    [selected, currentDraft, currentAttachments],
  );

  return {
    currentDraft,
    currentAttachments,
    uploading: uploadingCount > 0,
    uploadError,
    getDraftForKey,
    getAttachmentsForKey,
    setDraftForSelected,
    clearDraftForKey,
    restoreDraftForKey,
    clearUploadError,
    uploadFiles,
    removeAttachment,
    buildDrawOrigin,
    buildLightboxPayload,
  };
}
