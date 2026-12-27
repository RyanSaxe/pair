# @ryansaxe/pair

pair 1.0 hub plugin, Quiet Left Rail shell, `/pair` skill, and the `pair` CLI
for setup, `pair mcp`, and multi-agent terminal commands.

## Quick start

```sh
npm install -g @ryansaxe/pair
pair setup
```

`pair setup` installs wake hooks, registers `@ryansaxe/pair` in `settings.json`,
configures the `pair` MCP server entry, and copies the bundled `/pair` skill
into detected agent CLIs. `@ryansaxe/pair` does not ship a duplicate `pair-mcp`
binary, so it installs cleanly alongside `@ryansaxe/pair-mcp` and other plugins.

## Capabilities

- Exports `createPairPlugin` and `createPairAppPlugin` (declaring
  `pluginApiVersion: 1` and `minHubVersion: "1.0.0"`) to mount multi-round
  sessions, Agreed, Work proposals, and validated Plan snapshots onto
  `@ryansaxe/pair-server` through public plugin hooks.
- Provides `pair mcp` to start `@ryansaxe/pair-mcp` with the `@ryansaxe/pair`
  hub plugin pre-enabled alongside plugins listed in `settings.json`.
- Bundles the `/pair` agent skill under `skills/pair/` for running multi-round
  planning, design review, and build review sessions through `pair-mcp`.
  `SKILL.md` covers the session, and the guides beside it cover writing, pages,
  Agreed, proposals, and visual craft.
- Provides OS-level `pair` CLI commands for terminal hooks and multi-agent
  messaging: `register`, `agents`, `message`, `spawn`, `setup`, and
  `setup-codex`.

See [docs/reference/commands.md](../../docs/reference/commands.md) for CLI
details and [docs/reference/mcp.md](../../docs/reference/mcp.md) for MCP tool
usage.
