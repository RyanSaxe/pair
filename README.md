<h1>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.svg">
  <img alt="pair" src="assets/logo-light.svg">
</picture>
</h1>

## Pair programming, now that your agent writes the code

In pair programming, one person drives and the other navigates. Agents write
most of the code now, so `pair` helps you navigate. It starts with `pair-mcp`,
which lets any agent that supports MCP publish interactive pages to your browser
or your phone.

Ask how a service handles retries, and your agent can answer with a diagram you
can zoom, a chart of the numbers, a tab for each option, and a decision for you
to make. You comment on the page where you read it, and what you send goes back
to the agent.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/pair-mcp-dark.png">
  <img alt="One page from an agent, shown in a desktop browser and on a phone. The page has a flowchart, a latency chart, tabs with a code diff, and a decision with one option chosen. A status drawer at the bottom shows what the agent is working on." src="assets/pair-mcp-light.png">
</picture>

## Get started

`pair` needs Node 22.23.5 or newer in 22, 24.22.3 or newer in 24, or 26.13.1 or
newer.

```sh
npm install -g @ryansaxe/pair-mcp         # the pair-mcp server
npx skills add RyanSaxe/pair -g           # the skills your agent loads
```

Add `pair-mcp` to your agent's MCP servers, then ask for something you would
rather see than read in a terminal:

- "show me how this service handles retries, with a diagram"
- "compare two ways to cache these queries so I can pick one"

The agent publishes a page and opens it in your browser.
[Install](docs/getting-started/install.md) has the setup for each agent.

## How it works

A page can hold diagrams, charts, diffs, tabs, checklists, and decisions, or any
HTML the agent writes. The same page works on a desktop and on a phone, so you
can review from wherever you are. While the agent works, a status line on the
page shows what it is doing.

Select any word or line to leave a note. You can also sketch over part of the
page or attach a screenshot when pointing is easier than describing. Your notes
and choices wait in a draft until you send them, and sending wakes the agent.
Start a thread when you want an answer sooner. The agent replies in the thread
while it keeps working.

The bell opens your inbox, which lists the questions your agent is waiting on
and the replies you have not read. You can answer a question there by picking
one of its options. Press <kbd>⌘K</kbd> to search every page, note, and thread,
and pin the ones you come back to. [Search and inbox](docs/guides/search.md)
covers both.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/search-dark.png">
  <img alt="The inbox and search modal. On the left, a search for wake lists matching questions, threads, proposals, and pages, with the typed word highlighted. On the right, a question from the agent about a retry limit, with three numbered answers and a field to reply." src="docs/assets/search-light.png">
</picture>

## The pair app

The `pair` app is a workflow for larger tasks, built on the same pages, notes,
threads, and inbox. Install it when you want your agent to plan a change with
you before it builds anything.

```sh
npm install -g @ryansaxe/pair             # the pair app, with pair-mcp included
```

In your project, invoke the `pair` skill with your task, such as "plan retrying
a charge when the payment gateway times out". The agent starts a session and
opens it in your browser.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/pair-dark.png">
  <img alt="A pair session in a browser. A sidebar lists Agreed, the pages of round 2, and Work. The open page explains a change to retry logic, with a note being written on a selected phrase and a diff of the code below it." src="assets/pair-light.png">
</picture>

A session covers one task, and you work on it in rounds. In each round, the
agent publishes pages, you review them and send your notes and choices, and the
agent builds the next round from your feedback. **Agreed** is the first page of
every round. It lists the task and each choice you have settled, so neither of
you has to remember what was decided.

When the open questions are settled, the agent publishes a plan. The agent edits
your project only for work you approve.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/work-dark.png">
  <img alt="The Work page with two proposals. Each one has a title, a summary, its steps, a Plan first checkbox, a Decline button, and a Start button that names where the work will run." src="assets/work-light.png">
</picture>

The agent lists suggested work as proposals on the **Work** page. Approve one
with **Start**, and choose whether it runs in the current session, in a
sub-session beside it, or with a new agent. Check **Plan first** when you want
to see a plan before any code changes.
[Sessions and rounds](docs/concepts/sessions-and-rounds.md) covers the workflow.

## Documentation

- [Install](docs/getting-started/install.md): install `pair-mcp`, `pair`, and
  the skills, and set up your agent.
- [Standalone pages and MCP](docs/concepts/artifacts-and-mcp.md): pages outside
  a session, reviewing a running local app, and agent status.
- [Sessions and rounds](docs/concepts/sessions-and-rounds.md): rounds, Agreed,
  proposals, and plans.
- [Search and inbox](docs/guides/search.md): find anything you read or wrote,
  and answer what your agent is waiting on.
- [Advanced setup](docs/guides/advanced-setup.md) and
  [upgrading from 0.6](docs/guides/migration.md).
- Reference: [MCP tools and components](docs/reference/mcp.md),
  [commands](docs/reference/commands.md), and
  [architecture](docs/concepts/architecture.md).
- [Troubleshooting](docs/troubleshooting.md): fixes for known problems.

To change `pair`, start at [AGENTS.md](AGENTS.md).

## License

[MIT](LICENSE)
