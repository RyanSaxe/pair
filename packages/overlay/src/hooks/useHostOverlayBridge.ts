/**
 * Host overlay bridge hooks: subscribes to the generic DockActionRegistry
 * (dockActions, settingsSections, dockHidden, hostStatus) and manages binary
 * file uploads queued in the Send popover.
 */
import { useCallback, useEffect, useState, type Dispatch } from "react";
import type {
  Attachment,
  DockActionConfig,
  SettingsSectionConfig,
} from "@ryansaxe/pair-protocol/overlay-types";
import {
  createDockActionRegistry,
  type DockActionRegistry,
  type HostStatusMessage,
} from "../dockActions.ts";
import { createInitialHostModalValues } from "../hostModalTypes.ts";
import { IDLE_SURFACE, type SurfaceAction } from "../state/surface.ts";
import { uploadBinaryFile, type OverlayTransport } from "../transport.ts";

export function useDockActionsState(
  configActions: readonly DockActionConfig[] | undefined,
  configSettings: readonly SettingsSectionConfig[] | undefined,
  externalRegistry?: DockActionRegistry,
): {
  actions: readonly DockActionConfig[];
  settingsSections: readonly SettingsSectionConfig[];
  dockHidden: boolean;
  hostStatus: HostStatusMessage | null;
  trigger: (action: DockActionConfig) => void;
  triggerSettingChange: (
    section: SettingsSectionConfig,
    fieldId: string,
    value: unknown,
  ) => void;
} {
  const [fallbackRegistry] = useState(() =>
    externalRegistry
      ? null
      : createDockActionRegistry(configActions, configSettings),
  );
  const registry = externalRegistry ?? fallbackRegistry;
  const [list, setList] = useState<readonly DockActionConfig[]>(() =>
    registry ? registry.getActions() : [],
  );
  const [settingsSections, setSettingsSections] = useState<
    readonly SettingsSectionConfig[]
  >(() => (registry ? registry.getSettingsSections() : []));
  const [dockHidden, setDockHidden] = useState<boolean>(() =>
    registry ? registry.isDockHidden() : false,
  );
  const [hostStatus, setHostStatus] = useState<HostStatusMessage | null>(() =>
    registry ? registry.getHostStatus() : null,
  );

  useEffect(() => {
    if (!registry) return undefined;
    return registry.subscribe(() => {
      setList(registry.getActions());
      setSettingsSections(registry.getSettingsSections());
      setDockHidden(registry.isDockHidden());
      setHostStatus(registry.getHostStatus());
    });
  }, [registry]);

  const trigger = useCallback(
    (action: DockActionConfig): void => {
      registry?.triggerAction(action);
    },
    [registry],
  );
  const triggerSettingChange = useCallback(
    (section: SettingsSectionConfig, fieldId: string, value: unknown): void => {
      registry?.triggerSettingChange(section, fieldId, value);
    },
    [registry],
  );
  return {
    actions: list,
    settingsSections,
    dockHidden,
    hostStatus,
    trigger,
    triggerSettingChange,
  };
}

export function useHostModalCommands(
  registry: DockActionRegistry | undefined,
  dispatch: Dispatch<SurfaceAction>,
): void {
  useEffect(() => {
    if (!registry) return undefined;
    return registry.subscribeModalCommands((cmd) => {
      if (cmd.kind === "close") {
        dispatch({
          type: "set_surface",
          next: IDLE_SURFACE,
          onlyIfKind: "host-modal",
        });
        return;
      }
      dispatch({
        type: "set_surface",
        next: {
          kind: "host-modal",
          spec: cmd.spec,
          values: createInitialHostModalValues(cmd.spec),
          attachments: cmd.spec.initialAttachments
            ? [...cmd.spec.initialAttachments]
            : [],
        },
      });
    });
  }, [registry, dispatch]);
}

export function useSendFileUploads(options: {
  hubBase: string;
  artifactId: string;
  transport: OverlayTransport;
}): {
  attachments: Attachment[];
  uploadState: { fileName: string; progress: number } | null;
  uploadError: string | null;
  uploadFiles: (files: readonly File[]) => void;
  upsertAttachment: (attachment: Attachment, replaceId?: string) => void;
  removeAttachment: (id: string) => void;
  clearAttachments: () => void;
  clearUploadError: () => void;
} {
  const { hubBase, artifactId, transport } = options;
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [uploadState, setUploadState] = useState<{
    fileName: string;
    progress: number;
  } | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);

  const uploadFiles = useCallback(
    (files: readonly File[]): void => {
      setUploadError(null);
      void (async (): Promise<void> => {
        for (const file of files) {
          setUploadState({ fileName: file.name, progress: 0 });
          try {
            const uploaded = await uploadBinaryFile({
              file,
              hubBase,
              artifactId,
              transport,
              onProgress: (progress) =>
                setUploadState({ fileName: file.name, progress }),
            });
            if (uploaded) setAttachments((prev) => [...prev, uploaded]);
          } catch {
            setUploadError(`Could not upload ${file.name}.`);
          }
        }
        setUploadState(null);
      })();
    },
    [hubBase, artifactId, transport],
  );

  const upsertAttachment = useCallback(
    (attachment: Attachment, replaceId?: string): void => {
      setAttachments((prev) => {
        if (!replaceId) return [...prev, attachment];
        const idx = prev.findIndex((item) => item.id === replaceId);
        if (idx < 0) return [...prev, attachment];
        return prev.map((item, i) => (i === idx ? attachment : item));
      });
    },
    [],
  );

  const removeAttachment = useCallback((id: string): void => {
    setAttachments((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const clearAttachments = useCallback((): void => {
    setAttachments([]);
    setUploadError(null);
  }, []);

  const clearUploadError = useCallback((): void => {
    setUploadError(null);
  }, []);

  return {
    attachments,
    uploadState,
    uploadError,
    uploadFiles,
    upsertAttachment,
    removeAttachment,
    clearAttachments,
    clearUploadError,
  };
}
