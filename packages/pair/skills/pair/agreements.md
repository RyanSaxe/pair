# Agreed

Agreed has the task as you understand it and the decisions the reviewer has
settled. Each settled decision is an alignment. Update Agreed before you publish
a round's pages.

In `metadata`, pass `agreed: { task, items }`. Keep `agreed` an object. Put
settled decisions in `items` and never use `alignments` as a key. Start with
`items: []` when no decision is settled.

```js
update_collection({
  collectionId,
  metadata: {
    agreed: {
      task: {
        title: "Retry policy",
        summary:
          "Checkout retries a failed charge once, so a brief gateway outage costs one slow request instead of a failed order. Refunds are out of scope.",
      },
      items: [
        {
          id: "retry-delay",
          title: "Retry delay",
          detail: "PaymentClient waits a fixed 200 ms before its one retry.",
          badge: "New",
          sourceLabel: "Round 1, Retry policy",
          sourceQuote: "200 ms is fine, keep it simple",
        },
      ],
    },
  },
});
```

## The task

Say what will exist when the work is finished and why, in a `title` and two or
three sentences of `summary`. Say what you are leaving out when that matters.
Leave alignments and open decisions out of the task. Leave `eyebrow` unset.

Write the task in round 1 from the conversation, and revise it whenever feedback
changes what you are building. Never ask the reviewer to approve it.

## Alignments

| Field | Contract |
| --- | --- |
| `id` | Stable ID. Keep it when the wording changes. |
| `title` | A short label for the decision. |
| `detail` | The decision itself, with exact names, numbers, and wording. Plain text. |
| `badge` | `"New"` or `"Updated"`, for this round only. Leave it off in round 1, and remove last round's. |
| `sourceLabel` | Where the reviewer settled it, such as "Round 2, Retry policy" or "Thread on Retry metrics". |
| `sourceQuote` | The reviewer's own words, copied exactly. |

The hub drops any other field of an item without an error, so put the source in
`sourceLabel` and `sourceQuote`.

`items` replaces the whole list. Send every alignment that still holds, each
with its source fields. Pass `replace: false` inside `agreed` only to append new
alignments. It does not update an item with the same `id`.

## Record the source faithfully

Read the feedback, thread, or message a decision comes from before you write the
alignment.

- Record only what the reviewer settled. An option they did not choose and a
  question they did not answer are still open, even when you recommended an
  answer.
- Give every alignment a `sourceLabel`. Add a `sourceQuote` when the reviewer
  wrote words that settle it. Never paraphrase inside `sourceQuote`, and never
  invent one.
- When the reviewer chose an option, name the page and the decision in
  `sourceLabel`, and write the option as they saw it in `detail`.
- When the reviewer asked you to decide, quote that request, and say in `detail`
  that you chose and why.
- When `everythingElseLooksGood` is `true` and no note challenges a
  recommendation, it is settled. Write "Round 2, everything else looks good" in
  `sourceLabel`.
- When the alignment is about something the reviewer saw, name the round, the
  page, and the figure in `detail`.
- When the reviewer changes an alignment, rewrite `detail`, set
  `badge: "Updated"`, and replace the source with the new one.

## Keep Agreed current

Agreed holds the currently aligned contract and active scope, not a
chronological log of every past round. Write each alignment as it stands now,
and keep the list focused on what still governs the work.

- Merge alignments that have become parts of one decision. Keep one `id` and
  every exact detail.
- Remove an alignment that is superseded or no longer active scope, and say on
  the round's page what replaced it.
- Leave out progress, plans for the next round, and anything the reviewer did
  not decide.
