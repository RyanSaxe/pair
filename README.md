<h1>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.svg">
  <img alt="pair" src="assets/logo-light.svg">
</picture>
</h1>

## Pair programming, now that your agent writes the code

In pair programming, one person drives and the other navigates. Agents write
most of the code now, so `pair` helps you navigate. Your agent publishes diffs,
diagrams, and plans to your browser. You highlight mistakes, sketch changes,
choose between options, and approve work before the agent edits your project.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/pair-dark.png">
  <img alt="A pair session in a browser showing a TypeScript diff, highlighted prose with a Note popover, a sidebar of pages, and the floating dock." src="assets/pair-light.png">
</picture>

## Get started

`pair` needs Node 22.23.5 or newer in 22, 24.22.3 or newer in 24, or 26.13.1 or
newer.

```sh
npm install -g @ryansaxe/pair             # the app, pair CLI, and MCP server
npx skills add RyanSaxe/pair -g           # the skills your agent CLI loads
```

In your project, invoke the `pair` skill with a task:

- "plan retrying failed background jobs"
- "help me understand how this service handles timeouts"

The agent starts a session and opens it in your browser. For standalone pages
outside a session, add `pair-mcp` to your agent's MCP config. See
[Install](docs/getting-started/install.md) for per-CLI setup.

## How it works

A session covers one task: explaining code, deciding between options, planning a
change, and building it, in any order. You work in rounds. In each round, the
agent publishes pages, you leave notes or pick options, and the agent builds the
next round from your feedback.

Highlight any word or line to comment, sketch over a diagram, or start a thread
when you want an answer before the next round. The agent edits your project only
for work you approve.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/pair-mcp-dark.png">
  <img alt="A standalone interactive page shown side by side on desktop and phone, with a flowchart diagram, a decision, live agent progress, and the floating dock." src="assets/pair-mcp-light.png">
</picture>

You do not need a full session for every review. With `pair-mcp`, any agent can
publish a single interactive page with diagrams, diffs, and choices, or send a
quick question straight to your browser and phone.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/work-dark.png">
  <img alt="The Work page showing two follow-up proposals with Plan first toggles, Decline buttons, and Start actions." src="assets/work-light.png">
</picture>

The agent records follow-up work as proposals on **Work**. Approve a proposal
with **Start** in the current session, a sub-session, or a new agent.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/search-dark.png">
  <img alt="The inbox and search modal filtered to in:pair wake, with matching questions, threads, and pages on the left and a quick-pick agent question on the right." src="docs/assets/search-light.png">
</picture>

Press <kbd>⌘K</kbd> or click the bell to open your inbox and search across every
session and page. Answer waiting agent questions in place, pin what matters, or
jump straight to any thread.

A single local hub runs in the background, serves your browser and phone, saves
everything on disk, and wakes your agent when you reply. See
[Architecture](docs/concepts/architecture.md) for how it works under the hood.

## Documentation

- [Getting started](docs/getting-started/install.md): install `pair`,
  `pair-mcp`, skills, and CLI setup.
- [Sessions and rounds](docs/concepts/sessions-and-rounds.md): rounds, Agreed,
  Work proposals, and plans.
- [Artifacts and MCP](docs/concepts/artifacts-and-mcp.md): standalone pages,
  questions, live app review, and status.
- [Guides](docs/guides/search.md): inbox and search,
  [advanced setup](docs/guides/advanced-setup.md), and
  [upgrading from 0.6](docs/guides/migration.md).
- [Reference](docs/reference/commands.md): CLI commands,
  [MCP tools and components](docs/reference/mcp.md), and
  [architecture](docs/concepts/architecture.md).
- [Troubleshooting](docs/troubleshooting.md): fixes for common issues.

To work on `pair`, read [AGENTS.md](AGENTS.md).

## License

[MIT](LICENSE)
