<h1>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.svg">
  <img alt="pair" src="assets/logo-light.svg">
</picture>
</h1>

## Pair programming, now that your agent writes the code

In pair programming, one person drives and the other navigates. Agents write
most of the code now, so `pair` helps you navigate. Your agent publishes
interactive pages, standalone artifacts, or proxied local web applications to a
browser. You highlight text, click elements, pick options, attach drawings or
files, and send batched feedback or inline thread replies that wake the agent.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/pair-dark.png">
  <img alt="A pair 1.0 session in a browser showing the Quiet Left Rail, an Overlay architecture TSX page with highlighted text, a single-line Note popover, Shiki syntax-highlighted TypeScript code, and the floating annotation dock in the right margin." src="assets/pair-light.png">
</picture>

## Two ways to use pair

- **Structured sessions (`pair`):** Work through complex tasks in rounds with a
  quiet left sidebar, an **Agreed** summary, a **Work** proposal queue, and
  validated **Plan** snapshots before the agent edits your codebase.
- **Standalone artifacts and live app review (`pair-mcp`):** Connect the
  standalone MCP server to publish arbitrary HTML or React TSX artifacts with no
  session chrome, or proxy any running local web server with `attach_url` so the
  floating Shadow DOM overlay runs over your live app without editing its source
  files.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/pair-mcp-dark.png">
  <img alt="A standalone interactive Overlay token audit artifact published through pair-mcp with no session sidebar, showing metric cards, a selected decision option, a checklist, an expanded live status drawer, and the floating annotation dock." src="assets/pair-mcp-light.png">
</picture>

Standalone `pair-mcp` artifacts and `pair` sessions adapt cleanly to phones with
no sidebar, a bottom-center dock, and a dock-aware selection pill:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/pair-mcp-mobile-dark.png">
  <img alt="A standalone pair-mcp artifact viewed on a phone viewport with zero sidebar, stacked metric cards, a compact Working status pill, and a bottom-center review dock showing Send with a pending count." src="assets/pair-mcp-mobile-light.png" width="320">
</picture>

## Get started

`pair` needs Node 22.23.5 or newer in 22, 24.22.3 or newer in 24, or 26.13.1 or
newer.

```sh
npm install -g @ryansaxe/pair             # the hub, pair CLI, and pair-mcp
npx skills add RyanSaxe/pair -g           # the pair and pair-mcp agent skills
```

To try a `pair` session, invoke the `pair` skill in your project with your task:

- "plan retrying a charge when the payment gateway times out"
- "help me understand how this service handles retries"

To publish standalone artifacts or review a running local app over MCP, add
`pair-mcp` as a stdio MCP server in your client.
[Install](docs/getting-started/install.md) covers local development checkouts,
MCP setup, and per-environment options.

## How it works

A `pair` session covers one task: exploring options, deciding between designs,
locking a self-contained plan, and reviewing built work. You work in rounds. In
each round, the agent publishes HTML or React TSX pages using optional `@/ui`
components. Select any word, line, or element to leave a note or open an inline
thread, and press **Send** when your draft is ready.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/work-dark.png">
  <img alt="The Work view in pair 1.0 showing two agent proposals with step lists, Plan first toggles, Decline buttons, and split Start actions for running in a sub-session or a new agent." src="assets/work-light.png">
</picture>

The agent records distinct chunks of work as proposals on the **Work** page.
Approve a proposal with **Start** to run it in the current session, in a linked
sub-session, or in a new agent, or check **Plan first** to lock a Plan snapshot
before any code changes.

Press <kbd>⌘K</kbd> or select the search icon on the floating dock to open the
Command Sheet and search across every session, standalone artifact, note, and
thread. [Search and inbox](docs/guides/search.md) covers full-text search and
the Bell inbox.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/search-dark.png">
  <img alt="The Command Sheet search modal querying overlay across mcp and pair namespaces, showing highlighted full-text snippets for threads, pages, Work, and Agreed." src="docs/assets/search-light.png">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/architecture-dark.svg">
  <img alt="pair 1.0 architecture: your agent runs pair commands or pair-mcp tools against the local pair hub on 127.0.0.1:4747. The hub compiles TSX pages, indexes content in SQLite FTS5, proxies local apps, serves the Shadow DOM overlay to your browser, saves durable state under ~/.local/state/pair/, and wakes the agent through built-in CLI adapters or a custom wake.provider command." src="docs/assets/architecture-light.svg">
</picture>

One local server, the **hub**, serves both `pair` sessions and `pair-mcp`
artifacts, stores durable state under `~/.local/state/pair/`, keeps a
rebuildable SQLite FTS5 search index, and wakes your agent when you send
feedback or start a thread. See [Architecture](docs/concepts/architecture.md)
for the seven decoupled workspace packages and extension hooks.

## Documentation

- [Getting started](docs/getting-started/install.md): install `pair`,
  `pair-mcp`, skills, and test from a `develop` checkout.
- [Sessions and rounds](docs/concepts/sessions-and-rounds.md): phases, Agreed,
  Work proposals, and Plan snapshots.
- [Standalone artifacts and MCP](docs/concepts/artifacts-and-mcp.md): HTML and
  TSX artifacts, `attach_url` proxies, the Shadow DOM overlay, and live status.
- [Architecture](docs/concepts/architecture.md): the seven `@ryansaxe/*`
  packages, storage, search, and plugin hooks.
- [Search and inbox](docs/guides/search.md): Command Sheet search, namespaces,
  and the Bell inbox.
- [Advanced setup](docs/guides/advanced-setup.md): themes, pluggable
  `wake.provider`, phone URLs, and multi-agent messaging.
- [Migrating from pair 0.6 to 1.0](docs/guides/migration.md): command mapping
  and running alongside `0.6`.
- [CLI and configuration reference](docs/reference/commands.md): `pair` and
  `pair-mcp` commands, flags, environment variables, and `config.json`.
- [MCP tools and `@/ui` reference](docs/reference/mcp.md): all 12 core MCP
  tools, skill resources, and opt-in TSX components.
- [Troubleshooting](docs/troubleshooting.md): fixes for common port, wake,
  proxy, and index problems.

To work on `pair` itself, read [AGENTS.md](AGENTS.md).

## License

[MIT](LICENSE)
