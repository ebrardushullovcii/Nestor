import {
  noteAiProviderAccessFailure,
  resetAiAccessState,
} from "@nestor/ai-providers/access-state";
import {
  approveOriginalResumesForTests,
  openJobStore,
  createJobSitesStore,
  createProfileStore,
  createSourceAccessStore,
} from "@nestor/db/job-store";
import { createApplicationStore } from "@nestor/db/applications";
import { createNeedsYouCommandRunner } from "../applications/needs-you-commands";
import {
  JOB_COMMANDS,
  AssistantChangeReceiptSchema,
  PROFILE_COMMANDS,
  CandidateExperienceSchema,
  type ProfileCommandOutputs,
  SavedFormAnswersPageSchema,
  type JobCommandOutputs,
} from "@nestor/contracts";
import { expect, it, vi } from "vitest";
import { z } from "zod";

import { createJobCommandRunner } from "../job-commands";
import { undoChangeEntries } from "./change-diff";
import { assistantCommandTools } from "./command-tools";
import { profilePatchReceipts } from "./profile-patch-receipts";
import { guardProfileCommand } from "./profile-command-guard";
import { connectAssistantMcp } from "./mcp";
import { buildAssistantToolCatalog } from "./tools";
import {
  defineTool,
  toConversationTool,
  type AssistantToolContext,
} from "./tool-kit";
import {
  needsYouCommandTools,
  type RunNeedsYouCommand,
} from "./needs-you-commands";

it("creates and reads the real Needs you answer library through MCP", async () => {
  const store = openJobStore(":memory:");
  const applications = createApplicationStore(store);
  const run = createNeedsYouCommandRunner(() => applications, {
    retry: () => Promise.resolve(),
    open: () => Promise.resolve(false),
    check: () => Promise.resolve(false),
  });
  const ctx = context();
  const recordChange = vi.fn<AssistantToolContext["session"]["recordChange"]>(
    (input) =>
      Promise.resolve({
        receipt: AssistantChangeReceiptSchema.parse({
          id: "receipt",
          conversationId: "chat",
          ...input,
          createdAt: new Date().toISOString(),
        }),
        part: { type: "text", text: "Saved answer changed" },
      }),
  );
  ctx.session.recordChange = recordChange;
  const mcp = await connectAssistantMcp(needsYouCommandTools(run), ctx);
  try {
    for (const [prompt, answer] of [
      ["Years of analysis experience", "5"],
      ["Years of coordination experience", "14"],
    ] as const)
      await mcp.tools
        .find((tool) => tool.name === "create_form_answer")!
        .execute({ prompt, answer }, ctx);
    const listed = await mcp.tools
      .find((tool) => tool.name === "list_form_answers")!
      .execute({}, ctx);
    const saved = SavedFormAnswersPageSchema.parse(listed.data);
    expect(saved.total).toBe(2);
    expect(saved.rows.map((row) => [row.prompt, row.preview])).toEqual(
      expect.arrayContaining([
        ["Years of analysis experience", "5"],
        ["Years of coordination experience", "14"],
      ]),
    );
    await mcp.tools
      .find((tool) => tool.name === "upsert_form_answer")!
      .execute(
        {
          key: "notice_period",
          kind: "notice_period",
          prompt: "My notice period",
          answer: "Two weeks",
        },
        ctx,
      );
    const byKey = await mcp.tools
      .find((tool) => tool.name === "get_form_answer_by_key")!
      .execute({ key: "notice_period" }, ctx);
    expect(byKey.data).toMatchObject({
      key: "notice_period",
      kind: "notice_period",
      answer: "Two weeks",
    });
    const notice = applications.needsYou.getAnswerByKey({
      key: "notice_period",
    })!;
    const availability = await run("create_form_answer", {
      prompt: "Interview availability",
      answer: "Weekday mornings",
    });
    const edit = await mcp.tools
      .find((tool) => tool.name === "save_form_answer")!
      .execute({ id: notice.id, answer: "Four weeks" }, ctx);
    const editChange = edit.data as { undoId: number };
    expect(applications.needsYou.savedAnswer(notice.id)?.answer).toBe(
      "Four weeks",
    );
    await mcp.tools
      .find((tool) => tool.name === "save_form_answer")!
      .execute({ id: availability.id, answer: "Weekday afternoons" }, ctx);
    const receipts = recordChange.mock.calls;
    expect(receipts.slice(-2).map(([receipt]) => receipt.entries)).toEqual([
      [
        expect.objectContaining({
          label: "My notice period",
          before: "Two weeks",
          after: "Four weeks",
        }),
      ],
      [
        expect.objectContaining({
          label: "Interview availability",
          before: "Weekday mornings",
          after: "Weekday afternoons",
        }),
      ],
    ]);
    const forgot = await mcp.tools
      .find((tool) => tool.name === "forget_form_answers")!
      .execute({ ids: [notice.id, availability.id] }, ctx);
    const forgetChange = forgot.data as { undoId: number };
    expect(applications.needsYou.savedAnswer(notice.id)).toBeNull();
    expect(receipts.at(-1)![0].entries).toEqual([
      expect.objectContaining({
        label: "My notice period",
        before: "Four weeks",
        after: "Forgotten",
      }),
      expect.objectContaining({
        label: "Interview availability",
        before: "Weekday afternoons",
        after: "Forgotten",
      }),
    ]);
    await run("undo_form_answer_change", { undoId: forgetChange.undoId });
    expect(applications.needsYou.savedAnswer(notice.id)?.answer).toBe(
      "Four weeks",
    );
    expect(applications.needsYou.savedAnswer(availability.id)?.answer).toBe(
      "Weekday afternoons",
    );
    await run("undo_form_answer_change", { undoId: editChange.undoId });
    expect(applications.needsYou.savedAnswer(notice.id)?.answer).toBe(
      "Two weeks",
    );
    const earlier = await run("save_form_answer", {
      id: notice.id,
      answer: "Three weeks",
    });
    await run("save_form_answer", { id: notice.id, answer: "Five weeks" });
    expect(
      await run("undo_form_answer_change", { undoId: earlier.undoId! }),
    ).toEqual({ changed: 0, skipped: 1 });
    expect(applications.needsYou.savedAnswer(notice.id)?.answer).toBe(
      "Five weeks",
    );
    expect(
      applications.needsYou.answersForQuestions(
        1,
        [
          {
            key: "field",
            prompt: "Years of analysis experience",
            reusePrompt: true,
          },
        ],
        "https://jobs.example.test",
      )[0]?.answer,
    ).toBe("5");
  } finally {
    await mcp.close();
    store.close();
  }
});

