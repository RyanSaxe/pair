import assert from "node:assert/strict";
import test from "node:test";
import type { FeedbackState } from "@ryansaxe/pair-protocol/overlay-types";
import {
  countSendItems,
  listChangedFilledInputs,
  partitionReviewQueue,
} from "../src/store/presentation.ts";

function makeBaseFeedback(): FeedbackState {
  return {
    artifactId: "art-send-count",
    lastEventId: 10,
    notes: [],
    threads: [],
    submissions: [],
    inputs: {},
  };
}

void test("countSendItems matches partitionReviewQueue across notes, included threads, resolved threads, inputs, and attachments", () => {
  const feedback: FeedbackState = {
    ...makeBaseFeedback(),
    notes: [
      {
        id: "n-unsent",
        anchor: { kind: "page" },
        text: "Unsent note",
        draft: false,
        attachments: [],
        createdAt: "2026-12-20T10:00:00Z",
        updatedAt: "2026-12-20T10:00:00Z",
      },
      {
        id: "n-draft",
        anchor: { kind: "page" },
        text: "Draft note",
        draft: true,
        attachments: [],
        createdAt: "2026-12-20T10:01:00Z",
        updatedAt: "2026-12-20T10:01:00Z",
      },
      {
        id: "n-sent",
        anchor: { kind: "page" },
        text: "Already sent",
        draft: false,
        submittedIn: "sub-0",
        attachments: [],
        createdAt: "2026-12-20T09:00:00Z",
        updatedAt: "2026-12-20T09:00:00Z",
      },
    ],
    threads: [
      {
        id: "t-included",
        anchor: { kind: "page" },
        unread: false,
        resolved: false,
        includeInReview: true,
        messages: [
          {
            id: "m-1",
            author: "reviewer",
            markdown: "Include this thread",
            attachments: [],
            createdAt: "2026-12-20T10:02:00Z",
          },
        ],
        createdAt: "2026-12-20T10:02:00Z",
        updatedAt: "2026-12-20T10:02:00Z",
      },
      {
        id: "t-excluded",
        anchor: { kind: "page" },
        unread: false,
        resolved: false,
        includeInReview: false,
        messages: [
          {
            id: "m-2",
            author: "reviewer",
            markdown: "Not included in review",
            attachments: [],
            createdAt: "2026-12-20T10:03:00Z",
          },
        ],
        createdAt: "2026-12-20T10:03:00Z",
        updatedAt: "2026-12-20T10:03:00Z",
      },
      {
        id: "t-resolved-new",
        anchor: { kind: "page" },
        unread: false,
        resolved: true,
        includeInReview: false,
        resolvedAt: "2026-12-20T10:05:00Z",
        lastSentAt: "2026-12-20T10:00:00Z",
        messages: [],
        createdAt: "2026-12-20T09:50:00Z",
        updatedAt: "2026-12-20T10:05:00Z",
      },
      {
        id: "t-resolved-old",
        anchor: { kind: "page" },
        unread: false,
        resolved: true,
        includeInReview: false,
        resolvedAt: "2026-12-20T09:55:00Z",
        lastSentAt: "2026-12-20T10:00:00Z",
        messages: [],
        createdAt: "2026-12-20T09:40:00Z",
        updatedAt: "2026-12-20T09:55:00Z",
      },
    ],
    inputs: {
      "overview::choice": { value: "option-a", label: "Choice" },
    },
  };

  const attachmentCount = 2;
  const q = partitionReviewQueue(feedback, "", { attachmentCount });
  const expectedCount =
    q.pending.length +
    q.threads.filter(({ thread }) => thread.includeInReview).length +
    q.resolvedThreads.length +
    listChangedFilledInputs(feedback).length +
    attachmentCount;

  assert.equal(q.pending.length, 1);
  assert.equal(
    q.threads.filter(({ thread }) => thread.includeInReview).length,
    1,
  );
  assert.equal(q.resolvedThreads.length, 1);
  assert.equal(countSendItems(feedback, attachmentCount), expectedCount);
  assert.equal(countSendItems(feedback, attachmentCount), 6);
  assert.equal(q.canSend, true);
});
