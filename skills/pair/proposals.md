# Proposals

A proposal describes one piece of work beside the session's own task, for the
reviewer to start or decline. Record one when you find work worth doing, or when
the reviewer asks for other work.

Pass `metadata: { proposals: [{ id, title, delivers, state }] }`. Include
`delivers` every time, even when you change only the state or steps.

```js
update_collection({
  collectionId,
  metadata: {
    proposals: [
      {
        id: "phone-sidebar",
        title: "Slide the sidebar over the page on phones",
        delivers:
          "Below 700px, the sidebar opens from an icon and slides over the page.",
        state: "open",
        steps: ["Add the icon button", "Slide the panel", "Check at 375px"],
        recommend: "here",
      },
    ],
  },
});
```

| Field | Contract |
| --- | --- |
| `id` | Lowercase letters, digits, and hyphens. Always pass it. Without it, each call records another proposal. |
| `title` | The work, in a few words. |
| `delivers` | What will exist when the work is done, in a sentence or two. |
| `steps` | The parts of the work. A string is a queued step. Pass `{ id, label, status }` to set `status` to `"queued"`, `"running"`, or `"done"`. |
| `recommend` | Where you think the work should run: `"here"`, `"sub-session"`, or `"new-agent"`. |
| `planItFirst` | `true` when the work needs a plan before anyone builds it. |
| `state` | New proposals default to `"open"`. Omit it on updates to keep the current state. |

Each call needs `id`, `title`, and `delivers`. Omitted optional fields keep
their values. `steps` replaces the whole list, so send every step with its
current status.

## Keep proposals honest

- Propose only work you would do if the reviewer started it. Never add a
  placeholder, an example, or a stub to fill the list. Leave the list empty when
  there is nothing to propose.
- Describe the real result in `delivers`. Say what you have not checked.
- Mark a step `"running"` only while you are doing it, and `"done"` only after
  you finished and checked it. Never start a proposal yourself to show activity.
- Do not change what an approved proposal delivers. Record further work as a new
  proposal.
- Do not propose again what the reviewer declined.

## Update a proposal

- **The reviewer starts it.** A feedback batch has `intent: "start-proposal"`
  and an item with the value `start-here`, `start-sub-session`, or
  `start-new-agent`. Build the work there.
- **The reviewer asks for the work in their own words.** Record the proposal
  first unless one covers it. Then set `state` to `"here"`, `"sub"`, or
  `"agent"`, and quote their words on the page about the work.
- **You build it.** Send `steps` again each time a part starts or finishes. Add
  a part you find, and remove a part the work no longer needs.
- **You finish it.** Publish the last page about the work, and then set every
  step to `"done"`.
- **It no longer applies.** Set `state: "declined"`, and say on the next page
  that you withdrew it and why.
- **Two belong together.** Merge both into one proposal's `delivers` and
  `steps`, and withdraw the other. Merge only proposals the reviewer has not
  started.

## Where the work runs

- `start-here`: build it in this session, on a new branch.
- `start-sub-session`: call `create_collection` with `providerId: "pair"` and
  the proposal's title, and run that session yourself. Give the reviewer its URL
  in a page or thread.
- `start-new-agent`: start another agent with `pair spawn`, and brief it to open
  its own pair session for the work. When you cannot start one, give the
  reviewer the brief to pass on.

When the batch's `summary` contains `[plan first]`, or `planItFirst` is `true`,
write a plan first and build only after the reviewer approves it.
