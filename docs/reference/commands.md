# CLI and configuration reference

## `pair-mcp` CLI (`@ryansaxe/pair-mcp`)

Run from a workspace checkout as `node packages/mcp/dist/cli.js` (or
`node packages/pair/dist/cli.js mcp` to preload the `pair` plugin).

With no subcommand, `pair-mcp` starts the MCP stdio server. It attaches to a
compatible running hub on `PAIR_HUB_PORT`, boots a local hub if none is running,
or restarts a stale hub automatically when `/health` reports a different
fingerprint.

| Command | Purpose |
| --- | --- |
| `pair-mcp` | Start the MCP stdio server and attach to or boot the detached hub daemon |
| `pair-mcp setup [--check] [--cli CLI] [--command CMD] [--no-mcp]` | Configure or inspect wake registration hooks and MCP server config for installed agent CLIs |
| `pair-mcp register [--hook] [options]` | Register the current agent process for wake delivery |
| `pair-mcp hub [--check]` | Run the standalone HTTP hub daemon (or validate the daemon entrypoint with `--check`) |
| `pair-mcp status [--json]` | Show hub daemon status (exits `0` when running, `1` when stopped) |
| `pair-mcp stop` | Stop the running hub daemon |
| `pair-mcp restart` | Restart the hub daemon on the current build |
| `pair-mcp plugin list` | List hub plugins configured in `settings.json` |
| `pair-mcp plugin add <specifier>` | Validate a plugin package or path, save it to `settings.json`, and signal a running hub to restart |
| `pair-mcp plugin remove <specifier>` | Remove a configured plugin from `settings.json` and signal a running hub to restart |
| `pair-mcp --help` | Print usage and environment variables |
| `pair-mcp --version` | Print the `pair-mcp` version and exit |

## `pair` CLI (`@ryansaxe/pair`)

Run from a workspace checkout as `node packages/pair/dist/cli.js <command>`.

The `pair` CLI provides setup, the `pair mcp` launcher, and the OS-level
terminal commands that cannot run as MCP tools. All browser session work
(creating sessions, updating Agreed and proposals, publishing pages,
transitioning phases, reading feedback, and setting status) runs through
`pair-mcp` MCP tools.

| Command | Purpose |
| --- | --- |
| `pair mcp [subcommand] [options]` | Start `pair-mcp` (or manage `hub`, `status`, `stop`, `restart`, `plugin`) with the `@ryansaxe/pair` hub plugin preloaded |
| `pair register [--name NAME] [--cli CLI] [--id ID] [--dir DIR] [--branch BRANCH] [--pid PID] [--hook]` | Register the current agent process for messaging and wakes (`--hook` reads hook JSON from stdin and always exits `0`) |
| `pair agents [--json]` | List registered running agents |
| `pair message --to TARGET (--text TEXT \| --ack) [--from NAME]` | Send a message or acknowledgment to another registered agent |
| `pair spawn CLI [--name NAME] [--prompt TEXT] [--dir DIR] [-- EXTRA_ARGS...]` | Launch another agent CLI and return its registered name |
| `pair setup [--check] [--cli CLI] [--command CMD] [--no-mcp] [--no-skill]` | Configure or inspect wake hooks, hub plugin registration, MCP server config, and the bundled `/pair` skill |
| `pair setup-codex [--check]` | Install or verify Codex exec rules for pair commands |

## Environment variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `PAIR_HUB_URL` | None | Full hub base URL (for example `http://127.0.0.1:4888`), parsed as host and port fallback by `pair-mcp` |
| `PAIR_HUB_PORT` | `4747` | Hub HTTP port |
| `PAIR_HUB_HOST` | `127.0.0.1` | Hub bind address (set to a LAN/Tailscale IP or `0.0.0.0` for phone access) |
| `PAIR_HUB_DAEMON` | `1` | Set to `0` to run the hub in-process instead of as a detached daemon |
| `PAIR_HUB_IDLE_SECONDS` | `0` | Optional idle shutdown timeout in seconds for the detached hub daemon (`0` disables idle exit) |
| `PAIR_HOST` | None | Non-loopback host used to build `phoneUrl` (pair with `PAIR_HUB_HOST`) |
| `PAIR_WAKE` | `live` | Set to `off` to disable wake delivery and log wake payloads to `$PAIR_STATE_DIR/hub/hub.log` |
| `PAIR_STATE_DIR` | `$XDG_STATE_HOME/pair` or `~/.local/state/pair` | Directory for artifacts, collections, uploads, and `cache/index.sqlite` |
| `PAIR_CONFIG_DIR` | `$XDG_CONFIG_HOME/pair` or `~/.config/pair` | Directory for `config.json`, custom `moments/`, and `settings.json` when overridden |
| `CODEX_HOME` | `~/.codex` | Target directory for `pair setup-codex` |

## Configuration files

### Hub plugins (`settings.json`)

`pair-mcp plugin add` and `pair-mcp plugin remove` store configured plugin
specifiers at `~/.config/pair-mcp/settings.json` (or
`$XDG_CONFIG_HOME/pair-mcp/settings.json`, or `$PAIR_CONFIG_DIR/settings.json`
when `PAIR_CONFIG_DIR` is set):

```json
{
  "plugins": ["@ryansaxe/pair"]
}
```

The hub fails fast at startup if any configured plugin fails to load or
initialize.

### Global preferences (`config.json`)

Global preferences live at `$PAIR_CONFIG_DIR/config.json` (default
`~/.config/pair/config.json`). You can edit the file directly or update it
through `/api/config`.

#### Theme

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

#### Pluggable wake provider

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

### Custom transition reminders (`moments/`)

When the `pair` plugin handles a session tool call, its `afterTool` hook checks
`$PAIR_CONFIG_DIR/moments/<name>.md` (default `~/.config/pair/moments/`). If a
matching file exists, the hook appends its contents to the inline `guidance`
returned to the agent. Supported moment names are `start`, `agreed`, `publish`,
`read-feedback`, `read-plan`, `read-build`, `read-iterate`,
`read-start-proposal`, `read-decline-proposal`, `read-thread`, `reply`,
`proposals`, `build-review`, `plan`, and `iterate`.