it("executes a Needs you answer directly through the shared command runner", async () => {
  const run = vi.fn<(name: string, input: unknown) => Promise<unknown>>(() =>
    Promise.resolve({ resolved: true, queued: 2 }),
  );
  const ctx = context();
  const mcp = await connectAssistantMcp(
    needsYouCommandTools(run as unknown as RunNeedsYouCommand),
    ctx,
  );
  try {
    const answer = mcp.tools.find((tool) => tool.name === "answer_need")!;
    const saved = await answer.execute(
      { id: 1, answer: "0", remember: true },
      ctx,
    );
    expect(saved.data).toEqual({ resolved: true, queued: 2 });
    // The waiting applications are read first so the chat can follow them.
    expect(run.mock.calls).toEqual([
      ["get_need", { id: 1 }],
      ["answer_need", { id: 1, answer: "0", remember: true }],
    ]);
  } finally {
    await mcp.close();
  }
});

it("presents proposed answers against live question and role pairs without writing anything", async () => {
  const question = {
    taskId: 2,
    applicationId: 3,
    attempt: 1,
    jobId: 4,
    openedAt: "2026-01-01T00:00:00.000Z",
    title: "Designer",
    company: "North",
    location: "Remote",
    prompt: "Notice?",
    fieldPrompts: ["Notice?"],
    input: "text",
    options: [],
    scope: { country: "", siteOrigin: "" },
    hasDraft: false,
  };
  const second = {
    ...question,
    applicationId: 6,
    jobId: 12,
    title: "Developer",
  };
  const omitted = { ...question, applicationId: 7, jobId: 14 };
  const run = vi.fn(() => Promise.resolve([question, second, omitted]));
  const ctx = context();
  const mcp = await connectAssistantMcp(
    needsYouCommandTools(run as unknown as RunNeedsYouCommand),
    ctx,
  );
  try {
    const tool = mcp.tools.find((t) => t.name === "suggest_need_answers")!;
    const suggestion = {
      taskId: 2,
      applicationId: 3,
      answer: "One month",
      evidence: "Profile availability",
    };
    const result = await tool.execute(
      { suggestions: [{ ...suggestion, additionalApplicationIds: [6, 3, 8] }] },
      ctx,
    );
    expect(run).toHaveBeenCalledExactlyOnceWith("read_need_questions", {
      taskIds: [2],
    });
    expect(result.parts).toEqual([
      {
        type: "suggested_answers",
        suggestions: [
          { ...question, ...suggestion, sharedFromApplicationId: 3 },
          {
            ...second,
            answer: suggestion.answer,
            evidence: suggestion.evidence,
            sharedFromApplicationId: 3,
          },
        ],
      },
    ]);
    expect(result.data).toMatchObject({
      offered: 2,
      unavailable: [{ taskId: 2, applicationId: 8 }],
    });
  } finally {
    await mcp.close();
  }
});

