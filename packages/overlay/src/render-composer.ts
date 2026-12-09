import { createCloseButton, createEl } from "./dom-utils.ts";
import { formatOfflineHandoff } from "./state.ts";
import type { ComposerMode, OverlayState } from "./state.ts";

export interface ComposerRenderHandlers {
  readonly onClose: () => void;
  readonly onSelectMode: (mode: ComposerMode) => void;
  readonly onTextChange: (text: string) => void;
  readonly onClearDrawing: () => void;
  readonly onSubmit: () => void;
}

export interface HandoffRenderHandlers {
  readonly onClose: () => void;
  readonly onCopyAgain: () => void;
}

export function renderComposerModal(
  doc: Document,
  state: OverlayState,
  handlers: ComposerRenderHandlers,
): HTMLDivElement {
  const mode = state.composer.mode;
  const header = createEl(doc, "div", {
    className: "sheet-h",
    children: [
      createEl(doc, "b", {
        text: mode === "ask" ? "Ask agent in thread" : "Add draft note",
      }),
      createCloseButton(doc, handlers.onClose),
    ],
  });

  const noteTab = createEl(doc, "button", {
    text: "Note (draft)",
    attrs: {
      type: "button",
      role: "tab",
      "aria-selected": String(mode === "note"),
    },
  });
  noteTab.addEventListener("click", () => {
    handlers.onSelectMode("note");
  });

  const askTab = createEl(doc, "button", {
    text: "Ask (live thread)",
    attrs: {
      type: "button",
      role: "tab",
      "aria-selected": String(mode === "ask"),
    },
  });
  askTab.addEventListener("click", () => {
    handlers.onSelectMode("ask");
  });

  const tabs = createEl(doc, "div", {
    className: "tabs",
    attrs: { role: "tablist" },
    children: [noteTab, askTab],
  });

  const sheet = createEl(doc, "div", {
    className: "sheet",
    attrs: {
      role: "dialog",
      "aria-label": "Note and Ask composer",
      "data-pair-modal": "composer",
    },
    children: [header, tabs],
  });

  if (state.composer.anchor?.quote) {
    const quote = createEl(doc, "div", {
      className: "quote-box",
      text: state.composer.anchor.quote,
    });
    quote.style.marginTop = "10px";
    sheet.append(quote);
  }

  if (state.pendingDrawing) {
    const img = createEl(doc, "img", {
      attrs: { src: state.pendingDrawing.dataUrl, alt: "Attached drawing" },
    });
    const clearBtn = createEl(doc, "button", {
      className: "btn sm quiet",
      text: "Remove",
      attrs: { type: "button" },
    });
    clearBtn.addEventListener("click", handlers.onClearDrawing);
    const preview = createEl(doc, "div", {
      className: "drawing-preview",
      children: [
        img,
        createEl(doc, "span", {
          text: `Drawing attached (${state.pendingDrawing.width}x${state.pendingDrawing.height})`,
        }),
        clearBtn,
      ],
    });
    preview.style.marginTop = "10px";
    sheet.append(preview);
  }

  const body = createEl(doc, "div");
  body.style.padding = "10px 14px 4px";
  const textarea = createEl(doc, "textarea", {
    className: "field",
    attrs: {
      placeholder:
        mode === "ask"
          ? "Ask a question about this anchor... (Enter to post)"
          : "Write a note... (Enter to save draft)",
      "aria-label": "Note text",
      "data-pair-composer-input": "1",
    },
  });
  textarea.value = state.composer.text;
  textarea.addEventListener("input", () => {
    handlers.onTextChange(textarea.value);
  });
  textarea.addEventListener("keydown", (evt) => {
    if (evt.key === "Enter" && !evt.shiftKey) {
      evt.preventDefault();
      handlers.onSubmit();
    }
  });
  body.append(textarea);
  sheet.append(body);

  const cancelBtn = createEl(doc, "button", {
    className: "btn quiet",
    text: "Cancel",
    attrs: { type: "button" },
  });
  cancelBtn.addEventListener("click", handlers.onClose);

  const submitBtn = createEl(doc, "button", {
    className: "btn primary",
    text: mode === "ask" ? "Ask agent" : "Save draft",
    attrs: { type: "button", "data-pair-composer-submit": "1" },
  });
  submitBtn.addEventListener("click", handlers.onSubmit);

  sheet.append(
    createEl(doc, "div", {
      className: "sheet-f",
      children: [cancelBtn, submitBtn],
    }),
  );
  return sheet;
}

export function renderHandoffModal(
  doc: Document,
  state: OverlayState,
  handlers: HandoffRenderHandlers,
): HTMLDivElement {
  const snippet = formatOfflineHandoff(state);
  const copyBtn = createEl(doc, "button", {
    className: "btn primary",
    text: state.handoffCopied ? "Copied" : "Copy handoff",
    attrs: { type: "button" },
  });
  copyBtn.addEventListener("click", handlers.onCopyAgain);

  return createEl(doc, "div", {
    className: "sheet",
    attrs: {
      role: "dialog",
      "aria-label": "Offline handoff",
      "data-pair-modal": "handoff",
    },
    children: [
      createEl(doc, "div", {
        className: "sheet-h",
        children: [
          createEl(doc, "b", { text: "Handoff snippet" }),
          createCloseButton(doc, handlers.onClose),
        ],
      }),
      createEl(doc, "p", {
        className: "sheet-p",
        text: "Paste this into any agent CLI so it picks up where this session left off:",
      }),
      createEl(doc, "pre", { className: "handoff", text: snippet }),
      createEl(doc, "div", { className: "sheet-f", children: [copyBtn] }),
    ],
  });
}
