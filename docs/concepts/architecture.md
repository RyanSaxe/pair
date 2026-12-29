# Architecture

pair 1.0 splits interactive browser review into two layers. Six decoupled
packages under `@ryansaxe/pair-mcp` provide standalone artifacts, collections,
offline Tailwind v4 JIT styling, `@/ui` components, local app proxying, the
Shadow DOM annotation overlay, search, and agent waking. `@ryansaxe/pair` sits
on top as a pure hub plugin (`providerId: "pair"`), a user-invoked `/pair`
skill, and six OS-level terminal commands.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../assets/architecture-dark.svg">
  <img alt="pair 1.0 architecture: your agent calls pair-mcp tools or OS-level pair commands against the local hub on 127.0.0.1:4747. The hub compiles TSX pages and Tailwind v4 utilities, indexes content in SQLite FTS5, proxies local apps, serves the Shadow DOM overlay to your browser, saves durable state under ~/.local/state/pair/, and wakes the agent through built-in CLI adapters or a custom wake.provider command." src="../assets/architecture-light.svg">
</picture>

## Seven decoupled packages

| Package | Path | Job |
| --- | --- | --- |
| `@ryansaxe/pair-protocol` | `packages/protocol` | Shared Zod schemas, plugin contracts, formatting helpers, and theme tokens |
| `@ryansaxe/pair-wake` | `packages/wake` | Agent CLI wake adapters, `wake.provider` protocol v1 runner, and terminal messaging |
| `@ryansaxe/pair-overlay` | `packages/overlay` | Preact Shadow DOM dock, popovers, Bell inbox, Command Workbench, Top-Edge Console, and drawing stage |
| `@ryansaxe/pair-ui` | `packages/ui` | Built-in React TSX component kit (`@/ui`, `@/ui/radix`) and offline vendor ESM bundle |
| `@ryansaxe/pair-server` | `packages/server` | Local HTTP/SSE hub, SQLite FTS5 index, TSX and Tailwind v4 JIT compilers, loopback proxy, and plugin host |
| `@ryansaxe/pair-mcp` | `packages/mcp` | Standalone MCP stdio server (`pair-mcp`), detached hub daemon CLI, plugin CLI, and component reference resource |
| `@ryansaxe/pair` | `packages/pair` | Hub plugin (`providerId: "pair"`), Quiet Left Rail shell, `/pair` skill, and six OS-level `pair` commands |

The dependency graph is acyclic. None of the six core packages imports
`@ryansaxe/pair` or contains logic for sessions, rounds, proposals, or external
terminal managers.

## Hub, storage, compilation, and search

`@ryansaxe/pair-server` runs one local HTTP and SSE server (default
`127.0.0.1:4747`):

- **Durable files on disk:** Artifacts, collections, revision sources,
  `data.json` snapshots, uploads, feedback batches, threads (`target-state.ts`),
  live status sidecars, and plugin state (`collections/<id>/plugin-<id>.json`)
  live under `$PAIR_STATE_DIR` (default `~/.local/state/pair`). Lazy
  non-destructive read migrators upgrade older on-disk snapshots in place.
- **Explicit state machines and single-owner modules:** Thread status
  transitions live in `packages/protocol/src/thread-state.ts`, Pair round and
  phase transitions live in `packages/pair/src/round-state.ts`, and hub config
  loading lives in `packages/server/src/config.ts`. In `packages/overlay/src/`,
  SSE and wake sync (`hub/hubConnection.ts`), timers and the post-wake barrier
  (`state/liveClock.ts`), run status (`state/runStatus.ts`), layers and scroll
  lock (`state/surfaceStack.ts`), threads (`state/threadStore.ts`), and motion
  (`hooks/surfaceMotion.ts`, `hooks/listMotion.ts`) each have one canonical
  owner enforced by project `ast-grep` rules.
- **Rebuildable search index:** `node:sqlite` with FTS5 indexes every artifact,
  collection page, and thread in `cache/index.sqlite`. Deleting
  `cache/index.sqlite` causes the hub to rebuild the index from disk on next
  start with no data loss.
- **Offline TSX and Tailwind v4 compilation:** Pages authored in TSX compile at
  publish time via `esbuild`, and an offline pure-JS Tailwind v4 JIT compiler
  generates utility CSS for HTML fragments, full HTML documents, and TSX
  artifacts without a CDN or native binaries. Full HTML documents keep zero CSS
  reset (no Preflight). Bare `"pair"` imports, non-vendor `@ryansaxe/pair-*` or
  `@pair/*` imports, and unbound `@/ui` JSX tags are rejected with HTTP 400 and
  fix hints. Compiled modules resolve `"@/ui"` and `"@/ui/radix"` through an
  import map backed by bundled offline ESM files in `packages/ui/dist/vendor/`.
- **Loopback reverse proxy:** `attach_url` proxies a local server on
  `127.0.0.1`, `localhost`, or `::1` under `/a/<id>` and injects the
  `@ryansaxe/pair-overlay` boot script into HTML responses without modifying the
  upstream application's source files.
- **Plugin loading and fingerprint restarts:** The hub loads plugins configured
  in `~/.config/pair-mcp/settings.json` and exits immediately if any plugin
  fails to load. When `pair-mcp` starts and finds a hub on `PAIR_HUB_PORT` whose
  `/health` fingerprint does not match the expected hub version and plugin set,
  `pair-mcp` requests shutdown and starts a fresh hub.

## Plugin extension points

`@ryansaxe/pair` mounts into `@ryansaxe/pair-server` and
`@ryansaxe/pair-overlay` through public extension points, without adding any
plugin-specific MCP tools:

- `PairPlugin` registers HTTP routes (`/s/:id/...`, `/api/pair/...`), a
  `NotificationProvider`, and a `SearchAdapter`.
- The hub delegates collection creation, updates, and page publishing to a
  plugin's `onCreateCollection`, `onUpdateCollection`, and
  `onUpsertCollectionPage` hooks whenever `providerId` matches the plugin's ID.
- The hub calls a plugin's `afterTool` hook to return scoped inline `guidance`
  reminders after tool calls on that plugin's targets. For `@ryansaxe/pair`,
  `afterTool` also appends custom markdown from
  `~/.config/pair/moments/<name>.md` when present.
- A host shell passes `dockActions` (with optional live count badges) and
  `suppressStatusPill` to `@ryansaxe/pair-overlay`, and registers host drawers
  or modals in the shared Escape and scroll-lock stack through
  `window.__PAIR_OVERLAY_API__.pushHostLayer`, to add a sidebar toggle, push
  host status rows (such as past-round read-only notices) into the Top-Edge
  Console, or hide passive status on dedicated views like `/work`.
