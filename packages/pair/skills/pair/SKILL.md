---
name: pair
description: "Run an interactive pair session in rounds of browser pages for planning, design review, or build review through pair-mcp."
disable-model-invocation: true
---

# pair

Run the session through `pair-mcp` tools. Show your reasoning and your work on
pages the user reads and answers in the browser. The user is called the reviewer
here. The reviewer decides what happens next.

## Read the guides

The guides are in the same directory as this file. Read each one before the step
it covers:

| File | Read it before you |
| --- | --- |
| `agreements.md` | write or change Agreed |
| `writing.md` | write the first page or thread reply |
| `pages.md` | publish the first page |
| `visual-craft.md` | choose a component or show options |
| `proposals.md` | record or update a proposal |

Tool responses on a pair session include `guidance` for the step you are on.
Follow it as part of this skill. Where the reviewer's own instructions disagree
with this skill, follow the reviewer's.

## Start a session

1. Call `create_collection` with `providerId: "pair"` and a short `title` (at
   most 60 characters) as soon as you can say what the task is in one sentence.
   When you cannot, ask in the chat first.
2. Give the returned `url`, and `phoneUrl` when there is one, to the reviewer in
   one short line.
3. Start in `phase: "iterate"`. Publish Agreed and the list of round 1's pages
   before you research, build, or write anything.

Once the session is running, ask every question on a page or in a thread. Do not
stop to wait for an answer in the terminal.

Before you ask something an earlier session may have settled, call `search_all`
with the two or three most distinctive words. Check a result against the code
before you rely on it, and never treat one as approval for this session's work.

## Resume or take over a session

1. Call `list_collections` to find the session's `collectionId`. Do not create a
   new session in its place.
2. Fetch `/s/<collectionId>/agreed` from the hub for the current task and
   alignments.
3. Call `read_feedback` and `read_thread` with `targetId: collectionId`.
4. Call `read_artifact` with `artifactId: "<collectionId>--<pageId>"` for each
   page you need.

## Run a round

Cover what the reviewer can judge in one sitting. Put the decisions that matter
most first, with anything they depend on. Split distinct topics into separate
focused pages instead of publishing one long mega-page. Lead each page with
diagrams, code diffs, or comparison tables instead of walls of prose. Do not add
a summary page, because Agreed is the summary.

1. Before you research, build, or write anything, call `update_collection` once
   with the new `round` number, `metadata: { agreed: { task, items } }`, and
   `pages`. Set `status: "started"` on the first page you begin immediately and
   `status: "pending"` on each remaining page. Number each round one higher than
   the last, and do not overwrite pages the reviewer already answered.
2. Call `set_status` with `targetId: collectionId`, a scoped `runId` per
   parallel page, thread, or work item, `state: "running"`, and a concrete
   `text` describing the current step (such as researching, running tests, or
   drafting a specific page). Include a rough ETA in `text` whenever a slow
   build, test suite, or subagent swarm starts, and update at least every five
   minutes until the work finishes. Report only work that is happening now.
3. Publish each page with `create_artifact` as soon as it is finished and
   checked against `writing.md`, instead of holding completed pages back until
   the whole round finishes.
4. After the last page, call `set_status` with `state: "done"`, say in the chat
   what changed, and end your turn.

Deliver good work quickly, and do not state anything you have not checked.

## Ask vs. settle

Collaborate with the reviewer rather than dictating unsettled choices:

- **Ask with a `Decision`:** Put real trade-offs, product behavior choices, UX
  options, and architecture forks into `Decision` controls. Write neutral prose
  above each `Decision` so you never state an unsettled choice as already
  decided, and leave `defaultValue` unset.
- **Settle yourself:** Decide routine or mechanical implementation details from
  the project yourself (such as naming, helper layout, or standard error
  handling), and note them briefly without a `Decision`.
- **Show real visual proof:** For every visual or UI choice, show real rendered
  screenshots or a clickable prototype built in a scratch directory or separate
  git worktree. Never use fake mocks, ASCII drawings, or prose walls to stand in
  for an interface.
