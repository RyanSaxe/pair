/**
 * Everything an open surface needs from the overlay root: config, the live
 * store snapshot, runtime commands, route-scoped data, and surface actions.
 */
import { createContext, useContext, useState, type RefObject } from "react";
import type {
  Attachment,
  Note,
  OverlayConfig,
  OverlayOutlineConfig,
  SendIntentOption,
  Thread,
} from "@ryansaxe/pair-protocol/overlay-types";
import type { DockSlot, SafeInsets } from "./dock/dockGeometry.ts";
import type { DockActionsController } from "./hostBridge.ts";
import {
  readBool,
  readFiniteOr,
  readOptionalTrimmed,
  toRecord,
} from "./lib/decode.ts";
import type { OverlayActions } from "./overlayActions.ts";
import type { SurfaceTransitionStore } from "./state/surfaceStack.ts";
import type { FileUploader } from "./state/threadActions.ts";
import type { OverlayCommands } from "./store/commands.ts";
import type { OverlayState, OverlayStore } from "./store/overlayStore.ts";
import type { OverlaySyncRuntime } from "./store/syncEffects.ts";
import type { OverlayTransport } from "./transport.ts";
import type { NotificationsController } from "./workbench/hubDataClient.ts";
import type { WorkbenchStore } from "./workbench/workbenchStore.ts";

export interface RouteConfigState {
  readonly readOnlyNotes: boolean;
  readonly sendDisabledReason: string | undefined;
  readonly scopeCommentsByRevision: boolean;
  readonly suppressStatusPill: boolean;
  readonly loadedRevision: number;
  readonly outline: OverlayOutlineConfig | undefined;
  readonly sendIntents: readonly SendIntentOption[] | undefined;
}

export const isOutlineConfig = (raw: unknown): raw is OverlayOutlineConfig =>
  Array.isArray(toRecord(raw)?.pages);

function isSendIntentOption(raw: unknown): raw is SendIntentOption {
  const rec = toRecord(raw);
  return typeof rec?.id === "string" && typeof rec.label === "string";
}

export function mergeLiveOutline(
  prev: OverlayOutlineConfig | undefined,
  next: OverlayOutlineConfig,
): OverlayOutlineConfig {
  if (!prev) return next;
  const currentId = prev.pages.find((p) => p.current)?.id ?? prev.pages[0]?.id;
  const matched = next.pages.find((p) => p.id === currentId) ?? next.pages[0];
  if (!matched) return next;
  return {
    ...next,
    currentRevision: prev.currentRevision,
    latestRevision: matched.latestRevision,
    latestHref: next.kind === "collection" ? matched.href : next.latestHref,
    pages: next.pages.map((p) =>
      p.id === matched.id
        ? {
            ...p,
            current: true,
            currentRevision: prev.currentRevision,
            revisions: p.revisions.map((r) => ({
              ...r,
              current: r.revision === prev.currentRevision,
            })),
          }
        : { ...p, current: false },
    ),
  };
}

function nextOptional<T>(
  raw: unknown,
  prev: T | undefined,
  parse: { readonly accepts: boolean; readonly value: T | undefined },
): T | undefined {
  if (raw === null) return undefined;
  return parse.accepts ? parse.value : prev;
}

export function applyRouteDetail(
  prev: RouteConfigState,
  detail: Record<string, unknown>,
): RouteConfigState {
  const { outline, sendDisabledReason } = detail;
  const intents = Array.isArray(detail.sendIntents)
    ? detail.sendIntents.filter(isSendIntentOption)
    : null;
  return {
    readOnlyNotes: readBool(detail, "readOnlyNotes") ?? prev.readOnlyNotes,
    scopeCommentsByRevision:
      readBool(detail, "scopeCommentsByRevision") ??
      prev.scopeCommentsByRevision,
    suppressStatusPill:
      readBool(detail, "suppressStatusPill") ?? prev.suppressStatusPill,
    loadedRevision: readFiniteOr(detail.round, prev.loadedRevision),
    outline: nextOptional(outline, prev.outline, {
      accepts: isOutlineConfig(outline),
      value: isOutlineConfig(outline) ? outline : undefined,
    }),
    sendIntents: nextOptional(detail.sendIntents, prev.sendIntents, {
      accepts: intents !== null,
      value: intents?.length ? intents : undefined,
    }),
    sendDisabledReason: nextOptional(
      sendDisabledReason,
      prev.sendDisabledReason,
      {
        accepts: typeof sendDisabledReason === "string",
        value: readOptionalTrimmed(sendDisabledReason),
      },
    ),
  };
}

export type SendUploads = ReturnType<typeof useSendFileUploads>;

export function useSendFileUploads(uploadFile: FileUploader) {
  const [attachments, setAttachments] = useState<readonly Attachment[]>([]);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploadState, setUploadState] = useState<{
    readonly fileName: string;
    readonly progress: number;
  } | null>(null);

  const uploadFiles = async (files: readonly File[]): Promise<void> => {
    setUploadError(null);
    for (const file of files) {
      const onProgress = (progress: number): void =>
        setUploadState({ fileName: file.name, progress });
      onProgress(0);
      try {
        const uploaded = await uploadFile(file, { onProgress });
        if (uploaded) setAttachments((prev) => [...prev, uploaded]);
      } catch {
        setUploadError(`Could not upload ${file.name}.`);
      }
    }
    setUploadState(null);
  };

  return {
    attachments,
    uploadState,
    uploadError,
    uploadFiles: (files: readonly File[]): void => void uploadFiles(files),
    upsertAttachment: (attachment: Attachment, replaceId?: string): void =>
      setAttachments((prev) =>
        prev.some((item) => item.id === replaceId)
          ? prev.map((item) => (item.id === replaceId ? attachment : item))
          : [...prev, attachment],
      ),
    removeAttachment: (id: string): void =>
      setAttachments((prev) => prev.filter((item) => item.id !== id)),
    clearAttachments: (): void => {
      setAttachments([]);
      setUploadError(null);
    },
    clearUploadError: (): void => setUploadError(null),
  };
}

export interface OverlayContextValue {
  readonly config: OverlayConfig;
  readonly hubBase: string;
  readonly hostElement: HTMLElement;
  readonly transport: OverlayTransport;
  readonly store: OverlayStore;
  readonly surfaceTransitionStore: SurfaceTransitionStore;
  readonly state: OverlayState;
  readonly runtime: OverlaySyncRuntime;
  readonly commands: OverlayCommands;
  readonly actions: OverlayActions;
  readonly workbenchStore: WorkbenchStore;
  readonly route: RouteConfigState;
  readonly currentRoute: string;
  readonly routeComments: {
    readonly notes: Note[];
    readonly threads: Thread[];
  };
  readonly notifications: NotificationsController;
  readonly bellUnreadCount: number;
  readonly bellHasWarning: boolean;
  readonly sendUploads: SendUploads;
  readonly dockActions: DockActionsController;
  readonly dockSlot: DockSlot;
  readonly dockFolded: boolean;
  readonly dockSafe: SafeInsets;
  readonly handoffText: string;
  readonly sendSubmitRef: RefObject<(() => void) | null>;
  readonly sheetEscapeRef: RefObject<(() => boolean) | null>;
}

export const OverlayContext = createContext<OverlayContextValue | null>(null);

export function useOverlayContext(): OverlayContextValue {
  const value = useContext(OverlayContext);
  if (!value) {
    throw new Error("OverlayContext is missing above this component.");
  }
  return value;
}
