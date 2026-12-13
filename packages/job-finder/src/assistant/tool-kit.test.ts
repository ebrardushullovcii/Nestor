import { createHandleStore } from "./handle-store";
import { readResultTool } from "./tools/workspace-tools";
import { assistantTestReads } from "./store-reads.test-support";
import {
  AssistantMessageSchema,
  AssistantResultSetSchema,
  JobPostingSchema,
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
