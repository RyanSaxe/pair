# Migrating from pair 0.6 to 1.0

pair 1.0 replaces the single-package `0.6` HTML builder and frame with a
two-layer, seven-package TypeScript monorepo. Existing `0.6` sessions remain
readable under `0.6.x` on `main`.

## What changed

| Area | pair 0.6.x | pair 1.0 (`develop`) |
| --- | --- | --- |
| Packages | Single `pair` package (`src/`, `adapters/`, `guide/`) | Standalone `@ryansaxe/pair-mcp` stack (six core packages) plus `@ryansaxe/pair` hub plugin |
| Standalone artifacts | Not supported outside a session | First-class HTML and TSX artifacts, offline Tailwind v4 JIT, `@/ui` + Radix kit, `ask_user`, and `attach_url` proxying via `@ryansaxe/pair-mcp` |
| Session control | `pair` CLI session commands (`start`, `build`, `publish`, `read`, `reply`, `progress`, `pause`, `close`, `guide`, `hub`, `check`, `components`, `diff`) | Removed from the CLI. All session work runs through `pair-mcp` MCP tools (`create_collection`, `update_collection`, `create_artifact`, `read_feedback`, `reply_feedback`, `read_thread`, `reply_thread`, `set_status`) |
| CLI scope | All session and terminal commands in `pair` | `pair` provides `mcp`, `setup`, and OS-level terminal commands (`register`, `agents`, `message`, `spawn`, `setup-codex`). `pair-mcp` owns the global `pair-mcp` binary and manages the detached hub daemon (`hub`, `status`, `stop`, `restart`), CLI setup (`setup`, `register`), and plugins (`plugin add`, `plugin remove`, `plugin list`) |
| Page authoring | Pre-built HTML fragments (`pair build` + `pair publish`) | Direct HTML or React TSX compiled by the hub with offline Tailwind v4 JIT and `@/ui` components |
| Session phases | Implicit iterate or `plan: true` on Agreed | `update_collection` with `metadata: { phase: "iterate" \| "plan" \| "build" }`. Entering `plan` validates zero open decisions and returns `planBundle`, `handoffPrompt`, and `planUrl` |
| Overlay UI | Frame chrome bundled into each built HTML file | Floating Shadow DOM overlay (`@ryansaxe/pair-overlay`) with draggable dock, Bell inbox, Command Workbench, and Top-Edge Console |
| Wake routing | Hardcoded per-CLI adapters | Built-in adapters plus optional `wake.provider` CLI protocol v1 in `config.json` |

## Command to MCP tool mapping

- `pair start` becomes `create_collection({ providerId: "pair", title, ... })`.
- Editing `agreed.json` and running `pair build` becomes
  `update_collection({ collectionId, metadata: { agreed: { task, items } } })`.
- `pair build` and `pair publish` become
  `create_artifact({ collectionId, pageId, title, kind, content })` (or
  `read_artifact` then `update_artifact` when revising an existing page).
- `pair propose` becomes
  `update_collection({ collectionId, metadata: { proposals } })`.
- `pair read` becomes `read_feedback({ targetId: collectionId })` and
  `read_thread({ targetId: collectionId })`.
- `pair reply` becomes `reply_feedback` and `reply_thread`.
- `pair progress` becomes `set_status({ targetId: collectionId, ... })`.
- Marking `plan: true` becomes
  `update_collection({ collectionId, metadata: { phase: "plan" } })`, which
  verifies zero open decisions and returns `planBundle`, `handoffPrompt`, and
  `planUrl`.
- `pair hub` is no longer needed. `pair-mcp` starts and manages the local hub
  automatically.

## Running alongside pair 0.6

To test `pair 1.0` on a machine that runs `pair 0.6` on port `4747`, isolate the
port and state directories in the environment you give `pair-mcp`:

```sh
state=$(mktemp -d)
config=$(mktemp -d)
env PAIR_STATE_DIR=$state PAIR_CONFIG_DIR=$config PAIR_HUB_PORT=4888 PAIR_WAKE=off node packages/pair/dist/cli.js mcp
```

This keeps `0.6` state in `~/.local/state/pair` and live sessions on port `4747`
untouched.