it.each([
  ["needs_you", true, "queued", [2]],
  ["running", false, "checking", [2]],
  ["failed", false, "failed", []],
  ["needs_you", false, "open", []],
] as const)(
  "describes a %s browser step with pending=%s without asking for another check",
  async (state, checkPending, status, following) => {
    const run = vi.fn((name: string) =>
      Promise.resolve(
        name === "check_need"
          ? false
          : {
              checkPending,
              applications: [
                {
                  id: 2,
                  jobId: 5,
                  title: "Designer",
                  company: "Synthetic",
                  state,
                  ...(checkPending ? { checkPending } : {}),
                },
              ],
            },
      ),
    );
    const ctx = context();
    const mcp = await connectAssistantMcp(
      needsYouCommandTools(run as unknown as RunNeedsYouCommand),
      ctx,
    );
    try {
      const result = await mcp.tools
        .find((t) => t.name === "check_need")!
        .execute({ id: 4 }, ctx);
      expect(run).toHaveBeenLastCalledWith("get_need", { id: 4 });
      expect(result.data).toMatchObject({ status, following });
      expect(result.summary).not.toContain("then check again");
      // The chat follows exactly the run that reads this page and hears its
      // result when it ends; a step with no check under way is not followed.
      const { watchRun } = ctx.session as unknown as {
        watchRun: ReturnType<typeof vi.fn>;
      };
      if (following.length) {
        expect(watchRun).toHaveBeenCalledExactlyOnceWith(
          { kind: "apply_run", id: "2", jobIds: ["5"] },
          expect.stringContaining("Needs you step 4 (Designer at Synthetic)"),
          { follow: true },
        );
        expect(result.summary).toContain("until then the step is not done");
      } else expect(watchRun).not.toHaveBeenCalled();
    } finally {
      await mcp.close();
    }
  },
);

function context(): AssistantToolContext {
  return {
    session: {
      assertCurrent: vi.fn(),
      signal: new AbortController().signal,
      watchRun: vi.fn(() => Promise.resolve()),
    },
  } as unknown as AssistantToolContext;
}

it("reads a source sign-in item and retries its site without completing it early", async () => {
  const store = openJobStore(":memory:");
  try {
    const sites = createJobSitesStore(store);
    sites.add({ text: "http://127.0.0.1:47950/gated/" });
    const site = sites.list({}).rows[0]!;
    const access = createSourceAccessStore(store);
    const id = access.request(site.id, "Sign in to view jobs")!;
    const retry = vi.fn(() => Promise.resolve());
    const run = createNeedsYouCommandRunner(
      () => createApplicationStore(store),
      {
        open: () => Promise.resolve(true),
        check: () => Promise.resolve(false),
        retry,
      },
    );
    expect((await run("get_need", { id }))?.task.source).toMatchObject({
      id: site.id,
      url: site.url,
    });
    expect(await run("retry_need", { id })).toBe(true);
    expect(retry).toHaveBeenCalledWith(site.id);
    expect(access.pending(site.id)).toBe(true);
    access.complete(site.id);
    expect(await run("retry_need", { id })).toBe(false);
    expect(retry).toHaveBeenCalledTimes(1);
  } finally {
    store.close();
  }
});

it("lists, shortlists and undoes real stored jobs over MCP using the screen commands", async () => {
  const store = openJobStore(":memory:");
  store.saveFoundJobs({
    searchId: null,
    jobs: [
      {
        title: "Designer",
        company: "Acme",
        location: "Remote",
        workModes: [],
        url: "http://127.0.0.1:47950/job/1",
        applyUrl: null,
        sourceId: "replica",
        sourceLabel: "Replica",
        sourceJobId: "1",
        postedAt: null,
        salaryText: null,
        salaryMin: null,
        salaryMax: null,
        salaryCurrency: null,
        seniority: null,
        employmentType: null,
        summary: null,
        description: "Design software.",
      },
    ],
  });
  const run = createJobCommandRunner({ store });
  const definitions = assistantCommandTools<
    typeof JOB_COMMANDS,
    JobCommandOutputs
  >(JOB_COMMANDS, run, {
    group: "jobs",
  });
  const ctx = context();
  const mcp = await connectAssistantMcp(definitions, ctx);
  const call = async (name: string, input: unknown) => {
    const tool = mcp.tools.find((tool) => tool.name === name)!;
    return tool.execute(input, ctx);
  };
  try {
    const found = await call("list_jobs", { stage: "found" });
    const page = z
      .object({ rows: z.array(z.object({ id: z.number() })) })
      .parse(found.data);
    const moved = await call("move_jobs", {
      selection: { ids: [page.rows[0]!.id] },
      to: "shortlisted",
    });
    expect((await run("list_jobs", { stage: "shortlisted" })).total).toBe(1);
    const move = z.object({ moveId: z.number() }).parse(moved.data);
    await call("undo_move", move);
    expect((await run("list_jobs", { stage: "found" })).total).toBe(1);
    await expect(
      call("move_jobs", { selection: { ids: ["old-id"] }, to: "shortlisted" }),
    ).rejects.toThrow();
    expect((await run("list_jobs", { stage: "found" })).total).toBe(1);
  } finally {
    await mcp.close();
    store.close();
  }
});

