# Migrating from pair 0.6 to 1.0

pair 1.0 replaces the single-package `0.6` HTML builder and frame with a
seven-package TypeScript monorepo. Existing `0.6` sessions remain readable under
`0.6.x` on `main` and `develop`.

## What changed

| Area | pair 0.6.x | pair 1.0 (`v1`) |
| --- | --- | --- |
| Packages | Single `pair` package (`src/`, `adapters/`, `guide/`) | Six core packages (`@pair/*`) plus `@ryansaxe/pair` |
| Standalone artifacts | Not supported outside a session | First-class HTML/TSX artifacts and `attach_url` live app proxying via `@ryansaxe/pair-mcp` (`pair-mcp`) |
| Page authoring | Pre-built HTML fragments (`pair build` + `pair publish`) | Direct HTML or React TSX (`--file page.tsx`) with opt-in `@/ui` components compiled by the hub |
| Session addressing | `--session-dir PATH` | `--session ID` against the local hub (`PAIR_HUB_URL` or `PAIR_HUB_PORT`) |
| Session phases | Implicit iterate or `plan: true` on Agreed | Explicit `pair phase --session ID <iterate\|plan\|build>` and `pair plan --session ID` validation |
| Overlay UI | Frame chrome bundled into each built HTML file | Floating Shadow DOM overlay (`@ryansaxe/pair-overlay`) with draggable dock, Bell inbox, Command Sheet, and live status drawer |
| Wake routing | Hardcoded per-CLI adapters | Built-in adapters plus optional `wake.provider` CLI protocol v1 in `config.json` |

## Command mapping

- `pair start --title "TITLE"` prints a session ID and URL; pass `--session ID`
  to subsequent commands instead of `--session-dir PATH`.
- `pair agreed --session ID --task-title "..." --item-title "..."` replaces
  hand-editing `agreed.json` and running `pair build`.
- `pair publish --session ID --page PAGE_ID --title "..." --file page.tsx`
  compiles and publishes directly in one step (no separate `pair build` step).
- `pair phase --session ID plan` followed by `pair plan --session ID` validates
  zero open decisions and generates a standalone `PlanBundle`.
- `pair reply --session ID --feedback BATCH_ID --outcome updated --summary "..."`
  closes a feedback batch explicitly.

## Running alongside pair 0.6

To test `pair 1.0` on a machine that runs `pair 0.6` on port `4747`, isolate the
port and state directories:

```sh
state=$(mktemp -d)
config=$(mktemp -d)
env PAIR_STATE_DIR=$state PAIR_CONFIG_DIR=$config PAIR_HUB_PORT=4888 PAIR_WAKE=off node packages/pair/src/cli.ts hub
```

This keeps `0.6` state in `~/.local/state/pair` and live sessions on port `4747`
untouched.
