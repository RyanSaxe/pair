# pair documentation

## Getting started

- [Install](getting-started/install.md): add `pair-mcp` to your MCP client,
  install `@ryansaxe/pair`, manage hub plugins, or run from a local checkout.

## Concepts

- [Standalone artifacts and MCP](concepts/artifacts-and-mcp.md): standalone HTML
  and TSX artifacts, offline Tailwind v4 styling, `attach_url` local app
  proxying, `ask_user`, the floating Shadow DOM overlay, and two-layer live
  status.
- [Sessions and rounds](concepts/sessions-and-rounds.md): the `/pair` workflow
  over `pair-mcp`, phases (`iterate`, `plan`, `build`), Agreed, Work proposals,
  and validated Plan snapshots.
- [Architecture](concepts/architecture.md): the two-layer split between
  `@ryansaxe/pair-mcp` and `@ryansaxe/pair`, the seven `@ryansaxe/*` packages,
  storage, SQLite FTS5 search, and hub plugin hooks.

## Guides

- [Search and inbox](guides/search.md): unified Inbox, Waiting, Hubs, and Search
  workbench (`⌘K` and `B`), `in:<namespace>` queries, and Scope and Kinds
  filters.
- [Advanced setup](guides/advanced-setup.md): theme presets, phone access via
  `PAIR_HUB_HOST` and `PAIR_HOST`, hub plugins, custom moment files, pluggable
  `wake.provider`, and multi-agent terminal messaging.
- [Building hub plugins](guides/building-plugins.md): `PairPlugin` hooks,
  `getOverlayConfig`, custom `collection.baseHref`, `pair-mcp plugin add`, and
  structured feedback values.
- [Migrating from pair 0.6 to 1.0](guides/migration.md): mapping old CLI
  commands to `pair-mcp` tools and running side by side with `0.6`.

## Reference and troubleshooting

- [MCP tools and `@/ui` reference](reference/mcp.md): the 16 MCP tools,
  `pair://references/components.md`, offline Tailwind v4 JIT utilities, and
  built-in `@/ui` and `@/ui/radix` components.
- [CLI and configuration reference](reference/commands.md): `pair-mcp` daemon
  and plugin commands, the six OS-level `pair` commands, environment variables,
  `config.json`, and `settings.json`.
- [Troubleshooting](troubleshooting.md): fixes for common hub, plugin, wake,
  proxy, and search index issues.
