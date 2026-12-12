# Architecture

pair 1.0 separates interactive browser review primitives from the structured
multi-round session workflow. Six decoupled packages implement artifacts, live
app proxying, the Shadow DOM annotation overlay, opt-in TSX components, search,
and agent waking. `@ryansaxe/pair` sits on top as a plugin that adds rounds,
Agreed, Work proposals, Plan snapshots, and the Quiet Left Rail shell.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../assets/architecture-dark.svg">
  <img alt="pair 1.0 architecture: your agent runs pair commands or pair-mcp tools against the local pair hub on 127.0.0.1:4747. The hub compiles TSX pages, indexes content in SQLite FTS5, proxies local apps, serves the Shadow DOM overlay to your browser, saves durable state under ~/.local/state/pair/, and wakes the agent through built-in CLI adapters or a custom wake.provider command." src="../assets/architecture-light.svg">
</picture>

## Seven decoupled packages

| Package | Path | Job |
| --- | --- | --- |
| `@ryansaxe/pair-protocol` | `packages/protocol` | Shared Zod schemas, plugin contracts, formatting helpers, and theme tokens |
| `@ryansaxe/pair-wake` | `packages/wake` | Agent CLI wake adapters, `wake.provider` protocol v1 runner, and terminal messaging |
| `@ryansaxe/pair-overlay` | `packages/overlay` | Preact Shadow DOM dock, popovers, Bell inbox, Command Sheet, status drawer, and drawing stage |
| `@ryansaxe/pair-ui` | `packages/ui` | Opt-in React TSX component kit (`@/ui`) and offline vendor ESM bundle |
| `@ryansaxe/pair-server` | `packages/server` | Local HTTP/SSE hub, SQLite FTS5 index, TSX compiler, loopback proxy, and plugin host |
| `@ryansaxe/pair-mcp` | `packages/mcp` | Standalone MCP stdio server (`pair-mcp`), `PairMcpExtension` hook, and bundled skill resources |
| `@ryansaxe/pair` | `packages/pair` | Quiet Left Rail shell, Rounds/Agreed/Work/Plan workflow, `PlanBundle` export, and `pair` CLI |

The dependency graph is strictly acyclic. None of the six core packages imports
`@ryansaxe/pair` or knows about sessions, rounds, proposals, or external
terminal managers.

## Hub, storage, and search

`@ryansaxe/pair-server` runs one local HTTP and SSE server (default
`127.0.0.1:4747`):

- **Durable files on disk:** Artifacts, revision sources, `data.json` snapshots,
  uploads, feedback batches, threads, live status sidecars, and plugin state
  live under `$PAIR_STATE_DIR` (default `~/.local/state/pair`).
- **Rebuildable search index:** `node:sqlite` with FTS5 indexes every artifact,
  session page, and thread in `index.sqlite`. Deleting `index.sqlite` triggers a
  clean rebuild from disk with no data loss.
- **TSX compilation:** Pages authored in TSX compile at publish time via
  `esbuild`. Bare `"pair"` imports, non-vendor `@ryansaxe/pair-*` or `@pair/*`
  imports, and unbound `@/ui` JSX tags are rejected with HTTP 400 and actionable
  fix hints. Compiled modules resolve `"@/ui"` through an import map backed by
  bundled offline ESM files in `packages/ui/dist/vendor/`.
- **Loopback reverse proxy:** `attach_url` proxies a local server on
  `127.0.0.1`, `localhost`, or `::1` under `/a/<id>` and injects the
  `@ryansaxe/pair-overlay` boot script into HTML responses without modifying the
  upstream application's source files.

## Plugin extension points

`@ryansaxe/pair` mounts into `@ryansaxe/pair-server`, `@ryansaxe/pair-overlay`,
and `@ryansaxe/pair-mcp` solely through public extension points:

- `PairPlugin` registers HTTP routes (`/s/:id/...`, `/api/pair/...`), a
  `NotificationProvider`, and a `SearchAdapter`.
- `dockActions` and `suppressStatusPill` let host shells add a sidebar toggle or
  suppress the status pill on dedicated status views like `/work`.
- `PairMcpExtension` registers optional session tools (`get_plan`,
  `list_pair_sessions`) on top of `@ryansaxe/pair-mcp`.
