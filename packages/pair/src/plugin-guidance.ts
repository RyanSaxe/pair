import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { PluginAfterToolEvent } from "@ryansaxe/pair-protocol";
import { resolveConfigDir } from "@ryansaxe/pair-server";
import type { PairProposal, SessionPhase } from "./session-types.ts";

const SAFE_MOMENT_RE = /^[a-z0-9-]+$/;

const SKILL_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../skills/pair",
);

function guide(fileName: string): string {
  return path.join(SKILL_DIR, fileName);
}

const agreedShape =
  "agreed: { task: { title, summary }, items: [{ id, title, detail }] }";
const proposalShape = "proposals: [{ id, title, delivers, state }]";

const GUIDANCE_BY_MOMENT: Readonly<Record<string, string>> = {
  start: [
    "Share the session URL in one short line.",
    `- Read ${guide("SKILL.md")} and ${guide("agreements.md")} if you have not read them in this session.`,
    `- Before you research, build, or write anything, call update_collection with metadata: { ${agreedShape} } and all planned pages. Set status: "started" on the first page you begin immediately and status: "pending" on the remaining pages. Use items: [] until a decision is settled.`,
    '- Split distinct topics or independent decisions across separate pages, and keep each page title at or under 40 characters (put the full headline inside <Page title="...">).',
    `- For follow-up work, include ${proposalShape} in metadata. Always pass delivers. Use state: "open" for new proposals.`,
    "- Call set_status with runId set to the page ID whenever you start a page, publish each page with create_artifact as soon as it is ready (never wait for the whole round to finish), and update set_status at least every five minutes.",
  ].join("\n"),
  agreed: [
    "Agreed is updated. Now write the round's pages.",
    `- Before the session's first page, read ${guide("writing.md")}, ${guide("pages.md")}, and ${guide("visual-craft.md")}.`,
    '- Pre-publish checks: keep prose above each Decision neutral and put your recommendation inside the option description, show visual or UI choices as rendered figures or interactive prototypes instead of prose, split distinct topics across separate pages, and keep each page title at or under 40 characters (put the full headline inside <Page title="...">).',
    "- Publish each page with create_artifact({ collectionId, pageId, ... }) as soon as it is finished and checked against writing.md. Do not hold finished pages back until the whole round is done.",
    "- Leave out decoration that repeats nearby text, such as Badge pills above a heading.",
    '- Call set_status with runId set to the page ID while you work on a page, update set_status at least every five minutes, and mark that runId state: "done" once the page is published.',
  ].join("\n"),
  publish: [
    "The session's pages are updated.",
    "- If the round has pages left, call set_status for the next one and write it. Check the facts and the writing of a subagent's page before you publish it.",
    '- If you published the last page, close the handled feedback batch with reply_feedback, call set_status with state: "done", say in the chat what changed, and end your turn.',
  ].join("\n"),
  "read-feedback": [
    `After Send, the hub already opened the next round (check collection.round). Before you research, build, or write anything for the next round, call update_collection with that active round number instead of incrementing it again, metadata: { ${agreedShape} }, and all planned pages (status: "started" on the first page you begin immediately, status: "pending" on the rest).`,
    '- Split distinct topics or independent decisions across separate pages, keep each page title at or under 40 characters (put the full headline inside <Page title="...">), and publish each page with create_artifact as soon as it is ready so the reviewer can read completed pages while remaining pages are still in progress.',
    "- Pass an object for metadata.agreed. Use items for the list of settled decisions. Never use alignments as a key.",
    "- Open every attachment, and read each thread about a decision with read_thread.",
    "- Compare every note with the alignments on Agreed. Record only what the reviewer settled, with sourceLabel and their exact words in sourceQuote.",
    "- Treat Agreed as the live contract, not a round-by-round log: merge related alignments, rewrite changed ones in place, and remove items that are superseded or no longer active scope.",
    "- A decision with no chosen option and a question with no answer are still open. A recommendation without a comment is settled only when everythingElseLooksGood is true.",
    "- When the reviewer asks you to decide, take the option you recommended, and say in the alignment's detail that you chose it.",
    `- When the reviewer asks for other work in a note, include ${proposalShape} in metadata unless a proposal already covers it. Always pass delivers. Use state: "open" for new proposals.`,
    "- Write plain, direct sentences in pages, Agreed items, and replies without em dashes, prose semicolons, or filler openings.",
    "- Keep prose above each Decision neutral and put your recommendation inside the option description. When an open choice differs visually, show rendered screenshots or interactive prototypes instead of describing visual options in prose.",
  ].join("\n"),
  "read-plan": [
    "The reviewer asked for a plan or a change to it. Make the next round a complete plan.",
    "- Settle every decision that is still open. Take the option you recommended, and say on Agreed that you chose it.",
    "- Cover the outcome, the approach, each change with its files and interfaces, everything the reviewer approved exactly as they approved it, what is out of scope, and how to check the work.",
    '- Publish the pages without a Decision, and set metadata.phase to "plan". Do not build yet.',
  ].join("\n"),
  "read-build": [
    "The reviewer approved the build. Apply their comments first.",
    '- Set metadata.phase to "build", and build what Agreed describes, following the last plan if there is one.',
    "- Work on a new branch, and name it on the first page about the work.",
  ].join("\n"),
  "read-iterate":
    'The reviewer wants to explore again. Stop building, set metadata.phase to "iterate" in the call that starts the next round, and show options for what they questioned.',
  "read-start-proposal": [
    "The reviewer started a proposal, which approves its work.",
    "- For start-here, build it in this session on a new branch. For start-sub-session, create a pair session for it and run that session yourself. For start-new-agent, start another agent and brief it to open its own pair session.",
    "- When the batch summary contains [plan first], write a plan and build only after the reviewer approves it.",
    '- Call set_status with runId: "work:<proposalId>" while working on the proposal, and set state: "done" via update_collection when finished.',
    "- Send the proposal's steps again as each part starts and finishes, and mark a step running only while you are doing it.",
  ].join("\n"),
  "read-decline-proposal":
    "The reviewer declined a proposal. Drop that work, and do not suggest it again.",
  "read-thread": [
    "Answer every reviewer message with reply_thread.",
    "- Answer the question they asked in a few sentences. Leave out background and alternatives they did not ask for, and explain each new term in plain words.",
    "- When showing visual or UI options in a thread, pass html or tsx to reply_thread to render them directly in the thread instead of listing visual choices in prose.",
    "- Pass ack: true when a message asks for nothing and you have nothing to add. Do not reply to a message of yours with agreed: true, because it is settled.",
    "- Emoji reactions stay quiet: they do not wake the agent or resolve the thread, and they arrive in the review payload on Send.",
    "- When work for a thread takes more than a few seconds, call set_status with targetId, threadId, and a short text update at each phase (for example, editing, running tests, or verifying).",
    "- When the answer needs a decision or more than a few blocks, say what you will show, and put it on a page in the next round.",
    "- When the thread settles a decision, record it on Agreed with the thread in sourceLabel and the reviewer's words in sourceQuote.",
    `- When the reviewer asks for other work, record a proposal via update_collection with metadata.proposals, as ${guide("proposals.md")} describes.`,
  ].join("\n"),
  reply:
    "If your reply promised a change or a page, start it now and call set_status (pass threadId when working on that thread).",
  proposals: [
    `The proposals are updated. ${guide("proposals.md")} has the fields and states.`,
    "- Do not build a proposal until the reviewer starts it or asks for it in their own words.",
    "- Mark a step running only while you are doing it, and done only after you checked it.",
    "- Withdraw a proposal that no longer applies. Never add a placeholder.",
  ].join("\n"),
  "build-review": [
    "Build-review proof-of-work checklist:",
    "1. Lead with the behavior change, and name the branch and the files you changed.",
    "2. Show critical diffs inline with CodeView from @/ui, and skip mechanical changes.",
    "3. Prove the change ran with exact command output, test counts, or screenshots. Never claim a check passed without running it.",
    "4. Say what you decided where the plan was silent, and name trade-offs, limits, and new open decisions.",
    "5. Update Agreed if the work settled new choices, and call set_status while slow checks run.",
  ].join("\n"),
  plan: "The plan has no open decisions. Share planUrl with the reviewer and end your turn. Build only after they approve it.",
  iterate:
    "Show the options for each open question, keep prose above each Decision neutral, and place your recommendation with its reason inside the option description. Show visual or UI options as rendered figures or interactive prototypes, never as prose. Do not build.",
};

