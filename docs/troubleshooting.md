# Troubleshooting

## Check your setup first

Run `pair check` to inspect the hub port (`free` or `in-use`), state and config
directories, `PAIR_WAKE` mode, and Codex rule status.

## Port 4747 is already in use

If another process or an older `pair 0.6` hub occupies port `4747`, run your hub
and commands with an explicit `PAIR_HUB_PORT` or `PAIR_HUB_URL`:

```sh
PAIR_HUB_PORT=4888 pair hub
PAIR_HUB_URL=http://127.0.0.1:4888 pair start --title "Scratch"
```

Both `pair` and `pair-mcp` honor `PAIR_HUB_URL` and `PAIR_HUB_PORT`.

## Agent does not wake when you press Send

1. Verify `PAIR_WAKE` is not set to `off`. When `PAIR_WAKE=off`, the hub saves
   all submissions and logs what it would have sent to
   `$PAIR_STATE_DIR/hub.log`.
2. Run `pair agents` to verify the holding agent session is registered and its
   PID is still alive.
3. If the agent session closed, the overlay shows a **Copy handoff** button so
   you can paste the formatted feedback summary into a fresh agent session.

## `attach_url` rejects a target URL

`attach_url` only proxies local loopback addresses (`127.0.0.1`, `localhost`,
`::1`) so the hub cannot act as an open proxy to remote or private network
hosts.

## Search results look stale or incomplete

The SQLite FTS5 index at `$PAIR_STATE_DIR/index.sqlite` is purely a rebuildable
cache. Stop the hub, delete `index.sqlite`, and start the hub again to rebuild
the index cleanly from disk without losing any sessions, artifacts, notes, or
threads.
