# Pages

## Publish the page list, then each page

Split distinct topics into separate focused pages instead of writing one long
mega-page. Lead each page with diagrams, code diffs, and comparison tables
instead of walls of prose.

Start a round with one call that updates Agreed and lists the pages:

```js
update_collection({
  collectionId,
  round: 2,
  metadata: { agreed: { task, items } },
  pages: [
    { id: "retry-policy", title: "Retry policy", kind: "tsx", status: "started" },
    { id: "retry-metrics", title: "Retry metrics", kind: "tsx", status: "pending" },
  ],
});
```

Name each page for the topic it covers, such as "Retry policy", not for what you
expect to find. Keep every collection page `title` to at most 40 characters (and
every collection or standalone artifact `title` to at most 60 characters), and
put any longer headline inside `<Page title="...">`.

Then publish each page as soon as it is ready:

```js
create_artifact({
  collectionId,
  pageId: "retry-policy",
  title: "Retry policy",
  kind: "tsx",
  content,
});
```

- `kind` defaults to `"html"` in `pages` and `create_artifact`. Always pass
  `kind: "tsx"` explicitly for TSX pages.
- Pass `status: "pending"` or `status: "started"` with no `content` for
  placeholder pages in `update_collection`, so the hub registers the outline
  entry without storing an empty backing artifact. Pass `status: "published"`
  (or publish with `create_artifact`) only once the page has real content.
- Never call `update_collection` with `status: "pending"` or `"started"` on a
  page that already has published content in this round, because an omitted
  `content` field replaces the page with empty content.
- While you write a page, call `set_status` with `targetId: collectionId`,
  `runId` set to the page ID, `state: "running"`, and a `text` that says what
  you are doing (with a rough ETA for slow steps). Set `state: "done"` on that
  `runId` when you publish the page.
- When a topic continues in the next round, keep its page ID and its control
  IDs. Read the earlier source first with `read_artifact`.
- To correct a page before the reviewer answers the round, call `read_artifact`
  and then `update_artifact` with `id: "<collectionId>--<pageId>"`. After they
  answer, publish the change in the next round.

## Write the source

Before writing TSX, call `get_component_reference` for exact `@/ui` props. Pass
`component: "Diagram"` for one entry or omit `component` for the full reference
at `pair://references/components.md`. The compiler rejects unknown imports and
structural prop mismatches on `@/ui` components.

Use `kind: "tsx"` for a page with decisions, code, diagrams, or charts. Use
`kind: "html"` for plain content or a self-contained prototype.

```tsx
import { Decision, Diagram, Page, Section } from "@/ui";

export default function RetryPolicy() {
  return (
    <Page title="Retry policy">
      <p>
        Checkout can retry a failed charge once, trading one slower request for
        fewer failed orders during brief gateway restarts.
      </p>
      <Section title="Where the retry runs">
        <Diagram
          source={`flowchart LR
  A["Checkout API"] --> B["PaymentClient"]
  B -->|"one retry"| C["Gateway"]`}
          caption="PaymentClient retries. Checkout API sees one slow call."
        />
      </Section>
      <Decision
        id="retry-delay"
        label="How long should PaymentClient wait before the retry?"
        options={[
          {
            value: "fixed-200ms",
            label: "Fixed 200 ms",
            description:
              "Recommended. The gateway's median restart takes 120 ms.",
          },
          {
            value: "jitter",
            label: "100 to 400 ms, random",
            description: "Spreads retries, and adds up to 200 ms per order.",
          },
        ]}
      />
    </Page>
  );
}
```

- Import every component you use, and only those.
- Export one default component.
- Give the page one title, with `Page` or one `h1`. Put what matters most
  directly under it.
- Style with Tailwind v4 utilities and theme utilities such as `bg-card` and
  `text-muted-foreground`, so the page works in light and dark. Do not set fixed
  colors for text or surfaces.
- Make every page readable at 375px wide. Let wide tables, code, and diagrams
  scroll inside their own container.
- Give each block a distinct title, caption, or `file`, so you can tell which
  block a note is about.
- Keep images small, and embed each local image as a `data:` URI or hub upload.
  Crop a screenshot to the part that matters.
- Never put a reviewer's comment into a page's HTML or scripts where it could
  run.

## Ask decisions

- Put real trade-offs, product behavior choices, UX options, and architecture
  forks into `Decision` controls with a question as `label`. Settle routine or
  mechanical implementation details yourself and note them briefly in prose
  without a `Decision`.
- Write neutral prose above each `Decision`. Never state an unsettled option as
  already chosen before the reviewer answers.
- Give each `Decision`, each `Checklist`, and each option a stable semantic ID
  that names the topic or choice (such as `id="retry-delay"` and
  `value: "fixed-200ms"`, not `d1` or `q1`). Keep the IDs the same in later
  rounds, because feedback identifies an answer by them.
- Put the option you recommend first. Start its `description` with
  "Recommended." and give the reason.
- Give each option one line of consequence that is specific to it.
- Leave `defaultValue` and `defaultChecked` unset. A preselected option looks
  answered, and no answer is recorded for it.
- When only one way makes sense, recommend it in prose without a `Decision`.
- When the answer is prose, ask one question with a `Textarea` bound through
  `useFeedbackState`, and say what you will decide with the answer.
- When a decision is settled, record it on Agreed and remove its `Decision` from
  the next round.
- Keep every `phase: "plan"` page free of `Decision` controls. The hub refuses
  to transition a session to `phase: "plan"` while any page in the active round
  still contains a `Decision`. You may keep a `Checklist` in `phase: "plan"` for
  rollout or verification steps.

## Check the page

Open a page in a headless browser when it has a diagram, a chart, or a script
you wrote. Always append `?pair_preview=1` (or `?__pair_preview=1`) to any live
hub page URL you open in a headless browser, so your check does not clear the
reviewer's seen or unread badges. Publishing does not check Mermaid syntax or
runtime errors. Look at a screenshot at 375px and at desktop width. Fix anything
clipped, empty, or overlapping before you tell the reviewer the page is ready.
