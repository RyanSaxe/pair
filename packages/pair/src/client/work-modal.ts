import type { ProposalPrimaryAction, WorkTabId } from "../shared/work-copy.ts";
import { closeOverlayModal, openOverlayModal } from "./overlay-bridge.ts";
import type { OverlayModalState, OverlayModalSubmitResult } from "./types.ts";
import { isRecord } from "./types.ts";

export interface DraftImage {
  readonly id: string;
  readonly name: string;
  readonly mimeType: string;
  readonly url: string;
  readonly kind?: "drawing";
  readonly scene?: unknown;
}

export interface NewWorkDraft {
  readonly title: string;
  readonly delivers: string;
  readonly place: ProposalPrimaryAction;
  readonly planItFirst: boolean;
  readonly images: readonly DraftImage[];
}

export interface NewWorkModalController {
  readonly isOpen: () => boolean;
  readonly setOpen: (open: boolean) => void;
  readonly syncToggleExpanded: () => void;
}

export function isPrimaryAction(
  value: unknown,
): value is ProposalPrimaryAction {
  return value === "here" || value === "sub" || value === "agent";
}

function defaultNewWorkDraft(): NewWorkDraft {
  return {
    title: "",
    delivers: "",
    place: "here",
    planItFirst: false,
    images: [],
  };
}

function isSafeRelativeUrl(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.startsWith("/") &&
    !value.startsWith("//")
  );
}

function toDraftImage(
  item: Record<string, unknown>,
  url: string,
): DraftImage | null {
  if (typeof item.id !== "string") return null;
  const rawName = typeof item.name === "string" ? item.name : item.fileName;
  const name = typeof rawName === "string" && rawName ? rawName : "image";
  const mimeType =
    typeof item.mimeType === "string" && item.mimeType
      ? item.mimeType
      : "image/png";
  const out: DraftImage = {
    id: item.id,
    name,
    mimeType,
    url,
    ...(item.kind === "drawing" ? { kind: "drawing" } : {}),
    ...(item.scene === undefined ? {} : { scene: item.scene }),
  };
  return out;
}

function sanitizeDraftImages(raw: unknown): DraftImage[] {
  if (!Array.isArray(raw)) return [];
  const out: DraftImage[] = [];
  for (const item of raw) {
    if (!isRecord(item) || !isSafeRelativeUrl(item.url)) continue;
    const img = toDraftImage(item, item.url);
    if (img) out.push(img);
  }
  return out.slice(0, 12);
}

function resolveAttachmentUrl(att: Record<string, unknown>): string | null {
  if (isSafeRelativeUrl(att.url)) return att.url;
  if (isSafeRelativeUrl(att.filePath)) return att.filePath;
  return null;
}

function modalAttachmentsToDraftImages(attachments: unknown): DraftImage[] {
  if (!Array.isArray(attachments)) return [];
  const mapped: DraftImage[] = [];
  for (const att of attachments) {
    if (!isRecord(att)) continue;
    const url = resolveAttachmentUrl(att);
    if (!url) continue;
    const img = toDraftImage(att, url);
    if (img) mapped.push(img);
  }
  return mapped.slice(0, 12);
}

function modalStateToDraft(
  state: OverlayModalState | null | undefined,
): NewWorkDraft {
  const vals = state && isRecord(state.values) ? state.values : {};
  return {
    title: typeof vals.title === "string" ? vals.title : "",
    delivers: typeof vals.delivers === "string" ? vals.delivers : "",
    place: isPrimaryAction(vals.place) ? vals.place : "here",
    planItFirst: vals.planItFirst === true,
    images: modalAttachmentsToDraftImages(state?.attachments),
  };
}

function buildNewWorkModalSpec(
  draft: NewWorkDraft,
  callbacks: {
    readonly onDraftChange: (state: OverlayModalState) => void;
    readonly onSubmit: (
      actionId: string,
      state: OverlayModalState,
    ) => Promise<OverlayModalSubmitResult>;
    readonly onClose: () => void;
  },
): Record<string, unknown> {
  return {
    id: "new-work-item",
    title: "New work item",
    restoreSelector: "[data-work-new-toggle]",
    fields: [
      {
        kind: "text",
        id: "title",
        label: "Title",
        placeholder: "Short title for the work",
        maxLength: 240,
        required: true,
      },
      {
        kind: "composer",
        id: "delivers",
        label: "Description",
        placeholder: "What this work should deliver",
        maxLength: 4000,
        counterThreshold: 3000,
        allowAttach: true,
        accept: "image/*",
        allowDraw: true,
        maxAttachments: 12,
      },
      {
        kind: "radio-cards",
        id: "place",
        label: "Where it runs",
        options: [
          {
            value: "here",
            title: "Here",
            description: "This agent builds it in this session.",
          },
          {
            value: "sub",
            title: "Sub-session",
            description: "A child agent builds it separately.",
          },
          {
            value: "agent",
            title: "New agent",
            description: "A fresh agent builds it on its own.",
          },
        ],
      },
    ],
    footerToggle: { id: "planItFirst", label: "Plan it first" },
    actions: [
      { id: "save", label: "Save for later" },
      { id: "start", label: "Start", primary: true, submit: true },
    ],
    initialValues: {
      title: draft.title,
      delivers: draft.delivers,
      place: draft.place,
      planItFirst: draft.planItFirst,
    },
    initialAttachments: draft.images.map((img) => ({
      id: img.id,
      kind: img.kind === "drawing" ? "drawing" : "image",
      fileName: img.name,
      mimeType: img.mimeType,
      filePath: img.url,
      ...(img.scene === undefined ? {} : { scene: img.scene }),
    })),
    onDraftChange: callbacks.onDraftChange,
    onSubmit: callbacks.onSubmit,
    onClose: callbacks.onClose,
  };
}

