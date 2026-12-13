# pair 1.0 guide

Run a pair session in rounds of browser pages. Publish a round, wait for the hub
to wake you with reviewer feedback, then publish the next round or start
building.

## Starting a session

1. Start the local hub with `pair hub` if no hub is running on your port.
2. Run `pair start --title "TITLE"` to create a live session and print its ID
   and URL.
3. Give the URL to the user in one short line.
4. Run `pair status --session ID` when you resume an existing session or check
   its current phase and round.

## Phases

Every session runs in one of three phases: `iterate`, `plan`, or `build`. Run
`pair phase --session ID <iterate|plan|build>` (or pass `--phase` on
`pair publish`) to transition between phases.

- In `iterate`, explore options and ask clear decisions. Put each open choice in
  a TSX `Decision` component or an HTML `data-choice` control.
- In `plan`, publish a complete, self-contained plan snapshot. Remove every
  `Decision`, `data-choice`, `data-choice-group`, and `class="decision"` control
  before publishing. Run `pair plan --session ID` to verify zero open decisions
  and generate the standalone handoff prompt.
- In `build`, implement the settled plan and publish review pages showing what
  changed and how you verified it. For guidance on build pages, run
  `pair guide build-review.md`.

## Publishing rounds, pages, and Agreed

1. Record settled decisions with
   `pair agreed --session ID --task-title "TITLE" --item-title "CHOICE"` (add
   `--item-detail "DETAIL"` for supporting context).
2. Mark pages that are still being written with `--status started` and call
   `pair progress --session ID --page PAGE_ID --note "TEXT"` as you work.
3. Publish each finished HTML or TSX page with
   `pair publish --session ID --page PAGE_ID --title "TITLE" --file PATH`. Files
   ending in `.tsx` compile as React TSX automatically, or pass `--kind tsx`.
4. Use arbitrary HTML, interactive diagrams, or opt-in `@/ui` components
   (`Page`, `Section`, `Card`, `Callout`, `Decision`, `Checklist`, `CodeView`,
   `Formula`, `Chart`, `Diagram`, `Plot`, `Tabs`, `Sources`, `Steps`) imported
   from `"@/ui"`. Keep each page focused on one topic.
   - `Callout` accepts `tone` (`"accent"`, `"ok"`, `"warn"`, `"danger"`),
     optional `title`, and `children`.
   - `Decision` accepts `id`, `label`, `options`
     (`{ value, label, description? }[]`), and optional `defaultValue`.
5. Write plain, direct sentences in pages, Agreed items, and replies. Do not use
   em dashes, prose semicolons, or filler openings. Split compound sentences
   into two short sentences.

## Reading feedback and replying

1. Run `pair read --session ID` to read pending feedback batches and open
   threads, or pass `--thread THREAD_ID` for one thread.
2. Run `pair reply --session ID --thread THREAD_ID --text "REPLY"` to answer a
   thread, or pass `--ack` when the next round addresses it.
3. Run
   `pair reply --session ID --feedback BATCH_ID --outcome updated --summary "SUMMARY"`
   to close a feedback batch after publishing an update (or pass
   `--outcome answered` or `--outcome acknowledged`).
4. Run `pair search QUERY` to search sessions, pages, and artifacts across the
   hub. Set `PAIR_HUB_URL` or `PAIR_HUB_PORT` when connecting to a non-default
   hub.

## Proposals and work

1. Record distinct chunks of work with
   `pair propose --session ID --title "TITLE" --delivers "OUTCOME" --step "STEP"`.
2. Pass `--plan-first` when the work needs a Plan snapshot before code edits.
3. Pass `--recommend here`, `--recommend sub-session`, or
   `--recommend new-agent` to state where the work fits best.
4. Keep proposal steps factual and update progress with `pair progress` while
   each step runs.

## Multi-agent messaging

Run these commands without a hub when coordinating with other agent CLIs:

1. Run `pair register --name NAME` to register your running session.
2. Run `pair agents` to list registered running agents.
3. Run `pair message --to NAME --text "MESSAGE"` to send a message to another
   agent.
4. Run `pair spawn CLI --prompt "PROMPT"` to launch another agent CLI.
5. Run `pair check` to inspect hub port status, state paths, wake mode, and
   Codex rules. Run `pair setup-codex` to install Codex rules when `pair check`
   reports them missing.
