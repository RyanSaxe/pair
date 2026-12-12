<h1>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.svg">
  <img alt="pair" src="assets/logo-light.svg">
</picture>
</h1>

## Pair programming, now that your agent writes the code

In pair programming, one person drives and the other navigates. Agents write
most of the code now, so `pair` helps you navigate: your agent publishes pages,
artifacts, or proxied local apps to a browser, you comment or pick options, and
the hub wakes your agent when you send feedback.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/pair-dark.png">
  <img alt="A pair session reviewing a Stripe webhook idempotency diff with the left rail, highlighted prose, a Note popover, unified TypeScript diff, and the floating dock." src="assets/pair-light.png">
</picture>

## Two ways to use pair

- **`pair` sessions:** Work in rounds with a left rail, **Agreed**, **Work**
  proposals, and **Plan** snapshots before the agent edits your project.
- **`pair-mcp`:** Publish standalone HTML or TSX artifacts with no sidebar, ask
  blocking questions with `ask_user`, or proxy a local web server with
  `attach_url`.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/pair-mcp-dark.png">
  <img alt="A standalone pair-mcp caching architecture artifact shown side by side on desktop and phone, with a flowchart diagram, proposed limits, a selected decision, a live status drawer, and the floating dock." src="assets/pair-mcp-light.png">
</picture>

## Get started

`pair` requires Node 22.23.5 or newer in 22, 24.22.3 or newer in 24, or 26.13.1
or newer.

```sh
npm install -g @ryansaxe/pair             # hub, pair CLI, and pair-mcp
npx skills add RyanSaxe/pair -g           # agent skills
```

Invoke the `pair` skill in your project with a task:

- "plan retrying a charge when the payment gateway times out"
- "help me understand how this service handles retries"

Add `pair-mcp` as a stdio MCP server for standalone artifacts or live app
review. See [Install](docs/getting-started/install.md) for MCP setup and local
checkouts.

## How it works

The agent publishes rounds, you highlight text or pick options, and you press
**Send**. Approve proposals on **Work** with **Start** in the current session, a
sub-session, or a new agent.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/work-dark.png">
  <img alt="The Work page showing two proposals with Plan first toggles, Decline buttons, and Start actions." src="assets/work-light.png">
</picture>

Press <kbd>⌘K</kbd> to search, filter with `in:namespace`, and answer agent
questions or threads directly in the Split Command Workbench.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/search-dark.png">
  <img alt="The Split Command Workbench filtered to in:payments webhook, showing matching threads and pages on the left and an agent retention question with quick-pick options and reply composer on the right." src="docs/assets/search-light.png">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/architecture-dark.svg">
  <img alt="pair architecture: the agent talks to the local hub on 127.0.0.1:4747, which serves the browser UI, stores state under ~/.local/state/pair/, indexes content in SQLite FTS5, and wakes the agent." src="docs/assets/architecture-light.svg">
</picture>

One local **hub** serves sessions and artifacts, stores state under
`~/.local/state/pair/`, maintains a SQLite FTS5 index, and wakes your agent on
feedback or thread messages.

## Documentation

- [Install](docs/getting-started/install.md): `pair`, `pair-mcp`, skills, and
  checkouts.
- [Sessions and rounds](docs/concepts/sessions-and-rounds.md): rounds, Agreed,
  Work proposals, and plans.
- [Artifacts and MCP](docs/concepts/artifacts-and-mcp.md): HTML and TSX
  artifacts, `attach_url`, and status.
- [Architecture](docs/concepts/architecture.md): packages, storage, search, and
  plugins.
- [Search and inbox](docs/guides/search.md): Command Sheet search and the Bell
  inbox.
- [Advanced setup](docs/guides/advanced-setup.md): themes, `wake.provider`,
  phone URLs, and messaging.
- [Migration](docs/guides/migration.md): upgrading from 0.6 to 1.0.
- [CLI and config reference](docs/reference/commands.md): commands, flags, env
  vars, and `config.json`.
- [MCP and `@/ui` reference](docs/reference/mcp.md): MCP tools, skills, and TSX
  components.
- [Troubleshooting](docs/troubleshooting.md): port, wake, proxy, and index
  fixes.

To work on `pair`, read [AGENTS.md](AGENTS.md).

## License

[MIT](LICENSE)
