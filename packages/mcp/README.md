# @ryansaxe/pair-mcp

Standalone MCP stdio server (`pair-mcp`), one-command CLI setup
(`pair-mcp setup`), plugin manager (`pair-mcp plugin`), and bundled component
reference resource for publishing interactive browser artifacts, managing
multi-page collections, asking the reviewer questions, and proxying live local
apps.

## Quick start

```sh
npm install -g @ryansaxe/pair-mcp
pair-mcp setup
```

`pair-mcp setup` configures wake hooks and the `pair` MCP server across
installed agent CLIs without clobbering existing entries.

## Core tools

The server registers 16 core tools:

- **Artifacts, collections, and proxies:** `create_artifact`, `read_artifact`,
  `update_artifact`, `create_collection`, `update_collection`, `attach_url`,
  `list_artifacts`
- **Feedback, threads, and questions:** `read_feedback`, `reply_feedback`,
  `read_thread`, `reply_thread`, `ask_user`
- **Status and discovery:** `set_status`, `search_all`, `list_collections`
- **Component reference:** `get_component_reference`

## Asking the user with `ask_user`

Call `ask_user` with a `question` and optional `title`, `targetId`, `context`
(`source`, `label`, and optional `branch`, `cwd`, `href`), `namespace`,
`options` (`{ id, label, description? }`), `html`, `tsx`, or `openBrowser`
(default `true`).

`ask_user` creates an agent-started thread, indexes it for search, records an
inbox notification, and returns
`{ threadId, targetId, url, phoneUrl?, openedBrowser }` without blocking. When
the reviewer replies, the hub wakes the agent holding the thread's lease, and
the agent continues with `read_thread` and `reply_thread`.

## Reference resource

- `pair://references/components.md`: API reference for `@/ui` components, Radix
  primitives, bridge hooks, and theme tokens. `get_component_reference` returns
  the same text, or one component's entry when `component` is set.

See [docs/reference/mcp.md](../../docs/reference/mcp.md) for parameter tables
and `@/ui` component details.
