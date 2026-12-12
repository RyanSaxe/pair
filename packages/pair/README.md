# @ryansaxe/pair

pair 1.0 multi-round session plugin, Quiet Left Rail shell, Plan snapshot
exporter, optional MCP extension, and `pair` CLI.

## Capabilities

- Layers structured Rounds, Agreed, Work proposals, and validated Plan snapshots
  onto `@ryansaxe/pair-server` and `@ryansaxe/pair-overlay` using only public
  extension hooks.
- Provides the `pair` CLI (`hub`, `start`, `status`, `phase`, `agreed`,
  `publish`, `progress`, `propose`, `read`, `reply`, `plan`, `search`, `guide`,
  `check`, `register`, `agents`, `message`, `spawn`, `setup-codex`).
- Exports `createPairMcpExtension` (`get_plan`, `list_pair_sessions`) for MCP
  hosts that embed session tools alongside `@ryansaxe/pair-mcp`.

See [docs/reference/commands.md](../../docs/reference/commands.md) for full CLI
details.
