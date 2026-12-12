import { createHash } from "node:crypto";
import type {
  OnResolveArgs,
  OnResolveResult,
  PartialMessage,
  Plugin,
  PluginBuild,
} from "esbuild";

type EsbuildModule = typeof import("esbuild");

const CACHE_LIMIT = 32;
const SKIP_MARKER = Symbol("pair-tsx-skip-resolve");

export const PAIR_VENDOR_IMPORT_ENTRIES: ReadonlyArray<
  readonly [string, string]
> = [
  ["react", "react.js"],
  ["react/jsx-runtime", "react-jsx-runtime.js"],
  ["react-dom/client", "react-dom-client.js"],
  ["lucide-react", "lucide-react.js"],
  ["echarts", "echarts.js"],
  ["@observablehq/plot", "plot.js"],
  ["pele", "pele.js"],
  ["temml", "temml.js"],
  ["@/ui", "kit.js"],
  ["@pair-mcp/sdk", "kit.js"],
  ["@ryansaxe/pair-ui", "kit.js"],
];

const VENDOR_SPECIFIERS = new Set(
  PAIR_VENDOR_IMPORT_ENTRIES.map(([specifier]) => specifier),
);

let esbuildPromise: Promise<EsbuildModule> | null = null;

function loadEsbuild(): Promise<EsbuildModule> {
  if (esbuildPromise) return esbuildPromise;
  esbuildPromise = import("esbuild").catch((err: unknown) => {
    esbuildPromise = null;
    throw err;
  });
  return esbuildPromise;
}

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

function isBareSpecifier(specifier: string): boolean {
  if (
    specifier.length === 0 ||
    specifier.startsWith(".") ||
    specifier.startsWith("/") ||
    specifier.startsWith("#") ||
    specifier.startsWith("@/")
  ) {
    return false;
  }
  return !/^[a-z][a-z0-9+.-]*:/i.test(specifier);
}

function isEsbuildMessage(value: unknown): value is PartialMessage {
  if (typeof value !== "object" || value === null) return false;
  return typeof Reflect.get(value, "text") === "string";
}

async function formatEsbuildError(
  esbuild: EsbuildModule,
  err: unknown,
): Promise<Error> {
  if (typeof err === "object" && err !== null) {
    const rawErrors: unknown = Reflect.get(err, "errors");
    if (Array.isArray(rawErrors)) {
      const messages = rawErrors.filter(isEsbuildMessage);
      if (messages.length > 0) {
        const lines = await esbuild.formatMessages(messages, {
          kind: "error",
          color: false,
        });
        return new Error(`TSX compile error:\n${lines.join("\n").trim()}`);
      }
    }
  }
  if (err instanceof Error) return err;
  return new Error(typeof err === "string" ? err : JSON.stringify(err));
}

async function resolveBareImport(
  build: PluginBuild,
  args: OnResolveArgs,
  options: { readonly cwd: string; readonly allowCdn: boolean },
): Promise<OnResolveResult | null> {
  if (VENDOR_SPECIFIERS.has(args.path) || /^https?:\/\//i.test(args.path)) {
    return { path: args.path, external: true };
  }
  if (!isBareSpecifier(args.path)) return null;
  const resolved = await build.resolve(args.path, {
    kind: args.kind,
    resolveDir: args.resolveDir || options.cwd,
    importer: args.importer,
    pluginData: SKIP_MARKER,
  });
  if (resolved.errors.length === 0 && resolved.path.length > 0) {
    return {
      path: resolved.path,
      external: resolved.external,
      namespace: resolved.namespace,
      suffix: resolved.suffix,
      sideEffects: resolved.sideEffects,
    };
  }
  if (!options.allowCdn) {
    return {
      errors: [
        {
          text: `Package "${args.path}" is not bundled or installed locally, and CDN fallback is disabled.`,
        },
      ],
    };
  }
  return {
    path: `https://esm.sh/${args.path}?external=react,react-dom`,
    external: true,
  };
}

function createVendorResolverPlugin(options: {
  readonly cwd: string;
  readonly allowCdn: boolean;
}): Plugin {
  return {
    name: "pair-tsx-vendor-resolver",
    setup(build: PluginBuild): void {
      build.onResolve({ filter: /.*/ }, (args) => {
        if (args.pluginData === SKIP_MARKER) return null;
        return resolveBareImport(build, args, options);
      });
    },
  };
}

export function buildPairImportMapTag(): string {
  const imports: Record<string, string> = {};
  for (const [specifier, fileName] of PAIR_VENDOR_IMPORT_ENTRIES) {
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

export class PairTsxCompiler {
  private readonly cache = new Map<string, string>();
  private readonly cwd: string;
  private readonly allowCdn: boolean;

  constructor(options?: {
    readonly cwd?: string;
    readonly allowCdn?: boolean;
  }) {
    this.cwd = options?.cwd ?? process.cwd();
    const cdnEnv =
      process.env.PAIR_CDN?.trim().toLowerCase() ??
      process.env.PAIR_MCP_CDN?.trim().toLowerCase();
    this.allowCdn = options?.allowCdn ?? cdnEnv !== "off";
  }

  fingerprint(source: string): string {
    return createHash("sha256").update(source).digest("hex").slice(0, 12);
  }

  async compile(source: string): Promise<string> {
    const key = `${this.allowCdn ? "cdn" : "nocdn"}:${createHash("sha256").update(source).digest("hex")}`;
    const hit = this.cache.get(key);
    if (hit !== undefined) return hit;

    const esbuild = await loadEsbuild();
    try {
      const result = await esbuild.build({
        stdin: {
          contents: source,
          resolveDir: this.cwd,
          sourcefile: "page.tsx",
          loader: "tsx",
        },
        absWorkingDir: this.cwd,
        bundle: true,
        platform: "browser",
        format: "esm",
        target: "es2022",
        jsx: "automatic",
        sourcemap: "inline",
        write: false,
        logLevel: "silent",
        define: {
          "process.env.NODE_ENV": '"production"',
        },
        plugins: [
          createVendorResolverPlugin({
            cwd: this.cwd,
            allowCdn: this.allowCdn,
          }),
        ],
      });
      const output = result.outputFiles[0];
      if (!output) {
        throw new Error("TSX compiler produced no output bundle.");
      }
      if (this.cache.size >= CACHE_LIMIT) {
        const oldest = this.cache.keys().next().value;
        if (oldest !== undefined) this.cache.delete(oldest);
      }
      this.cache.set(key, output.text);
      return output.text;
    } catch (err) {
      throw await formatEsbuildError(esbuild, err);
    }
  }
}
