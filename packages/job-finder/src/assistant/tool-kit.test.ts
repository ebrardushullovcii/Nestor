import { createHandleStore } from "./handle-store";
import { readResultTool } from "./tools/workspace-tools";
import { assistantTestReads } from "./store-reads.test-support";
import {
  AssistantChangeReceiptSchema,
  AssistantMessageSchema,
  AssistantResultSetSchema,
  JobPostingSchema,
  type AssistantChangeReceipt,
  type AssistantResultSet,
} from "@nestor/contracts";
import { describe, expect, it, vi } from "vitest";
import {
  createProfileServiceHarness,
  createSeed,
} from "../profile-service.test-support";
import type { AssistantBrowserLease, AssistantHostPorts } from "./ports";
import {
  toConversationTool,
  type AssistantToolContext,
  type AssistantToolDefinition,
  type AssistantTurnSession,
} from "./tool-kit";
import { collectPageJobsTool } from "./tools/browser-tools";
import { recordInstructionTool } from "./tools/application-tools";
import { undoChangeTool } from "./tools/profile-tools";

function harness() {
  const { service } = createProfileServiceHarness();
  const sets: AssistantResultSet[] = [];
  let serial = 0;
  const now = "2026-10-01T10:00:00.000Z";
  const posting = (name: string) =>
    JobPostingSchema.parse({
      ...createSeed().savedJobs[0],
      id: name,
      sourceJobId: name,
      canonicalUrl: `https://example.test/jobs/${name}`,
      applicationUrl: `https://example.test/jobs/${name}/apply`,
      title: `${name} Engineer`,
      company: `Company ${name}`,
    });
  const extract = vi
    .spyOn(service, "extractJobsFromPageText")
    .mockResolvedValueOnce([posting("A")])
    .mockResolvedValueOnce([posting("B")]);
  const lease = {
    revoked: new AbortController().signal,
    currentUrl: () => "https://example.test/jobs",
    hands: {
      readText: () => Promise.resolve("Jobs"),
      readPage: () => Promise.resolve({ links: [] }),
    },
  } as unknown as AssistantBrowserLease;
  const saveGrant = vi.fn(() => Promise.resolve());
  const session = {
    handles: createHandleStore("test"),
    conversationId: "conversation_1",
    turnId: "turn_1",
    signal: new AbortController().signal,
    assertCurrent: () => undefined,
    now: () => now,
    createId: (prefix: string) => `${prefix}_${++serial}`,
    browserLease: () => Promise.resolve(lease),
    sourceMessage: AssistantMessageSchema.parse({
      id: "message_1",
      conversationId: "conversation_1",
      role: "user",
      origin: "sidebar",
      parts: [{ type: "text", text: "Prepare this job" }],
      createdAt: now,
    }),
    createResultSet: (
      input: Parameters<AssistantTurnSession["createResultSet"]>[0],
    ) => {
      const set = AssistantResultSetSchema.parse({
        ...input,
        id: `set_${++serial}`,
        conversationId: "conversation_1",
        createdAt: new Date(Date.parse(now) + serial * 1000).toISOString(),
      });
      sets.push(set);
      return Promise.resolve(set);
    },
    saveResultSet: (set: AssistantResultSet) => {
      sets[sets.findIndex((entry) => entry.id === set.id)] = set;
      return Promise.resolve();
    },
    getResultSet: (id: string) =>
      Promise.resolve(sets.find((set) => set.id === id) ?? null),
    listResultSets: () => Promise.resolve(sets),
    grants: { save: saveGrant },
  } as unknown as AssistantTurnSession;
  const context: AssistantToolContext = {
    service,
    session,
    ports: {
      ...assistantTestReads(service),
      browser: {},
      publishWorkspaceUpdate: vi.fn(),
    } as unknown as AssistantHostPorts,
  };
  const run = (definition: AssistantToolDefinition, args: unknown) =>
    toConversationTool(definition, context, {
      parts: [],
      activity: [],
      touched: [],
      endTurn: null,
    }).execute(JSON.stringify(args), { step: 0, signal: session.signal });
  return { context, sets, run, extract, saveGrant };
}

it("retains the full result of a large write without replaying it", async () => {
  const { run } = harness();
  const data = {
    added: Array.from({ length: 300 }, (_, id) => ({
      id,
      url: `https://example.test/teams/${id}`,
      label: "Design & software 🔎",
    })),
  };
  const execute = vi.fn(() =>
    Promise.resolve({ summary: "Added job sites", data }),
  );
  const result = await run(
    {
      ...readResultTool,
      name: "batch_manage_job_sources",
      effect: "local_write",
      execute,
    },
    {},
  );
  if (result.kind !== "ok") throw new Error("Expected a stored response");
  const page = JSON.parse(result.content.split("\n").at(-1)!) as {
    preview: string;
    nextRead: { handle: string; cursor: number; limit: number };
  };
  let full = page.preview;
  let cursor: number | null = page.nextRead.cursor;
  while (cursor !== null) {
    const next = await run(readResultTool, { ...page.nextRead, cursor });
    if (next.kind !== "ok") throw new Error("Expected another chunk");
    const chunk = JSON.parse(next.content.split("\n").at(-1)!) as {
      items: string[];
      next: number | null;
    };
    full += chunk.items.join("");
    cursor = chunk.next;
  }
  expect(JSON.parse(full)).toEqual(data);
  expect(execute).toHaveBeenCalledOnce();
});

