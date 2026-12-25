import type { TsxRootHandle } from "@ryansaxe/pair-ui/mount";
import type { PairViewFragmentPayload } from "./types.ts";
import { isRecord } from "./types.ts";

const ROOT_ID = "__pair_tsx_root__";
const ROOT_GLOBAL = "__PAIR_TSX_ROOT__";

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

/** Mounts the next TSX page off screen, then swaps it in once it has rendered. */
export function createTsxStage() {
  let pending: { stage: HTMLElement; root: TsxRootHandle | null } | null = null;

  function discardPending(): void {
    if (!pending) return;
    unmountQuietly(pending.root);
    pending.stage.remove();
    pending = null;
  }

  return {
    unmount(): void {
      discardPending();
      unmountQuietly(Reflect.get(window, ROOT_GLOBAL));
      Reflect.set(window, ROOT_GLOBAL, null);
    },
    mount(options: {
      readonly docEl: Element;
      readonly page: LoadedTsxPage;
      readonly fragment: PairViewFragmentPayload;
      readonly isCurrent: () => boolean;
      readonly onCommitted: () => void;
    }): void {
      const { docEl, page, fragment } = options;
      discardPending();
      const stage = document.createElement("div");
      // The UI kit reads the page ID off this marker, so inputs on the incoming
      // page are not saved under the page still on screen.
      stage.setAttribute("data-pair-tsx-stage", "1");
      stage.setAttribute("aria-hidden", "true");
      stage.style.cssText =
        "position:fixed;inset:0;visibility:hidden;pointer-events:none;z-index:-1;overflow:hidden";
      stage.innerHTML = fragment.html;
      const rootEl = stage.querySelector<HTMLElement>(`#${ROOT_ID}`);
      if (!rootEl) return;
      // The page on screen still owns the ID until this one takes its place.
      rootEl.removeAttribute("id");
      document.body.append(stage);
      const entry: NonNullable<typeof pending> = { stage, root: null };
      pending = entry;

      const commit = (root: TsxRootHandle | null): void => {
        if (pending === entry) pending = null;
        if (!options.isCurrent() || !docEl.isConnected) {
          unmountQuietly(root);
          stage.remove();
          return;
        }
        unmountQuietly(Reflect.get(window, ROOT_GLOBAL));
        Reflect.set(window, ROOT_GLOBAL, root);
        rootEl.id = ROOT_ID;
        docEl.replaceChildren(...stage.childNodes);
        stage.remove();
        options.onCommitted();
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
          onCommitted: commit,
        })
        .then((root) => {
          entry.root = root;
        });
    },
  };
}
