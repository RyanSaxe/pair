# Architecture

pair 1.0 separates the interactive browser review primitives from the structured
multi-round session workflow. Six core packages implement artifacts, live app
proxying, the Shadow DOM annotation overlay, opt-in TSX components, search, and
agent waking. `@ryansaxe/pair` sits on top as a plugin that adds rounds, Agreed,
Work proposals, Plan snapshots, and the Quiet Left Rail shell.

## Package layers

```text
                ┌──────────────────────────┐
                │      @ryansaxe/pair      │  Quiet Left Rail, Rounds, Agreed,
                │  (PairPlugin + pair CLI) │  Work, Plan export, MCP extension
                └────────────┬─────────────┘
                             │ generic hooks only
       ┌─────────────────────┼─────────────────────┐
       ▼                     ▼                     ▼
┌──────────────┐     ┌──────────────┐     ┌──────────────┐
│  @ryansaxe/pair-mcp   │────▶│ @ryansaxe/pair-server │◀────│ @ryansaxe/pair-overlay│
│  (pair-mcp)  │     │ (HTTP/SSE/DB)│     │ (Shadow DOM) │
└──────────────┘     └──┬────┬────┬─┘     └──────┬───────┘
                        │    │    │              │
                        ▼    │    ▼              │
                 ┌──────────┐│┌──────────┐       │
                 │ @ryansaxe/pair-ui │││@ryansaxe/pair-wake│       │
                 │ (@/ui)   │││(adapters)│       │
                 └────┬─────┘│└────┬─────┘       │
                      ▼      ▼     ▼             ▼
                 ┌──────────────────────────────────┐
                 │          @ryansaxe/pair-protocol          │
                 │  schemas · contracts · themes    │
                 └──────────────────────────────────┘
```

The dependency graph is strictly acyclic. None of the six core packages imports
`@ryansaxe/pair` or knows about sessions, rounds, proposals, or external
terminal managers.

## Hub, storage, and search

`@ryansaxe/pair-server` runs one local HTTP and SSE server (default
`127.0.0.1:4747`):

- **Durable files on disk:** Artifacts, revision sources, `data.json` snapshots,
  uploads, feedback batches, threads, live status sidecars, and plugin state
  live as JSON and raw files under `$PAIR_STATE_DIR` (default
  `~/.local/state/pair`).
- **Rebuildable search index:** `node:sqlite` with FTS5 indexes every artifact,
  session page, and thread in `index.sqlite`. Deleting `index.sqlite` triggers a
  clean rebuild from disk with no data loss.
- **TSX compilation:** Pages authored in TSX compile at publish time via
  `esbuild` with publish-time validation. Bare `"pair"` imports and unbound
  `@/ui` JSX tags are rejected with HTTP 400 and actionable fix hints. Compiled
  modules resolve `"@/ui"` through an import map backed by bundled offline ESM
  files in `packages/ui/dist/vendor/`.
- **Loopback reverse proxy:** `attach_url` proxies a local server on
  `127.0.0.1`, `localhost`, or `::1` under `/a/<id>` and injects the
  `@ryansaxe/pair-overlay` boot script into HTML responses without modifying the
  upstream application's source files.

## Floating overlay

`@ryansaxe/pair-overlay` builds into a standalone Preact bundle mounted inside a
closed Shadow DOM root (`#__pair_overlay_host__`):

- **Overlay-only UI:** Every dock button, badge, popover, Bell inbox, Command
  Sheet search modal, live status drawer, and drawing canvas renders inside the
  Shadow DOM. Host pages and proxied apps are never wrapped or reflowed.
- **Anchored notes and threads:** Notes and threads anchor to quoted text, DOM
  elements, page regions, or the whole page. Active element targets use direct
  DOM CSS outlines (`[data-pair-active-target]`) so highlights stay locked at
  120fps during scrolling.
- **Mobile selection:** On touch viewports, selecting text leaves the dock
  untouched and shows an equal-peer `Note | Ask | ×` pill in the dock-aware
  status-pill lane (above bottom docks, below top docks, or bottom-center when
  side-railed or folded) so iOS browser callouts never cover it.

## Two-layer live agent status

Live agent progress uses two lean layers with no external process wrapper:

1. **Automatic hub milestones (Layer 1):** The hub records `Woke agent` when a
   reviewer sends feedback or a thread message to a live target, `Read feedback`
   when the agent reads pending feedback (`pendingCount > 0`), and transitions
   to `done` when the agent publishes a revision or replies. Reading empty
   feedback (`pendingCount === 0`) never reopens a spinner.
2. **Opt-in `set_status` tool (Layer 2):** During multi-step work or parallel
   subagents, an agent can call `set_status` (optionally with `runId`) to post
   short phase updates. The overlay groups concurrent runs in a collapsible
   timeline drawer above a calm minute-step status pill.

## Pluggable wake delivery

`@ryansaxe/pair-wake` registers running agent sessions, sends messages between
agents, spawns new agent CLIs, and delivers hub wake messages over Unix sockets
or CLI adapters. Users who manage agent sessions through an external multiplexer
or orchestrator can configure `wake.provider` in `$PAIR_CONFIG_DIR/config.json`
as an argv command array. `@ryansaxe/pair-wake` invokes that command with
protocol v1 JSON on stdin and reads JSON on stdout across `list`, `register`,
`message`, `spawn`, and `wake`, falling back to built-in adapters when the
provider exits `64` or returns `{"unsupported": true}`. `PAIR_WAKE=off`
suppresses all wake delivery before any provider runs.

## Plugin extension points

`@ryansaxe/pair` mounts into `@ryansaxe/pair-server`, `@ryansaxe/pair-overlay`,
and `@ryansaxe/pair-mcp` solely through public extension points:

- `PairPlugin` registers HTTP routes (`/s/:id/...`, `/api/pair/...`), a
  `NotificationProvider`, and a `SearchAdapter`.
- `dockActions` and `suppressStatusPill` let host shells add a sidebar toggle or
  suppress the status pill on dedicated status views like `/work`.
- `PairMcpExtension` registers optional session tools (`get_plan`,
  `list_pair_sessions`) on top of `@ryansaxe/pair-mcp`.