it("states empty, past-the-end and unknown result pages plainly", async () => {
  const { context, run } = harness();
  const empty = await context.session.createResultSet({
    kind: "jobs",
    label: "Jobs in Shortlisted (Approved) (no other filter)",
    itemIds: [],
    source: "tool_query",
  });
  const two = await context.session.createResultSet({
    kind: "jobs",
    label: "Shown on screen",
    itemIds: ["page_a", "page_b"],
    source: "tool_query",
  });
  const content = async (args: unknown) => {
    const result = await run(readResultTool, args);
    if (!("content" in result)) throw new Error("Expected tool content");
    return result.content.split("\n")[0]!;
  };
  expect(await content({ resultSetId: empty.id })).toBe(
    "Jobs in Shortlisted (Approved) (no other filter): it has no items.",
  );
  expect(await content({ resultSetId: two.id, cursor: 5 })).toBe(
    "Shown on screen: no items from position 6; it has 2 items, positions 1–2.",
  );
  expect(await content({ resultSetId: two.id })).toBe(
    "Shown on screen: items 1–2 of 2.",
  );
  const missing = await content({ resultSetId: "result_set_gone" });
  expect(missing).toContain("No result set result_set_gone in this conversation.");
  expect(missing).toContain(`${two.id} (Shown on screen, 2)`);
  expect(missing.indexOf(two.id)).toBeLessThan(missing.indexOf(empty.id));
});

describe("Shortlisted application instructions", () => {
  it("keeps the store's on-demand selection and explains an empty result without asking for the same jobs", async () => {
    const { context, run, saveGrant } = harness();
    const resolve = vi
      .fn<NonNullable<AssistantHostPorts["resolveReadyJobs"]>>()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([39]);
    context.ports.resolveReadyJobs = resolve;
    const input = {
      action: "prepare",
      selection: { filter: { stage: "shortlisted" }, except: [41] },
      quote: "Prepare this job",
    };
    const empty = await run(recordInstructionTool, input);
    if (!("content" in empty))
      throw new Error("Expected an explanation for the empty selection");
    expect(empty.content).toContain("No jobs in that filter are ready");
    expect(empty.content).toContain("list_shortlisted");
    expect(saveGrant).not.toHaveBeenCalled();
    expect(await run(recordInstructionTool, input)).toMatchObject({
      status: "done",
    });
    expect(resolve).toHaveBeenCalledWith(
      expect.objectContaining({ except: [41] }),
    );
    expect(saveGrant).toHaveBeenCalledWith(
      expect.objectContaining({ jobIds: ["39"] }),
    );
  });
});

describe("collected page-job references", () => {
  it("records a saved mapping before checking an instruction grant", async () => {
    const { context, sets, run, saveGrant } = harness();
    await collectPageJobsTool.execute({ single: false }, context);
    const result = await run(recordInstructionTool, {
      action: "prepare",
      jobIds: [sets[0]!.itemIds[0]],
      quote: "Prepare this job",
    });
    expect(result).toMatchObject({ status: "done" });
    const saved = (
      await context.ports.readCommand("list_jobs", { stage: "found" })
    ).rows.find((job) => job.title === "A Engineer")!;
    expect(saveGrant).toHaveBeenCalledWith(
      expect.objectContaining({ jobIds: [String(saved.id)] }),
    );
    expect(
      sets.some(
        (set) => set.kind === "jobs" && set.itemIds.includes(String(saved.id)),
      ),
    ).toBe(true);
  });

  it("also grants an unambiguous legacy page_job_1 reference after saving it", async () => {
    const { context, sets, run } = harness();
    await collectPageJobsTool.execute({ single: false }, context);
    sets[0]!.itemIds = ["page_job_1"];
    expect(
      await run(recordInstructionTool, {
        action: "prepare",
        jobIds: ["page_job_1"],
        quote: "Prepare this job",
      }),
    ).toMatchObject({ status: "done" });
  });

  it("keeps existing references when appending more jobs", async () => {
    const { context, sets } = harness();
    await collectPageJobsTool.execute({ single: false }, context);
    const id = sets[0]!.itemIds[0];
    await collectPageJobsTool.execute(
      { single: false, appendTo: sets[0]!.id },
      context,
    );
    expect(sets[0]!.itemIds).toHaveLength(2);
    expect(sets[0]!.itemIds[0]).toBe(id);
    expect(new Set(sets[0]!.itemIds).size).toBe(2);
  });
});