it("discovers a newly registered command without another Assistant schema or tool list", async () => {
  const catalog = {
    test_count: {
      effect: "read" as const,
      description: "Read the count.",
      input: z.object({ count: z.number().int() }).strict(),
    },
  };
  const run = vi.fn((_name: "test_count", input: { count: number }) =>
    Promise.resolve({
      value: input.count,
    }),
  );
  const commands = assistantCommandTools<
    typeof catalog,
    { test_count: { value: number } }
  >(catalog, run, {
    group: "jobs",
  });
  const ctx = context();
  const mcp = await connectAssistantMcp(commands, ctx);
  const loaded: string[] = [];
  try {
    const tools = buildAssistantToolCatalog({
      mode: "grouped",
      browserAvailable: false,
      commands: mcp.tools,
      onLoadToolNames: (names) => loaded.push(...names),
    });
    const load = tools.find((tool) => tool.name === "load_tools")!;
    const menu = await load.execute({ groups: ["jobs"] }, ctx);
    expect(menu.data).toHaveProperty(
      "names",
      expect.arrayContaining(["test_count"]),
    );
    expect(menu.data).toHaveProperty(
      "availableTools",
      expect.arrayContaining([expect.objectContaining({ name: "test_count" })]),
    );
    expect(loaded).toContain("test_count");
    await load.execute({ groups: [], names: ["test_count"] }, ctx);
    expect(loaded).toContain("test_count");
    const tool = mcp.tools.find((tool) => tool.name === "test_count")!;
    expect(tool.description).toBe(catalog.test_count.description);
    expect(tool.parameters.required).toEqual(["count"]);
    expect(await tool.execute({ count: 4 }, ctx)).toMatchObject({
      data: { value: 4 },
    });
    expect(run).toHaveBeenCalledWith("test_count", { count: 4 });
    ctx.session.assertCurrent = () => {
      throw new Error("Stopped");
    };
    await expect(tool.execute({ count: 5 }, ctx)).rejects.toThrow("Stopped");
    expect(run).toHaveBeenCalledTimes(1);
  } finally {
    await mcp.close();
  }
});

it("accepts activity status on strict store commands without passing it to the command", async () => {
  const run = vi.fn((_name: "read", input: { id: number }) =>
    Promise.resolve(input),
  );
  const commands = assistantCommandTools(
    {
      read: {
        effect: "read",
        description: "Read",
        input: z.object({ id: z.number() }).strict(),
      },
    },
    run,
    { group: "workspace" },
  );
  const ctx = context();
  ctx.session.now = () => "2026-10-25T12:00:00.000Z";
  const mcp = await connectAssistantMcp(commands, ctx);
  try {
    const tool = toConversationTool(mcp.tools[0]!, ctx, {
      parts: [],
      activity: [],
      endTurn: null,
      touched: [],
    });
    expect(
      await tool.execute(
        JSON.stringify({ id: 1, status: "Reading the current record" }),
        { step: 1 },
      ),
    ).toMatchObject({ status: "done" });
    expect(run).toHaveBeenCalledWith("read", { id: 1 });
  } finally {
    await mcp.close();
  }
});

it("preserves command fields named status and complete through the chat wrapper and MCP", async () => {
  const catalog = {
    save_status: {
      effect: "local_write" as const,
      description: "Save this status.",
      input: z
        .object({ status: z.enum(["interview"]), complete: z.boolean() })
        .strict(),
    },
  };
  const run = vi.fn(
    (_name: "save_status", input: { status: "interview"; complete: boolean }) =>
      Promise.resolve(input),
  );
  const commands = assistantCommandTools<
    typeof catalog,
    { save_status: { status: "interview"; complete: boolean } }
  >(catalog, run, { group: "tracking" });
  const ctx = context();
  ctx.session.now = () => "2026-10-25T12:00:00.000Z";
  const mcp = await connectAssistantMcp(commands, ctx);
  try {
    const tool = toConversationTool(mcp.tools[0]!, ctx, {
      parts: [],
      activity: [],
      endTurn: null,
      touched: [],
    });
    const result = await tool.execute(
      JSON.stringify({ status: "interview", complete: true }),
      { step: 1 },
    );
    expect(result).toMatchObject({ kind: "ok", status: "done" });
    expect(run).toHaveBeenCalledWith("save_status", {
      status: "interview",
      complete: true,
    });
  } finally {
    await mcp.close();
  }
});

