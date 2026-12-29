declare module "@ryansaxe/pair-ui/mount" {
  export interface TsxRootHandle {
    unmount(): void;
  }

  export interface MountTsxModuleOptions {
    readonly rootEl: HTMLElement | null;
    readonly moduleUrl?: string;
    readonly loadedModule?: unknown;
    readonly data?: unknown;
    readonly exportNames?: readonly string[];
    readonly wrapInMain?: boolean;
    readonly title?: string | null;
    readonly retry?: boolean;
    readonly onCommitted?: (root: TsxRootHandle | null) => void;
    readonly storeGlobalRoot?: boolean;
    readonly settleMs?: number;
  }

  export function importWithRetry(url: string): Promise<unknown>;
  export function buildTsxErrorCallout(
    err: unknown,
    options?: { readonly wrapInMain?: boolean; readonly title?: string | null },
  ): HTMLElement;
  export function mountTsxModule(
    options: MountTsxModuleOptions,
  ): Promise<TsxRootHandle | null>;
}
