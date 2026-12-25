import { escapeHtml } from "@ryansaxe/pair-protocol/format";
import {
  VENDOR_IMPORT_ENTRIES,
  escapeJsonForScript,
} from "@ryansaxe/pair-server";

export interface TsxMountOptions {
  readonly pageId?: string;
  readonly data?: unknown;
}

export function buildPairImportMapTag(): string {
  const imports: Record<string, string> = {};
  for (const [specifier, fileName] of VENDOR_IMPORT_ENTRIES) {
    imports[specifier] = `/__pair/vendor/${fileName}`;
  }
  imports["@ryansaxe/pair-ui/mount"] ??= "/__pair/vendor/mount.js";
  return `<script type="importmap">${escapeJsonForScript({ imports })}</script>`;
}

export function buildTsxCompileErrorMarkup(message: string): string {
  const clean = message.replace(/^TSX compile error:\s*/i, "");
  return `<section class="pk-callout" data-tone="danger" data-tsx-error="1">
  <div class="pk-callout-title">TSX compile error</div>
  <pre class="pk-error-pre">${escapeHtml(clean)}</pre>
</section>`;
}

export function buildTsxMountMarkup(
  moduleUrl: string,
  options?: TsxMountOptions,
): string {
  const safeUrl = escapeJsonForScript(moduleUrl);
  const pageIdAttr = options?.pageId
    ? ` data-pair-page-id="${escapeHtml(options.pageId)}"`
    : "";
  const dataJson = escapeJsonForScript(options?.data ?? {});
  return `<div id="__pair_tsx_root__" data-tsx-page="1"${pageIdAttr}></div>
<script id="__pair_data__" type="application/json">${dataJson}</script>
<script type="module">
  import { mountTsxModule } from "/__pair/vendor/mount.js";
  const dataEl = document.getElementById("__pair_data__");
  const data = dataEl?.textContent ? JSON.parse(dataEl.textContent) : {};
  await mountTsxModule({
    rootEl: document.getElementById("__pair_tsx_root__"),
    moduleUrl: ${safeUrl},
    data,
    retry: false,
    storeGlobalRoot: true,
  });
</script>`;
}