it("rejects Assistant edits when a screen saved the same facts after the planning read", async () => {
  const store = openJobStore(":memory:");
  const run = createJobCommandRunner({ store });
  const receipts = profilePatchReceipts(run);
  const definitions = assistantCommandTools<
    typeof PROFILE_COMMANDS,
    ProfileCommandOutputs
  >(PROFILE_COMMANDS, run, {
    group: "profile",
    before: receipts.before,
    results: receipts.results,
  });
  const ctx = context();
  ctx.session.recordChange = (input) =>
    Promise.resolve({
      receipt: AssistantChangeReceiptSchema.parse({
        id: "receipt",
        conversationId: "chat",
        ...input,
        createdAt: new Date().toISOString(),
      }),
      part: { type: "text", text: "Undo available" },
    });
  const mcp = await connectAssistantMcp(definitions, ctx);
  const call = (name: string, input: unknown) =>
    mcp.tools.find((tool) => tool.name === name)!.execute(input, ctx);
  try {
    await expect(
      call("patch_profile", { fields: { headline: "Unplanned" } }),
    ).rejects.toMatchObject({ kind: "missing_information" });
    expect(
      mcp.tools.find((tool) => tool.name === "upsert_profile_record")
        ?.parameters,
    ).toHaveProperty("allOf");
    await call("get_profile", {});
    await run("patch_profile", {
      fields: { headline: "Screen saved" },
      lists: { skills: ["SQL"] },
    });
    await expect(
      call("patch_profile", { fields: { headline: "Chat overwrite" } }),
    ).rejects.toMatchObject({ kind: "conflict" });
    await expect(
      call("patch_profile", { lists: { skills: ["Excel"] } }),
    ).rejects.toMatchObject({ kind: "conflict" });
    await expect(
      call("commit_profile_edits", {
        profile: { fields: { headline: "Batch overwrite" } },
      }),
    ).rejects.toMatchObject({ kind: "conflict" });
    await call("get_profile_goals", {});
    await run("patch_profile_goals", {
      lists: { targetRoles: ["Screen role"] },
      fields: { shiftPreference: "day" },
    });
    await expect(
      call("patch_profile_goals", { lists: { targetRoles: ["Chat role"] } }),
    ).rejects.toMatchObject({ kind: "conflict" });
    await expect(
      call("patch_profile_goals", { fields: { shiftPreference: "night" } }),
    ).rejects.toMatchObject({ kind: "conflict" });
    const record = CandidateExperienceSchema.parse({
      id: "work",
      title: "Original",
      companyName: "Synthetic Lab",
    });
    await call("get_profile_record", { collection: "experiences", id: "work" });
    await run("upsert_profile_record", { collection: "experiences", record });
    await expect(
      call("upsert_profile_record", {
        collection: "experiences",
        record: { ...record, title: "Chat overwrite" },
      }),
    ).rejects.toMatchObject({ kind: "conflict" });
    await call("get_profile_record", { collection: "experiences", id: "work" });
    await run("upsert_profile_record", {
      collection: "experiences",
      record: { ...record, title: "Screen saved" },
    });
    await expect(
      call("upsert_profile_record", {
        collection: "experiences",
        record: { ...record, title: "Chat overwrite" },
      }),
    ).rejects.toMatchObject({ kind: "conflict" });
    expect((await run("get_profile", {})).fields.headline).toBe("Screen saved");
    expect((await run("get_profile_goals", {})).targetRoles).toEqual([
      "Screen role",
    ]);
    expect(
      (
        await run("get_profile_record", {
          collection: "experiences",
          id: "work",
        })
      )?.record,
    ).toMatchObject({ title: "Screen saved" });
    await expect(
      call("remove_profile_record", { collection: "experiences", id: "work" }),
    ).rejects.toMatchObject({ kind: "conflict" });
    const permissions = [
      {
        country: "DE",
        conditions: "20 hours per week",
        requiresFutureSponsorship: null,
      },
    ];
    await run("set_work_permissions", { rows: permissions });
    await expect(
      call("set_work_permissions", { rows: [] }),
    ).rejects.toMatchObject({ kind: "conflict" });
    expect((await run("get_profile", {})).limitedWorkPermissions).toEqual(
      permissions,
    );
    // A later save to a different field does not block a scoped chat edit.
    await call("get_profile", {});
    await run("patch_profile", { fields: { headline: "Another screen edit" } });
    await call("patch_profile", {
      fields: { email: "synthetic@example.test" },
    });
    expect((await run("get_profile", {})).fields.headline).toBe(
      "Another screen edit",
    );
    await call("get_profile", {});
    await call("patch_profile", {
      fields: { headline: "Assistant first edit" },
    });
    await call("patch_profile", {
      fields: { headline: "Assistant second edit" },
    });
    expect((await run("get_profile", {})).fields.headline).toBe(
      "Assistant second edit",
    );
    await call("set_work_permissions", { rows: [] });
    await call("set_work_permissions", { rows: permissions });
    await call("get_profile_goals", {});
    await call("patch_profile_goals", {
      lists: { targetRoles: ["First role"] },
    });
    await call("patch_profile_goals", {
      lists: { targetRoles: ["Second role"] },
    });
    expect((await run("get_profile_goals", {})).targetRoles).toEqual([
      "Second role",
    ]);
    await call("get_profile_record", { collection: "experiences", id: "own" });
    await call("upsert_profile_record", {
      collection: "experiences",
      record: { ...record, id: "own" },
    });
    await call("upsert_profile_record", {
      collection: "experiences",
      record: { ...record, id: "own", title: "Second own edit" },
    });
    await call("remove_profile_record", {
      collection: "experiences",
      id: "own",
    });
    expect(
      await run("get_profile_record", { collection: "experiences", id: "own" }),
    ).toBeNull();
  } finally {
    await mcp.close();
    store.close();
  }
});

