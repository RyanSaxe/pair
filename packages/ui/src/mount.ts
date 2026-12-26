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

interface TsxErrorBoundaryState {
  readonly error: unknown;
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

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isViewComponent(
  value: unknown,
): value is FunctionComponent<{ readonly data?: unknown }> {
  return typeof value === "function";
}

function formatErrorText(err: unknown): string {
  return err instanceof Error ? err.stack || err.message : String(err);
}

export async function importWithRetry(url: string): Promise<unknown> {
  for (let i = 0; ; i += 1) {
    try {
      const target =
        i === 0 ? url : `${url}${url.includes("?") ? "&" : "?"}retry=${i}`;
      const loaded: unknown = await import(target);
      return loaded;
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
  const title =
    options?.title === undefined ? "Page runtime error" : options.title;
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
  TsxErrorBoundaryState
> {
  override state: TsxErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: unknown): TsxErrorBoundaryState {
    return { error };
  }

  override componentDidCatch(_error: unknown, _info: ErrorInfo): void {
    // Error is rendered by getDerivedStateFromError.
  }

  override componentDidMount(): void {
    this.props.onCommitted?.();
  }

  override render(): ReactNode {
    if (this.state.error === null) return this.props.children;
    const title =
      this.props.title === undefined ? "Page runtime error" : this.props.title;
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

async function loadTargetModule(
  options: MountTsxModuleOptions,
): Promise<Record<string, unknown>> {
  let raw: unknown = options.loadedModule;
  if (raw === undefined && options.moduleUrl) {
    raw =
      options.retry === false
        ? await import(options.moduleUrl)
        : await importWithRetry(options.moduleUrl);
  }
  if (!isObjectRecord(raw)) {
    throw new Error("TSX mount requires moduleUrl or loadedModule.");
  }
  return raw;
}

function resolveExportComponent(
  mod: Record<string, unknown>,
  exportNames: readonly string[],
): FunctionComponent<{ readonly data?: unknown }> {
  for (const name of exportNames) {
    const candidate: unknown = Reflect.get(mod, name);
    if (isViewComponent(candidate)) return candidate;
  }
  throw new Error("TSX module must export a default React component.");
}

export async function mountTsxModule(
  options: MountTsxModuleOptions,
): Promise<Root | null> {
  const { rootEl } = options;
  if (!rootEl) return null;
  const names = options.exportNames ?? ["default", "Artifact", "App"];
  try {
    const mod = await loadTargetModule(options);
    const View = resolveExportComponent(mod, names);
    const root = createRoot(rootEl);
    if (options.storeGlobalRoot) {
      Reflect.set(window, "__PAIR_TSX_ROOT__", root);
    }
    const viewProps =
      options.data === undefined ? null : { data: options.data };
    const clearLoading = (): void => {
      rootEl.removeAttribute("data-tsx-loading");
    };
    const committed = new Promise<void>((resolve) => {
      root.render(
        createElement(
          TsxErrorBoundary,
          {
            wrapInMain: options.wrapInMain,
            title: options.title,
            onCommitted: resolve,
          },
          createElement(View, viewProps),
        ),
      );
    });
    await committed;
    await whenSettled(options.settleMs ?? 0);
    clearLoading();
    options.onCommitted?.(root);
    return root;
  } catch (err) {
    rootEl.removeAttribute("data-tsx-loading");
    rootEl.replaceChildren(buildTsxErrorCallout(err, options));
    options.onCommitted?.(null);
    return null;
  }
}