async function postNewWorkItem(
  sessionId: string,
  draft: NewWorkDraft,
  mode: "start" | "save",
): Promise<OverlayModalSubmitResult> {
  const title = draft.title.trim();
  const delivers = draft.delivers.trim();
  if (!title) return { close: false, error: "Title is required." };
  if (delivers.length > 4000) {
    return {
      close: false,
      error: "Description must be 4,000 characters or fewer.",
    };
  }
  try {
    const res = await fetch(
      `/api/pair/sessions/${encodeURIComponent(sessionId)}/work-items`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title,
          delivers,
          place: draft.place,
          planItFirst: draft.planItFirst,
          mode,
          images: draft.images.map(({ id, name, mimeType, url }) => ({
            id,
            name,
            mimeType,
            url,
          })),
        }),
      },
    );
    const data: unknown = await res.json().catch(() => ({}));
    if (res.ok) return { close: true };
    const msg =
      isRecord(data) && typeof data.error === "string"
        ? data.error
        : "Could not save work item.";
    return { close: false, error: msg };
  } catch {
    return { close: false, error: "Could not save work item." };
  }
}

export function createNewWorkModalController(deps: {
  readonly sessionId: string;
  readonly onSaved: (nextTab: WorkTabId) => void;
  readonly onStateChange: () => void;
}): NewWorkModalController {
  let open = false;
  const storageKey = `pair:new-work-draft:${deps.sessionId}`;

  function readDraft(): NewWorkDraft {
    try {
      const raw = window.localStorage.getItem(storageKey);
      if (!raw) return defaultNewWorkDraft();
      const parsed: unknown = JSON.parse(raw);
      if (!isRecord(parsed)) return defaultNewWorkDraft();
      return {
        title: typeof parsed.title === "string" ? parsed.title : "",
        delivers: typeof parsed.delivers === "string" ? parsed.delivers : "",
        place: isPrimaryAction(parsed.place) ? parsed.place : "here",
        planItFirst: parsed.planItFirst === true,
        images: sanitizeDraftImages(parsed.images),
      };
    } catch {
      return defaultNewWorkDraft();
    }
  }

  function writeDraft(draft: NewWorkDraft): void {
    try {
      const empty =
        !draft.title &&
        !draft.delivers &&
        draft.place === "here" &&
        !draft.planItFirst &&
        draft.images.length === 0;
      if (empty) window.localStorage.removeItem(storageKey);
      else window.localStorage.setItem(storageKey, JSON.stringify(draft));
    } catch {}
  }

  function syncToggleExpanded(): void {
    document
      .querySelector("[data-work-new-toggle]")
      ?.setAttribute("aria-expanded", String(open));
  }

  function onClose(): void {
    if (!open) return;
    open = false;
    syncToggleExpanded();
    deps.onStateChange();
  }

  async function onSubmit(
    actionId: string,
    state: OverlayModalState,
  ): Promise<OverlayModalSubmitResult> {
    const mode = actionId === "start" ? "start" : "save";
    const draft = modalStateToDraft(state);
    const result = await postNewWorkItem(deps.sessionId, draft, mode);
    if (!result.close) return result;
    try {
      window.localStorage.removeItem(storageKey);
    } catch {}
    open = false;
    syncToggleExpanded();
    let nextTab: WorkTabId = "done";
    if (mode === "save") nextTab = "proposed";
    else if (draft.place === "here") nextTab = "running";
    deps.onSaved(nextTab);
    return result;
  }

  return {
    isOpen: () => open,
    syncToggleExpanded,
    setOpen(nextOpen) {
      if (nextOpen) {
        const spec = buildNewWorkModalSpec(readDraft(), {
          onDraftChange: (state) => writeDraft(modalStateToDraft(state)),
          onSubmit,
          onClose,
        });
        if (!openOverlayModal(spec)) return;
        open = true;
        syncToggleExpanded();
        deps.onStateChange();
        return;
      }
      const wasOpen = open;
      open = false;
      syncToggleExpanded();
      closeOverlayModal("new-work-item");
      if (wasOpen) deps.onStateChange();
    },
  };
}