it("runs Profile and Settings field commands over MCP and protects unsaved Profile fields", async () => {
  const store = openJobStore(":memory:");
  const run = createJobCommandRunner({ store });
  const receipts = profilePatchReceipts(run);
  const definitions = assistantCommandTools<
    typeof PROFILE_COMMANDS,
    ProfileCommandOutputs
  >(PROFILE_COMMANDS, run, {
    group: (name) =>
      name === "get_settings" || name === "patch_settings"
        ? "settings"
        : "profile",
    beforeRun: guardProfileCommand,
    before: receipts.before,
    results: receipts.results,
  });
  const ctx = context();
  const recordChange = vi.fn<AssistantToolContext["session"]["recordChange"]>(
    (input) =>
      Promise.resolve({
        receipt: AssistantChangeReceiptSchema.parse({
          id: "receipt",
          conversationId: "chat",
          ...input,
          createdAt: new Date().toISOString(),
        }),
        part: { type: "text", text: "Undo available" },
      }),
  );
  ctx.session.recordChange = recordChange;
  Object.defineProperty(ctx.session, "context", {
    value: {
      editor: {
        editor: "profile",
        dirtyFields: ["headline"],
        unsavedValues: { headline: "Typing" },
      },
    },
  });
  const mcp = await connectAssistantMcp(definitions, ctx);
  const call = (name: string, input: unknown) =>
    mcp.tools.find((tool) => tool.name === name)!.execute(input, ctx);
  try {
    await expect(
      call("patch_profile", { fields: { headline: "Overwrite typing" } }),
    ).rejects.toThrow(/unsaved edits/u);
    await call("get_profile", {});
    await call("patch_profile", {
      fields: { email: "synthetic@example.test" },
    });
    expect((await run("get_profile", {})).fields.email).toBe(
      "synthetic@example.test",
    );
    await call("get_profile_goals", {});
    await call("patch_profile_goals", {
      lists: { targetRoles: ["UX Researcher"] },
    });
    await call("patch_settings", { fields: { appearanceTheme: "dark" } });
    expect((await run("get_profile_goals", {})).targetRoles).toEqual([
      "UX Researcher",
    ]);
    expect((await run("get_settings", {})).appearanceTheme).toBe("dark");
    expect(
      recordChange.mock.calls[0]?.[0].entries.map((entry) => entry.path),
    ).toEqual([
      ["profile", "email"],
      ["profile", "applicationIdentity", "preferredEmail"],
    ]);
    const restored = undoChangeEntries(
      createProfileStore(store).read(),
      recordChange.mock.calls[0]![0].entries.map((entry) => ({
        ...entry,
        path: entry.path.slice(1),
      })),
    );
    expect(restored.conflicts).toEqual([]);
    expect(restored.next.email).toBeNull();
    expect(restored.next.applicationIdentity.preferredEmail).toBeNull();
    expect(recordChange.mock.calls.at(-1)?.[0].entries).toMatchObject([
      {
        path: ["settings", "appearanceTheme"],
        before: "system",
        after: "dark",
      },
    ]);
    expect((await run("get_profile", {})).fields.headline).not.toBe(
      "Overwrite typing",
    );
    expect(
      definitions.find((tool) => tool.name === "patch_settings")?.group,
    ).toBe("settings");
  } finally {
    await mcp.close();
    store.close();
  }
});

it("assistant facts keep the real send setting and omit conflicting retired preferences", async () => {
  const tool = defineTool({
    name: "read_test_settings",
    group: "settings",
    effect: "read",
    label: () => "Settings",
    description: "Synthetic settings read",
    input: z.object({}),
    parameters: { type: "object", properties: {} },
    execute: () =>
      Promise.resolve({
        summary: "Settings",
        data: {
          settings: {
            humanReviewRequired: true,
            applicationAutomationMode: "autonomous_submit",
          },
          goals: { approvalMode: "review_before_submit" },
        },
      }),
  });
  const mcp = await connectAssistantMcp([tool], context());
  try {
    const reply = await mcp.tools[0]!.execute({}, context());
    expect(JSON.stringify(reply)).toContain("autonomous_submit");
    expect(JSON.stringify(reply)).not.toContain("humanReviewRequired");
    expect(JSON.stringify(reply)).not.toContain("approvalMode");
  } finally {
    await mcp.close();
  }
});

