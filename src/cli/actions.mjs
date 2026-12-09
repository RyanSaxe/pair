import fs from "node:fs/promises";
import path from "node:path";
import { PROGRESS_NOTE_LIMIT } from "../hub/session/page-notes.mjs";
import { adapters } from "../hub/wake.mjs";
import { lifecycle } from "../shared/lifecycle.mjs";
import { proposalState } from "../shared/proposal-state.mjs";
import { wakeState } from "../shared/wake-state.mjs";
import { listing, usageError } from "./arguments.mjs";
import { rows } from "./output.mjs";
import { openSession } from "./session.mjs";
import {
  closedText,
  declinedText,
  feedbackText,
  joinedInto,
  proposalText,
  runningText,
  startText,
  threadIndex,
  threadText,
} from "./tags.mjs";

// A hub of the previous release answers the reply action with text, and
// readThread() and reply() print that text as it is.

const nonEmpty = (items) => (items?.length ? items : null);

function eventText(result, cards) {
  if (result.event) {
    return result.event.payload.intent === "start"
      ? startText(result.event, result.proposal, cards)
      : feedbackText(result.event);
  }
  if (result.declined?.length || result.closed?.length) return "";
  return "You have read everything the reviewer sent.";
}

export async function read(options) {
  const { submission } = options;
  if (options.thread !== undefined && submission !== undefined) {
    throw usageError(
      "read",
      "pair read takes --submission or --thread, not both.",
    );
  }
  const session = await openSession(options);
  if (options.thread !== undefined) return readThread(session, options.thread);
  const result = await session.request({ action: "read", id: submission });
  const declined = nonEmpty(result.declined);
  const closed = nonEmpty(result.closed);
  const cards = result.status?.proposals;
  return {
    next: result.next,
    moment: [
      ...[result.moment].flat(),
      declined && "read-declined",
      closed && "read-closed",
    ].filter(Boolean),
    data: [
      standingText(result.status),
      eventText(result, cards),
      runningText(result.running, cards),
      declinedText(declined),
      closedText(closed),
      threadIndex(result.threads, result.threadsSince, session.directory),
    ]
      .filter(Boolean)
      .join("\n\n"),
    json: result,
    sessionDir: session.directory,
    subject: "submission",
  };
}

// The hub's reply action without text marks the thread read and returns it.
async function readThread(session, id) {
  const result = await session.request({ action: "reply", note: id });
  if (result.text !== undefined) return { data: result.text, json: result };
  return {
    next: result.next,
    moment: result.moment,
    data: threadText(result.thread),
    json: result,
    sessionDir: session.directory,
    subject: "thread",
  };
}

