# pair

pair is a local web application and MCP toolkit for reviewing an agent's work in
a browser, named for pair programming. An agent publishes HTML or React TSX
pages, standalone interactive artifacts, or proxied local web applications to a
local hub. You highlight text, click elements, attach drawings or files, and
send batched feedback or inline thread replies that wake the agent.

## Two ways to use pair

- **Standalone artifacts and live app review (`pair-mcp`):** Connect
  `@ryansaxe/pair-mcp` to any MCP client. The agent publishes standalone HTML or
  TSX artifacts and proxies live local servers with `attach_url`, while a
  floating Shadow DOM overlay handles notes, threads, screenshots, and feedback
  delivery without modifying host pages.
- **Structured rounds and sessions (`pair`):** Use `@ryansaxe/pair` when work
  benefits from multi-round sessions with an Agreed summary, a Work proposal
  queue, and validated Plan snapshots.

## Quick start

Requires Node.js `^22.23.5 || ^24.22.3 || >=26.13.1`.

```sh
npm ci
npm run build
```

Start the local hub:

```sh
node packages/pair/src/cli.ts hub
```

Create a live session and publish a page:

```sh
node packages/pair/src/cli.ts start --title "Cache rollout"
node packages/pair/src/cli.ts publish --session SESSION_ID --page overview --title "Overview" --file overview.tsx
```

Start the standalone MCP stdio server against the same local hub:

```sh
node packages/mcp/src/cli.ts
```

## Workspace packages

| Package | Path | Job |
| --- | --- | --- |
| `@ryansaxe/pair-protocol` | [packages/protocol](packages/protocol/README.md) | Shared domain schemas, plugin contracts, and theme tokens |
| `@ryansaxe/pair-wake` | [packages/wake](packages/wake/README.md) | Agent wake adapters, pluggable wake provider protocol, and terminal messaging |
| `@ryansaxe/pair-overlay` | [packages/overlay](packages/overlay/README.md) | Floating Shadow DOM dock, popovers, Bell inbox, Command Sheet, and drawing stage |
| `@ryansaxe/pair-ui` | [packages/ui](packages/ui/README.md) | Opt-in React TSX component kit (`@/ui`) for interactive artifacts and session pages |
| `@ryansaxe/pair-server` | [packages/server](packages/server/README.md) | Local HTTP/SSE hub, SQLite FTS5 search index, reverse proxy, and plugin host |
| `@ryansaxe/pair-mcp` | [packages/mcp](packages/mcp/README.md) | Standalone MCP stdio server (`pair-mcp`) and agent skill resources |
| `@ryansaxe/pair` | [packages/pair](packages/pair/README.md) | Multi-round session plugin, Quiet Left Rail shell, Plan export, and `pair` CLI |

## Documentation

- [Documentation index](docs/README.md)
- [Architecture](docs/concepts/architecture.md)
- [CLI and configuration reference](docs/reference/commands.md)
- [MCP tools and `@/ui` reference](docs/reference/mcp.md)
- [Migrating from pair 0.6 to 1.0](docs/guides/migration.md)
- [Working on pair](AGENTS.md)
