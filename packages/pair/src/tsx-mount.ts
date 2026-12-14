import { VENDOR_IMPORT_ENTRIES } from "@ryansaxe/pair-server";

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function safeJsonForScript(value: unknown): string {
  return JSON.stringify(value).replaceAll("<", "\\u003c");
}

export function buildPairImportMapTag(): string {
  const imports: Record<string, string> = {};
  for (const [specifier, fileName] of VENDOR_IMPORT_ENTRIES) {
    imports[specifier] = `/__pair/vendor/${fileName}`;
  }
  return `<script type="importmap">${safeJsonForScript({ imports })}</script>`;
}

export function buildTsxCompileErrorMarkup(message: string): string {
  const clean = message.replace(/^TSX compile error:\s*/i, "");
  return `<section class="pk-callout" data-tone="danger" data-tsx-error="1">
  <div class="pk-callout-title">TSX compile error</div>
  <pre class="pk-error-pre">${escapeHtml(clean)}</pre>
</section>`;
}

export function buildTsxMountMarkup(moduleUrl: string): string {
  const safeUrl = safeJsonForScript(moduleUrl);
  return `<div id="__pair_tsx_root__" data-tsx-page="1"></div>
<script id="__pair_data__" type="application/json">{}</script>
<script type="module">
  import { Component as ReactComponent, createElement } from "react";
  import { createRoot } from "react-dom/client";

  const rootEl = document.getElementById("__pair_tsx_root__");
  const dataEl = document.getElementById("__pair_data__");
  const data = dataEl?.textContent ? JSON.parse(dataEl.textContent) : {};

  function showError(err) {
    if (!rootEl) return;
    const msg = err instanceof Error ? (err.stack || err.message) : String(err);
    const box = document.createElement("section");
    box.className = "pk-callout";
    box.dataset.tone = "danger";
    const title = document.createElement("div");
    title.className = "pk-callout-title";
    title.textContent = "Page runtime error";
    const pre = document.createElement("pre");
    pre.className = "pk-error-pre";
    pre.textContent = msg;
    box.append(title, pre);
    rootEl.replaceChildren(box);
  }

  class PageErrorBoundary extends ReactComponent {
    constructor(props) {
      super(props);
      this.state = { error: null };
    }
    static getDerivedStateFromError(error) {
      return { error };
    }
    render() {
      if (this.state.error) {
        const msg = this.state.error instanceof Error
          ? (this.state.error.stack || this.state.error.message)
          : String(this.state.error);
        return createElement(
          "section",
          { className: "pk-callout", "data-tone": "danger" },
          createElement("div", { className: "pk-callout-title" }, "Page runtime error"),
          createElement("pre", { className: "pk-error-pre" }, msg),
        );
      }
      return this.props.children;
    }
  }

  try {
    const mod = await import(${safeUrl});
    const View = mod.default || mod.Artifact || mod.App;
    if (typeof View !== "function") {
      throw new Error("TSX page must export a default React component.");
    }
    const root = createRoot(rootEl);
    window.__PAIR_TSX_ROOT__ = root;
    root.render(
      createElement(PageErrorBoundary, null, createElement(View, { data })),
    );
  } catch (err) {
    showError(err);
  }
</script>`;
}
