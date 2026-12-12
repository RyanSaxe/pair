import type { IncomingMessage, ServerResponse } from "node:http";
import {
  NotificationItemSchema,
  SearchDocumentSchema,
} from "@ryansaxe/pair-protocol";
import type {
  NotificationItem,
  NotificationProvider,
  PairPlugin,
  PairPluginContext,
  SearchAdapter,
  SearchDocument,
} from "@ryansaxe/pair-protocol";

export interface PluginRouteContext {
  readonly req: IncomingMessage;
  readonly res: ServerResponse;
  readonly url: URL;
  readonly pathname: string;
  readonly method: string;
}

export interface PluginRoute {
  readonly method?: string;
  readonly prefix?: string;
  readonly match?: (pathname: string) => boolean;
  readonly handle: (
    ctx: PluginRouteContext,
  ) => Promise<boolean | void> | boolean | void;
}

export interface ExtendedPluginContext extends PairPluginContext {
  registerRoute(route: PluginRoute): void;
}

function matchesPluginRoute(
  route: PluginRoute,
  method: string,
  pathname: string,
): boolean {
  if (route.method && route.method.toUpperCase() !== method.toUpperCase()) {
    return false;
  }
  if (route.match) {
    return route.match(pathname);
  }
  if (route.prefix) {
    return pathname === route.prefix || pathname.startsWith(`${route.prefix}/`);
  }
  return false;
}

export class PluginHost implements ExtendedPluginContext {
  private readonly notificationProviders = new Map<
    string,
    NotificationProvider
  >();
  private readonly searchAdapters = new Map<string, SearchAdapter>();
  private readonly routes: PluginRoute[] = [];
  private readonly pluginIds = new Set<string>();

  registerNotificationProvider(provider: NotificationProvider): void {
    this.notificationProviders.set(provider.id, provider);
  }

  registerSearchAdapter(adapter: SearchAdapter): void {
    this.searchAdapters.set(adapter.id, adapter);
  }

  registerRoute(route: PluginRoute): void {
    this.routes.push(route);
  }

  async registerPlugin(plugin: PairPlugin): Promise<void> {
    if (this.pluginIds.has(plugin.id)) {
      throw new Error(`Plugin "${plugin.id}" is already registered.`);
    }
    this.pluginIds.add(plugin.id);
    await plugin.register(this);
  }

  listPluginIds(): string[] {
    return [...this.pluginIds];
  }

  listNotificationProviders(): readonly NotificationProvider[] {
    return [...this.notificationProviders.values()];
  }

  listSearchAdapters(): readonly SearchAdapter[] {
    return [...this.searchAdapters.values()];
  }

  listRoutes(): readonly PluginRoute[] {
    return this.routes;
  }

  async collectSearchDocuments(): Promise<SearchDocument[]> {
    const docs: SearchDocument[] = [];
    for (const adapter of this.searchAdapters.values()) {
      const items = await adapter.listDocuments();
      for (const item of items) {
        docs.push(SearchDocumentSchema.parse(item));
      }
    }
    return docs;
  }

  async collectNotifications(): Promise<NotificationItem[]> {
    const items: NotificationItem[] = [];
    for (const provider of this.notificationProviders.values()) {
      const list = await provider.listNotifications();
      for (const item of list) {
        items.push(NotificationItemSchema.parse(item));
      }
    }
    return items;
  }

  async markProviderNotificationRead(notificationId: string): Promise<void> {
    for (const provider of this.notificationProviders.values()) {
      if (provider.markRead) {
        await provider.markRead(notificationId);
      }
    }
  }

  async dispatchRoute(ctx: PluginRouteContext): Promise<boolean> {
    for (const route of this.routes) {
      if (matchesPluginRoute(route, ctx.method, ctx.pathname)) {
        const result = await route.handle(ctx);
        if (result !== false) {
          return true;
        }
      }
    }
    return false;
  }
}
