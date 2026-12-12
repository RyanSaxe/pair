# CLI and configuration reference

## `pair` CLI (`@ryansaxe/pair`)

Run from a workspace checkout as `node packages/pair/src/cli.ts <command>`.

### Standalone commands (no hub required)

| Command | Purpose |
| --- | --- |
| `pair hub [--port PORT] [--host HOST] [--state-dir DIR] [--config-dir DIR]` | Start the local HTTP/SSE hub (alias: `pair serve`) |
| `pair guide [FILE]` | Print the agent guide (`pair.md` by default, or `build-review.md`) |
| `pair check` | Check hub port status, state and config paths, wake mode, and Codex rules |
| `pair register [--name NAME] [--cli CLI] [--id ID] [--dir DIR] [--branch BRANCH] [--pid PID] [--hook]` | Register the current agent process for messaging and wakes (`--hook` reads hook JSON from stdin and always exits `0`) |
| `pair agents [--json]` | List registered running agents |
| `pair message --to TARGET (--text TEXT \| --ack) [--from NAME]` | Send a message or acknowledgment to another registered agent |
| `pair spawn CLI [--name NAME] [--prompt TEXT] [--dir DIR] [-- EXTRA_ARGS...]` | Launch another agent CLI and return its registered name |
| `pair setup-codex [--check]` | Install or verify Codex rules for pair commands |

### Session commands (hub-backed)

| Command | Purpose |
| --- | --- |
| `pair start --title TITLE [--id ID] [--phase iterate\|plan\|build] [--namespace NS] [--cli CLI] [--offline]` | Create a session and print its ID and URL |
| `pair status --session ID [--json]` | Inspect current phase, round, and session state |
| `pair phase --session ID (<iterate\|plan\|build> \| --phase iterate\|plan\|build) [--round N] [--json]` | Transition a session between `iterate`, `plan`, and `build` |
| `pair agreed --session ID [--task-title TITLE] [--task-summary TEXT] [--item-title TITLE [--item-detail TEXT] [--item-badge New\|Updated]] [--replace]` | Update the Agreed summary and settled items |
| `pair publish --session ID --page PAGE_ID [--title TITLE] (--file PATH \| --html HTML \| --tsx TSX) [--kind html\|tsx] [--round N] [--phase iterate\|plan\|build] [--status published\|started\|pending]` | Publish an HTML or TSX page in the session |
| `pair progress --session ID --note TEXT [--detail TEXT] [--page PAGE_ID] [--status running\|done\|queued]` | Post a live progress note on the session or a specific page |
| `pair propose --session ID --title TITLE --delivers TEXT [--step STEP ...] [--recommend here\|sub-session\|new-agent] [--plan-first]` | Record a work proposal on the session's Work view |
| `pair read --session ID [--thread THREAD_ID] [--all] [--json]` | Read pending feedback batches and open threads |
| `pair reply --session ID --thread THREAD_ID (--text TEXT \| --html HTML \| --tsx TSX \| --tsx-file PATH \| --ack)` | Reply to or acknowledge an inline thread |
| `pair reply --session ID --feedback BATCH_ID [--outcome updated\|answered\|acknowledged] [--summary TEXT \| --text TEXT]` | Close a feedback batch with an outcome summary |
| `pair plan --session ID [--json]` | Validate zero open decisions in `plan` phase and export a `PlanBundle` |
| `pair search [QUERY...] [--namespace NS] [--limit N] [--json]` | Search sessions, pages, and artifacts across the hub |

## `pair-mcp` CLI (`@ryansaxe/pair-mcp`)

Run from a workspace checkout as `node packages/mcp/src/cli.ts`.

`pair-mcp` starts an MCP stdio server and either attaches to an already running
hub or boots a local hub automatically. It accepts `-h` / `--help` and reads all
connection settings from environment variables.

## Environment variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `PAIR_HUB_URL` | — | Full hub base URL (for example `http://127.0.0.1:4888`); parsed as host and port fallback by both `pair` and `pair-mcp` |
| `PAIR_HUB_PORT` | `4747` | Hub HTTP port |
| `PAIR_HUB_HOST` | `127.0.0.1` | Hub bind address |
| `PAIR_HOST` | — | Non-loopback host (such as a LAN or Tailscale IP) used to build phone URLs |
| `PAIR_STATE_DIR` | `$XDG_STATE_HOME/pair` or `~/.local/state/pair` | Directory for artifacts, sessions, uploads, and `index.sqlite` |
| `PAIR_CONFIG_DIR` | `$XDG_CONFIG_HOME/pair` or `~/.config/pair` | Directory for `config.json` |
| `PAIR_WAKE` | `live` | Set to `off` to disable wake delivery and log wake payloads to `hub.log` |
| `CODEX_HOME` | `~/.codex` | Target directory for `pair setup-codex` |

## Configuration (`config.json`)

Global preferences live at `$PAIR_CONFIG_DIR/config.json` (default
`~/.config/pair/config.json`) and can also be updated through `/api/config`.

### Theme

```json
{
  "theme": {
    "preset": "catppuccin",
    "mode": "system"
  }
}
```

- **Presets:** `catppuccin` (default), `warm`, `neutral`, `tokyo-night`,
  `rose-pine`.
- **Modes:** `system`, `light`, `dark`.

### Pluggable wake provider

```json
{
  "wake": {
    "provider": ["my-mux-bridge", "--json"]
  }
}
```

When `wake.provider` is set to a non-empty argv array, `@ryansaxe/pair-wake`
delegates `list`, `register`, `message`, `spawn`, and `wake` requests over JSON
stdin and stdout (`protocolVersion: 1`). Returning exit code `64` or
`{"unsupported": true}` falls back to built-in adapters (`claude-code`, `codex`,
`antigravity`, `opencode`, `pi`, `copilot`, `generic`).
