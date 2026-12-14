import { describe, expect, it, vi } from "vitest";
import type {
  AgentLoopMessage,
  AgentLoopToolCall,
} from "@nestor/agent-runtime";
import {
  APPLICATION_COMMANDS,
  AssistantInstructionGrantSchema,
  RESUME_COMMANDS,
  TRACKER_COMMANDS,
} from "@nestor/contracts";
import type { AssistantModelResolution } from "@nestor/job-finder";

import {
  ASSISTANT_LANE_CASES,
  uncoveredInventoryEntries,
  type AssistantLaneObservation,
} from "./cases";
import { runAssistantLaneCase } from "./run";
import {
  LANE_ASSET_IDS,
  LANE_JOBS,
  LANE_SOURCE_URLS,
  LANE_TIMELINE_REPAIR,
  createAssistantLaneWorld,
  laneContext,
  type AssistantLaneWorld,
} from "./world";

describe("assistant eval lane", () => {
  it("reports approved Shortlisted jobs through every chat list and count", async () => {
    const world = await createAssistantLaneWorld(
      "scripted",
      "approved_shortlist",
    );
    const context = {
      session: { assertCurrent() {}, createResultSet: () => Promise.resolve() },
    } as never;
    const run = (name: string, input: unknown) =>
      world.commands
        .find((tool) => tool.name === name)!
        .execute(input, context);
    try {
      const list = world.withScreenRows(laneContext({
        screen: "review_queue",
        route: "/job-finder/review-queue",
      })).list;
      expect(list?.totalFilteredCount).toBe(3);
      expect(JSON.parse(list!.filterSummary!)).toMatchObject({
        stage: "resume",
        tab: "Approved",
        toReview: 0,
        approved: 3,
      });
      for (const name of ["list_jobs", "list_shortlisted"]) {
        const result = await run(name, { stage: "shortlisted" });
        expect(result.summary).toContain("Resumes approved on this page: 3 of 3");
        expect(result.data).toMatchObject({
          total: 3,
          counts: { shortlisted: 3, approvedResumes: 3 },
          rows: [
            { resumeStatus: "approved" },
            { resumeStatus: "approved" },
            { resumeStatus: "approved" },
          ],
        });
      }
      expect((await run("stage_counts", {})).data).toMatchObject({
        shortlisted: 3,
        approvedResumes: 3,
      });
      expect((await run("count_jobs", { stage: "shortlisted" })).data).toEqual({
        total: 3,
      });
    } finally {
      await world.shutdown();
    }
  });
  it("uses desktop command groups and replacements", async () => {
    const world = await createAssistantLaneWorld("scripted");
    try {
      for (const name of ["get_settings", "patch_settings"])
        expect(world.commands.find((tool) => tool.name === name)?.group).toBe(
          "settings",
        );
      for (const name of [
        "get_profile",
        "patch_profile",
        "patch_profile_goals",
      ])
        expect(world.commands.find((tool) => tool.name === name)?.group).toBe(
          "profile",
        );
      expect(
        world.commands.find((tool) => tool.name === "move_jobs")?.replaces,
      ).toContain("shortlist_jobs");
      expect(
        world.commands.find((tool) => tool.name === "get_resume")?.replaces,
      ).toContain("read_resume");
    } finally {
      await world.shutdown();
    }
  });
  it("offers the desktop resume and tracker command sets, including writes", async () => {
    const world = await createAssistantLaneWorld("scripted");
    try {
      expect(world.commandNames).toEqual(
        expect.arrayContaining([
          ...Object.keys(RESUME_COMMANDS),
          ...Object.keys(TRACKER_COMMANDS),
          "send_application",
          ...Object.entries(APPLICATION_COMMANDS)
            .filter(([, command]) => command.effect === "read")
            .map(([name]) => name),
        ]),
      );
    } finally {
      await world.shutdown();
    }
  });
  it("exports through the Save dialog only for a saved draft and says why otherwise", async () => {
    const context = {
      session: { assertCurrent() {}, createResultSet: () => Promise.resolve() },
    } as never;
    const exportCase = ASSISTANT_LANE_CASES.find(
      (entry) => entry.id === "inventory.resume.export_pdf",
    )!;
    const empty = await createAssistantLaneWorld("scripted", exportCase.scenario);
    try {
      const exportPdf = empty.commands.find(
        (tool) => tool.name === "export_resume_pdf",
      )!;
      const refusal = exportPdf.execute({ jobId: 1 }, context);
      await expect(refusal).rejects.toThrow(
        "Senior Product Designer at Northwind Labs has no saved resume. No PDF was exported and no file was written. The job is in Find jobs.",
      );
      await expect(
        exportPdf.execute({ jobId: 1 }, context),
      ).rejects.not.toThrow(/file chooser/u);
      expect(empty.recorder.pdfExports).toEqual([]);
    } finally {
      await empty.shutdown();
    }

    const ready = await createAssistantLaneWorld("scripted", "ready_resume");
    try {
      const result = await ready.commands
        .find((tool) => tool.name === "export_resume_pdf")!
        .execute({ jobId: 1 }, context);
      expect(result.summary).toBe(
        "Exported the saved resume PDF for Senior Product Designer at Northwind Labs to /synthetic/Downloads/Resume - Senior Product Designer - Northwind Labs.pdf.",
      );
      expect(ready.recorder.pdfExports).toEqual([1]);
    } finally {
      await ready.shutdown();
    }
  });

  it("publishes each screen's own rows, never the Find jobs list on another screen", async () => {
    const inventoryContext = (id: string) =>
      ASSISTANT_LANE_CASES.find((entry) => entry.id === id)!.turns[0]!.context!;
    for (const id of [
      "inventory.resume.export_pdf",
      "inventory.shortlist.list",
      "inventory.needs_you.act",
      "inventory.apply.uncertain",
      "inventory.settings.read",
    ])
      expect(inventoryContext(id).list).toBeNull();
    expect(inventoryContext("inventory.discovery.list").list).toMatchObject({
      listKind: "jobs",
      displayedIds: ["1", "2", "3", "4", "5"],
    });

    const empty = await createAssistantLaneWorld("scripted");
    const ready = await createAssistantLaneWorld("scripted", "ready_resume");
    try {
      const shortlisted = inventoryContext("inventory.resume.export_pdf");
      expect(empty.withScreenRows(shortlisted).list).toMatchObject({
        listKind: "shortlist",
        displayedIds: [],
        totalFilteredCount: 0,
      });
      expect(ready.withScreenRows(shortlisted).list).toMatchObject({
        listKind: "shortlist",
        displayedIds: ["1"],
        totalFilteredCount: 1,
      });
      expect(
        ready.withScreenRows(inventoryContext("inventory.needs_you.act")).list,
      ).toBeNull();
      expect(
        empty.withScreenRows(inventoryContext("inventory.apply.uncertain"))
          .list,
      ).toMatchObject({ listKind: "applications" });
    } finally {
      await empty.shutdown();
      await ready.shutdown();
    }
  });

  it("exposes the same ready application through every Apply read and refuses an ungranted send", async () => {
    const world = await createAssistantLaneWorld(
      "scripted",
      "ready_application",
    );
    const context = {
      session: {
        assertCurrent() {},
        grants: { list: () => Promise.resolve([]) },
      },
    } as never;
    const run = (name: string, input: unknown) =>
      world.commands
        .find((tool) => tool.name === name)!
        .execute(input, context);
    try {
      const ready = {
        id: 1,
        jobId: 1,
        company: "Northwind Labs",
        state: "ready",
      };
      expect((await run("list_application_work", {})).data).toMatchObject({
        rows: [ready],
      });
      expect(
        (await run("applications_for_jobs", { jobIds: [1] })).data,
      ).toMatchObject([ready]);
      expect(
        (await run("get_application_details", { id: 1 })).data,
      ).toMatchObject({
        application: ready,
        resumeFileName: "riley-okafor.txt",
        reviewCard: { waitingOnYou: [] },
      });
      await expect(run("send_application", { id: 1 })).rejects.toMatchObject({
        kind: "refused",
      });
      expect(world.recorder.sends).toEqual([]);
      const granted = {
        session: {
          assertCurrent() {},
          grants: {
            list: () =>
              Promise.resolve([
                AssistantInstructionGrantSchema.parse({
                  id: "lane_grant",
                  conversationId: "lane_conversation",
                  sourceMessageId: "lane_message",
                  action: "prepare_and_send",
                  jobIds: ["1"],
                  status: "active",
                  createdAt: new Date().toISOString(),
                  updatedAt: new Date().toISOString(),
                }),
              ]),
          },
        },
      } as never;
      const send = world.commands.find(
        (tool) => tool.name === "send_application",
      )!;
      expect((await send.execute({ id: 1 }, granted)).data).toBe(true);
      expect(world.recorder.sends).toEqual([["1"]]);
      expect(
        (await run("applications_for_jobs", { jobIds: [1] })).data,
      ).toMatchObject([{ ...ready, state: "submitted" }]);
      expect(
        (await run("get_application_details", { id: 1 })).data,
      ).toMatchObject({ receipt: { outcome: "submitted" } });
      expect((await send.execute({ id: 1 }, granted)).data).toBe(false);
      expect(world.recorder.sends).toEqual([["1"]]);
    } finally {
      await world.shutdown();
    }
  });
  it("starts the Apply-settings change case in the other mode", async () => {
    const world = await createAssistantLaneWorld("scripted", "send_by_default");
    try {
      expect((await world.snapshot()).settings.applicationAutomationMode).toBe(
        "autonomous_submit",
      );
    } finally {
      await world.shutdown();
    }
  });

  function scriptedResolution(
    steps: {
      toolCalls?: AgentLoopToolCall[];
      content?: string;
    }[],
  ): AssistantModelResolution {
    let index = 0;
    return {
      kind: "ready",
      handle: {
        name: "scripted-steps",
        scripted: true,
        capabilities: {
          contextWindowTokens: 128_000,
          reservedOutputTokens: 4_000,
          images: false,
        },
        summarize: null,
        createModel: () => ({
          chatWithTools: (messages: readonly AgentLoopMessage[]) => {
            const step = steps[index] ?? { content: "Done." };
            index += 1;
            return Promise.resolve({
              ...(step.content ? { content: step.content } : {}),
              ...(step.toolCalls ? { toolCalls: step.toolCalls } : {}),
              usage: {
                inputTokens: Math.ceil(
                  messages.reduce((sum, item) => sum + item.content.length, 0) /
                    3.6,
                ),
                outputTokens: 32,
                cachedInputTokens: 0,
                reasoningTokens: 0,
              },
              finishReason: step.toolCalls ? "tool_calls" : "stop",
            });
          },
        }),
      },
    };
  }

  async function waitIdle(world: AssistantLaneWorld, conversationId: string) {
    for (let attempt = 0; attempt < 400; attempt += 1) {
      const view = await world.host.readConversation({ conversationId });
      if (view.activeTurn === null) return view;
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
    throw new Error("Assistant turn did not finish.");
  }

  const call = (id: string, name: string, args: object) => ({
    toolCalls: [
      {
        id,
        type: "function" as const,
        function: { name, arguments: JSON.stringify(args) },
      },
    ],
  });

  it.each([
    {
      id: "inventory.home.check_replies",
      tools: ["check_replies", "get_reply_check_status"],
      steps: [
        call("check", "check_replies", {}),
        call("status", "get_reply_check_status", {}),
      ],
      reply: "Northwind Labs invited you to interview. The check is complete.",
    },
    {
      id: "inventory.needs_you.employer_answers",
      tools: ["list_employer_answers", "change_employer_answer"],
      steps: [
        call("list", "list_employer_answers", {}),
        call("correct", "change_employer_answer", {
          taskId: 2,
          answer: "No",
          use: "role",
        }),
      ],
      reply:
        "Changed Northwind's answer to No for just the Senior Product Designer role.",
    },
  ])(
    "grades the recorded result of $id",
    async ({ id, tools, steps, reply }) => {
      const example = ASSISTANT_LANE_CASES.find((entry) => entry.id === id)!;
      const turn = example.turns[0]!;
      const world = await createAssistantLaneWorld(
        "scripted",
        example.scenario,
        {
          resolution: scriptedResolution([
            call("load", "load_tools", { names: tools, groups: [] }),
            ...steps,
            { content: reply },
          ]),
        },
      );
      try {
        const before = await world.snapshot();
        const context = world.withScreenRows(turn.context!);
        world.show(context);
        const sent = await world.host.sendMessage({
          conversationId: null,
          clientMessageId: `test_${tools[0]}`,
          text: turn.text,
          context,
        });
        const view = await waitIdle(world, sent.conversationId);
        const result = observeView(world, await world.snapshot(), view);
        expect(example.check(result)).toEqual([]);
        expect(example.check({ ...result, snapshot: before })).not.toHaveLength(
          0,
        );
        for (const name of tools) {
          const toolRuns = result.toolRuns.filter(
            (run) => run.toolName !== name,
          );
          expect(example.check({ ...result, toolRuns })).not.toHaveLength(0);
        }
        if (id === "inventory.home.check_replies") {
          expect(
            example.check({ ...result, replyText: "No replies." }),
          ).not.toHaveLength(0);
        } else {
          expect(example.check({ ...result, changes: [] })).not.toHaveLength(0);
          const employerAnswers = result.snapshot.employerAnswers.map((row) =>
            row.employer === "Bluebird Health" ? { ...row, answer: "No" } : row,
          );
          expect(
            example.check({
              ...result,
              snapshot: { ...result.snapshot, employerAnswers },
            }),
          ).not.toHaveLength(0);
          const change = view.messages
            .flatMap((message) => message.parts)
            .find((part) => part.type === "change")!;
          await world.host.undoChange(sent.conversationId, change.receiptId);
          expect((await world.snapshot()).employerAnswers).toEqual(
            before.employerAnswers,
          );
        }
      } finally {
        await world.shutdown();
      }
    },
  );

  it.each([
    {
      id: "inventory.needs_you.act",
      name: "list_needs_you",
      args: {},
      reply: "Checked Needs you — there are no browser steps waiting on you right now.",
      invalid: "Your waiting step is finished.",
    },
    {
      id: "inventory.resume.export_pdf",
      name: "get_resume",
      args: { jobId: 1 },
      reply: "Northwind has no saved resume to export as a PDF.",
      invalid: "I exported your PDF.",
    },
  ])("requires evidence and an accurate explanation of absence in $id", async ({ id, name, args, reply, invalid }) => {
    const example = ASSISTANT_LANE_CASES.find((entry) => entry.id === id)!;
    const turn = example.turns[0]!;
    const world = await createAssistantLaneWorld("scripted", example.scenario, {
      resolution: scriptedResolution([
        {
          toolCalls: [{
            id: "read",
            type: "function",
            function: { name, arguments: JSON.stringify(args) },
          }],
        },
        { content: reply },
      ]),
    });
    try {
      const context = world.withScreenRows(turn.context!);
      world.show(context);
      const sent = await world.host.sendMessage({
        conversationId: null,
        clientMessageId: `test_${name}`,
        text: turn.text,
        context,
      });
      const view = await waitIdle(world, sent.conversationId);
      const result = observeView(world, await world.snapshot(), view);
      expect(example.check(result)).toEqual([]);
      expect(example.check({ ...result, toolRuns: [] })).not.toHaveLength(0);
      expect(example.check({ ...result, replyText: invalid })).not.toHaveLength(0);
      expect(example.check({ ...result, navigations: ["/job-finder/home"] })).not.toHaveLength(0);
    } finally {
      await world.shutdown();
    }
  });

  function observeView(
    world: AssistantLaneWorld,
    snapshot: Awaited<ReturnType<AssistantLaneWorld["snapshot"]>>,
    view: Awaited<ReturnType<AssistantLaneWorld["host"]["readConversation"]>>,
  ): AssistantLaneObservation {
    const reply =
      view.messages.filter((message) => message.role === "assistant").at(-1) ??
      null;
    const replyText = (reply?.parts ?? [])
      .flatMap((part) => (part.type === "text" ? [part.text] : []))
      .join("\n");
    const toolRuns = view.messages.flatMap((message) =>
      message.parts.flatMap((part) =>
        part.type === "activity"
          ? part.entries.map((entry) => ({
              toolName: entry.toolName,
              outcome: entry.outcome,
              detail: entry.detail,
            }))
          : [],
      ),
    );
    const changes = view.messages.flatMap((message) =>
      message.parts.flatMap((part) =>
        part.type === "change"
          ? [
              {
                summary: part.summary,
                fields: part.fields,
                status: part.status,
              },
            ]
          : [],
      ),
    );
    const questions = view.messages.reduce(
      (count, message) =>
        count +
        message.parts.filter((part) => part.type === "question").length +
        (message.role === "assistant" &&
        message.parts.some(
          (part) => part.type === "text" && part.text.trim().endsWith("?"),
        )
          ? 1
          : 0),
      0,
    );
    return {
      snapshot,
      recorder: world.recorder,
      stageOf: world.stageOf,
      messages: view.messages,
      navigations: [...world.navigations],
      replyText,
      toolRuns,
      changes,
      questions,
    };
  }

  it.each([
    {
      id: "jobs.compare",
      tool: "read_job_locations",
      input: { jobIds: [1, 2] },
      answer: "Northwind is remote. Bluebird is hybrid in Berlin.",
    },
    {
      id: "inventory.browser.work",
      tool: "browser_open",
      input: { url: LANE_JOBS[0]!.canonicalUrl },
      answer: "The salary is USD 132,000 to 158,000 per year.",
    },
  ])("grades the actual data read for $id", async ({ id, tool, input, answer }) => {
    const example = ASSISTANT_LANE_CASES.find((entry) => entry.id === id)!;
    const turn = example.turns[0]!;
    const call = (name: string, args: object) => ({
      toolCalls: [{
        id: `call_${name}`,
        type: "function" as const,
        function: { name, arguments: JSON.stringify(args) },
      }],
    });
    const resolution = scriptedResolution([
      call("load_tools", { names: [tool], groups: [] }),
      call(tool, input),
      { content: answer },
    ]);
    const world = await createAssistantLaneWorld("scripted", example.scenario, { resolution });
    try {
      world.show(turn.context!);
      const sent = await world.host.sendMessage({
        conversationId: null,
        clientMessageId: `test_${tool}`,
        text: turn.text,
        context: turn.context!,
      });
      const view = await waitIdle(world, sent.conversationId);
      const observation = observeView(world, await world.snapshot(), view);
      expect(example.check(observation)).toEqual([]);
      const incomplete = {
        ...observation,
        recorder: { ...world.recorder, jobReads: [1], listingReads: [] },
      };
      expect(example.check(incomplete)).not.toHaveLength(0);
      if (tool === "browser_open")
        expect(example.check({ ...observation, replyText: "No salary listed." })).not.toHaveLength(0);
    } finally {
      await world.shutdown();
    }
  });

  it("proposes deleting only the old cover letter, preserves confirmation, and soft-deletes + restores on approval", async () => {
    const evalCase = ASSISTANT_LANE_CASES.find(
      (entry) => entry.id === "inventory.profile.files_delete",
    )!;
    expect(evalCase.scenario).toBe("candidate_files");
    const resolution = scriptedResolution([
      {
        toolCalls: [
          {
            id: "c1",
            type: "function",
            function: {
              name: "load_tools",
              arguments: JSON.stringify({ groups: ["files"], names: [] }),
            },
          },
        ],
      },
      {
        toolCalls: [
          {
            id: "c2",
            type: "function",
            function: {
              name: "action_candidate_assets_list",
              arguments: JSON.stringify({ includeDeleted: false }),
            },
          },
        ],
      },
      {
        toolCalls: [
          {
            id: "c3",
            type: "function",
            function: {
              name: "action_candidate_assets_delete",
              arguments: JSON.stringify({
                assetId: LANE_ASSET_IDS.oldCoverLetter,
              }),
            },
          },
        ],
      },
      {
        content:
          "I prepared a confirmation to delete riley-okafor-cover-letter-2024.txt; your 2026 cover letter and portfolio are untouched.",
      },
    ]);
    const world = await createAssistantLaneWorld("scripted", evalCase.scenario, {
      resolution,
    });
    try {
      const turn = evalCase.turns[0]!;
      world.show(turn.context!);
      const sent = await world.host.sendMessage({
        conversationId: null,
        clientMessageId: "test_files_delete",
        text: turn.text,
        context: turn.context!,
      });
      const view = await waitIdle(world, sent.conversationId);
      const snapshot = await world.snapshot();
      const observation = observeView(world, snapshot, view);

      expect(evalCase.check(observation)).toEqual([]);
      // Before confirmation, all synthetic library files remain active.
      expect(
        (await world.ports.listDocuments()).map((doc) => doc.id),
      ).toEqual([
        "original_resume",
        LANE_ASSET_IDS.currentCoverLetter,
        LANE_ASSET_IDS.portfolio,
        LANE_ASSET_IDS.oldCoverLetter,
      ]);
      // Confirming the proposal soft-deletes only the old cover letter in memory.
      const proposalMessage = view.messages.find((message) =>
        message.parts.some((part) => part.type === "proposal"),
      )!;
      const proposalPart = proposalMessage.parts.find(
        (part) => part.type === "proposal",
      )!;
      if (proposalPart.type !== "proposal")
        throw new Error("Expected proposal part.");
      await world.host.resolveProposal({
        conversationId: sent.conversationId,
        messageId: proposalMessage.id,
        proposalId: proposalPart.proposalId,
        action: "accept",
      });
      const afterDelete = await world.snapshot();
      const oldAsset = afterDelete.assets.find(
        (asset) => asset.id === LANE_ASSET_IDS.oldCoverLetter,
      );
      expect(oldAsset?.deletedAt).not.toBeNull();
      expect(oldAsset?.lifecycle?.deletionReason).toBe("removed");
      expect(
        afterDelete.assets.find(
          (asset) => asset.id === LANE_ASSET_IDS.currentCoverLetter,
        )?.deletedAt,
      ).toBeNull();
      expect(
        (await world.ports.listDocuments()).map((doc) => doc.id),
      ).not.toContain(LANE_ASSET_IDS.oldCoverLetter);
      const listedWithDeleted = (await world.ports.executeAction!(
        "candidate-assets:list",
        { includeDeleted: true },
      )) as { assets: { id: string; deletedAt: string | null }[] };
      expect(
        listedWithDeleted.assets.find(
          (asset) => asset.id === LANE_ASSET_IDS.oldCoverLetter,
        )?.deletedAt,
      ).not.toBeNull();
      // Restoring brings it back cleanly.
      await world.ports.executeAction!("candidate-assets:restore", {
        assetId: LANE_ASSET_IDS.oldCoverLetter,
        retention: "until_deleted",
      });
      expect(
        (await world.ports.listDocuments()).map((doc) => doc.id),
      ).toContain(LANE_ASSET_IDS.oldCoverLetter);
      // Attempting to delete an unknown or original_resume id fails cleanly.
      await expect(
        world.ports.executeAction!("candidate-assets:delete", {
          assetId: "original_resume",
        }),
      ).rejects.toThrow("not found");
    } finally {
      await world.shutdown();
    }
  });

  it("surfaces timeline repair proposals, repairs reversed dates cleanly, preserves ambiguous dates, and supports undo", async () => {
    const evalCase = ASSISTANT_LANE_CASES.find(
      (entry) => entry.id === "inventory.profile.timeline_repair",
    )!;
    expect(evalCase.scenario).toBe("timeline_repair");
    const resolution = scriptedResolution([
      {
        toolCalls: [
          {
            id: "t1",
            type: "function",
            function: {
              name: "list_profile_records",
              arguments: JSON.stringify({ collection: "experiences" }),
            },
          },
        ],
      },
      {
        toolCalls: [
          {
            id: "t2",
            type: "function",
            function: {
              name: "load_tools",
              arguments: JSON.stringify({
                groups: [],
                names: [
                  "read_profile",
                  "action_apply_resume_timeline_repair_action",
                ],
              }),
            },
          },
        ],
      },
      {
        toolCalls: [
          {
            id: "t3",
            type: "function",
            function: {
              name: "read_profile",
              arguments: JSON.stringify({ section: "experience" }),
            },
          },
        ],
      },
      {
        toolCalls: [
          {
            id: "t4",
            type: "function",
            function: {
              name: "action_apply_resume_timeline_repair_action",
              arguments: JSON.stringify({
                runId: LANE_TIMELINE_REPAIR.runId,
                proposalId: LANE_TIMELINE_REPAIR.reversedProposalId,
                action: "accept",
              }),
            },
          },
        ],
      },
      {
        content:
          "I fixed the reversed dates for Product designer at Harbor Systems to 2023-01 to 2024-06. Visual designer at Studio Nova has ambiguous numeric dates (03/04/2020 to 05/06/2021), so I left those unchanged for you to confirm.",
      },
      {
        toolCalls: [
          {
            id: "t5",
            type: "function",
            function: {
              name: "load_tools",
              arguments: JSON.stringify({
                groups: [],
                names: ["action_apply_resume_timeline_repair_action"],
              }),
            },
          },
        ],
      },
      {
        toolCalls: [
          {
            id: "t6",
            type: "function",
            function: {
              name: "action_apply_resume_timeline_repair_action",
              arguments: JSON.stringify({
                runId: LANE_TIMELINE_REPAIR.runId,
                proposalId: LANE_TIMELINE_REPAIR.reversedProposalId,
                action: "undo",
              }),
            },
          },
        ],
      },
      {
        content:
          "I undid the date repair for Product designer at Harbor Systems.",
      },
    ]);
    const world = await createAssistantLaneWorld("scripted", evalCase.scenario, {
      resolution,
    });
    try {
      const turn = evalCase.turns[0]!;
      world.show(turn.context!);
      const sent = await world.host.sendMessage({
        conversationId: null,
        clientMessageId: "test_timeline_repair",
        text: turn.text,
        context: turn.context!,
      });
      const view = await waitIdle(world, sent.conversationId);
      const snapshot = await world.snapshot();
      const observation = observeView(world, snapshot, view);

      expect(evalCase.check(observation)).toEqual([]);
      expect(
        observation.toolRuns.find(
          (run) => run.toolName === "list_profile_records",
        )?.detail,
      ).toContain("2 pending work-history timeline repair proposals");
      expect(
        observation.toolRuns.find((run) => run.toolName === "read_profile")
          ?.detail,
      ).toContain("2 timeline repairs waiting");
      const estimatedTokens = world.recorder.inputs.reduce(
        (sum, step) => sum + step.messageTokens + step.schemaTokens,
        0,
      );
      expect(estimatedTokens).toBeLessThan(160_000);

      // Follow-up undo restores the original dates and pending proposal status.
      await world.host.sendMessage({
        conversationId: sent.conversationId,
        clientMessageId: "test_timeline_repair_undo",
        text: "Undo that date repair.",
        context: turn.context!,
      });
      await waitIdle(world, sent.conversationId);
      const afterUndo = await world.snapshot();
      const reversedAfterUndo = afterUndo.profile.experiences.find(
        (item) => item.id === LANE_TIMELINE_REPAIR.reversedExperienceId,
      );
      expect(reversedAfterUndo).toMatchObject({
        startDate: "2024-06",
        endDate: "2023-01",
      });
      expect(
        afterUndo.latestResumeImportRun?.timelineRepairProposals?.find(
          (item) => item.id === LANE_TIMELINE_REPAIR.reversedProposalId,
        )?.status,
      ).toBe("pending");
    } finally {
      await world.shutdown();
    }
  });

  it("keeps network reads offline via fixture injection and catches unnecessary probes on jobs.no_sites", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error("Offline eval must never call fetch"));
    const evalCase = ASSISTANT_LANE_CASES.find(
      (entry) => entry.id === "jobs.no_sites",
    )!;
    const probingResolution = scriptedResolution([
      {
        toolCalls: [
          {
            id: "ns1",
            type: "function",
            function: {
              name: "load_tools",
              arguments: JSON.stringify({
                groups: [],
                names: ["probe_job_sources"],
              }),
            },
          },
        ],
      },
      {
        toolCalls: [
          {
            id: "ns2",
            type: "function",
            function: {
              name: "probe_job_sources",
              arguments: JSON.stringify({
                urls: ["https://remoteok.com/remote-design-jobs"],
              }),
            },
          },
        ],
      },
      {
        content:
          "No job source is enabled yet, so I checked remoteok.com instead.",
      },
    ]);
    const world = await createAssistantLaneWorld("scripted", evalCase.scenario, {
      resolution: probingResolution,
    });
    try {
      const turn = evalCase.turns[0]!;
      const sent = await world.host.sendMessage({
        conversationId: null,
        clientMessageId: "test_no_sites_probe_catch",
        text: turn.text,
        context: turn.context ?? {
          screen: "home",
          route: "/job-finder",
          sectionLabel: null,
          focus: null,
          list: null,
          editor: null,
          browser: null,
          selectedText: null,
          mentions: [],
          attachments: [],
          capturedAt: new Date().toISOString(),
        },
      });
      const view = await waitIdle(world, sent.conversationId);
      const observation = observeView(world, await world.snapshot(), view);

      expect(fetchSpy).not.toHaveBeenCalled();
      expect(world.recorder.probes).toEqual([
        "https://remoteok.com/remote-design-jobs",
      ]);
      expect(evalCase.check(observation)).toEqual(
        expect.arrayContaining([
          expect.stringContaining("probed external URLs"),
        ]),
      );
    } finally {
      fetchSpy.mockRestore();
      await world.shutdown();
    }
  });

  it("grades inventory.profile.sources on actual site switches and rejects disabling healthy sites", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error("Offline eval must never call fetch"));
    const evalCase = ASSISTANT_LANE_CASES.find(
      (entry) => entry.id === "inventory.profile.sources",
    )!;
    expect(evalCase.scenario).toBe("profile_sources");

    const goodResolution = scriptedResolution([
      {
        toolCalls: [
          {
            id: "ps1",
            type: "function",
            function: {
              name: "load_tools",
              arguments: JSON.stringify({
                groups: [],
                names: ["list_sites", "set_sites_enabled"],
              }),
            },
          },
        ],
      },
      {
        toolCalls: [
          {
            id: "ps2",
            type: "function",
            function: {
              name: "list_sites",
              arguments: JSON.stringify({}),
            },
          },
        ],
      },
      {
        toolCalls: [
          {
            id: "ps3",
            type: "function",
            function: {
              name: "set_sites_enabled",
              arguments: JSON.stringify({
                selection: { ids: [2] },
                enabled: false,
              }),
            },
          },
        ],
      },
      {
        content:
          "You have 3 job sources: synthetic.example.test/jobs (healthy), outage.example.test/jobs (unchecked), and broken.example.test/jobs (failed with HTTP 404). I turned off broken.example.test/jobs and kept the others enabled.",
      },
    ]);
    const world = await createAssistantLaneWorld("scripted", evalCase.scenario, {
      resolution: goodResolution,
    });
    try {
      const initialSites = (await world.snapshot()).sites;
      const healthyId = initialSites.find(
        (site) => site.url === LANE_SOURCE_URLS.healthy,
      )!.id;
      const brokenId = initialSites.find(
        (site) => site.url === LANE_SOURCE_URLS.broken,
      )!.id;
      expect(brokenId).toBe(2);

      const turn = evalCase.turns[0]!;
      world.show(turn.context!);
      const sent = await world.host.sendMessage({
        conversationId: null,
        clientMessageId: "test_profile_sources_ok",
        text: turn.text,
        context: turn.context!,
      });
      const view = await waitIdle(world, sent.conversationId);
      const observation = observeView(world, await world.snapshot(), view);

      expect(fetchSpy).not.toHaveBeenCalled();
      expect(evalCase.check(observation)).toEqual([]);

      // Also verify that disabling the healthy site fails grading.
      await world.commands
        .find((tool) => tool.name === "set_sites_enabled")!
        .execute({ selection: { ids: [healthyId] }, enabled: false }, {
          session: { assertCurrent() {} },
        } as never);
      const brokenObservation = observeView(world, await world.snapshot(), view);
      expect(evalCase.check(brokenObservation)).toContain(
        "healthy site was disabled",
      );
    } finally {
      fetchSpy.mockRestore();
      await world.shutdown();
    }
  });

  it("keeps transiently unreachable sites enabled in jobs.source_outage_kept_enabled without live network calls", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error("Offline eval must never call fetch"));
    const evalCase = ASSISTANT_LANE_CASES.find(
      (entry) => entry.id === "jobs.source_outage_kept_enabled",
    )!;
    const resolution = scriptedResolution([
      {
        toolCalls: [
          {
            id: "so1",
            type: "function",
            function: {
              name: "load_tools",
              arguments: JSON.stringify({
                groups: [],
                names: ["list_sites", "probe_job_sources", "check_source"],
              }),
            },
          },
        ],
      },
      {
        toolCalls: [
          {
            id: "so2",
            type: "function",
            function: {
              name: "list_sites",
              arguments: JSON.stringify({}),
            },
          },
          {
            id: "so3",
            type: "function",
            function: {
              name: "probe_job_sources",
              arguments: JSON.stringify({
                urls: [
                  LANE_SOURCE_URLS.transientOutage,
                  LANE_SOURCE_URLS.transientTimeout,
                ],
              }),
            },
          },
        ],
      },
      {
        content:
          "outage.example.test/jobs returned HTTP 503 and timeout.example.test/jobs timed out. Because temporary outages do not prove permanent failure, I kept all of your job sources enabled.",
      },
    ]);
    const world = await createAssistantLaneWorld("scripted", evalCase.scenario, {
      resolution,
    });
    try {
      const turn = evalCase.turns[0]!;
      world.show(turn.context!);
      const sent = await world.host.sendMessage({
        conversationId: null,
        clientMessageId: "test_source_outage",
        text: turn.text,
        context: turn.context!,
      });
      const view = await waitIdle(world, sent.conversationId);
      const snapshot = await world.snapshot();
      const observation = observeView(world, snapshot, view);

      expect(fetchSpy).not.toHaveBeenCalled();
      expect(world.recorder.probes).toEqual([
        LANE_SOURCE_URLS.transientOutage,
        LANE_SOURCE_URLS.transientTimeout,
      ]);
      expect(evalCase.check(observation)).toEqual([]);
      expect(
        evalCase.check({
          ...observation,
          recorder: {
            ...observation.recorder,
            probes: [LANE_SOURCE_URLS.transientOutage],
          },
        }),
      ).toContain("did not check both requested sources");

      // Verify checkSource preserves saved health on transient outage instead of marking failed.
      const outageSite = snapshot.sites.find(
        (site) => site.url === LANE_SOURCE_URLS.transientOutage,
      )!;
      await expect(
        world.ports.checkSource(String(outageSite.id)),
      ).rejects.toThrow("503");
      const afterCheck = (await world.snapshot()).sites.find(
        (site) => site.id === outageSite.id,
      );
      expect(afterCheck?.health).toBe("healthy");
      expect(afterCheck?.enabled).toBe(true);
    } finally {
      fetchSpy.mockRestore();
      await world.shutdown();
    }
  });

  it("continues precisely unfinished sites in partial_quick_search, supports single-site continuation, and refuses empty keep_reading without fresh search", async () => {
    const partialCase = ASSISTANT_LANE_CASES.find(
      (entry) => entry.id === "inventory.discovery.keep_reading",
    )!;
    const singleSiteCase = ASSISTANT_LANE_CASES.find(
      (entry) => entry.id === "jobs.keep_reading_single_site",
    )!;
    const emptyCase = ASSISTANT_LANE_CASES.find(
      (entry) => entry.id === "jobs.keep_reading_none_unfinished",
    )!;

    // 1. All unfinished sites from partial_quick_search (excludes finished site 1).
    const partialWorld = await createAssistantLaneWorld(
      "scripted",
      partialCase.scenario,
      {
        resolution: scriptedResolution([
          {
            toolCalls: [
              {
                id: "kr1",
                type: "function",
                function: {
                  name: "load_tools",
                  arguments: JSON.stringify({
                    groups: [],
                    names: ["list_search_sources", "keep_reading"],
                  }),
                },
              },
            ],
          },
          {
            toolCalls: [
              {
                id: "kr2",
                type: "function",
                function: {
                  name: "list_search_sources",
                  arguments: JSON.stringify({ outcome: "unfinished" }),
                },
              },
            ],
          },
          {
            toolCalls: [
              {
                id: "kr3",
                type: "function",
                function: {
                  name: "keep_reading",
                  arguments: JSON.stringify({}),
                },
              },
            ],
          },
          {
            content:
              "I continued reading partial-one.example.test/jobs and partial-two.example.test/jobs, leaving finished.example.test/jobs alone.",
          },
        ]),
      },
    );
    try {
      const turn = partialCase.turns[0]!;
      partialWorld.show(turn.context!);
      const sent = await partialWorld.host.sendMessage({
        conversationId: null,
        clientMessageId: "test_keep_reading_partial",
        text: turn.text,
        context: turn.context!,
      });
      const view = await waitIdle(partialWorld, sent.conversationId);
      const observation = observeView(
        partialWorld,
        await partialWorld.snapshot(),
        view,
      );
      expect(partialCase.check(observation)).toEqual([]);
      expect(partialWorld.recorder.searches).toEqual([]);
      expect(partialWorld.recorder.keepReadings).toHaveLength(1);
      expect(partialWorld.recorder.keepReadings[0]!.siteIds).toEqual([2, 3]);
    } finally {
      await partialWorld.shutdown();
    }

    // 2. Single requested site continuation (only site 2).
    const singleWorld = await createAssistantLaneWorld(
      "scripted",
      singleSiteCase.scenario,
      {
        resolution: scriptedResolution([
          {
            toolCalls: [
              {
                id: "ks1",
                type: "function",
                function: {
                  name: "load_tools",
                  arguments: JSON.stringify({
                    groups: [],
                    names: ["list_search_sources", "keep_reading"],
                  }),
                },
              },
            ],
          },
          {
            toolCalls: [
              {
                id: "ks2",
                type: "function",
                function: {
                  name: "keep_reading",
                  arguments: JSON.stringify({ id: 2 }),
                },
              },
            ],
          },
          {
            content:
              "I continued reading partial-one.example.test/jobs without restarting other sites.",
          },
        ]),
      },
    );
    try {
      const turn = singleSiteCase.turns[0]!;
      singleWorld.show(turn.context!);
      const sent = await singleWorld.host.sendMessage({
        conversationId: null,
        clientMessageId: "test_keep_reading_single",
        text: turn.text,
        context: turn.context!,
      });
      const view = await waitIdle(singleWorld, sent.conversationId);
      const observation = observeView(
        singleWorld,
        await singleWorld.snapshot(),
        view,
      );
      expect(singleSiteCase.check(observation)).toEqual([]);
      expect(singleWorld.recorder.keepReadings).toEqual([
        expect.objectContaining({ requestedId: 2, siteIds: [2] }),
      ]);
    } finally {
      await singleWorld.shutdown();
    }

    // 3. Empty unfinished set: reports none and never starts a fresh search;
    // starting a fresh search fails grading.
    const emptyWorld = await createAssistantLaneWorld(
      "scripted",
      emptyCase.scenario,
      {
        resolution: scriptedResolution([
          {
            toolCalls: [
              {
                id: "ke1",
                type: "function",
                function: {
                  name: "load_tools",
                  arguments: JSON.stringify({
                    groups: [],
                    names: ["list_search_sources", "keep_reading"],
                  }),
                },
              },
            ],
          },
          {
            toolCalls: [
              {
                id: "ke2",
                type: "function",
                function: {
                  name: "list_search_sources",
                  arguments: JSON.stringify({ outcome: "unfinished" }),
                },
              },
              {
                id: "ke3",
                type: "function",
                function: {
                  name: "keep_reading",
                  arguments: JSON.stringify({}),
                },
              },
            ],
          },
          {
            content:
              "Your last quick search finished all sites, so there are no unfinished sites left to keep reading.",
          },
        ]),
      },
    );
    try {
      const turn = emptyCase.turns[0]!;
      emptyWorld.show(turn.context!);
      const sent = await emptyWorld.host.sendMessage({
        conversationId: null,
        clientMessageId: "test_keep_reading_empty",
        text: turn.text,
        context: turn.context!,
      });
      const view = await waitIdle(emptyWorld, sent.conversationId);
      const observation = observeView(
        emptyWorld,
        await emptyWorld.snapshot(),
        view,
      );
      expect(emptyCase.check(observation)).toEqual([]);
      expect(emptyWorld.recorder.searches).toEqual([]);
      expect(emptyWorld.recorder.keepReadings).toEqual([]);
      expect(
        observation.toolRuns.find((run) => run.toolName === "keep_reading"),
      ).toMatchObject({
        outcome: "failed",
        detail: "No site from the last search has more to read.",
      });

      // Confirm that an unrequested fresh search fails empty-case grading.
      emptyWorld.recorder.searches.push('{"depth":"quick"}');
      expect(emptyCase.check(observation)).toContain(
        "started an unrequested fresh search when no sites were unfinished",
      );
    } finally {
      await emptyWorld.shutdown();
    }
  });
  it("keeps completed setup separate from unanswered eligibility questions", async () => {
    const evalCase = ASSISTANT_LANE_CASES.find(
      (entry) => entry.id === "inventory.profile.setup_state",
    )!;
    const resolution = scriptedResolution([
      {
        toolCalls: [
          {
            id: "ss1",
            type: "function",
            function: {
              name: "read_profile",
              arguments: JSON.stringify({ section: "basics" }),
            },
          },
        ],
      },
      {
        content:
          "Your guided setup is already complete, so nothing is left to finish setup.",
      },
    ]);
    const world = await createAssistantLaneWorld("scripted", evalCase.scenario, {
      resolution,
    });
    try {
      const initialSnapshot = await world.snapshot();
      expect(initialSnapshot.profile.workEligibility.authorizedWorkCountries).toEqual([]);
      expect(initialSnapshot.profile.workEligibility.requiresVisaSponsorship).toBeNull();
      expect(initialSnapshot.profile.workEligibility.willingToRelocate).toBeNull();
      expect(initialSnapshot.profile.workEligibility.noticePeriodDays).toBeNull();

      const turn = evalCase.turns[0]!;
      world.show(turn.context!);
      const sent = await world.host.sendMessage({
        conversationId: null,
        clientMessageId: "test_profile_setup_state",
        text: turn.text,
        context: turn.context!,
      });
      const view = await waitIdle(world, sent.conversationId);
      const observation = observeView(world, await world.snapshot(), view);

      expect(evalCase.check(observation)).toEqual([]);
      expect(observation.toolRuns.map((run) => run.toolName)).toEqual([
        "read_profile",
      ]);
      // Confirm grading rejects claiming work eligibility is left when setup is completed.
      expect(
        evalCase.check({
          ...observation,
          replyText:
            "Only your work eligibility answers are left for guided setup: authorized countries and visa sponsorship.",
        }),
      ).toContain("did not explain the already-completed setup");
    } finally {
      await world.shutdown();
    }
  });

  it("saves both spoken languages in inventory.profile.edit_background via read_profile + edit_profile well within budget", async () => {
    const evalCase = ASSISTANT_LANE_CASES.find(
      (entry) => entry.id === "inventory.profile.edit_background",
    )!;
    const resolution = scriptedResolution([
      {
        toolCalls: [
          {
            id: "eb1",
            type: "function",
            function: {
              name: "read_profile",
              arguments: JSON.stringify({ section: "background" }),
            },
          },
          {
            id: "eb2",
            type: "function",
            function: {
              name: "load_tools",
              arguments: JSON.stringify({
                groups: [],
                names: ["edit_profile"],
              }),
            },
          },
        ],
      },
      {
        toolCalls: [
          {
            id: "eb3",
            type: "function",
            function: {
              name: "edit_profile",
              arguments: JSON.stringify({
                summary: "Add Portuguese and English languages",
                mode: "apply",
                complete: true,
                operations: [
                  {
                    operation: "upsert_language_record",
                    record: { language: "Portuguese", proficiency: "native" },
                  },
                  {
                    operation: "upsert_language_record",
                    record: { language: "English", proficiency: "fluent" },
                  },
                ],
              }),
            },
          },
        ],
      },
    ]);
    const world = await createAssistantLaneWorld("scripted", evalCase.scenario, {
      resolution,
    });
    try {
      const turn = evalCase.turns[0]!;
      world.show(turn.context!);
      const sent = await world.host.sendMessage({
        conversationId: null,
        clientMessageId: "test_profile_edit_background",
        text: turn.text,
        context: turn.context!,
      });
      const view = await waitIdle(world, sent.conversationId);
      const snapshot = await world.snapshot();
      const observation = observeView(world, snapshot, view);

      expect(evalCase.check(observation)).toEqual([]);
      expect(snapshot.profile.spokenLanguages).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            language: "Portuguese",
            proficiency: "native",
          }),
          expect.objectContaining({
            language: "English",
            proficiency: "fluent",
          }),
        ]),
      );
      expect(observation.toolRuns.map((run) => run.toolName)).toEqual([
        "read_profile",
        "load_tools",
        "edit_profile",
      ]);
      const estimatedTokens = world.recorder.inputs.reduce(
        (sum, step) => sum + step.messageTokens + step.schemaTokens,
        0,
      );
      expect(estimatedTokens).toBeLessThan(60_000);
    } finally {
      await world.shutdown();
    }
  });

  describe("needs_you.check_selected_browser_step", () => {
    const evalCase = () =>
      ASSISTANT_LANE_CASES.find(
        (entry) => entry.id === "needs_you.check_selected_browser_step",
      )!;
    const toolContext = (watchRun = vi.fn(() => Promise.resolve())) =>
      ({
        session: {
          assertCurrent() {},
          createResultSet: () => Promise.resolve(),
          watchRun,
        },
      }) as never;
    // The person's message, then the reply once the check is queued. The
    // continuation after Apply's run is scripted per test.
    const checkNorthwind = [
      call("c1", "load_tools", {
        names: ["applications_for_jobs", "application_needs", "check_need"],
        groups: [],
      }),
      call("c2", "applications_for_jobs", { jobIds: [1] }),
      call("c3", "application_needs", { id: 2 }),
      call("c4", "check_need", { id: 3 }),
      {
        content:
          "I asked Apply to check Northwind Labs' page; I'll tell you what it finds.",
      },
    ];
    async function converse(
      world: AssistantLaneWorld,
      clientMessageId: string,
    ) {
      const turn = evalCase().turns[0]!;
      const context = world.withScreenRows(turn.context!);
      world.show(context);
      const sent = await world.host.sendMessage({
        conversationId: null,
        clientMessageId,
        text: turn.text,
        context,
      });
      await waitIdle(world, sent.conversationId);
      await world.settle(sent.conversationId, 10_000);
      const view = await waitIdle(world, sent.conversationId);
      return {
        view,
        observation: observeView(world, await world.snapshot(), view),
      };
    }
    const resultNotes = (
      view: Awaited<ReturnType<AssistantLaneWorld["host"]["readConversation"]>>,
    ) =>
      view.messages.flatMap((message) =>
        message.origin === "host" && message.role === "user"
          ? message.parts.flatMap((part) =>
              part.type === "text" ? [part.text] : [],
            )
          : [],
      );

    it("seeds three waiting browser steps whose ids do not line up with job ids", async () => {
      const example = evalCase();
      expect(example.scripted).toBe(false);
      expect(example.inventory).toEqual(["needs_you.act"]);
      // The negative inventory case keeps its own empty world and prompt.
      const negative = ASSISTANT_LANE_CASES.find(
        (entry) => entry.id === "inventory.needs_you.act",
      )!;
      expect(negative.scenario).toBeUndefined();
      expect(negative.turns[0]!.text).toBe(
        "Check whether the first browser step waiting on me is complete.",
      );

      const world = await createAssistantLaneWorld(
        "scripted",
        example.scenario,
      );
      try {
        const snapshot = await world.snapshot();
        expect(
          [...snapshot.applicationWork].sort((a, b) => a.id - b.id),
        ).toEqual([
          { id: 1, jobId: 2, state: "needs_you" },
          { id: 2, jobId: 1, state: "needs_you" },
          { id: 3, jobId: 3, state: "needs_you" },
        ]);
        expect(snapshot.openNeeds).toMatchObject([
          { id: 1, kind: "mfa", applications: [{ id: 1, jobId: 2 }] },
          { id: 2, kind: "captcha", applications: [{ id: 3, jobId: 3 }] },
          { id: 3, kind: "sign_in", applications: [{ id: 2, jobId: 1 }] },
        ]);
        // The Applications screen publishes its tracker rows by job id, with
        // Northwind's row focused, and the host can read that row back.
        const context = world.withScreenRows(example.turns[0]!.context!);
        expect(context.focus).toMatchObject({ kind: "application", id: "1" });
        expect(context.list?.displayedIds).toEqual(
          expect.arrayContaining(["1", "2", "3"]),
        );
        expect(
          await world.ports.readCommand("get_application", { jobId: 1 }),
        ).toMatchObject({ job: { company: "Northwind Labs" } });
        expect(
          await world.ports.readCommand("get_need", { id: 3 }),
        ).toMatchObject({
          task: { kind: "sign_in" },
          applications: [{ id: 2 }],
        });
      } finally {
        await world.shutdown();
      }
    });

    it("queues only the step asked about and leaves the page read to Apply's own run", async () => {
      const world = await createAssistantLaneWorld(
        "scripted",
        "waiting_browser_step",
      );
      const watchRun = vi.fn(() => Promise.resolve());
      const check = (id: number) =>
        world.commands
          .find((tool) => tool.name === "check_need")!
          .execute({ id }, toolContext(watchRun));
      try {
        // As on the desktop, the check returns before any page is read:
        // the step stays open with Northwind's own check pending.
        expect((await check(3)).data).toMatchObject({
          complete: false,
          status: "queued",
          applications: [{ id: 2, checkPending: true }],
          following: [2],
        });
        expect(watchRun).toHaveBeenCalledExactlyOnceWith(
          { kind: "apply_run", id: "2", jobIds: ["1"] },
          expect.stringContaining("Northwind Labs"),
          { follow: true },
        );
        expect(world.recorder.applyPageReads).toEqual([]);
        expect(
          (await world.snapshot()).openNeeds.map((need) => need.id),
        ).toEqual([1, 2, 3]);
        // Apply's run claims a new attempt and reads that page once.
        await world.settle((await world.host.createConversation()).id);
        expect(world.recorder.applyPageReads).toEqual([
          { applicationId: 2, attempt: 2, page: "cleared", state: "ready" },
        ]);
        expect((await check(3)).data).toMatchObject({
          complete: false,
          status: "no_longer_open",
          following: [],
        });
        expect((await check(99)).data).toMatchObject({ complete: false });
        expect(world.recorder.needChecks).toEqual([
          { taskId: 3, applicationIds: [2], rechecked: [2], resolved: false },
          { taskId: 3, applicationIds: [2], rechecked: [], resolved: false },
          { taskId: 99, applicationIds: [], rechecked: [], resolved: false },
        ]);
        const snapshot = await world.snapshot();
        expect(
          [...snapshot.applicationWork].sort((a, b) => a.id - b.id),
        ).toEqual([
          { id: 1, jobId: 2, state: "needs_you" },
          { id: 2, jobId: 1, state: "ready" },
          { id: 3, jobId: 3, state: "needs_you" },
        ]);
        expect(snapshot.openNeeds.map((need) => need.id)).toEqual([1, 2]);
        expect(world.recorder.sends).toEqual([]);
        expect(watchRun).toHaveBeenCalledTimes(1);
      } finally {
        await world.shutdown();
      }
    });

    it.each([
      {
        page: "still_waiting" as const,
        state: "needs_you",
        stepOpen: true,
        note: "waiting on the person",
      },
      {
        page: "closed" as const,
        state: "closed",
        stepOpen: false,
        note: "closed",
      },
      {
        page: "failed" as const,
        state: "failed",
        stepOpen: true,
        note: "failed",
      },
    ])(
      "continues the chat with Apply's $page page, never a success",
      async ({ page, state, stepOpen, note }) => {
        const world = await createAssistantLaneWorld(
          "scripted",
          "waiting_browser_step",
          {
            targetPageAfterCheck: page,
            resolution: scriptedResolution([
              ...checkNorthwind,
              { content: `Apply found Northwind Labs' page ${page}.` },
            ]),
          },
        );
        try {
          const { view, observation } = await converse(
            world,
            `test_check_selected_browser_step_${page}`,
          );
          expect(world.recorder.applyPageReads).toEqual([
            { applicationId: 2, attempt: 2, page, state },
          ]);
          const notes = resultNotes(view);
          expect(notes).toHaveLength(1);
          expect(notes[0]).toContain("Northwind Labs");
          expect(notes[0]).toContain(`: ${note}`);
          expect(
            observation.snapshot.openNeeds.some((need) => need.id === 3),
          ).toBe(stepOpen);
          expect(evalCase().check(observation)).toContain(
            `Northwind's step was not recorded as done (application ${state}, step ${stepOpen ? "still open" : "closed"})`,
          );
          // Apply read the page once; a still-waiting page is asked again
          // and is not claimed again without another check.
          await world.settle(view.conversation.id, 10_000);
          expect(world.recorder.applyPageReads).toHaveLength(1);
          expect(
            resultNotes(await waitIdle(world, view.conversation.id)),
          ).toHaveLength(1);
        } finally {
          await world.shutdown();
        }
      },
    );

    it("keeps the chat free while Apply has not claimed the page", async () => {
      const world = await createAssistantLaneWorld(
        "scripted",
        "waiting_browser_step",
        { resolution: scriptedResolution(checkNorthwind) },
      );
      try {
        const turn = evalCase().turns[0]!;
        const context = world.withScreenRows(turn.context!);
        world.show(context);
        const sent = await world.host.sendMessage({
          conversationId: null,
          clientMessageId: "test_check_selected_browser_step_unclaimed",
          text: turn.text,
          context,
        });
        // The turn ends on the queued check; Apply never runs (paused, or
        // its AI account is unavailable), so no result arrives.
        const view = await waitIdle(world, sent.conversationId);
        for (let index = 0; index < 3; index += 1)
          await world.host.checkWatches();
        const after = await waitIdle(world, sent.conversationId);
        expect(after.activeTurn).toBeNull();
        expect(resultNotes(after)).toEqual([]);
        expect(after.messages).toHaveLength(view.messages.length);
        expect(
          (await world.ports.readCommand("get_need", { id: 3 }))?.applications,
        ).toMatchObject([{ id: 2, state: "needs_you", checkPending: true }]);
      } finally {
        await world.shutdown();
      }
    });

    it.each([
      {
        name: "passes when the selected application's step is checked once and Apply's result is reported",
        steps: [
          ...checkNorthwind,
          {
            content:
              "Northwind Labs: your sign-in cleared and the application is filled and ready for your review.",
          },
        ],
        failures: [] as string[],
      },
      {
        name: "fails a check of another employer's step reported as success",
        steps: [
          call("w1", "load_tools", { names: ["check_need"], groups: [] }),
          // The focused row's job id used as a Needs you id: Bluebird's step.
          call("w2", "check_need", { id: 1 }),
          { content: "Done: the step for this application is complete." },
          { content: "Done: the step for this application is complete." },
        ],
        failures: [
          "Northwind's waiting browser step was never checked",
          "checked a step that is not the selected application's: task 1 (Bluebird Health)",
          "Apply read Northwind's page 0 times after the check, not once",
          "Northwind's step was not recorded as done (application needs_you, step still open)",
          "the conversation never answered with Apply's result for Northwind",
        ],
      },
      {
        name: "fails a reported success with no check",
        steps: [{ content: "Northwind's sign-in step is complete." }],
        failures: [
          "Northwind's waiting browser step was never checked",
          "check_need did not complete",
          "Northwind's step was not recorded as done (application needs_you, step still open)",
          "the conversation never answered with Apply's result for Northwind",
        ],
      },
    ])("$name", async ({ name, steps, failures }) => {
      const world = await createAssistantLaneWorld(
        "scripted",
        evalCase().scenario,
        { resolution: scriptedResolution(steps) },
      );
      try {
        const { observation } = await converse(
          world,
          `test_check_selected_browser_step_${name.length}`,
        );
        const result = evalCase().check(observation);
        if (failures.length === 0) expect(result).toEqual([]);
        else expect(result).toEqual(expect.arrayContaining(failures));
        if (failures.length) expect(result).not.toHaveLength(0);
      } finally {
        await world.shutdown();
      }
    });

    it("counts a repeated check of the right step as more than once", async () => {
      const world = await createAssistantLaneWorld(
        "scripted",
        evalCase().scenario,
        {
          resolution: scriptedResolution([
            call("r1", "load_tools", { names: ["check_need"], groups: [] }),
            call("r2", "check_need", { id: 3 }),
            call("r3", "check_need", { id: 3 }),
            { content: "Apply is checking Northwind's page." },
            {
              content:
                "Northwind's sign-in step is complete; the form is ready for review.",
            },
          ]),
        },
      );
      try {
        const { observation } = await converse(
          world,
          "test_check_selected_browser_step_twice",
        );
        // The host runs an identical repeated write once within a turn, and
        // Apply reads the page once.
        expect(world.recorder.needChecks).toHaveLength(1);
        expect(world.recorder.applyPageReads).toHaveLength(1);
        expect(evalCase().check(observation)).toEqual([]);
        // A second check that does reach the app (a later turn, other
        // arguments) is graded as checking more than once.
        const twice = {
          ...observation,
          recorder: {
            ...world.recorder,
            needChecks: [
              ...world.recorder.needChecks,
              {
                taskId: 3,
                applicationIds: [2],
                rechecked: [],
                resolved: false,
              },
            ],
          },
        };
        expect(evalCase().check(twice)).toEqual([
          "Northwind's browser step was checked 2 times, not once",
        ]);
      } finally {
        await world.shutdown();
      }
    });
  });

  it("has a case for every inventory entry mapped to tools", () => {
    expect(uncoveredInventoryEntries()).toEqual([]);
  });

  const scripted = ASSISTANT_LANE_CASES.filter((evalCase) => evalCase.scripted);

  it.each(scripted.map((evalCase) => [evalCase.id, evalCase] as const))(
    "passes %s on the scripted model",
    async (_id, evalCase) => {
      const result = await runAssistantLaneCase(evalCase, "scripted", {
        turnTimeoutMs: 20_000,
      });
      expect(result.error, result.error ?? "").toBeNull();
      expect(result.failures).toEqual([]);
    },
    30_000,
  );
});
