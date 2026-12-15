import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { PluginAfterToolEvent } from "@ryansaxe/pair-protocol";
import { resolveConfigDir } from "@ryansaxe/pair-server";

const SAFE_MOMENT_RE = /^[a-z0-9-]+$/;

const GUIDANCE_BY_MOMENT: Readonly<Record<string, string>> = {
  start: [
    "Share the session URL in one short line.",
    "Record settled alignment via update_collection with metadata.agreed ({ task?: { title, summary?, eyebrow? }, items?: [{ id?, title, detail? }] }), then publish round pages with create_artifact({ collectionId, pageId, ... }).",
  ].join(" "),
  "read-feedback": [
    "Update Agreed first via update_collection with metadata.agreed ({ task?: { title, summary?, eyebrow? }, items?: [{ id?, title, detail? }] }) before drafting the next round's pages.",
    "Write plain, direct sentences in pages, Agreed items, and replies without em dashes, prose semicolons, or filler openings. Split compound sentences into two short sentences.",
  ].join(" "),
  agreed: [
    "Agreed is updated. Publish each round page with create_artifact({ collectionId, pageId, ... }) or update_collection({ collectionId, pages }), call set_status during multi-step work, and close handled feedback batches with reply_feedback.",
  ].join(" "),
  "read-thread": [
    "Answer the thread concisely with reply_thread, or pass ack: true if the next round addresses it.",
    'If the thread identifies a distinct follow-up work item, record a proposal via update_collection with metadata.proposals ([{ id?, title, delivers, steps?: string[], recommend?: "here" | "sub-session" | "new-agent", planItFirst?: boolean }]).',
  ].join(" "),
  "build-review": [
    "Build-review proof-of-work checklist:",
    "1. Lead with the behavior change and name the files or modules you changed.",
    "2. Show critical diffs inline with CodeView from @/ui (skip mechanical boilerplate).",
    "3. Prove the change ran with exact command output, test counts, screenshots, or interactive widgets. Never claim a check passed without running it.",
    "4. Call out trade-offs, scope boundaries, and any new open decisions.",
    "5. Update Agreed if implementation settled new choices, and call set_status while slow checks run.",
  ].join("\n"),
  plan: [
    "Plan snapshot verified with 0 open decisions. Share the plan URL or handoff prompt with the user, or start implementing once approved.",
  ].join(" "),
  publish: [
    "Page synced to the session. Close handled feedback batches with reply_feedback and call set_status with state: done when the round is ready for review.",
  ].join(" "),
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function resolveUpdateCollectionMoment(
  input: Record<string, unknown>,
): string | null {
  const metadata = input.metadata;
  if (isRecord(metadata)) {
    const phase = Reflect.get(metadata, "phase");
    if (phase === "build") return "build-review";
    if (phase === "plan") return "plan";
    if (Reflect.get(metadata, "agreed") !== undefined) return "agreed";
  }
  if (input.pages !== undefined || input.round !== undefined) {
    return "publish";
  }
  return null;
}

const STATIC_TOOL_MOMENTS: Readonly<Record<string, string>> = {
  create_collection: "start",
  read_thread: "read-thread",
  create_artifact: "publish",
  update_artifact: "publish",
  reply_feedback: "reply",
  reply_thread: "reply",
};

function selectMomentName(event: PluginAfterToolEvent): string | null {
  if (event.tool === "read_feedback") {
    const pendingCount = Reflect.get(event.result, "pendingCount");
    return typeof pendingCount === "number" && pendingCount === 0
      ? null
      : "read-feedback";
  }
  if (event.tool === "read_thread") {
    const threads = Reflect.get(event.result, "threads");
    return Array.isArray(threads) && threads.length === 0
      ? null
      : "read-thread";
  }
  if (event.tool === "update_collection") {
    return resolveUpdateCollectionMoment(event.input);
  }
  return STATIC_TOOL_MOMENTS[event.tool] ?? null;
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

export function buildPairAfterToolGuidance(options: {
  readonly event: PluginAfterToolEvent;
  readonly configDir?: string;
  readonly env?: NodeJS.ProcessEnv;
}): string | undefined {
  const momentName = selectMomentName(options.event);
  if (!momentName) return undefined;
  const base = GUIDANCE_BY_MOMENT[momentName];
  const baseConfigDir = options.configDir ?? resolveConfigDir(options.env);
  const custom = readCustomMomentFile(
    path.join(baseConfigDir, "moments"),
    momentName,
  );
  if (base && custom) return `${base}\n\n${custom}`;
  return base ?? custom ?? undefined;
}
