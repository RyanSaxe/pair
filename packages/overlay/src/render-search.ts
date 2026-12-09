import type { SearchHit } from "@pair/protocol";
import {
  createCloseButton,
  createEl,
  createIcon,
  createLoadingRow,
} from "./dom-utils.ts";
import { extractSearchNamespaces } from "./state.ts";
import type { OverlayState } from "./state.ts";

export interface SearchRenderHandlers {
  readonly onClose: () => void;
  readonly onQueryChange: (query: string) => void;
  readonly onSelectNamespace: (namespace: string | null) => void;
  readonly onOpenHit: (hit: SearchHit) => void;
  readonly onCurateHit: (
    docId: string,
    action: "pin" | "exclude" | "clear",
  ) => void;
}

function renderNamespacePills(options: {
  doc: Document;
  namespaces: readonly string[];
  active: string | null;
  onSelect: (ns: string | null) => void;
}): HTMLDivElement | null {
  const { doc, namespaces, active, onSelect } = options;
  if (namespaces.length <= 1) return null;

  const chips = createEl(doc, "div", { className: "chips" });
  const allBtn = createEl(doc, "button", {
    className: "chip",
    text: "All",
    attrs: { type: "button", "aria-pressed": String(active === null) },
  });
  allBtn.addEventListener("click", () => {
    onSelect(null);
  });
  chips.append(allBtn);

  for (const ns of namespaces) {
    const btn = createEl(doc, "button", {
      className: "chip",
      text: ns,
      attrs: { type: "button", "aria-pressed": String(active === ns) },
    });
    btn.addEventListener("click", () => {
      onSelect(ns);
    });
    chips.append(btn);
  }
  return chips;
}

function renderSearchHitRow(options: {
  doc: Document;
  hit: SearchHit;
  onOpen: (hit: SearchHit) => void;
  onCurate: (docId: string, action: "pin" | "exclude" | "clear") => void;
}): HTMLDivElement {
  const { doc, hit, onOpen, onCurate } = options;
  const isPinned = hit.document.tier === "pinned";
  const tierClass = isPinned ? "badge accent" : "badge";

  const mainBtn = createEl(doc, "button", {
    className: "search-main",
    attrs: { type: "button" },
    children: [
      createEl(doc, "div", {
        className: "search-title",
        children: [
          createEl(doc, "span", { text: hit.document.title }),
          createEl(doc, "span", {
            className: tierClass,
            text: hit.document.tier,
          }),
        ],
      }),
      createEl(doc, "div", { className: "search-snip", text: hit.snippet }),
    ],
  });
  mainBtn.addEventListener("click", () => {
    onOpen(hit);
  });

  const pinBtn = createEl(doc, "button", {
    className: "btn sm quiet",
    attrs: {
      type: "button",
      title: isPinned ? "Unpin result" : "Pin result",
      "aria-label": isPinned ? "Unpin result" : "Pin result",
      "data-curate-pin": hit.document.id,
    },
    children: [createIcon(doc, "pin")],
  });
  pinBtn.addEventListener("click", () => {
    onCurate(hit.document.id, isPinned ? "clear" : "pin");
  });

  const excludeBtn = createEl(doc, "button", {
    className: "btn sm quiet",
    attrs: {
      type: "button",
      title: "Exclude from search",
      "aria-label": "Exclude from search",
      "data-curate-exclude": hit.document.id,
    },
    children: [createIcon(doc, "eyeOff")],
  });
  excludeBtn.addEventListener("click", () => {
    onCurate(hit.document.id, "exclude");
  });

  return createEl(doc, "div", {
    className: "search-row",
    attrs: { "data-search-doc": hit.document.id },
    children: [
      mainBtn,
      createEl(doc, "div", {
        className: "search-acts",
        children: [pinBtn, excludeBtn],
      }),
    ],
  });
}

export function renderSearchModal(
  doc: Document,
  state: OverlayState,
  handlers: SearchRenderHandlers,
): HTMLDivElement {
  const input = createEl(doc, "input", {
    className: "search-input",
    attrs: {
      type: "search",
      placeholder: "Search pages, notes, and targets...",
      "aria-label": "Search",
      "data-pair-search-input": "1",
    },
  });
  input.value = state.searchQuery;
  input.addEventListener("input", () => {
    handlers.onQueryChange(input.value);
  });

  const head = createEl(doc, "div", {
    className: "search-head",
    children: [
      createIcon(doc, "search"),
      input,
      createCloseButton(doc, handlers.onClose),
    ],
  });

  const body = createEl(doc, "div", { className: "sheet-b" });
  const namespaces = extractSearchNamespaces(state.searchHits);
  const pills = renderNamespacePills({
    doc,
    namespaces,
    active: state.searchNamespace,
    onSelect: handlers.onSelectNamespace,
  });
  if (pills) body.append(pills);

  if (state.loading.search) {
    body.append(createLoadingRow(doc, "Searching..."));
  } else if (state.searchHits.length === 0) {
    body.append(
      createEl(doc, "div", {
        className: "calm",
        text:
          state.searchQuery.trim().length > 0
            ? "No matching results."
            : "Type to search across live, recent, and pinned targets.",
      }),
    );
  } else {
    for (const hit of state.searchHits) {
      body.append(
        renderSearchHitRow({
          doc,
          hit,
          onOpen: handlers.onOpenHit,
          onCurate: handlers.onCurateHit,
        }),
      );
    }
  }

  return createEl(doc, "div", {
    className: "sheet wide",
    attrs: {
      role: "dialog",
      "aria-label": "Search command sheet",
      "data-pair-modal": "search",
    },
    children: [head, body],
  });
}