// The reviewer sees --text exactly as it was typed: bold, a link, code or a list.
const MARKDOWN = /\*\*[^*\n]+\*\*|\[[^\]\n]+\]\([^)\s]+\)|`[^`\n]+`|^\s*[-*] /m;

export async function reply(options) {
  const id = options.thread;
  const given = ["text", "file", "ack"].filter(
    (name) => options[name] !== undefined,
  );
  if (given.length > 1) {
    throw usageError(
      "reply",
      "pair reply takes one of --text, --file and --ack.",
    );
  }
  if (!given.length) {
    throw usageError(
      "reply",
      "pair reply requires --text TEXT, --file HTML or --ack.",
    );
  }
  if (options.ack) return postAck(options);
  const text = options.text !== undefined;
  if (text && MARKDOWN.test(options.text)) {
    throw usageError(
      "reply",
      "--text posts plain text, so the reviewer would see this Markdown as typed. Write the reply as an HTML fragment and post it with --file.",
    );
  }
  const session = await openSession(options);
  const result = await session.request({
    action: "reply",
    note: id,
    ...(text
      ? { text: options.text }
      : { html: await fs.readFile(path.resolve(options.file), "utf8") }),
  });
  if (result.text !== undefined) return { data: result.text, json: result };
  return {
    next: result.next,
    data: `Posted your reply in thread ${id}.`,
    json: result,
  };
}

async function postAck(options) {
  const id = options.thread;
  const session = await openSession(options);
  const result = await session.request({
    action: "reply",
    note: id,
    ack: true,
  });
  // A hub on code from before --ack takes the request as pair read --thread,
  // which returns the thread, or the thread's text on the previous release.
  if (result.thread || result.text !== undefined) {
    throw new Error(
      `The hub runs code from before pair reply --ack, so it marked thread ${id} read and recorded no acknowledgement. Answer the thread with pair reply --text or --file.`,
    );
  }
  return {
    next: result.next,
    data: `Acknowledged thread ${id}.`,
    json: result,
  };
}

// noteText() checks the note before progress sends any request, so a refused
// note leaves its pages unstarted.
function noteText(options) {
  if (options.note === undefined) return undefined;
  const note = options.note.trim();
  if (!note || note.length > PROGRESS_NOTE_LIMIT) {
    throw usageError(
      "progress",
      `--note takes text of 1 to ${PROGRESS_NOTE_LIMIT} characters, and this note has ${note.length}.`,
    );
  }
  return note;
}

const allNoted = (result, pages, note) =>
  pages.every(
    (id) =>
      result.status?.openRound?.pages?.find((item) => item.id === id)?.note
        ?.text === note,
  );

export async function progress(options) {
  const pages = options.page;
  const note = noteText(options);
  if (!pages && note === undefined) {
    throw usageError(
      "progress",
      "pair progress requires --page ID or --note TEXT.",
    );
  }
  const session = await openSession(options, { anyAgent: Boolean(pages) });
  if (!pages) {
    const result = await session.request({ action: "ack", note });
    return {
      next: result.next,
      data: `Noted on the round: ${note}`,
      json: result,
    };
  }
  // The hub's progress action validates every page and stores the note in one
  // request. When an older hub ignores note on progress, fall back to one ack
  // per page.
  let result = await session.request({
    action: "progress",
    start: pages,
    ...(note === undefined ? {} : { note }),
  });
  if (note !== undefined && !allNoted(result, pages, note)) {
    for (const page of pages) {
      result = await session.request({ action: "ack", note, page });
    }
  }
  return {
    next: result.next,
    data:
      note === undefined
        ? `Started: ${pages.join(", ")}.`
        : `Noted on ${pages.join(", ")}: ${note}`,
    json: result,
  };
}

const sentence = (text) => (/[.!?]$/.test(text) ? text : `${text}.`);

export async function pause(options) {
  const session = await openSession(options);
  const result = await session.request({
    action: "pause",
    reason: options.reason,
  });
  return {
    next: result.next,
    data: `Paused: ${sentence(options.reason.trim())}`,
    json: result,
  };
}

const clock = (at) => new Date(at).toTimeString().slice(0, 5);

function stageText(sessionStatus) {
  const state = lifecycle(sessionStatus);
  if (state === "closed") return "closed by the reviewer";
  if (state === "paused") return `paused: ${sessionStatus.paused.reason}`;
  if (sessionStatus.openRound) return "the agent publishes its pages";
  if (sessionStatus.stage === "submitted") {
    return "the reviewer sent something that pair read has not printed yet";
  }
  if (sessionStatus.stage === "working") {
    return "the agent works on the next round";
  }
  return sessionStatus.current
    ? "the reviewer has not sent feedback yet"
    : "the agent publishes Agreed";
}

const pageStates = {
  queued: "not started",
  active: "started",
  ready: "published",
};

// A wake that the holder answered with a command, or that has not gone out,
// gets no line.
function holderText(sessionStatus) {
  const { holder, wake } = sessionStatus;
  if (!holder) return "none";
  const last = wake?.last;
  const sent = {
    sent: () => ` Last wake ${clock(last.at)}, sent.`,
    failed: () => ` Last wake ${clock(last.at)}, failed: ${last.reason}`,
  }[wakeState(sessionStatus)];
  return `${adapters[holder.harness]?.name || holder.harness} since ${clock(holder.at)}.${sent ? sent() : ""}`;
}

const places = {
  here: "here",
  "sub-session": "in a sub-session",
  "new-agent": "with a new agent",
};
const activeStates = new Set(["running", "opening", "linked"]);

function partsText(cardStatus) {
  const counted = cardStatus?.parts.filter((part) => part.state !== "dropped");
  if (!counted) return "";
  const done = counted.filter((part) => part.state === "done").length;
  return `, ${done} of ${counted.length} parts done`;
}

function cardText(card, cards) {
  const joined = joinedInto(card, cards).map((item) => item.id);
  const joins = joined.length ? `, joined by ${listing(joined)}` : "";
  const state = proposalState(card);
  if (state === "joined") return `done, joined into ${card.done.joined}`;
  if (state === "done" || state === "closed") {
    return `done ${card.done.where ?? places[card.started.where]}${joins}`;
  }
  if (activeStates.has(state)) {
    const { where, planFirst, built } = card.started;
    const planning = planFirst && !built ? ", planning first" : "";
    return `approved to run ${places[where]}${planning}${partsText(card.status)}${joins}`;
  }
  return `${state}${joins}`;
}

const maxWidth = (values) => Math.max(...values.map((value) => value.length));

function proposalsText(cards) {
  if (!cards?.length) return "";
  const states = cards.map((card) => cardText(card, cards));
  const idWidth = maxWidth(cards.map((card) => card.id));
  const stateWidth = maxWidth(states);
  return [
    "Proposals",
    ...cards.map((card, index) =>
      [
        `  ${card.id.padEnd(idWidth)}`,
        states[index].padEnd(stateWidth),
        card.title,
      ].join("  "),
    ),
  ].join("\n");
}

function linkedText(cards = []) {
  const linked = cards.filter((card) => proposalState(card) === "linked");
  return linked
    .map((card) => `${card.id} in ${card.started.session.dir}`)
    .join(", ");
}

export async function propose(options) {
  const session = await openSession(options, { anyAgent: true });
  // propose() sends every flag, and the hub checks that each flag fits the
  // action.
  const flags = [
    "id",
    "title",
    "delivers",
    "recommend",
    "page",
    "thread",
    "revise",
    "start",
    "quote",
    "withdraw",
    "reason",
    "done",
    "where",
    "join",
    "reopen",
  ];
  const result = await session.request({
    action: "propose",
    ...Object.fromEntries(flags.map((name) => [name, options[name]])),
    statusDone: options["status-done"],
    statusLeft: options["status-left"],
    statusDrop: options["status-drop"],
  });
  const card = result.proposal;
  // When the holder starts a proposal itself, propose() prints the start as
  // pair read prints any other start.
  if (result.moment) {
    return {
      next: result.next,
      moment: result.moment,
      data: proposalText(card, result.joined),
      json: result,
    };
  }
  const where = result.parent ? ` in session "${result.parent.title}"` : "";
  const hasStatusUpdate = ["done", "left", "drop"].some(
    (name) => options[`status-${name}`],
  );
  return {
    next: result.next,
    data: [
      `Proposal ${card.id}${where}: ${cardText(card)}.`,
      hasStatusUpdate && leftText(card, session.directory),
    ]
      .filter(Boolean)
      .join("\n"),
    json: result,
  };
}

function leftText(card, directory) {
  const left = card.status.parts
    .filter((part) => part.state === "left")
    .map((part) => part.text);
  if (left.length) {
    return `Left: ${sentence(left.join("; "))}\nBuild the next part. When you finish a part, run pair propose --session-dir ${directory} --id ${card.id} --status-done "PART". Add a part with --status-left, and drop a part the work no longer needs with --status-drop.`;
  }
  if (proposalState(card) === "running") {
    return `Nothing is left. After you publish the work's last page, run pair propose --session-dir ${directory} --id ${card.id} --done.`;
  }
  return "Nothing is left. Publish the work's last page. The hub marks the work done when the reviewer closes the work's linked session.";
}

