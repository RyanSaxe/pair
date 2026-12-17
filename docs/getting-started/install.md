# Install

`pair-mcp` and `pair` require Node.js `^22.23.5 || ^24.22.3 || >=26.13.1`.

## Add `pair-mcp` to your MCP client

`@ryansaxe/pair-mcp` runs as a standalone MCP server and local hub. You do not
need to install a separate skill for it.

Claude Code:

```sh
claude mcp add pair -- npx -y @ryansaxe/pair-mcp@latest
```

Codex:

```sh
codex mcp add pair -- npx -y @ryansaxe/pair-mcp@latest
```

Other MCP clients (Cursor, Claude Desktop, OpenCode, Antigravity, and others):

```json
{
  "mcpServers": {
    "pair": {
      "command": "npx",
      "args": ["-y", "@ryansaxe/pair-mcp@latest"]
    }
  }
}
```

If you prefer a global install instead of `npx`:

```sh
npm install -g @ryansaxe/pair-mcp
```

Then set `"command": "pair-mcp"` in your MCP client configuration.

When your client starts `pair-mcp`, the process probes `PAIR_HUB_PORT` (default
`4747`). It attaches to a compatible running hub, boots a local hub when none is
running, or restarts a stale hub automatically when `/health` reports a
different fingerprint.

## Install the `/pair` workflow (`@ryansaxe/pair`)

`@ryansaxe/pair` adds the `/pair` session workflow on top of `pair-mcp` as a hub
plugin (`providerId: "pair"`), a user-invoked `/pair` skill, and the `pair` CLI
for OS and multi-agent terminal commands (`register`, `agents`, `message`,
`spawn`, `setup-codex`, documented in [Commands](../reference/commands.md)).

If you previously installed `@ryansaxe/pair-mcp` globally, remove it first so
both packages do not collide on the global `pair-mcp` binary:

```sh
npm uninstall -g @ryansaxe/pair-mcp
npm install -g @ryansaxe/pair
npx skills add RyanSaxe/pair -g
```

The `/pair` skill metadata includes `disable-model-invocation: true` in
`SKILL.md` and `allow_implicit_invocation: false` in `agents/openai.yaml`, so
your agent runs `/pair` only when you invoke it explicitly.

Point your MCP client at the `pair-mcp` binary installed by `@ryansaxe/pair`,
which preloads the `pair` plugin automatically:

```sh
claude mcp add pair -- pair-mcp
# or in Codex:
codex mcp add pair -- pair-mcp
```

In JSON configs, set `"command": "pair-mcp"` with `"args": []`.

## Manage hub plugins

`pair-mcp` manages extra hub plugins in `~/.config/pair-mcp/settings.json` (or
`$PAIR_CONFIG_DIR/settings.json` when `PAIR_CONFIG_DIR` is set):

```sh
pair-mcp plugin add <package-or-path>
pair-mcp plugin list
pair-mcp plugin remove <package-or-path>
```

Pass a local file path or a package name resolvable from the same `node_modules`
tree as `pair-mcp` (bare global package names do not resolve inside isolated
`npx` caches). `pair-mcp plugin add` validates the plugin before saving it and
stops any running hub so the next `pair-mcp` start loads the updated plugins. If
a configured plugin fails to load when the hub starts, the hub exits with an
error that names the failing specifier.

## Run from a local checkout

Clone the repository, install dependencies, and build all seven workspace
packages:

```sh
npm ci
npm run build
```

Run the compiled MCP server directly from the checkout:

```sh
node packages/mcp/dist/cli.js
node packages/pair/dist/mcp-cli.js
```

`packages/mcp/dist/cli.js` starts the standalone MCP server.
`packages/pair/dist/mcp-cli.js` starts the same server with the `pair` plugin
preloaded.

To run against a separate port and state directory without disturbing existing
sessions on port `4747`:

```sh
state=$(mktemp -d)
config=$(mktemp -d)
env PAIR_STATE_DIR=$state PAIR_CONFIG_DIR=$config PAIR_HUB_PORT=4888 PAIR_WAKE=off node packages/pair/dist/mcp-cli.js
```

## Agent startup hooks

When `@ryansaxe/pair` is installed, you can register running agent sessions
automatically for waking and multi-agent terminal messaging by pointing your
CLI's session start hook at:

```sh
pair register --hook
```

In `--hook` mode, `pair register` reads optional session metadata JSON from
stdin (`session_id`, `sessionId`, `conversation_id`, `conversationId`, `cwd`),
prints nothing to stdout, and exits `0` even if registration fails so the CLI
always starts.
