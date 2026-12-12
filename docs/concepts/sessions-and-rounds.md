# Sessions and rounds

A `pair` session organizes collaborative review around one task. The agent
publishes pages in numbered rounds, you review them in the browser and send
feedback, and the hub wakes the agent to produce the next round or start
building.

## Phases

Every session moves through three explicit phases controlled with
`pair phase --session ID <iterate|plan|build>` (or `--phase` on `pair publish`):

- **`iterate`:** Explore options, compare designs, and settle open questions
  with TSX `Decision` cards or HTML `data-choice` controls.
- **`plan`:** Publish a complete, self-contained plan snapshot with zero open
  decisions. Running `pair plan --session ID` verifies that no `Decision`,
  `data-choice`, `data-choice-group`, or `class="decision"` controls remain and
  exports a validated `PlanBundle` ready for handoff.
- **`build`:** Implement approved work and publish review pages showing what
  changed and how it was verified.

## Quiet Left Rail and inline page navigation

Sessions render inside a collapsible left sidebar (`Agreed`, the current round's
pages, and `Work`) with top and bottom inline Prev/Next page strips inside the
reading column. Press `[` and `]` to step through pages, or `\` to toggle the
sidebar (the sidebar toggle also sits inside the floating dock). Switching pages
swaps content in place over `/api/pair/sessions/:id/view` without reloading the
overlay or dropping the live SSE stream.

## Agreed and Work

- **Agreed:** Summarizes the current task and every settled choice. The agent
  updates Agreed with `pair agreed --session ID` after each round of feedback.
- **Work:** Lists concrete proposals recorded with `pair propose --session ID`.
  Each proposal describes what it delivers, its steps, an optional
  **Plan first** toggle, and a split **Start** button to run the work in the
  current session, in a linked sub-session, or in a new agent.
