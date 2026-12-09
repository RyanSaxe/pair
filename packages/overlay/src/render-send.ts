import { getPhaseSendIntents } from "@pair/protocol";
import type { Attachment, FeedbackItem, SendIntent } from "@pair/protocol";
import {
  createCloseButton,
  createEl,
  createIcon,
  createLoadingRow,
} from "./dom-utils.ts";
import type { OverlayState } from "./state.ts";

export interface SendRenderHandlers {
  readonly onClose: () => void;
  readonly onSelectIntent: (intent: SendIntent) => void;
  readonly onSummaryChange: (summary: string) => void;
  readonly onToggleLooksGood: (checked: boolean) => void;
  readonly onRemoveDraft: (id: string) => void;
  readonly onRemoveAttachment: (id: string) => void;
  readonly onUploadFiles: (files: readonly File[]) => void;
  readonly onSubmit: () => void;
}

function renderIntentOptions(
  doc: Document,
  state: OverlayState,
  onSelect: (intent: SendIntent) => void,
): HTMLDivElement {
  const list = createEl(doc, "div", { className: "intent-list" });
  const intents = getPhaseSendIntents(state.phase);
  for (const option of intents) {
    const selected = option.id === state.selectedIntent;
    const btn = createEl(doc, "button", {
      className: "intent-opt",
      attrs: {
        type: "button",
        "aria-pressed": String(selected),
        "data-intent-id": option.id,
      },
      children: [
        createEl(doc, "span", { className: "intent-radio" }),
        createEl(doc, "b", { text: option.label }),
        createEl(doc, "small", { text: option.description }),
      ],
    });
    btn.addEventListener("click", () => {
      onSelect(option.id);
    });
    list.append(btn);
  }
  return list;
}

function formatDraftLabel(draft: FeedbackItem): string {
  const text = draft.text || draft.label || draft.anchor?.quote || draft.kind;
  return text.length > 64 ? `${text.slice(0, 61)}...` : text;
}

function renderDraftList(
  doc: Document,
  drafts: readonly FeedbackItem[],
  onRemove: (id: string) => void,
): HTMLUListElement {
  const ul = createEl(doc, "ul", { className: "draft-list" });
  for (const draft of drafts) {
    const removeBtn = createEl(doc, "button", {
      className: "btn sm quiet",
      text: "Remove",
      attrs: { type: "button" },
    });
    removeBtn.addEventListener("click", () => {
      onRemove(draft.id);
    });
    ul.append(
      createEl(doc, "li", {
        children: [
          createEl(doc, "span", {
            text: `${draft.kind}: ${formatDraftLabel(draft)}`,
          }),
          removeBtn,
        ],
      }),
    );
  }
  return ul;
}

function renderAttachmentsList(
  doc: Document,
  attachments: readonly Attachment[],
  onRemove: (id: string) => void,
): HTMLUListElement | null {
  if (attachments.length === 0) return null;
  const ul = createEl(doc, "ul", { className: "draft-list" });
  for (const att of attachments) {
    const removeBtn = createEl(doc, "button", {
      className: "btn sm quiet",
      text: "Remove",
      attrs: { type: "button" },
    });
    removeBtn.addEventListener("click", () => {
      onRemove(att.id);
    });
    ul.append(
      createEl(doc, "li", {
        children: [
          createEl(doc, "span", {
            text: `${att.name} (${Math.max(1, Math.round(att.bytes / 1024))} KB)`,
          }),
          removeBtn,
        ],
      }),
    );
  }
  return ul;
}

function renderUploadZone(
  doc: Document,
  state: OverlayState,
  onUploadFiles: (files: readonly File[]) => void,
): HTMLDivElement {
  const zone = createEl(doc, "div", { className: "upload-zone" });
  const fileInput = createEl(doc, "input", {
    attrs: { type: "file", multiple: "multiple", "aria-label": "Attach files" },
  });
  fileInput.hidden = true;
  fileInput.addEventListener("change", () => {
    const files = fileInput.files ? [...fileInput.files] : [];
    if (files.length > 0) onUploadFiles(files);
    fileInput.value = "";
  });

  const pickBtn = createEl(doc, "button", {
    className: "btn sm",
    attrs: { type: "button" },
    children: [
      createIcon(doc, "upload"),
      createEl(doc, "span", { text: "Attach file or drop here" }),
    ],
  });
  pickBtn.addEventListener("click", () => {
    fileInput.click();
  });

  zone.addEventListener("dragover", (evt) => {
    evt.preventDefault();
    zone.classList.add("dragover");
  });
  zone.addEventListener("dragleave", () => {
    zone.classList.remove("dragover");
  });
  zone.addEventListener("drop", (evt) => {
    evt.preventDefault();
    zone.classList.remove("dragover");
    const files = evt.dataTransfer?.files ? [...evt.dataTransfer.files] : [];
    if (files.length > 0) onUploadFiles(files);
  });

  zone.append(fileInput, pickBtn);
  if (state.loading.uploading) {
    const barFill = createEl(doc, "i");
    barFill.style.width = `${state.loading.uploadProgress}%`;
    zone.append(
      createEl(doc, "div", { className: "upload-bar", children: [barFill] }),
    );
  }
  return zone;
}

