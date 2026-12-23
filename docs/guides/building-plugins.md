# Building hub plugins

A hub plugin extends `@ryansaxe/pair-server` and `pair-mcp` with custom
collection behavior, HTTP routes, overlay configuration, notifications, search
documents, and tool guidance. `@ryansaxe/pair` itself is a plugin built on this
same contract.

## Module export contract

The plugin loader (`loadPluginFromSpecifier` in `@ryansaxe/pair-server`) accepts
an npm package specifier, an absolute file path, a relative path, or a `file://`
URL. It reads the first matching export in this order:

1. `createPairAppPlugin(ctx)`
2. `createPairPlugin(ctx)`
3. `default` (a `PairPlugin` object or a factory function receiving `ctx`)
4. `plugin` (a `PairPlugin` object or a factory function receiving `ctx`)

When the export is a factory function, the loader calls it with
`{ stateDir, configDir, env }`. The returned `PairPlugin` object must provide a
non-empty string `id` and a `register(ctx)` method.

## Managing plugins from the CLI

Use the `pair-mcp plugin` subcommands to register, list, or remove plugins in
`$PAIR_CONFIG_DIR/settings.json`:

```sh
pair-mcp plugin add ./path/to/my-plugin.mjs
pair-mcp plugin list
pair-mcp plugin remove my-plugin
```

During `pair-mcp plugin add`, `pair-mcp` loads the plugin set into a temporary
hub instance with a real `PluginServerContext` (`ctx.server`), runs `register`,
checks for duplicate plugin IDs or conflicting route prefixes, saves the
specifier to `settings.json`, and signals any running hub to restart on the new
plugin fingerprint.

## `PairPlugin` lifecycle hooks

| Hook | When the hub or MCP server calls it | What it returns or registers |
| --- | --- | --- |
| `register(ctx)` | Once during hub startup (and during `plugin add` validation). | Calls `ctx.registerRoute(...)`, `ctx.registerNotificationProvider(...)`, and `ctx.registerSearchAdapter(...)`. Reads `ctx.server` for `store`, `indexDb`, `sse`, `tsxCompiler`, `buildOverlayHtml(config)`, `stateDir`, `configDir`, `env`, and `getConfig()`. |
| `onCreateCollection(input)` | When an agent calls `create_collection` with `providerId === plugin.id`. | Optional `{ collection, href, extra }`. If `collection` is omitted and not written to `ctx.server.store`, `pair-mcp` creates the generic collection and still persists `href` (when origin-relative) as `collection.baseHref` and merges `extra` into the tool response. |
| `onUpdateCollection(input)` | When an agent calls `update_collection` on a collection owned by `plugin.id`. | Optional `{ collection, href, extra }`. If `collection` is omitted, `pair-mcp` applies the generic store update while preserving any returned `href` and `extra`. |
| `onUpsertCollectionPage(input)` | When an agent calls `create_artifact` or `update_artifact` linked to a collection owned by `plugin.id`. | Optional `{ href, round, extra }`. If the hook does not write `pageId` into `collection.pages`, `pair-mcp` persists the page entry automatically using `href` (or `collection.baseHref` + `/p/<pageId>`). |
| `getOverlayConfig(input)` | When the hub serves a built-in `/s/:id` or `/s/:id/p/:pageId` page for `plugin.id`. | Optional `Partial<OverlayConfig>` merged over the default overlay config (for example, custom `sendIntents`, `dockActions` with optional `href` or `eventName`, `settingsSections`, `handoffPrompt`, `suppressStatusPill`, `hostOwnsNavigation`, or `ignoreSelectors`) without replacing the built-in routes. The hub preserves `artifactId` and `apiBase`. |
| `getCollectionSnapshots(input)` | When the hub lists revisions for a collection page owned by `plugin.id`. | Optional `readonly SnapshotSummary[]` replacing the default revision list. |
| `validateSubmission(input)` | Before the hub saves a reviewer feedback batch on a collection owned by `plugin.id`. | Optional `{ allowed, reason?, statusCode? }` to allow or reject a submission with a clear message. |
| `onFeedbackSubmitted(input)` | After the hub saves a feedback batch on a collection owned by `plugin.id`. | Optional side-effect hook receiving `{ collection, batch }`. |
| `afterTool(event)` | After any of the 8 collection or target MCP tools runs on a target owned by `plugin.id`. | Optional guidance string attached to the tool response. For `read_feedback`, `event.result.batches[].items[]` holds submitted notes and `input-...` structured items. Standalone artifacts and collections from other providers do not receive it. |

## Customizing Send intents without custom routes

When your workflow only needs custom Send options, dock buttons, or agent
guidance on top of the built-in `/s/:id/p/:pageId` pages, implement
`getOverlayConfig` and `afterTool` without registering any HTTP routes:

