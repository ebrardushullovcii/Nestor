import {
  AssistantMessageSchema,
  type AssistantInstructionGrant,
} from "@nestor/contracts";
import { expect, it } from "vitest";
import type { AssistantToolContext } from "../tool-kit";
import {
  listInstructionsTool,
  recordInstructionTool,
  updateInstructionTool,
} from "./application-tools";

/** A sidebar turn whose filter resolves to `readyJobIds`; grants upsert by id. */
function context(readyJobIds: number[]) {
  const grants = new Map<string, AssistantInstructionGrant>();
  let created = 0;
  const ctx = {
    ports: { resolveReadyJobs: () => Promise.resolve(readyJobIds) },
    session: {
      conversationId: "conversation",
      assertCurrent: () => undefined,
      now: () => "2026-12-17T10:00:00.000Z",
      createId: (prefix: string) => `${prefix}_${++created}`,
      listResultSets: () => Promise.resolve([]),
      getResultSet: () => Promise.resolve(null),
      grants: {
        list: () => Promise.resolve([...grants.values()]),
        save: (grant: AssistantInstructionGrant) => {
          grants.set(grant.id, grant);
          return Promise.resolve();
        },
      },
      sourceMessage: AssistantMessageSchema.parse({
        id: "message",
        conversationId: "conversation",
        role: "user",
        origin: "sidebar",
        createdAt: "2026-12-17T10:00:00.000Z",
        parts: [{ type: "text", text: "Apply to all approved jobs" }],
        context: {
          screen: "review_queue",
          route: "/job-finder/review-queue",
          capturedAt: "2026-12-17T10:00:00.000Z",
          sectionLabel: null,
          focus: null,
          editor: null,
          browser: null,
          selectedText: null,
          mentions: [],
          attachments: [],
          list: null,
        },
      }),
    },
  } as unknown as AssistantToolContext;
  return { ctx, grants: () => [...grants.values()] };
}

function record(ctx: AssistantToolContext) {
  return recordInstructionTool.execute(
    recordInstructionTool.input.parse({
      action: "prepare_and_send",
      selection: { filter: { stage: "resume" }, except: [] },
      quote: "Apply to all approved jobs and send them",
    }),
    ctx,
  );
}

function update(ctx: AssistantToolContext, input: Record<string, unknown>) {
  return updateInstructionTool.execute(
    updateInstructionTool.input.parse(input),
    ctx,
  );
}

it("records an instruction over 2,000 jobs as linked parts and returns every part's id", async () => {
  const jobIds = Array.from({ length: 4_500 }, (_, index) => index + 1);
  const { ctx, grants } = context(jobIds);
  const recorded = await record(ctx);
  expect(recorded.data).toMatchObject({
    grantId: "assistant_grant_1",
    grantIds: [
      "assistant_grant_1",
      "assistant_grant_1.part-2",
      "assistant_grant_1.part-3",
    ],
    count: 4_500,
  });
  expect(grants().map((grant) => grant.jobIds.length)).toEqual([
    2_000, 2_000, 500,
  ]);
  expect(grants().flatMap((grant) => grant.jobIds)).toEqual(
    jobIds.map(String),
  );
});

it("narrows and revokes every part of a split instruction, whichever part's id it is given", async () => {
  const { ctx, grants } = context(
    Array.from({ length: 4_500 }, (_, index) => index + 1),
  );
  await record(ctx);

  // The person's correction reaches jobs past the first 2,000.
  const narrowed = await update(ctx, {
    grantId: "assistant_grant_1",
    removeJobIds: ["1", "4500"],
    action: "prepare",
    quote: "Skip the first and the last one, and don't send yet",
  });
  expect(narrowed.data).toMatchObject({
    grantId: "assistant_grant_1",
    grantIds: [
      "assistant_grant_1",
      "assistant_grant_1.part-2",
      "assistant_grant_1.part-3",
    ],
    status: "narrowed",
    count: 4_498,
    action: "prepare",
  });
  expect(narrowed.summary).toBe(
    "Instruction narrowed: prepare for 4498 jobs.",
  );
  expect(
    grants().every(
      (grant) => grant.action === "prepare" && grant.status === "narrowed",
    ),
  ).toBe(true);
  const covered = grants().flatMap((grant) => grant.jobIds);
  expect(covered).not.toContain("1");
  expect(covered).not.toContain("4500");

  // Revoking through a later part's id withdraws the whole instruction.
  const revoked = await update(ctx, {
    grantId: "assistant_grant_1.part-3",
    revoke: true,
    quote: "Stop, don't apply to any of them",
  });
  expect(revoked.data).toMatchObject({ status: "revoked" });
  expect(grants().map((grant) => grant.status)).toEqual([
    "revoked",
    "revoked",
    "revoked",
  ]);

  const listed = await listInstructionsTool.execute({}, ctx);
  expect(listed.data).toMatchObject([
    { id: "assistant_grant_1", status: "revoked", count: 1_999 },
    {
      id: "assistant_grant_1.part-2",
      partOf: "assistant_grant_1",
      count: 2_000,
    },
    {
      id: "assistant_grant_1.part-3",
      partOf: "assistant_grant_1",
      count: 499,
    },
  ]);
  expect((listed.data as Array<Record<string, unknown>>)[0]).not.toHaveProperty(
    "partOf",
  );
});

it("keeps a part closed once all its jobs were removed, when the instruction is corrected again", async () => {
  const { ctx, grants } = context(
    Array.from({ length: 4_500 }, (_, index) => index + 1),
  );
  await record(ctx);
  const lastPart = Array.from({ length: 500 }, (_, index) =>
    String(4_001 + index),
  );
  const removed = await update(ctx, {
    grantId: "assistant_grant_1",
    removeJobIds: lastPart,
    quote: "Leave out the last 500",
  });
  expect(removed.data).toMatchObject({ status: "narrowed", count: 4_000 });
  expect(grants().map((grant) => grant.status)).toEqual([
    "narrowed",
    "narrowed",
    "revoked",
  ]);

  const weakened = await update(ctx, {
    grantId: "assistant_grant_1",
    action: "prepare",
    quote: "Don't send yet",
  });
  expect(weakened.data).toMatchObject({
    status: "narrowed",
    count: 4_000,
    action: "prepare",
  });
  expect(grants().map((grant) => grant.status)).toEqual([
    "narrowed",
    "narrowed",
    "revoked",
  ]);
});

it("keeps one grant and the same answer shape for an instruction of up to 2,000 jobs", async () => {
  const { ctx, grants } = context([1, 2, 3]);
  const recorded = await record(ctx);
  expect(recorded.data).toEqual({
    grantId: "assistant_grant_1",
    grantIds: ["assistant_grant_1"],
    count: 3,
    jobIds: ["1", "2", "3"],
    rejected: [],
  });
  expect(grants()).toHaveLength(1);

  const narrowed = await update(ctx, {
    grantId: "assistant_grant_1",
    removeJobIds: ["2"],
    quote: "Skip the second one",
  });
  expect(narrowed.data).toEqual({
    grantId: "assistant_grant_1",
    grantIds: ["assistant_grant_1"],
    status: "narrowed",
    count: 2,
    jobIds: ["1", "3"],
    action: "prepare_and_send",
  });
  await expect(
    update(ctx, { grantId: "assistant_grant_9", revoke: true, quote: "Stop" }),
  ).rejects.toThrow("No instruction with that id.");
});
