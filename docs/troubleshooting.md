# Troubleshooting

## Port 4747 is already in use

When `pair-mcp` starts, it probes `/health` on `PAIR_HUB_PORT` (default `4747`).
If a compatible pair hub is running, `pair-mcp` attaches to it. If a running
pair hub has a stale fingerprint (for example after an upgrade or plugin
change), `pair-mcp` shuts down the old hub and starts a new one automatically.

If a non-pair process or an older `pair 0.6` hub occupies port `4747`, set
`PAIR_HUB_PORT` or `PAIR_HUB_URL` in your MCP client's `env` block:

```json
{
  "mcpServers": {
    "pair": {
      "command": "npx",
      "args": ["-y", "@ryansaxe/pair-mcp@latest"],
      "env": {
        "PAIR_HUB_PORT": "4888"
      }
    }
  }
}
```

## Hub fails to start after adding a plugin

The hub fails fast if any plugin in `~/.config/pair-mcp/settings.json` fails to
load or initialize. Inspect and remove the broken entry with:

```sh
pair-mcp plugin list
pair-mcp plugin remove <specifier>
```

Then reconnect your MCP client so `pair-mcp` boots a clean hub.

## Agent does not wake when you press Send

1. Verify `PAIR_WAKE` is not set to `off`. When `PAIR_WAKE=off`, the hub saves
   all submissions and logs what it would have sent to
   `$PAIR_STATE_DIR/hub/hub.log`.
2. Run `pair agents` to verify the holding agent session is registered and its
   PID is still alive.
3. If the agent session closed, the Send popover shows a **Copy for agent**
   button so you can paste the formatted feedback summary into a fresh agent
   session.

## `attach_url` rejects a target URL

`attach_url` only proxies local loopback addresses (`127.0.0.1`, `localhost`,
`::1`) so the hub cannot act as an open proxy to remote or private network
hosts.

## Search results look stale or incomplete

The SQLite FTS5 index at `$PAIR_STATE_DIR/cache/index.sqlite` is a rebuildable
cache. Stop the running hub with `pair-mcp stop`, delete
`$PAIR_STATE_DIR/cache/index.sqlite`, and restart the hub (or reconnect your MCP
client) so the hub rebuilds the index from disk without losing any sessions,
artifacts, notes, or threads.
