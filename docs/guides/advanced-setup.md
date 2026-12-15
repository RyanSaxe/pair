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

## Phone and tablet access (`PAIR_HUB_HOST` and `PAIR_HOST`)

By default, the hub binds only to `127.0.0.1:4747`. Set both `PAIR_HUB_HOST` and
`PAIR_HOST` in your MCP server environment to open pages from a phone or tablet
on your LAN or Tailscale network:

- `PAIR_HUB_HOST` sets the address the HTTP server binds to (such as your
  Tailscale IP `100.64.0.12`, or `0.0.0.0` to listen on all interfaces).
- `PAIR_HOST` formats the `phoneUrl` returned by MCP tool responses alongside
  the loopback URL.

Setting `PAIR_HOST` alone adds `phoneUrl` to tool responses, but the hub still
binds only to `127.0.0.1` and refuses connections from other devices.

```json
{
  "mcpServers": {
    "pair": {
      "command": "npx",
      "args": ["-y", "@ryansaxe/pair-mcp@latest"],
      "env": {
        "PAIR_HUB_HOST": "100.64.0.12",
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
- `agreed.md`: after updating `metadata.agreed`
- `publish.md`: after publishing or updating a page
- `read-feedback.md`: after `read_feedback` with pending batches
- `read-plan.md`, `read-build.md`, `read-iterate.md`: when pending feedback
  requests a plan, build approval, or returning to iteration
- `read-start-proposal.md`, `read-decline-proposal.md`: when pending feedback
  starts or declines a proposal
- `read-thread.md`: after `read_thread`
- `reply.md`: after `reply_feedback` or `reply_thread`
- `proposals.md`: after updating `metadata.proposals`
- `plan.md`, `build-review.md`, `iterate.md`: after transitioning to the `plan`,
  `build`, or `iterate` phase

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
before any provider runs and logs wake payloads to
`$PAIR_STATE_DIR/hub/hub.log`.

## Multi-agent terminal messaging

When `@ryansaxe/pair` is installed, these standalone commands run without a hub:

```sh
pair register --name builder
pair agents
pair message --to builder --text "Tests are green"
pair spawn codex --prompt "Audit the API routes"
pair setup-codex
```
