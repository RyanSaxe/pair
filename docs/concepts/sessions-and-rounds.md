# Sessions and rounds

A `/pair` session organizes collaborative review around one task. The
`@ryansaxe/pair` package implements sessions as a hub plugin
(`providerId: "pair"`) and a user-invoked `/pair` skill on top of `pair-mcp`.
The agent publishes pages in numbered rounds through `pair-mcp` tools, you
review them in the browser and send feedback, and the hub wakes the agent to
produce the next round or start building.

The `/pair` skill metadata includes `disable-model-invocation: true` in
`SKILL.md` and `allow_implicit_invocation: false` in `agents/openai.yaml`, so
your agent starts a `/pair` session only when you invoke `/pair`.

## Starting and updating a session

Every session action uses `pair-mcp`'s generic collection and artifact tools:

- **Start a session:** Call `create_collection` with `providerId: "pair"`,
  `title`, optional initial `metadata: { phase: "iterate", agreed }`, and
  initial `pages`.
- **Publish or revise pages:** Call `create_artifact` with `collectionId`,
  `pageId`, `title`, `kind` (`"html"` or `"tsx"`), and `content`, or pass
  `round` and `pages` to `update_collection`. Revise an existing page by calling
  `read_artifact` and then `update_artifact`.
- **Read and reply to feedback:** Call `read_feedback` with
  `targetId: collectionId`, update Agreed and the round pages, and close the
  batch with `reply_feedback`. Answer inline questions with `read_thread` and
  `reply_thread`.
- **Track progress:** Call `set_status` with `targetId: collectionId` during
  multi-step work and set `state: "done"` when the round is ready.

## Phases

Every session runs in one of three phases controlled through `update_collection`
with `metadata: { phase }`:

- **`iterate`:** Explore options, compare designs, and settle open questions
  with TSX `Decision` cards.
- **`plan`:** Publish a complete, self-contained plan snapshot with zero open
  decisions. Remove every `Decision` control before calling `update_collection`
  with `metadata: { phase: "plan" }`. That call verifies zero open decisions and
  returns `planBundle`, `handoffPrompt`, and `planUrl`.
- **`build`:** Implement approved work and publish review pages showing the
  behavior change, critical diffs with `CodeView`, verified command output or
  test counts, and trade-offs.

## Inline transition reminders

After each session tool call on a `providerId: "pair"` target, the `pair`
plugin's `afterTool` hook returns a short `guidance` reminder for the next
transition (such as updating Agreed before drafting the next round, or running
the build-review checklist). `read_feedback` also returns a reminder for the
choice you sent, such as asking for a plan, approving the build, or starting a
proposal. If you place custom markdown files in
`~/.config/pair/moments/<name>.md`, the hook appends them to that reminder.
Standalone artifacts and non-`pair` collections do not receive `pair` reminders.

## Quiet Left Rail and inline page navigation

Sessions render inside a collapsible left sidebar (`Agreed`, the current round's
pages, and `Work`) with top and bottom inline Prev/Next page strips inside the
reading column. Press `[` and `]` to step through pages, or `\` to toggle the
sidebar (the sidebar toggle also sits inside the floating dock). Switching pages
swaps content in place over `/api/pair/sessions/:id/view` without reloading the
overlay or dropping the live SSE stream.

## Agreed and Work

- **Agreed:** Summarizes the current task and every settled choice. The agent
  updates Agreed through `update_collection` with `metadata: { agreed }` (`task`
  and `items`) after each round of feedback.
- **Work:** Lists concrete follow-up proposals recorded through
  `update_collection` with `metadata: { proposals }`. Each proposal describes
  what it delivers, its steps, an optional **Plan first** toggle, and a split
  **Start** button to run the work in the current session, in a linked
  sub-session, or in a new agent.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/work-dark.png">
  <img alt="The Work view inside a pair session, showing follow-up proposals with steps, a Plan first toggle, and a split Start button." src="../../assets/work-light.png">
</picture>
