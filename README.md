<h1>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.svg">
  <img alt="pair" src="assets/logo-light.svg">
</picture>
</h1>

## Interactive browser pages for your coding agent

Terminal chat is a poor place to review a diagram, compare options, or mark up a
diff. With `pair`, any agent can publish an interactive page straight to your
browser or phone. You highlight text to leave notes, sketch over diagrams, pick
between options, or reply to waiting questions, and your feedback wakes the
agent when you send it.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/pair-mcp-dark.png">
  <img alt="A standalone interactive page shown side by side on desktop and phone, with a flowchart diagram, a selected decision, live agent progress, and the floating review dock." src="assets/pair-mcp-light.png">
</picture>

## Get started

`pair` needs Node 22.23.5 or newer in 22, 24.22.3 or newer in 24, or 26.13.1 or
newer.

```sh
npm install -g @ryansaxe/pair-mcp         # MCP server and local hub
npx skills add RyanSaxe/pair -g           # agent skills
```

Add `pair-mcp` to your agent's MCP config, then ask it to walk you through a
design or change:

- "show me how this service handles retries with a diagram"
- "compare two ways to cache these queries so I can pick one"

The agent publishes an interactive page and opens it in your browser. See
[Install](docs/getting-started/install.md) for per-CLI MCP setup.

## The primitives

Any MCP agent can compose three building blocks without adopting a heavyweight
workflow:

- **Interactive pages:** Diagrams, syntax-highlighted diffs, metrics, decisions,
  checklists, or plain HTML with the same review overlay on desktop and phone.
- **Direct annotations and threads:** Highlight any word or line to leave a
  note, draw or attach screenshots, or start a live thread while the agent keeps
  working.
- **Inbox and search:** Press <kbd>⌘K</kbd> or click the bell to answer agent
  questions with one click, pin what matters, and search across every page and
  thread.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/search-dark.png">
  <img alt="The inbox and search modal filtered to in:pair wake, with matching questions, threads, and pages on the left and a quick-pick agent question on the right." src="docs/assets/search-light.png">
</picture>

## Built on these primitives: the `pair` app

When you want a structured multi-round workflow for larger tasks, install
`@ryansaxe/pair` for the full `pair` app built on the same primitives:

```sh
npm install -g @ryansaxe/pair             # full pair CLI, app, and pair-mcp
```

Invoke the `pair` skill in your project ("plan retrying failed background jobs")
to work in rounds with a page sidebar, **Agreed** alignments, and plans you
approve before the agent edits your files.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/pair-dark.png">
  <img alt="A pair session in a browser showing a TypeScript diff, highlighted prose with a Note popover, a sidebar of pages, and the floating dock." src="assets/pair-light.png">
</picture>

The agent records follow-up work as proposals on **Work**, where you can start a
proposal in the current session, a sub-session, or a new agent.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/work-dark.png">
  <img alt="The Work page showing two follow-up proposals with Plan first toggles, Decline buttons, and Start actions." src="assets/work-light.png">
</picture>

## Documentation

- [Getting started](docs/getting-started/install.md): install `pair-mcp`,
  `pair`, skills, and per-CLI setup.
- [Artifacts and MCP](docs/concepts/artifacts-and-mcp.md): standalone pages,
  agent questions, live app review, and status.
- [Sessions and rounds](docs/concepts/sessions-and-rounds.md): rounds, Agreed,
  Work proposals, and plans.
- [Guides](docs/guides/search.md): inbox and search,
  [advanced setup](docs/guides/advanced-setup.md), and
  [upgrading from 0.6](docs/guides/migration.md).
- [Reference](docs/reference/mcp.md): MCP tools and UI components,
  [CLI commands](docs/reference/commands.md), and
  [architecture](docs/concepts/architecture.md).
- [Troubleshooting](docs/troubleshooting.md): fixes for common issues.

To work on `pair`, read [AGENTS.md](AGENTS.md).

## License

[MIT](LICENSE)
