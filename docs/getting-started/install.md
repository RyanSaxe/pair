# Install

`pair-mcp` and `pair` require Node.js `^22.23.5 || ^24.22.3 || >=26.13.1`.

## Install from npm

To install the standalone MCP server and skill:

```sh
npm install -g @ryansaxe/pair-mcp
npx skills add RyanSaxe/pair -g -s pair-mcp
```

To install the `pair` session app as well (which includes `pair-mcp`):

```sh
npm install -g @ryansaxe/pair
npx skills add RyanSaxe/pair -g
```

## Configure `pair-mcp` in an MCP client

Register `pair-mcp` as a stdio MCP server in your client configuration:

```json
{
  "mcpServers": {
    "pair": {
      "command": "pair-mcp"
    }
  }
}
```

When the client starts `pair-mcp`, the process attaches to an already running
local hub on `PAIR_HUB_PORT` (default `4747`) or boots a local hub
automatically.

## Run from a local checkout (`develop` or `v1`)

Clone the repository, install dependencies, and compile all seven workspace
packages:

```sh
npm ci
npm run build
```

Run the compiled CLIs directly from the checkout:

```sh
node packages/pair/dist/cli.js hub
node packages/pair/dist/cli.js start --title "Retry policy"
node packages/mcp/dist/cli.js
```

To run against a separate port and state directory without disturbing existing
sessions on port `4747`:

```sh
state=$(mktemp -d)
config=$(mktemp -d)
env PAIR_STATE_DIR=$state PAIR_CONFIG_DIR=$config PAIR_HUB_PORT=4888 PAIR_WAKE=off node packages/pair/dist/cli.js hub
```

## Agent startup hooks

When `@ryansaxe/pair` is installed, you can register running agent sessions
automatically for waking and inter-agent messaging by pointing your CLI's
session start hook at:

```sh
pair register --hook
```

In `--hook` mode, `pair register` reads optional session metadata JSON from
stdin (`session_id`, `sessionId`, `conversation_id`, `cwd`), prints nothing to
stdout, and exits `0` even if registration fails so the CLI always starts.
