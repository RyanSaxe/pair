# pair documentation

## Getting started

- [Install](getting-started/install.md): install `pair`, `pair-mcp`, and agent
  skills, or run from a local checkout.

## Concepts

- [Sessions and rounds](concepts/sessions-and-rounds.md): phases (`iterate`,
  `plan`, `build`), Agreed, Work proposals, and validated Plan snapshots.
- [Standalone artifacts and MCP](concepts/artifacts-and-mcp.md): standalone HTML
  and TSX artifacts, `attach_url` local app proxying, the floating Shadow DOM
  overlay, and two-layer live agent status.
- [Architecture](concepts/architecture.md): the seven decoupled `@ryansaxe/*`
  packages, storage, SQLite FTS5 search, and plugin extension points.

## Guides

- [Search and inbox](guides/search.md): Command Sheet (`⌘K`) full-text search,
  namespace filters, and the Bell inbox.
- [Advanced setup](guides/advanced-setup.md): theme presets, pluggable
  `wake.provider`, phone access via `PAIR_HOST`, and multi-agent terminal
  messaging.
- [Migrating from pair 0.6 to 1.0](guides/migration.md): command mapping and
  running side by side with `0.6`.

## Reference and troubleshooting

- [CLI and configuration reference](reference/commands.md): `pair` and
  `pair-mcp` commands, flags, environment variables, and `config.json`.
- [MCP tools and `@/ui` reference](reference/mcp.md): the 12 core MCP tools,
  bundled skill resources, optional `@ryansaxe/pair` extensions, and opt-in TSX
  components.
- [Troubleshooting](troubleshooting.md): fixes for common hub, wake, proxy, and
  search index issues.
