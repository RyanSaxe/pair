# pair 1.0 guide

Run a pair session in rounds of browser pages. Publish a round, wait for the hub
to wake you with reviewer feedback, then publish the next round or start
building.

## Starting a session

1. Run `pair start --title "TITLE"` to create a session and print its ID and
   URL.
2. Give the URL to the user in one short line.
3. Run `pair status --session ID` when you resume an existing session or check
   its current phase and round.

## Phases

Every session runs in one of three phases: `iterate`, `plan`, or `build`.

- In `iterate`, explore options and ask clear decisions. Put each open choice in
  a `DecisionCard` or a `data-choice` control.
- In `plan`, publish a complete, self-contained plan snapshot. Remove every
  `data-choice`, `data-choice-group`, and `class="decision"` control before
  publishing. Run `pair plan --session ID` to verify zero open decisions and
  generate the standalone handoff prompt.
- In `build`, implement the settled plan and publish review pages showing what
  changed and how you verified it. For guidance on build pages, run
  `pair guide build-review.md`.

## Publishing rounds and pages

1. Record settled decisions in Agreed so each round keeps a single source of
   truth for scope and alignments.
2. Mark pages that are still being written with `--status started` and call
   `pair progress --session ID --page PAGE_ID --note "TEXT"` as you work.
3. Publish each finished page with
   `pair publish --session ID --page PAGE_ID --title "TITLE" --file PATH`.
4. Use arbitrary HTML, interactive diagrams, or opt-in `@pair/ui` components
   when they fit the material. Keep each page focused on one topic.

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
   Codex rules.