const FEEDBACK_INTENT_MOMENTS: Readonly<Record<string, string>> = {
  "write-plan": "read-plan",
  "update-plan": "read-plan",
  build: "read-build",
  "build-from-plan": "read-build",
  "back-to-iterating": "read-iterate",
  "start-proposal": "read-start-proposal",
  "decline-proposal": "read-decline-proposal",
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function parseSessionPhase(value: unknown): SessionPhase | undefined {
  if (value === "iterate" || value === "plan" || value === "build") {
    return value;
  }
  return undefined;
}

function readPhaseFromRecord(
  record: Record<string, unknown>,
): SessionPhase | undefined {
  const direct = parseSessionPhase(Reflect.get(record, "phase"));
  if (direct) return direct;
  const meta = Reflect.get(record, "metadata");
  return isRecord(meta)
    ? parseSessionPhase(Reflect.get(meta, "phase"))
    : undefined;
}

function resolveActiveSessionPhase(
  event: PluginAfterToolEvent,
  sessionPhase?: SessionPhase,
): SessionPhase {
  return (
    sessionPhase ??
    readPhaseFromRecord(event.result) ??
    readPhaseFromRecord(event.input) ??
    "iterate"
  );
}

function phaseMomentFor(phase: SessionPhase): string {
  if (phase === "build") return "build-review";
  if (phase === "plan") return "plan";
  return "iterate";
}

function resolveUpdateCollectionMoments(
  event: PluginAfterToolEvent,
  sessionPhase?: SessionPhase,
): string[] {
  const moments = new Set<string>([
    phaseMomentFor(resolveActiveSessionPhase(event, sessionPhase)),
  ]);
  const metadata = event.input.metadata;
  if (isRecord(metadata)) {
    if (Reflect.get(metadata, "agreed") !== undefined) moments.add("agreed");
    if (metadata.proposals !== undefined) moments.add("proposals");
  }
  if (event.input.pages !== undefined || event.input.round !== undefined) {
    moments.add("publish");
  }
  return [...moments];
}

const STATIC_TOOL_MOMENTS: Readonly<Record<string, string>> = {
  create_artifact: "publish",
  update_artifact: "publish",
  reply_feedback: "reply",
  reply_thread: "reply",
};

function selectFeedbackMoments(result: Record<string, unknown>): string[] {
  if (result.pendingCount === 0) return [];
  const batches = Array.isArray(result.batches) ? result.batches : [];
  const moments = new Set(["read-feedback"]);
  for (const batch of batches) {
    if (!isRecord(batch) || batch.repliedAt !== undefined) continue;
    const moment = FEEDBACK_INTENT_MOMENTS[String(batch.intent)];
    if (moment) moments.add(moment);
  }
  return [...moments];
}

function selectMomentNames(
  event: PluginAfterToolEvent,
  sessionPhase?: SessionPhase,
): string[] {
  if (event.tool === "read_feedback") {
    return selectFeedbackMoments(event.result);
  }
  if (event.tool === "read_thread") {
    const threads = event.result.threads;
    return Array.isArray(threads) && threads.length === 0
      ? []
      : ["read-thread"];
  }
  if (event.tool === "create_collection") {
    return [
      "start",
      phaseMomentFor(resolveActiveSessionPhase(event, sessionPhase)),
    ];
  }
  if (event.tool === "update_collection") {
    return resolveUpdateCollectionMoments(event, sessionPhase);
  }
  const momentName = STATIC_TOOL_MOMENTS[event.tool];
  return momentName ? [momentName] : [];
}

function readCustomMomentFile(
  momentsDir: string,
  momentName: string,
): string | null {
  if (!SAFE_MOMENT_RE.test(momentName)) return null;
  const filePath = path.join(momentsDir, `${momentName}.md`);
  if (!existsSync(filePath)) return null;
  try {
    const text = readFileSync(filePath, "utf8").trim();
    return text.length > 0 ? text : null;
  } catch {
    return null;
  }
}

const PROPOSAL_CHECKIN_TOOLS = new Set([
  "update_collection",
  "create_artifact",
  "update_artifact",
  "reply_feedback",
]);

function buildCompletedStepsCheckIn(
  event: PluginAfterToolEvent,
  proposals?: readonly PairProposal[],
): string | null {
  if (!proposals || !PROPOSAL_CHECKIN_TOOLS.has(event.tool)) return null;
  const ready = proposals.filter(
    (p) =>
      p.state === "here" &&
      p.steps.length > 0 &&
      p.steps.every((step) => step.status === "done"),
  );
  if (ready.length === 0) return null;
  if (ready.length === 1 && ready[0]) {
    const p = ready[0];
    return `Work item "${p.id}" has all ${p.steps.length} steps marked done while its state is still "here". If it is finished, set state: "done" via update_collection, or add the remaining steps.`;
  }
  const ids = ready.map((p) => `"${p.id}"`).join(", ");
  return `Work items ${ids} have all steps marked done while their state is still "here". Set state: "done" via update_collection for any finished items, or add the remaining steps.`;
}

export function buildPairAfterToolGuidance(options: {
  readonly event: PluginAfterToolEvent;
  readonly configDir?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly phase?: SessionPhase;
  readonly proposals?: readonly PairProposal[];
}): string | undefined {
  const momentsDir = path.join(
    options.configDir ?? resolveConfigDir(options.env),
    "moments",
  );
  const texts: string[] = [];
  for (const momentName of selectMomentNames(options.event, options.phase)) {
    const base = GUIDANCE_BY_MOMENT[momentName];
    const custom = readCustomMomentFile(momentsDir, momentName);
    if (base) texts.push(base);
    if (custom) texts.push(custom);
  }
  const checkIn = buildCompletedStepsCheckIn(options.event, options.proposals);
  if (checkIn) texts.push(checkIn);
  return texts.length > 0 ? texts.join("\n\n") : undefined;
}
