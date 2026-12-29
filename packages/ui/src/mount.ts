/**
 * Shared browser TSX module mounter bundled to `/__pair/vendor/mount.js`.
 * Owns retry-aware dynamic ESM import, runtime error callouts, and React
 * ErrorBoundary mounting for standalone artifacts, thread replies, and Pair pages.
 */
import type { ErrorInfo, FunctionComponent, ReactNode } from "react";
import { Component, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { whenSettled } from "./settling.ts";

const RETRY_DELAYS_MS = [250, 500, 900, 1400] as const;

export interface TsxErrorCalloutOptions {
  readonly wrapInMain?: boolean;
  readonly title?: string | null;
}

export interface TsxErrorBoundaryProps extends TsxErrorCalloutOptions {
  readonly onCommitted?: () => void;
  readonly children?: ReactNode;
}

export interface MountTsxModuleOptions extends TsxErrorCalloutOptions {
  readonly rootEl: HTMLElement | null;
  readonly moduleUrl?: string;
  readonly loadedModule?: unknown;
  readonly data?: unknown;
  readonly exportNames?: readonly string[];
  readonly retry?: boolean;
  readonly onCommitted?: (root: Root | null) => void;
  readonly storeGlobalRoot?: boolean;
  readonly settleMs?: number;
}

const formatErrorText = (err: unknown): string =>
  err instanceof Error ? err.stack || err.message : String(err);

const resolveErrorTitle = (title?: string | null): string | null =>
  title === undefined ? "Page runtime error" : title;

export async function importWithRetry(url: string): Promise<unknown> {
  for (let i = 0; ; i += 1) {
    try {
      const target =
        i === 0 ? url : `${url}${url.includes("?") ? "&" : "?"}retry=${i}`;
      return await import(target);
    } catch (err) {
      const delay = RETRY_DELAYS_MS[i];
      if (delay === undefined || !(err instanceof TypeError)) throw err;
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
}

export function buildTsxErrorCallout(
  err: unknown,
  options?: TsxErrorCalloutOptions,
): HTMLElement {
  const title = resolveErrorTitle(options?.title);
  const box = document.createElement("section");
  box.className = "pk-callout";
  box.dataset.tone = "danger";
  if (title) {
    const heading = document.createElement("div");
    heading.className = "pk-callout-title";
    heading.textContent = title;
    box.append(heading);
  }
  const pre = document.createElement("pre");
  pre.className = "pk-error-pre";
  pre.textContent = formatErrorText(err);
  box.append(pre);
  if (!options?.wrapInMain) return box;
  const main = document.createElement("main");
  main.className = "pk-page";
  main.append(box);
  return main;
}

export class TsxErrorBoundary extends Component<
  TsxErrorBoundaryProps,
  { readonly error: unknown }
> {
  override state: { readonly error: unknown } = { error: null };

  static getDerivedStateFromError(error: unknown): { readonly error: unknown } {
    return { error };
  }

  override componentDidCatch(_error: unknown, _info: ErrorInfo): void {}

  override componentDidMount(): void {
    this.props.onCommitted?.();
  }

  override render(): ReactNode {
    if (this.state.error === null) return this.props.children;
    const title = resolveErrorTitle(this.props.title);
    const section = createElement(
      "section",
      { className: "pk-callout", "data-tone": "danger" },
      title
        ? createElement("div", { className: "pk-callout-title" }, title)
        : null,
      createElement(
        "pre",
        { className: "pk-error-pre" },
        formatErrorText(this.state.error),
      ),
    );
    return this.props.wrapInMain
      ? createElement("main", { className: "pk-page" }, section)
      : section;
  }
}

function isViewFn(
  value: unknown,
): value is FunctionComponent<{ readonly data?: unknown }> {
  return typeof value === "function";
}

function resolveView(
  raw: unknown,
  exportNames: readonly string[],
): FunctionComponent<{ readonly data?: unknown }> {
  if (typeof raw !== "object" || raw === null) {
    throw new Error("TSX mount requires moduleUrl or loadedModule.");
  }
  for (const name of exportNames) {
    const candidate: unknown = Reflect.get(raw, name);
    if (isViewFn(candidate)) return candidate;
  }
  throw new Error("TSX module must export a default React component.");
}

async function loadRawModule(options: MountTsxModuleOptions): Promise<unknown> {
  if (options.loadedModule !== undefined || !options.moduleUrl) {
    return options.loadedModule;
  }
  return options.retry === false
    ? import(options.moduleUrl)
    : importWithRetry(options.moduleUrl);
}

export async function mountTsxModule(
  options: MountTsxModuleOptions,
): Promise<Root | null> {
  const { rootEl } = options;
  if (!rootEl) return null;
  try {
    const View = resolveView(
      await loadRawModule(options),
      options.exportNames ?? ["default", "Artifact", "App"],
    );
    const root = createRoot(rootEl);
    if (options.storeGlobalRoot) Reflect.set(window, "__PAIR_TSX_ROOT__", root);
    await new Promise<void>((resolve) => {
      root.render(
        createElement(
          TsxErrorBoundary,
          {
            wrapInMain: options.wrapInMain,
            title: options.title,
            onCommitted: resolve,
          },
          createElement(
            View,
            options.data === undefined ? null : { data: options.data },
          ),
        ),
      );
    });
    await whenSettled(options.settleMs ?? 0);
    rootEl.removeAttribute("data-tsx-loading");
    options.onCommitted?.(root);
    return root;
  } catch (err) {
    rootEl.removeAttribute("data-tsx-loading");
    rootEl.replaceChildren(buildTsxErrorCallout(err, options));
    options.onCommitted?.(null);
    return null;
  }
}
