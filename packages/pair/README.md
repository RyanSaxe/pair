# @ryansaxe/pair

pair 1.0 hub plugin, Quiet Left Rail shell, `/pair` skill, bundled `pair-mcp`
wrapper binary, and six OS-level `pair` terminal commands.

## Capabilities

- Exports `createPairPlugin` and `createPairAppPlugin` to mount multi-round
  sessions, Agreed, Work proposals, and validated Plan snapshots onto
  `@ryansaxe/pair-server` through public plugin hooks.
- Ships a `pair-mcp` wrapper binary that starts `@ryansaxe/pair-mcp` with the
  `@ryansaxe/pair` hub plugin pre-enabled alongside plugins listed in
  `settings.json`.
- Bundles the `/pair` agent skill under `skills/pair/` for running multi-round
  planning, design review, and build review sessions through `pair-mcp`.
  `SKILL.md` covers the session, and the guides beside it cover writing, pages,
  Agreed, proposals, and visual craft.
- Provides six OS-level `pair` CLI commands for terminal hooks and multi-agent
  messaging: `register`, `agents`, `message`, `spawn`, `setup`, and
  `setup-codex`.

See [docs/reference/commands.md](../../docs/reference/commands.md) for CLI
details and [docs/reference/mcp.md](../../docs/reference/mcp.md) for MCP tool
usage.
