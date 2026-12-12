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
LAN or Tailscale address when starting the hub or `pair-mcp` to expose a
matching `phoneUrl` alongside the loopback URL:

```sh
PAIR_HOST=100.64.0.12 pair hub
```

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

These standalone commands work without running a hub:

```sh
pair register --name builder
pair agents
pair message --to builder --text "Tests are green"
pair spawn codex --prompt "Audit the API routes"
```
