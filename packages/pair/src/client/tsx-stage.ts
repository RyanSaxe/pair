import type { TsxRootHandle } from "@ryansaxe/pair-ui/mount";
import type { PairViewFragmentPayload } from "./types.ts";
import { isRecord } from "./types.ts";

const TSX_ROOT_ID = "__pair_tsx_root__";
const TSX_ROOT_GLOBAL = "__PAIR_TSX_ROOT__";

type MountModule = typeof import("@ryansaxe/pair-ui/mount");

export interface LoadedTsxPage {
  readonly mount: MountModule;
  readonly module?: unknown;
  readonly error?: unknown;
}

/** Loads a page's module up front, so the old page stays until it is ready. */
export async function loadTsxPage(
  data: PairViewFragmentPayload,
): Promise<LoadedTsxPage | null> {
  if (!data.tsxModuleUrl || data.tsxCompileError) return null;
  const mounting = import("@ryansaxe/pair-ui/mount");
  const loaded = await import(data.tsxModuleUrl)
    .then((module: unknown) => ({ module }))
    .catch((error: unknown) => ({ error }));
  return { ...loaded, mount: await mounting };
}

function unmountQuietly(root: unknown): void {
  const unmount: unknown = isRecord(root)
    ? Reflect.get(root, "unmount")
    : undefined;
  if (typeof unmount !== "function") return;
  try {
    Reflect.apply(unmount, root, []);
  } catch {}
}

const TSX_SETTLE_BUDGET_MS = 250;

interface PendingStage {
  readonly stage: HTMLElement;
  readonly stageStyle: HTMLStyleElement | null;
  root: TsxRootHandle | null;
  readonly settle: () => void;
}

function stageTailwindCss(css: string | undefined): HTMLStyleElement | null {
  if (!css) return null;
  const style = document.createElement("style");
  style.setAttribute("data-pair-tw-stage", "1");
  style.textContent = css;
  const current = document.getElementById("__pair_tw__");
  if (current?.parentNode) current.after(style);
  else document.head.append(style);
  return style;
}

function createStageElement(docEl: Element, html: string): HTMLDivElement {
  const stage = document.createElement("div");
  stage.className = "pair-doc";
  // The UI kit reads the page ID off this marker, so inputs on the incoming
  // page are not saved under the page still on screen.
  stage.setAttribute("data-pair-tsx-stage", "1");
  stage.setAttribute("aria-hidden", "true");
  const width = docEl.getBoundingClientRect().width;
  const widthCss = width > 0 ? `width:${Math.round(width)}px;` : "";
  stage.style.cssText = `position:fixed;top:0;left:0;${widthCss}visibility:hidden;pointer-events:none;z-index:-1;overflow:hidden`;
  stage.innerHTML = html;
  return stage;
}

/** Mounts the next TSX page off screen, then swaps it in once it has rendered. */
export function createTsxStage() {
  let pending: PendingStage | null = null;

  function discardPending(): void {
    if (!pending) return;
    const current = pending;
    pending = null;
    unmountQuietly(current.root);
    current.stage.remove();
    current.stageStyle?.remove();
    current.settle();
  }

  return {
    unmount(): void {
      discardPending();
      unmountQuietly(Reflect.get(window, TSX_ROOT_GLOBAL));
      Reflect.set(window, TSX_ROOT_GLOBAL, null);
    },
    mount(options: {
      readonly docEl: Element;
      readonly page: LoadedTsxPage;
      readonly fragment: PairViewFragmentPayload;
      readonly isCurrent: () => boolean;
      readonly swap: (update: () => void) => Promise<void>;
      readonly onCommitted: () => void;
    }): Promise<void> {
      return new Promise<void>((resolve) => {
        let settled = false;
        const settle = (): void => {
          if (settled) return;
          settled = true;
          resolve();
        };
        const { docEl, page, fragment } = options;
        discardPending();
        const stage = createStageElement(docEl, fragment.html);
        const rootEl = stage.querySelector<HTMLElement>(`#${TSX_ROOT_ID}`);
        if (!rootEl) {
          settle();
          return;
        }
        // The page on screen still owns the ID until this one takes its place.
        rootEl.removeAttribute("id");
        // Inject incoming utilities before staging so off-screen layout matches.
        const stageStyle = stageTailwindCss(fragment.tailwindCss);
        document.body.append(stage);
        const entry: PendingStage = { stage, stageStyle, root: null, settle };
        pending = entry;

        const commit = (root: TsxRootHandle | null): void => {
          if (pending === entry) pending = null;
          if (!options.isCurrent() || !docEl.isConnected) {
            unmountQuietly(root);
            stage.remove();
            stageStyle?.remove();
            settle();
            return;
          }
          void options
            .swap(() => {
              unmountQuietly(Reflect.get(window, TSX_ROOT_GLOBAL));
              Reflect.set(window, TSX_ROOT_GLOBAL, root);
              rootEl.id = TSX_ROOT_ID;
              docEl.replaceChildren(...stage.childNodes);
              stage.remove();
              options.onCommitted();
              stageStyle?.remove();
            })
            .then(settle, settle);
        };

        if ("error" in page) {
          rootEl.replaceChildren(page.mount.buildTsxErrorCallout(page.error));
          commit(null);
          return;
        }
        void page.mount
          .mountTsxModule({
            rootEl,
            loadedModule: page.module,
            data: fragment.data ?? {},
            settleMs: TSX_SETTLE_BUDGET_MS,
            onCommitted: commit,
          })
          .then(
            (root) => {
              if (pending === entry) entry.root = root;
            },
            () => {
              if (pending === entry) pending = null;
              stage.remove();
              stageStyle?.remove();
              settle();
            },
          );
      });
    },
  };
}
