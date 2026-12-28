import { isProposalPrimaryAction } from "../shared/work-copy.ts";
import type { ProposalPrimaryAction, WorkTabId } from "../shared/work-copy.ts";
import { closeOverlayModal, openOverlayModal } from "./dom.ts";
import type { OverlayModalState, OverlayModalSubmitResult } from "./types.ts";
import { isRecord } from "./types.ts";

interface DraftImage {
  readonly id: string;
  readonly name: string;
  readonly mimeType: string;
  readonly url: string;
  readonly kind?: "drawing";
  readonly scene?: unknown;
}

interface NewWorkDraft {
  readonly title: string;
  readonly delivers: string;
  readonly place: ProposalPrimaryAction;
  readonly planItFirst: boolean;
  readonly images: readonly DraftImage[];
}

interface NewWorkModalController {
  readonly isOpen: () => boolean;
  readonly setOpen: (open: boolean) => void;
  readonly syncToggleExpanded: () => void;
}

const EMPTY_DRAFT: NewWorkDraft = {
  title: "",
  delivers: "",
  place: "here",
  planItFirst: false,
  images: [],
};

const MODAL_FIELDS = [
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
] as const;

function isSafeRelativeUrl(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.startsWith("/") &&
    !value.startsWith("//")
  );
}

function resolveDraftImageUrl(
  item: Record<string, unknown>,
  allowFilePath: boolean,
): string | null {
  if (isSafeRelativeUrl(item.url)) return item.url;
  return allowFilePath && isSafeRelativeUrl(item.filePath)
    ? item.filePath
    : null;
}

function toDraftImage(
  item: Record<string, unknown>,
  allowFilePath: boolean,
): DraftImage | null {
  const url = resolveDraftImageUrl(item, allowFilePath);
  if (typeof item.id !== "string" || !url) return null;
  const rawName = typeof item.name === "string" ? item.name : item.fileName;
  const name = typeof rawName === "string" && rawName ? rawName : "image";
  const mimeType =
    typeof item.mimeType === "string" && item.mimeType
      ? item.mimeType
      : "image/png";
  return {
    id: item.id,
    name,
    mimeType,
    url,
    ...(item.kind === "drawing" ? { kind: "drawing" } : {}),
    ...(item.scene === undefined ? {} : { scene: item.scene }),
  };
}

function parseDraftImages(raw: unknown, allowFilePath: boolean): DraftImage[] {
  if (!Array.isArray(raw)) return [];
  const out: DraftImage[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const img = toDraftImage(item, allowFilePath);
    if (img) out.push(img);
  }
  return out.slice(0, 12);
}

function normalizeDraft(
  rec: Record<string, unknown>,
  images: readonly DraftImage[],
): NewWorkDraft {
  return {
    title: typeof rec.title === "string" ? rec.title : "",
    delivers: typeof rec.delivers === "string" ? rec.delivers : "",
    place: isProposalPrimaryAction(rec.place) ? rec.place : "here",
    planItFirst: rec.planItFirst === true,
    images,
  };
}

function modalStateToDraft(
  state: OverlayModalState | null | undefined,
): NewWorkDraft {
  const vals = state && isRecord(state.values) ? state.values : {};
  return normalizeDraft(vals, parseDraftImages(state?.attachments, true));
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
    fields: MODAL_FIELDS,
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
    ...callbacks,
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
  readonly getSessionId: () => string;
  readonly onSaved: (nextTab: WorkTabId) => void;
  readonly onStateChange: () => void;
}): NewWorkModalController {
  let open = false;
  const storageKey = (): string => `pair:new-work-draft:${deps.getSessionId()}`;

  function readDraft(): NewWorkDraft {
    try {
      const raw = window.localStorage.getItem(storageKey());
      const parsed: unknown = raw ? JSON.parse(raw) : null;
      if (!isRecord(parsed)) return EMPTY_DRAFT;
      return normalizeDraft(parsed, parseDraftImages(parsed.images, false));
    } catch {
      return EMPTY_DRAFT;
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
      if (empty) window.localStorage.removeItem(storageKey());
      else window.localStorage.setItem(storageKey(), JSON.stringify(draft));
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
    const result = await postNewWorkItem(deps.getSessionId(), draft, mode);
    if (!result.close) return result;
    try {
      window.localStorage.removeItem(storageKey());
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