it("states per-kind Needs you totals and plainly says when no browser step is waiting", async () => {
  const store = openJobStore(":memory:");
  try {
    const run = createNeedsYouCommandRunner(
      () => createApplicationStore(store),
      {
        open: () => Promise.resolve(false),
        check: () => Promise.resolve(false),
        retry: () => Promise.resolve(),
      },
    );
    const ctx = context();
    const mcp = await connectAssistantMcp(needsYouCommandTools(run), ctx);
    try {
      const tool = (name: string) =>
        mcp.tools.find((entry) => entry.name === name)!;
      const listed = await tool("list_needs_you").execute({}, ctx);
      expect(listed.summary).toContain(
        "by kind 0 questions, 0 sign-in, 0 CAPTCHA, 0 MFA and 0 other page steps",
      );
      expect(listed.summary).toContain(
        "Nothing is waiting on the person: no question, browser step",
      );
      const missing = await tool("get_need").execute({ id: 1 }, ctx);
      expect(missing.summary).toContain("No open Needs you item has id 1");
      const sites = createJobSitesStore(store);
      const id = sites.add({ text: "https://board.test/" }).firstAddedId!;
      const now = new Date().toISOString();
      sites.setSiteProfile(id, sites.get(id)!.url, {
        status: "finished",
        reportedDuring: "setup",
        reportedAt: now,
        startedAt: now,
        reviewedAt: null,
        originalFileName: null,
        error: null,
        report: {
          account: "signed_in",
          profile: "partial",
          resume: "already_present",
          summary: "The site needs a phone number.",
          updatedFields: [],
          remaining: ["Phone"],
          personStep: "Add your phone number.",
          profileUrl: null,
        },
      });
      const waiting = await tool("list_needs_you").execute({}, ctx);
      expect(waiting.summary).not.toContain("Nothing is waiting");
      expect(waiting.summary).toContain("1 job site setup");
      expect(waiting.data).toMatchObject({
        workload: { total: 1, activeTasks: 0, siteSetupSteps: 1, blocked: 0 },
        counts: {
          siteProfileSteps: [{ siteId: id, instruction: "Add your phone number." }],
        },
      });
      try {
        noteAiProviderAccessFailure({
          credentials: "personal",
          provider: "https://model.example.test",
          status: 401,
          providerMessage: "Private provider text",
          retryAt: Date.now() + 60_000,
          fetchImpl: fetch,
        });
        const both = await tool("needs_you_counts").execute({}, ctx);
        expect(both.summary).toContain(
          "2 steps, including 1 job site setup and 1 AI account step",
        );
        expect(both.data).toMatchObject({
          workload: { total: 2, aiAccountSteps: 1, siteSetupSteps: 1, blocked: 0 },
          siteProfileSteps: [{ siteId: id }],
          aiAccountSteps: [{ reason: "authentication" }],
        });
        expect(sites.reviewSiteProfile(id, now)).toBe(true);
        const refused = await tool("list_needs_you").execute({}, ctx);
        expect(refused.summary).not.toContain("Nothing is waiting");
        expect(refused.summary).toContain("1 AI account step");
        expect(refused.data).toMatchObject({
          workload: { total: 1, aiAccountSteps: 1, blocked: 0 },
          aiAccountSteps: [{ reason: "authentication" }],
        });
        expect(JSON.stringify(refused.data)).not.toContain(
          "Private provider text",
        );
      } finally {
        resetAiAccessState();
      }
      const cleared = await tool("list_needs_you").execute({}, ctx);
      expect(cleared.summary).toContain("Nothing is waiting");
      const counts = await tool("needs_you_counts").execute({}, ctx);
      expect(counts.data).toMatchObject({ workload: { total: 0 } });
      expect(counts.summary).toContain("nothing waiting");
    } finally {
      await mcp.close();
    }
  } finally {
    store.close();
  }
});

