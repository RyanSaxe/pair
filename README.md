<h1>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.svg">
  <img alt="pair" src="assets/logo-light.svg">
</picture>
</h1>

## Pair programming, now that your agent writes the code

In pair programming, one person drives and the other navigates. When an agent
writes the code, you still need a place to review changes and make choices
before work continues. With `pair`, your agent publishes pages, standalone
artifacts, or proxied local apps to a browser. You highlight text, leave notes,
or pick options, and the local hub wakes your agent when you send feedback.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/pair-dark.png">
  <img alt="The Wake delivery session in a browser, showing the left sidebar, highlighted prose with a Note popover, a unified TypeScript diff for packages/wake/src/deliver.ts, and the floating dock." src="assets/pair-light.png">
</picture>

## Two ways to use pair

- In a **`pair` session**, the agent publishes rounds with a sidebar, **Agreed**
  alignments, **Work** proposals, and plan snapshots before it edits your
  project.
- With **`pair-mcp`**, the agent calls MCP tools to publish standalone HTML or
  TSX artifacts without a sidebar, open questions with `ask_user`, or proxy a
  local web server with `attach_url`.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/pair-mcp-dark.png">
  <img alt="A standalone pair-mcp artifact on how the hub wakes an agent, shown side by side on desktop and phone with a flowchart diagram, three hub settings, a selected decision, a live status drawer, and the floating dock." src="assets/pair-mcp-light.png">
</picture>

## Get started

`pair` requires Node 22.23.5 or newer in 22, 24.22.3 or newer in 24, or 26.13.1
or newer.

```sh
npm install -g @ryansaxe/pair             # hub, pair CLI, and pair-mcp
npx skills add RyanSaxe/pair -g           # agent skills
```

Start the `pair` skill in your project with a task:

- "plan retrying failed background jobs"
- "explain how this service handles request timeouts"

Add `pair-mcp` as a stdio MCP server for standalone artifacts or live app
review. See [Install](docs/getting-started/install.md) for MCP setup and local
checkouts.

## How it works

In each round, the agent publishes pages to the browser. You highlight text to
leave notes, pick options on open decisions, and press **Send** to deliver the
batch back to the agent. On **Work**, you approve follow-up proposals with
**Start** in the current session, a sub-session, or a new agent.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/work-dark.png">
  <img alt="The Work page for the Wake delivery session, showing two follow-up proposals with Plan first toggles, Decline buttons, and Start actions." src="assets/work-light.png">
</picture>

Press <kbd>⌘K</kbd> to open the Split Command Workbench. Search across sessions
and artifacts, filter by namespace with `in:<name>`, and answer agent questions
or review threads in place.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/search-dark.png">
  <img alt="The Split Command Workbench filtered to in:pair wake, showing matching threads and pages on the left and the Wake retry limit question with three quick-pick options and a reply box on the right." src="docs/assets/search-light.png">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/architecture-dark.svg">
  <img alt="pair architecture: the agent connects to the local hub on 127.0.0.1:4747, which serves the browser UI, stores state under ~/.local/state/pair/, indexes content in SQLite FTS5, and wakes the agent." src="docs/assets/architecture-light.svg">
</picture>

One local **hub** serves every live session and artifact on `127.0.0.1:4747`. It
stores state under `~/.local/state/pair/`, maintains a SQLite FTS5 search index,
and wakes your agent when you send feedback or reply to a thread.

## Documentation

- [Install](docs/getting-started/install.md): `pair`, `pair-mcp`, skills, and
  local checkouts.
- [Sessions and rounds](docs/concepts/sessions-and-rounds.md): rounds, Agreed,
  Work proposals, and plans.
- [Artifacts and MCP](docs/concepts/artifacts-and-mcp.md): HTML and TSX
  artifacts, `attach_url`, `ask_user`, and live status.
- [Architecture](docs/concepts/architecture.md): packages, storage, search, and
  plugins.
- [Search and inbox](docs/guides/search.md): Split Command Workbench search and
  the Bell inbox.
- [Advanced setup](docs/guides/advanced-setup.md): themes, `wake.provider`,
  phone URLs, and agent messaging.
- [Migration](docs/guides/migration.md): upgrading from 0.6 to 1.0.
- [CLI and config reference](docs/reference/commands.md): commands, flags,
  environment variables, and `config.json`.
- [MCP and `@/ui` reference](docs/reference/mcp.md): MCP tools, skills, and TSX
  components.
- [Troubleshooting](docs/troubleshooting.md): port, wake, proxy, and index
  fixes.

To work on `pair`, read [AGENTS.md](AGENTS.md).

## License

[MIT](LICENSE)