function roundRow(state) {
  const round = state.current;
  return [
    "Round",
    round
      ? `${round.round}, ${stageText(state)}`
      : `none published yet, ${stageText(state)}`,
  ];
}
const submissionRow = (state) => [
  "Latest submission",
  state.latestSubmissionId &&
    `${state.latestSubmissionId}, on round ${state.latestSubmissionRound}`,
];

function standingText(state) {
  if (!state) return "";
  return rows([
    roundRow(state),
    ["Plan", state.current && (state.current.plan ? "yes" : "no")],
    submissionRow(state),
  ]);
}

export async function status(options) {
  const session = await openSession(options, { anyAgent: true });
  const result = await session.request({ action: "status" });
  const { status: state } = result;
  return {
    next: result.next,
    data: [
      rows([
        ["Session", session.directory],
        ["URL", session.url()],
        ["Title", state.title],
        roundRow(state),
        [
          "Pages",
          state.openRound?.pages
            .map((page) => `${page.id} (${pageStates[page.state]})`)
            .join(", "),
        ],
        submissionRow(state),
        ["Holder", holderText(state)],
        ["Handoff", state.handoff],
        [
          "Parent",
          state.parent &&
            `${state.parent.sessionDir}, proposal ${state.parent.proposal}`,
        ],
        ["Linked sessions", linkedText(state.proposals)],
      ]),
      proposalsText(state.proposals),
    ]
      .filter(Boolean)
      .join("\n\n"),
    json: state,
    sessionDir: session.directory,
    subject: "status",
  };
}