describe("undo_change single-step completion and receipt recovery", () => {
  it("exposes complete:true for a clean undo and lists recentReceipts when receiptId is unknown", async () => {
    const { context } = harness();
    const currentHeadline = (await context.ports.readPersonalState()).profile
      .headline;
    const receipt = AssistantChangeReceiptSchema.parse({
      id: "receipt_live_1",
      conversationId: "conversation_1",
      target: "profile",
      summary: "Updated headline.",
      status: "applied",
      createdAt: "2026-10-01T10:00:00.000Z",
      fieldLabels: ["Headline"],
      entries: [
        {
          kind: "set",
          path: ["profile", "headline"],
          label: "Headline",
          before: "Old headline",
          after: currentHeadline,
        },
      ],
    });
    const receipts: AssistantChangeReceipt[] = [receipt];
    context.session.getReceipt = (id: string) =>
      Promise.resolve(receipts.find((entry) => entry.id === id) ?? null);
    context.session.listReceipts = () => Promise.resolve([...receipts]);
    context.session.saveReceipt = (next: AssistantChangeReceipt) => {
      const index = receipts.findIndex((entry) => entry.id === next.id);
      if (index >= 0) receipts[index] = next;
      else receipts.push(next);
      return Promise.resolve();
    };

    const sink = {
      parts: [],
      activity: [],
      touched: [],
      endTurn: null as { reason: string } | null,
    };
    const conversationTool = toConversationTool(undoChangeTool, context, sink);
    const properties = (
      conversationTool.definition.function.parameters as {
        properties?: Record<string, unknown>;
      }
    ).properties;
    expect(properties).toHaveProperty("complete");

    const missing = await conversationTool.execute(
      JSON.stringify({ receiptId: "stale_receipt" }),
      { step: 0, signal: context.session.signal },
    );
    expect(missing).toMatchObject({ kind: "ok", status: "failed" });
    if (missing.kind === "ok") {
      expect(missing.content).toContain("recentReceipts");
      expect(missing.content).toContain("receipt_live_1");
    }

    const done = await conversationTool.execute(
      JSON.stringify({ receiptId: "receipt_live_1", complete: true }),
      { step: 1, signal: context.session.signal },
    );
    if (done.kind !== "finish")
      throw new Error("Expected undo_change(complete:true) to finish the turn");
    expect(done.finish.reason).toContain('Undid "Updated headline"');
    expect((await context.ports.readPersonalState()).profile.headline).toBe(
      "Old headline",
    );
  });

  it("undoes the latest reversible change in one step when receiptId is omitted", async () => {
    const { context } = harness();
    const currentHeadline = (await context.ports.readPersonalState()).profile
      .headline;
    const receipts: AssistantChangeReceipt[] = [
      AssistantChangeReceiptSchema.parse({
        id: "receipt_older",
        conversationId: "conversation_1",
        target: "profile",
        summary: "Earlier edit.",
        status: "applied",
        createdAt: "2026-10-01T09:00:00.000Z",
        fieldLabels: ["Headline"],
        entries: [],
      }),
      AssistantChangeReceiptSchema.parse({
        id: "receipt_newest",
        conversationId: "conversation_1",
        target: "profile",
        summary: "Updated headline.",
        status: "applied",
        createdAt: "2026-10-01T10:00:00.000Z",
        fieldLabels: ["Headline"],
        entries: [
          {
            kind: "set",
            path: ["profile", "headline"],
            label: "Headline",
            before: "Original headline",
            after: currentHeadline,
          },
        ],
      }),
    ];
    context.session.getReceipt = (id: string) =>
      Promise.resolve(receipts.find((entry) => entry.id === id) ?? null);
    context.session.listReceipts = () => Promise.resolve([...receipts]);
    context.session.saveReceipt = (next: AssistantChangeReceipt) => {
      const index = receipts.findIndex((entry) => entry.id === next.id);
      if (index >= 0) receipts[index] = next;
      else receipts.push(next);
      return Promise.resolve();
    };

    const sink = {
      parts: [],
      activity: [],
      touched: [],
      endTurn: null as { reason: string } | null,
    };
    const conversationTool = toConversationTool(undoChangeTool, context, sink);
    const done = await conversationTool.execute(
      JSON.stringify({ complete: true }),
      { step: 0, signal: context.session.signal },
    );
    if (done.kind !== "finish")
      throw new Error(
        "Expected undo_change({ complete: true }) without receiptId to finish",
      );
    expect(done.finish.reason).toContain('Undid "Updated headline"');
    expect((await context.ports.readPersonalState()).profile.headline).toBe(
      "Original headline",
    );

    // Repeating with no applied receipts left fails cleanly without looping.
    receipts.splice(0, receipts.length);
    const none = await conversationTool.execute(JSON.stringify({}), {
      step: 1,
      signal: context.session.signal,
    });
    expect(none).toMatchObject({ kind: "ok", status: "failed" });
    if (none.kind === "ok") {
      expect(none.content).toContain("no earlier undoable change");
    }
  });
});