function formatSendHeading(state: OverlayState): string {
  const count = state.drafts.length;
  if (count === 0) return "Send feedback";
  const noun = count === 1 ? "draft" : "drafts";
  if (state.liveness !== "live") {
    return `${count} ${noun} saved`;
  }
  const suffix = state.agentName ? ` to ${state.agentName}` : "";
  return `Send ${count} ${noun}${suffix}`;
}

function canSubmitFeedback(state: OverlayState): boolean {
  if (state.liveness !== "live") return false;
  if (state.loading.sending || state.loading.uploading) return false;
  return (
    state.drafts.length > 0 ||
    state.attachments.length > 0 ||
    state.sendSummary.trim().length > 0 ||
    state.everythingElseLooksGood
  );
}

function renderSummaryAndToggle(
  doc: Document,
  state: OverlayState,
  handlers: SendRenderHandlers,
): DocumentFragment {
  const frag = doc.createDocumentFragment();
  const summaryWrap = createEl(doc, "div");
  summaryWrap.style.padding = "0 14px 8px";
  const summaryInput = createEl(doc, "textarea", {
    className: "field",
    attrs: {
      placeholder: "Optional summary for the agent (Cmd/Ctrl+Enter to send)",
      "aria-label": "Feedback summary",
      "data-pair-send-summary": "1",
    },
  });
  summaryInput.value = state.sendSummary;
  summaryInput.addEventListener("input", () => {
    handlers.onSummaryChange(summaryInput.value);
  });
  summaryInput.addEventListener("keydown", (evt) => {
    if ((evt.metaKey || evt.ctrlKey) && evt.key === "Enter") {
      evt.preventDefault();
      handlers.onSubmit();
    }
  });
  summaryWrap.append(summaryInput);

  const checkInput = createEl(doc, "input", {
    attrs: { type: "checkbox" },
  });
  checkInput.checked = state.everythingElseLooksGood;
  checkInput.addEventListener("change", () => {
    handlers.onToggleLooksGood(checkInput.checked);
  });
  const checkLabel = createEl(doc, "label", {
    children: [
      checkInput,
      createEl(doc, "span", { text: "Everything else looks good" }),
    ],
  });
  checkLabel.style.display = "flex";
  checkLabel.style.alignItems = "center";
  checkLabel.style.gap = "8px";
  checkLabel.style.padding = "0 14px 8px";
  checkLabel.style.fontSize = "12px";
  checkLabel.style.color = "var(--fg-2)";
  frag.append(summaryWrap, checkLabel);
  return frag;
}

export function renderSendModal(
  doc: Document,
  state: OverlayState,
  handlers: SendRenderHandlers,
): HTMLDivElement {
  const header = createEl(doc, "div", {
    className: "sheet-h",
    children: [
      createEl(doc, "b", { text: formatSendHeading(state) }),
      createCloseButton(doc, handlers.onClose),
    ],
  });

  const sheet = createEl(doc, "div", {
    className: "sheet",
    attrs: {
      role: "dialog",
      "aria-label": "Send feedback",
      "data-pair-modal": "send",
    },
    children: [header],
  });

  if (state.liveness !== "live") {
    sheet.append(
      createEl(doc, "p", {
        className: "sheet-p",
        text: "No agent is connected. Drafts stay here until an agent attaches, or you can copy a handoff snippet.",
      }),
    );
  }

  sheet.append(renderIntentOptions(doc, state, handlers.onSelectIntent));

  if (state.drafts.length > 0) {
    sheet.append(renderDraftList(doc, state.drafts, handlers.onRemoveDraft));
  }

  const attList = renderAttachmentsList(
    doc,
    state.attachments,
    handlers.onRemoveAttachment,
  );
  if (attList) sheet.append(attList);

  sheet.append(renderUploadZone(doc, state, handlers.onUploadFiles));
  sheet.append(renderSummaryAndToggle(doc, state, handlers));

  if (state.loading.sending) {
    sheet.append(createLoadingRow(doc, "Sending feedback..."));
  }

  const cancelBtn = createEl(doc, "button", {
    className: "btn quiet",
    text: "Cancel",
    attrs: { type: "button" },
  });
  cancelBtn.addEventListener("click", handlers.onClose);

  const sendBtn = createEl(doc, "button", {
    className: "btn primary",
    text: state.loading.sending ? "Sending..." : "Send",
    attrs: { type: "button", "data-pair-send-submit": "1" },
  });
  sendBtn.disabled = !canSubmitFeedback(state);
  sendBtn.addEventListener("click", handlers.onSubmit);

  sheet.append(
    createEl(doc, "div", {
      className: "sheet-f",
      children: [cancelBtn, sendBtn],
    }),
  );

  return sheet;
}