it("lets the assistant see, correct, withdraw and undo an answer kept for one employer, as the screens do", async () => {
  const store = openJobStore(":memory:");
  const applications = createApplicationStore(store);
  const origin = "https://board.example.test";
  const { added } = store.saveFoundJobs({
    searchId: "search",
    jobs: (
      [
        ["Rosa Software", "Backend Engineer"],
        ["Rosa Software", "Platform Engineer"],
      ] as const
    ).map(([company, title], i) => ({
      title,
      company,
      location: "Remote",
      workModes: ["remote"],
      url: `${origin}/rosa-software/jobs/${i}`,
      applyUrl: null,
      sourceId: "replica",
      sourceLabel: "Replica",
      sourceJobId: String(i),
      postedAt: null,
      salaryText: null,
      salaryMin: null,
      salaryMax: null,
      salaryCurrency: null,
      seniority: null,
      employmentType: null,
      summary: null,
      description: "Synthetic listing",
    })),
  });
  approveOriginalResumesForTests(store, added);
  applications.applyJobs({ selection: { ids: added } });
  const [rosaA, rosaB] = added.map(() => applications.claimNext()!);
  const asked = applications.needsYou.request({
    applicationId: rosaA!.id,
    attempt: rosaA!.attempt,
    fieldKey: "prior",
    kind: "question",
    key: "prior",
    scope: { siteOrigin: origin },
    prompt: "Have you previously worked at this company?",
    input: "boolean",
    options: ["Yes", "No"],
    answerScope: "employer",
  });
  if (asked.status !== "needs_you") throw new Error(asked.status);
  applications.needsYou.answerGroup({
    taskIds: [asked.task.id],
    applicationIds: [rosaA!.id],
    answerScope: "employer",
    answer: "Yes",
  });
  const run = createNeedsYouCommandRunner(() => applications, {
    retry: () => Promise.resolve(),
    open: () => Promise.resolve(false),
    check: () => Promise.resolve(false),
  });
  const ctx = context();
  const recordChange = vi.fn<AssistantToolContext["session"]["recordChange"]>(
    (input) =>
      Promise.resolve({
        receipt: AssistantChangeReceiptSchema.parse({
          id: "receipt",
          conversationId: "chat",
          ...input,
          createdAt: new Date().toISOString(),
        }),
        part: { type: "text", text: "Employer answer changed" },
      }),
  );
  ctx.session.recordChange = recordChange;
  const mcp = await connectAssistantMcp(needsYouCommandTools(run), ctx);
  const tool = (name: string) => mcp.tools.find((entry) => entry.name === name)!;
  try {
    // The saved-answer library alone does not hold it; the employer list does.
    expect(
      SavedFormAnswersPageSchema.parse(
        (await tool("list_form_answers").execute({}, ctx)).data,
      ).total,
    ).toBe(0);
    const listed = await tool("list_employer_answers").execute({}, ctx);
    expect(listed.summary).toMatch(/^1 answer kept for one employer/u);
    expect(listed.data).toMatchObject({
      rows: [
        {
          taskId: asked.task.id,
          employer: "Rosa Software",
          answer: "Yes",
          use: "employer",
        },
      ],
    });

    const corrected = await tool("change_employer_answer").execute(
      { taskId: asked.task.id, answer: "No" },
      ctx,
    );
    expect(recordChange.mock.calls.at(-1)![0]).toMatchObject({
      undoCommand: { name: "undo_employer_answer_change" },
      entries: [
        {
          label: "Have you previously worked at this company?",
          before: "Yes (every role at the employer)",
          after: "No (every role at the employer)",
        },
      ],
    });
    // Apply's next Rosa form is told the corrected answer, as from the screen.
    expect(
      applications.needsYou.earlierEmployerAnswers(rosaB!.id, origin),
    ).toMatchObject([{ answer: "No", correctedAt: expect.any(Number) as unknown }]);

    await tool("change_employer_answer").execute(
      { taskId: asked.task.id, use: "withdrawn" },
      ctx,
    );
    expect(
      applications.needsYou.earlierEmployerAnswers(rosaB!.id, origin),
    ).toEqual([]);
    const after = await tool("list_employer_answers").execute({}, ctx);
    expect(after.summary).toMatch(/^0 answers .* 1 withdrawn/u);

    // Undo of the correction keeps the later withdrawal; the withdrawal's
    // own Undo restores the employer-wide answer.
    const { undoId } = corrected.data as { undoId: number };
    expect(await run("undo_employer_answer_change", { undoId })).toEqual({
      changed: 0,
      skipped: 2,
    });
    const withdrawUndo = recordChange.mock.calls.at(-1)![0].undoCommand!;
    expect(
      await run(
        "undo_employer_answer_change",
        withdrawUndo.input as { undoId: number },
      ),
    ).toEqual({ changed: 2, skipped: 0 });
    expect(
      applications.needsYou.earlierEmployerAnswers(rosaB!.id, origin),
    ).toMatchObject([{ answer: "No" }]);
    // It never undoes some other Needs you action.
    const other = applications.needsYou.park({
      taskIds: [asked.task.id],
      parked: true,
    });
    if (other.undoId)
      await expect(
        run("undo_employer_answer_change", { undoId: other.undoId }),
      ).rejects.toThrow("not for an answer kept to one employer");
  } finally {
    await mcp.close();
    store.close();
  }
});