```js
export function createPairPlugin() {
  return {
    id: "review-gate",
    version: "1.0.0",
    namespace: "review-gate",
    register() {},
    getOverlayConfig({ collection }) {
      return {
        sendIntents: [
          {
            id: "approve",
            label: "Approve",
            description: "Sign off on this release checklist.",
            isDefault: false,
          },
          {
            id: "request-changes",
            label: "Request changes",
            description: "Send comments back to the agent for another pass.",
            isDefault: true,
          },
        ],
        dockActions: [
          {
            id: "gate-home",
            label: "All reviews",
            icon: "home",
            href: `/s/${encodeURIComponent(collection.id)}`,
          },
        ],
        handoffPrompt: `Review gate for ${collection.title}`,
      };
    },
    afterTool(event) {
      if (event.tool === "read_feedback") {
        return "Check event.result.batches[].items[] (value for machine decision IDs, text for labels) before calling reply_feedback.";
      }
      return undefined;
    },
  };
}
```

## Custom routes, overlay mounting, and `collection.baseHref`

When your plugin renders its own pages under a custom prefix (for example,
`/r/<id>`), register routes in `register(ctx)`, inject the overlay with
`ctx.server.buildOverlayHtml(...)`, and return `href: "/r/<id>"` from
`onCreateCollection` (or set `baseHref` when calling
`ctx.server.store.createCollection`):

```js
export function createPairPlugin() {
  let server;
  return {
    id: "code-review",
    version: "1.0.0",
    namespace: "code-review",
    register(ctx) {
      server = ctx.server;
      ctx.registerRoute({
        method: "GET",
        prefix: "/r",
        handle({ pathname, res }) {
          const id = decodeURIComponent(pathname.slice("/r/".length));
          const col = server?.store.getCollection(id);
          if (!col) return false;
          const overlayHtml = server.buildOverlayHtml({
            artifactId: col.id,
            title: col.title,
            apiBase: `/__pair/api/artifacts/${encodeURIComponent(col.id)}`,
            revision: col.round,
            hasPrevious: col.round > 1,
          });
          res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
          res.end(
            `<!doctype html><html><body><h1>${col.title}</h1>${overlayHtml}</body></html>`,
          );
          return true;
        },
      });
    },
    onCreateCollection(input) {
      const id = input.id ?? `rev-${Date.now()}`;
      const baseHref = `/r/${encodeURIComponent(id)}`;
      const collection = server.store.createCollection({
        id,
        title: input.title,
        providerId: "code-review",
        namespace: input.namespace ?? "code-review",
        baseHref,
        round: input.round ?? 1,
        metadata: input.metadata,
        lease: input.lease ?? null,
        pages: [],
      });
      return { collection, href: baseHref };
    },
  };
}
```

Returning `href` (or saving `baseHref`) keeps URLs consistent everywhere:

- `list_collections` returns `href`, `url`, and `phoneUrl` pointing to
  `baseHref`.
- The Hub Switcher (`GET /__pair/api/artifacts`) opens `baseHref`.
- `search_all` indexes the collection document at `baseHref`.
- Thread links (`GET /api/threads` and `GET /__pair/api/threads`) and
  notifications resolve against `baseHref`.

## Extension contracts in `register(ctx)`

- **`ctx.registerRoute(route)`:** accepts `{ method?, prefix?, match?, handle }`
  where `handle` receives `{ req, res, url, pathname, method }` and returns
  `true` when handled.
- **`ctx.registerNotificationProvider(provider)`:** accepts
  `{ id, listNotifications(), markRead?(notificationId) }`. Each
  `NotificationItem` requires `id`, `providerId`, `namespace`, `targetId`,
  `title`, `summary`, `category`
  (`"reply" | "feedback" | "round" | "proposal" | "progress" | "status"`),
  `href`, `fallbackHref`, `unread`, and ISO `createdAt`.
- **`ctx.registerSearchAdapter(adapter)`:** accepts `{ id, listDocuments() }`.
  Each `SearchDocument` requires `id`, `providerId`, `namespace`, `targetId`,
  `title`, `body`, `href`, `tier`
  (`"pinned" | "live" | "recent" | "archived" | "excluded"`), `tags`, and ISO
  `updatedAt` (with optional `subtitle`).

## Reading structured feedback from `Decision` and `Checklist`

When a reviewer submits `Decision` or `Checklist` inputs on a TSX page,
`read_feedback` returns each input item (with an `"input-"` prefixed `id`) with
both fields:

- `value`: the raw machine option ID (string for `Decision`, string array for
  `Checklist`).
- `text`: the human-readable option label formatted for display.

## Testing a plugin on a scratch hub

Keep development tests off port `4747` and `~/.local/state/pair` by pointing a
scratch hub at temporary directories and a free port. Poll `GET /health` to wait
for readiness:

```sh
state=$(mktemp -d)
config=$(mktemp -d)
PAIR_STATE_DIR=$state PAIR_CONFIG_DIR=$config pair-mcp plugin add ./my-plugin.mjs
PAIR_STATE_DIR=$state PAIR_CONFIG_DIR=$config PAIR_HUB_PORT=4891 PAIR_WAKE=off pair-mcp hub
# Readiness check: curl -sf http://127.0.0.1:4891/health
```
