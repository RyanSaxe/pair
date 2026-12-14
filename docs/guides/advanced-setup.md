# Advanced setup

Global preferences live in `$PAIR_CONFIG_DIR/config.json` (default
`~/.config/pair/config.json`). You can edit the file directly or update it
through the Settings dialog in the overlay.

## Theme presets and light/dark mode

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

## Phone and tablet access (`PAIR_HOST`)

By default, the hub binds only to `127.0.0.1:4747`. Set `PAIR_HOST` to a private
LAN or Tailscale address in your MCP server environment so tool responses
include a matching `phoneUrl` alongside the loopback URL:

```json
{
  "mcpServers": {
    "pair": {
      "command": "npx",
      "args": ["-y", "@ryansaxe/pair-mcp@latest"],
      "env": {
        "PAIR_HOST": "100.64.0.12"
      }
    }
  }
}
```

## Hub plugins (`settings.json`)

Configure hub plugins with the `pair-mcp plugin` subcommands:

```sh
pair-mcp plugin add @ryansaxe/pair
pair-mcp plugin list
pair-mcp plugin remove @ryansaxe/pair
```

`pair-mcp` saves the plugin list to `~/.config/pair-mcp/settings.json` (or
`$PAIR_CONFIG_DIR/settings.json` when `PAIR_CONFIG_DIR` is set) and signals any
running hub to restart.

## Custom transition reminders (`moments/`)

The `@ryansaxe/pair` plugin returns short transition reminders in `guidance`
after session tool calls. To append your own team or project instructions to a
transition, add a markdown file under `$PAIR_CONFIG_DIR/moments/<name>.md`
(default `~/.config/pair/moments/`):

- `start.md`: after `create_collection`
- `read-feedback.md`: after `read_feedback` with pending batches
- `agreed.md`: after updating `metadata.agreed`
- `read-thread.md`: after `read_thread`
- `publish.md`: after publishing or updating a page
- `plan.md`: after transitioning to `plan` phase
- `build-review.md`: after transitioning to `build` phase
- `reply.md`: after `reply_feedback` or `reply_thread`

## Pluggable wake provider (`wake.provider`)

`@ryansaxe/pair-wake` ships built-in wake adapters (`claude-code`, `codex`,
`antigravity`, `opencode`, `pi`, `copilot`, `generic`). To delegate agent
discovery, registration, messaging, spawning, or waking to an external terminal
multiplexer or orchestrator, configure `wake.provider` as an argv array in
`config.json`:

```json
{
  "wake": {
    "provider": ["my-mux-bridge", "--json"]
  }
}
```

`@ryansaxe/pair-wake` passes a protocol v1 JSON request on stdin across `list`,
`register`, `message`, `spawn`, and `wake`, and reads a JSON response on stdout.
Returning exit code `64` or `{"unsupported": true}` falls back to the built-in
adapter for that verb. Setting `PAIR_WAKE=off` suppresses all wake delivery
before any provider runs and logs wake payloads to `hub.log`.

## Multi-agent terminal messaging

When `@ryansaxe/pair` is installed, these standalone commands run without a hub:

```sh
pair register --name builder
pair agents
pair message --to builder --text "Tests are green"
pair spawn codex --prompt "Audit the API routes"
pair setup-codex
```
