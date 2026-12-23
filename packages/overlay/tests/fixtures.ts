import type { NotificationItem } from "@ryansaxe/pair-protocol";
import type {
  FeedbackState,
  LiveRun,
  Note,
  Thread,
} from "@ryansaxe/pair-protocol/overlay-types";
import type { RemoteEnrichedThread } from "../src/hooks/workbenchTypes.ts";

export function makeFeedback(
  overrides: Partial<FeedbackState> = {},
): FeedbackState {
  return {
    artifactId: overrides.artifactId ?? "art-1",
    lastEventId: overrides.lastEventId ?? 1,
    notes: overrides.notes ?? [],
    threads: overrides.threads ?? [],
    submissions: overrides.submissions ?? [],
    inputs: overrides.inputs ?? {},
    status: overrides.status,
    runs: overrides.runs,
  };
}

export function makeNote(id: string, overrides: Partial<Note> = {}): Note {
  return {
    id,
    anchor: overrides.anchor ?? { kind: "page" },
    text: overrides.text ?? `Note ${id}`,
    draft: overrides.draft ?? false,
    attachments: overrides.attachments ?? [],
    createdAt: overrides.createdAt ?? "2026-12-12T00:00:00.000Z",
    updatedAt: overrides.updatedAt ?? "2026-12-12T00:00:00.000Z",
    submittedIn: overrides.submittedIn,
  };
}

export function makeThread(
  id: string,
  overrides: Partial<Thread> = {},
): Thread {
  return {
    id,
    anchor: overrides.anchor ?? { kind: "page" },
    messages: overrides.messages ?? [
      {
        id: `m-${id}`,
        author: "reviewer",
        markdown: "Question?",
        attachments: [],
        createdAt: "2026-12-12T00:00:00.000Z",
      },
      {
        id: `m-${id}-reply`,
        author: "agent",
        markdown: "Answer.",
        attachments: [],
        createdAt: "2026-12-12T00:01:00.000Z",
      },
    ],
    includeInReview: overrides.includeInReview ?? true,
    resolved: overrides.resolved ?? false,
    unread: overrides.unread ?? true,
    createdAt: overrides.createdAt ?? "2026-12-12T00:00:00.000Z",
    updatedAt: overrides.updatedAt ?? "2026-12-12T00:01:00.000Z",
  };
}

export function makeRun(
  runId: string,
  overrides: Partial<LiveRun> = {},
): LiveRun {
  return {
    runId,
    label: overrides.label ?? `Agent ${runId}`,
    state: overrides.state ?? "running",
    startedAt: overrides.startedAt ?? "2026-12-12T00:00:00.000Z",
    updatedAt: overrides.updatedAt ?? "2026-12-12T00:01:00.000Z",
    steps: overrides.steps ?? [
      { text: "Reading files", at: "2026-12-12T00:00:10.000Z", status: "done" },
      {
        text: "Running tests",
        at: "2026-12-12T00:01:00.000Z",
        status: "running",
      },
    ],
  };
}

export function makeRemoteThread(
  overrides: Partial<RemoteEnrichedThread> & {
    id: string;
    targetId: string;
    updatedAt: string;
  },
): RemoteEnrichedThread {
  return {
    targetTitle: overrides.targetId,
    namespace: "default",
    href: `/s/${overrides.targetId}#thread=${overrides.id}`,
    state: "waiting",
    anchorType: "page",
    revision: 1,
    options: [],
    messages: [],
    createdAt: overrides.updatedAt,
    ...overrides,
  };
}

export function makeNotification(
  overrides: Partial<NotificationItem> & {
    id: string;
    targetId: string;
    createdAt: string;
  },
): NotificationItem {
  return {
    providerId: "pair",
    namespace: "default",
    title: "Update",
    summary: "Summary",
    category: "round",
    href: `/s/${overrides.targetId}`,
    fallbackHref: `/s/${overrides.targetId}`,
    unread: true,
    ...overrides,
  };
}