- Do not ask the reviewer to approve the task statement or a single obvious
  recommendation.

## Change the project only with approval

Never edit repository files during `iterate` or `plan`. Edit the project only
for work the reviewer approved in one of three ways:

- a feedback batch with `intent: "build"` or `intent: "build-from-plan"`
- a feedback batch with `intent: "start-proposal"`
- a request in their own words, in a note, a thread, or the chat

Until then, try ideas only in a scratch directory or a separate git worktree.
Ask before you delete a worktree you made. Record any other piece of work as a
proposal. A request about work you are already doing is part of that work.

## Handle feedback and threads

1. Call `read_feedback` with `targetId: collectionId`.
2. Update Agreed first. Pass `agreed: { task, items }` in `metadata`. Use
   `items` for settled decisions. Never use `alignments` as a key. For other
   work, include `proposals: [{ id, title, delivers, state }]` in `metadata`.
   Always include `delivers` when you update a proposal.
3. Publish the next round.
4. Close the batch with `reply_feedback`. Use `outcome: "updated"` after you
   publish a revision, `"answered"` when a text reply settles it, and
   `"acknowledged"` when nothing needs to change.

Call `read_thread` for a thread, and answer every message with `reply_thread`.
Answer the question the reviewer asked in a few sentences. When a reply compares
visual or UI options, pass `html` or `tsx` to `reply_thread` to render them
directly in the thread instead of describing them in prose. Pass `ack: true`
when a message asks for nothing and you have nothing to add.

Once a decision is on Agreed, do not ask about it again. Reopen it only with new
evidence, a changed recommendation, or a sharper question.

## Phases

Change the phase with `update_collection` and `metadata: { phase }`.

- `iterate`: show options, recommend one, and ask the open decisions.
- `plan`: publish a plan someone can build from without the earlier rounds.
- `build`: build approved work and publish pages that prove it works.

Stay in `phase: "iterate"` until the reviewer settles every open choice or
explicitly asks for a plan. Never transition to `phase: "plan"` on your own with
unanswered decisions, and never pick options on the reviewer's behalf unless the
reviewer explicitly asked you to decide.

### Write a plan

Write a plan only after the reviewer settles every open choice or explicitly
asks for a plan.

A good plan covers:

- what the work achieves and why
- the approach, and the alternatives you set aside, with the reasons
- each change, with the files, interfaces, and data it touches
- every mock, interface, and piece of wording the reviewer approved, exactly as
  they approved it
- what is out of scope
- how to check that the work is done

Include every alignment about the work. Include code only where the code itself
was decided. Leave out what any competent engineer would do anyway.

Publish every plan page without a `Decision`, and then call `update_collection`
with `metadata: { phase: "plan" }`. The call fails while any page in the active
round still has a `Decision`. On success it returns `planUrl` and
`handoffPrompt`. Build only after the reviewer approves the plan.

To publish a revised plan as a new round, pass the complete pages in the same
`update_collection` call as the new `round`, because the hub rejects a
plan-phase round with no published page. To explore again, set
`phase: "iterate"` in the call that starts the round.

### Build approved work

Build on a new branch, and name the branch on the first page about it. Follow
the plan if there is one. Publish a page when a part is ready to check:

- Show what changed and what it does, with real evidence you produced: real
  browser screenshots for visual or UI changes, the diff that matters, or the
  command you ran and its output.
- Never report a check you did not run.
- Say what you decided where the plan was silent, and name anything extra you
  fixed.
- Record unrelated work as a proposal.

On the last page, give whoever owns the project what they need to review and
maintain the work.

## Subagents

Use a subagent when a piece of work can continue without holding up your next
page. Run independent pieces at the same time.

Brief each one with what to do, where to start, what earlier rounds found, how
long it should take, and where to put its findings, with sources. For a page,
also give it the `collectionId`, the `pageId`, the paths of `writing.md`,
`pages.md`, and `visual-craft.md`, and a `set_status` call with `runId` set to
the page ID. Check its facts and its writing before you publish anything from
it.
