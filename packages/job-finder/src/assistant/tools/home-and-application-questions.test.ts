import {
  nextAiProviderRequestSeq,
  noteAiProviderAccessFailure,
  noteAiProviderRequestSucceeded,
  resetAiAccessState,
} from "@nestor/ai-providers/access-state";
import {
  TRACKER_COMMANDS,
  type NeedsYouCounts,
  type TrackerCommandOutputs,
  type TrackerStatusCounts,
} from "@nestor/contracts";
import { describe, expect, it, vi } from "vitest";
import { assistantCommandTools } from "../command-tools";
import type { AssistantHostPorts } from "../ports";
import { ASSISTANT_SYSTEM_PROMPT, buildContextBlock } from "../prompt";
import type { AssistantToolContext } from "../tool-kit";
import { buildAssistantToolCatalog } from "./index";
import { getWorkspaceSummaryTool, openInAppTool } from "./workspace-tools";
import { createProfileServiceHarness } from "../../profile-service.test-support";

/**
 * Ordinary Home and Applications questions ("how am I doing?", "how's my
 * application going?"): the model should be able to answer from facts it is
 * offered and told about, without assembling a thin answer from narrower
 * reads or opening a screen nobody asked for.
 */

const zeroCounts: TrackerStatusCounts = {
  applying: 0,
  ready: 0,
  needs_you: 0,
  not_sent: 0,
  applied: 0,
  replied: 0,
  assessment: 0,
  interview: 0,
  offer: 0,
  rejected: 0,
  withdrawn: 0,
  no_reply: 0,
};

async function summaryWith(input: {
  agenda: number;
  needs: Partial<NeedsYouCounts>;
  applications: Partial<TrackerStatusCounts>;
}) {
  const { service } = createProfileServiceHarness();
  const personal = await service.read();
  const reads: string[] = [];
  const readCommand = vi.fn((name: string, args: unknown) => {
    reads.push(name);
    switch (name) {
      case "stage_counts":
        return Promise.resolve({
          found: 5,
          hidden: 1,
          shortlisted: 2,
          resume: 1,
          applied: 3,
        });
      case "search_status":
        return Promise.resolve({ status: "done" });
      case "list_applications":
        return Promise.resolve({
          rows: [],
          total: 3,
          counts: { ...zeroCounts, ...input.applications },
        });
      case "needs_you_counts":
        return Promise.resolve({
          question: 0,
          sign_in: 0,
          captcha: 0,
          mfa: 0,
          other: 0,
          saved: 4,
          ...input.needs,
        });
      case "list_tracker_agenda": {
        const { limit } = args as { limit: number };
        return Promise.resolve(
          Array.from(
            { length: Math.min(input.agenda, limit) },
            (_, index) => ({
              jobId: index + 1,
              job: `Designer at Studio ${index + 1}`,
              event: {
                kind: "interview",
                title: "Panel",
                dueAt: "2026-10-07T09:00:00.000Z",
              },
            }),
          ),
        );
      }
      default:
        throw new Error(`unexpected read ${name}`);
    }
  });
  const ports = {
    readCommand,
    readPersonalState: () =>
      Promise.resolve({ ...personal, enabledSiteCount: 1 }),
  } as unknown as AssistantHostPorts;
  const result = await getWorkspaceSummaryTool.execute({}, {
    ports,
    session: { assertCurrent: () => undefined },
  } as unknown as AssistantToolContext);
  return { result, reads, readCommand };
}

describe("get_workspace_summary", () => {
  it("counts only AI account steps the person can resolve and removes them on recovery", async () => {
    const read = async () =>
      (await summaryWith({ agenda: 0, needs: {}, applications: {} })).result;
    const refusal = {
      provider: "https://model.example.test",
      providerMessage: "Private provider text",
      status: 402,
      retryAt: Date.now() + 60_000,
      fetchImpl: fetch,
    };
    try {
      noteAiProviderAccessFailure({
        ...refusal,
        credentials: "bundled",
        owner: "nestor",
      });
      noteAiProviderAccessFailure({
        ...refusal,
        credentials: "missing-route",
        status: 404,
      });
      expect((await read()).data).toMatchObject({ needsYou: 0 });
      noteAiProviderAccessFailure({ ...refusal, credentials: "personal" });
      const waiting = await read();
      expect(waiting.summary).toContain("1 step, including 1 AI account step");
      expect(waiting.data).toMatchObject({
        needsYou: 1,
        needsYouWorkload: { blocked: null, aiAccountSteps: 1, total: 1 },
        aiAccountSteps: [{ provider: refusal.provider, reason: "funding" }],
      });
      expect(JSON.stringify(waiting.data)).not.toContain(
        refusal.providerMessage,
      );
      noteAiProviderRequestSucceeded("personal", nextAiProviderRequestSeq());
      expect((await read()).data).toMatchObject({
        needsYou: 0,
        aiAccountSteps: [],
      });
    } finally {
      resetAiAccessState();
    }
  });

  it("distinguishes parked questions from an empty list", async () => {
    const { result } = await summaryWith({
      agenda: 0,
      needs: { question: 2, parked: 2, cards: 0 },
      applications: {},
    });
    expect(result.summary).toContain("Needs you: no active steps");
    expect(result.data).toMatchObject({
      needsYou: 0,
      needsYouWorkload: { parked: 2, activeTasks: 0 },
    });
  });

  it("includes a site setup even when every application question is parked", async () => {
    const step = {
      siteId: 32,
      label: "Design jobs",
      kind: "details" as const,
      instruction: "Add your phone number.",
      reportedAt: "2026-12-14T03:00:00.000Z",
    };
    const { result } = await summaryWith({
      agenda: 0,
      needs: { question: 2, parked: 2, cards: 0, siteProfileSteps: [step] },
      applications: {},
    });
    expect(result.summary).toContain("Needs you: 1 step");
    expect(result.summary).toContain("1 job site setup");
    expect(result.data).toMatchObject({
      needsYou: 1,
      needsYouWorkload: { parked: 2, activeTasks: 0, siteSetupSteps: 1 },
      siteProfileSteps: [step],
    });
  });

  it("counts a shared question once alongside ready and uncertain applications", async () => {
    const { result } = await summaryWith({
      agenda: 0,
      needs: { question: 5, cards: 1, blocked: 5, applicationActions: 2 },
      applications: { ready: 1, needs_you: 6 },
    });
    expect(result.summary).toContain("Needs you: 3 steps");
    expect(result.data).toMatchObject({
      needsYou: 3,
      needsYouByKind: { question: 5 },
      needsYouWorkload: { cards: 1, blocked: 5, applicationActions: 2 },
    });
  });

  it("answers overall progress in one read, including Needs you by kind and upcoming interviews and reminders", async () => {
    const { result, reads, readCommand } = await summaryWith({
      agenda: 2,
      needs: { question: 2, sign_in: 1 },
      applications: { applied: 2, interview: 1 },
    });
    expect(new Set(reads)).toEqual(
      new Set([
        "stage_counts",
        "search_status",
        "list_applications",
        "needs_you_counts",
        "list_tracker_agenda",
      ]),
    );
    expect(readCommand).toHaveBeenCalledWith("list_tracker_agenda", {
      days: 14,
      limit: 5,
    });
    expect(result.data).toMatchObject({
      needsYou: 3,
      needsYouByKind: { question: 2, sign_in: 1, captcha: 0, mfa: 0 },
      applications: { applied: 2, interview: 1 },
      upcoming: [
        { job: "Designer at Studio 1" },
        { job: "Designer at Studio 2" },
      ],
      search: { canStartSearch: true },
    });
    // Remembered answers are not waiting on the person.
    expect((result.data as { needsYou: number }).needsYou).toBe(3);
    expect(result.summary).toContain(
      "Jobs: 5 found, 1 hidden, 3 shortlisted, 1 approved, 3 applied.",
    );
    expect(result.summary).toContain("Applications: 2 Applied, 1 Interview.");
    expect(result.summary).toContain("Needs you: 3 steps.");
    expect(result.summary).toContain(
      "Interviews and reminders due in 14 days: 2.",
    );
  });

  it("says plainly when nothing is waiting and points to the full agenda when the preview is full", async () => {
    const quiet = await summaryWith({ agenda: 0, needs: {}, applications: {} });
    expect(quiet.result.summary).toContain("Applications: none yet.");
    expect(quiet.result.summary).toContain("Needs you: nothing waiting.");
    expect(quiet.result.summary).toContain(
      "Interviews and reminders due in 14 days: 0.",
    );
    const busy = await summaryWith({ agenda: 9, needs: {}, applications: {} });
    expect((busy.result.data as { upcoming: unknown[] }).upcoming).toHaveLength(
      5,
    );
    expect(busy.result.summary).toContain("5+ (list_tracker_agenda for all)");
  });

  it("describes what it covers so the model can choose it over narrower reads", () => {
    for (const covered of [
      "Overall progress",
      "applications by status",
      "Needs you steps by kind",
      "interviews and reminders",
      "Use narrower reads only for one detail",
    ])
      expect(getWorkspaceSummaryTool.description).toContain(covered);
  });
});

describe("what the model is told on ordinary questions", () => {
  it("names the overall summary before the single-detail reads in every turn's context", async () => {
    const { service } = createProfileServiceHarness();
    const context = buildContextBlock({
      snapshot: await service.read(),
      context: null,
      resultSets: [],
      plan: null,
      grants: [],
      pendingQuestions: [],
      now: "2026-10-05T12:00:00.000Z",
    });
    const line = context
      .split("\n")
      .find((entry) => entry.startsWith("Read current store state"));
    expect(line).toBeDefined();
    expect(line!.indexOf("get_workspace_summary")).toBeGreaterThan(-1);
    expect(line!.indexOf("get_workspace_summary")).toBeLessThan(
      line!.indexOf("stage_counts"),
    );
    expect(line).toContain("get_application");
  });

  it("tells the model the summary already covers today's Needs you and agenda reads, and where one application's status comes from", () => {
    expect(ASSISTANT_SYSTEM_PROMPT).toContain(
      "get_workspace_summary already includes both with overall progress",
    );
    expect(ASSISTANT_SYSTEM_PROMPT).toContain(
      "One application's status and history come from get_application",
    );
    expect(ASSISTANT_SYSTEM_PROMPT).toContain(
      "When asked to show or open a named application's details",
    );
    expect(ASSISTANT_SYSTEM_PROMPT).toContain(
      "show the application record as well as answering",
    );
    expect(openInAppTool.description).toContain("or what was sent");
    expect(ASSISTANT_SYSTEM_PROMPT).toContain(
      "Screen already names its section, point it out there without calling open_in_app",
    );
    expect(openInAppTool.description).toContain("without reopening the section");
    expect(ASSISTANT_SYSTEM_PROMPT).toContain(
      "Questions (counts, values, status, yes/no, 'how do I', why, advice, 'what's on/which/list') get text only.",
    );
  });

  it("open_in_app reads as a destination tool, not the way to answer a status question", () => {
    expect(openInAppTool.description).toContain("when asked to see it");
    expect(openInAppTool.description).toContain(
      "Status and count questions are answered from reads, in place.",
    );
    expect(openInAppTool.description).not.toContain("for tracker details");
    expect(openInAppTool.description).toContain(
      "Always call on explicit destination requests",
    );
  });
});

describe("tool discovery for these questions", () => {
  const tracker = assistantCommandTools<
    typeof TRACKER_COMMANDS,
    TrackerCommandOutputs
  >(TRACKER_COMMANDS, () => Promise.reject(new Error("not run")), {
    group: "tracking",
  });

  it("offers the summary and navigation on Home without load_tools, and keeps the tracker group out of the first schemas", () => {
    const names = buildAssistantToolCatalog({
      commands: tracker,
      mode: "grouped",
      browserAvailable: false,
      screen: "home",
    }).map((tool) => tool.name);
    expect(names).toEqual(
      expect.arrayContaining([
        "get_workspace_summary",
        "open_in_app",
        "load_tools",
      ]),
    );
    expect(names).not.toContain("get_application");
    expect(names).not.toContain("set_status");
  });

  it("loads only get_application when named, instead of the whole tracking group", async () => {
    const loaded: string[] = [];
    const catalog = buildAssistantToolCatalog({
      commands: tracker,
      mode: "grouped",
      browserAvailable: false,
      screen: "home",
      onLoadToolNames: (names) => loaded.push(...names),
    });
    const loadTools = catalog.find((tool) => tool.name === "load_tools")!;
    const result = await loadTools.execute(
      { groups: [], names: ["get_application"] },
      {} as AssistantToolContext,
    );
    expect(loaded).toEqual(["get_application"]);
    expect(result.summary).toBe("Now callable: get_application.");
    expect(
      buildAssistantToolCatalog({
        commands: tracker,
        mode: "grouped",
        browserAvailable: false,
        screen: "home",
        loadedToolNames: loaded,
      })
        .map((tool) => tool.name)
        .filter((name) => name in TRACKER_COMMANDS),
    ).toEqual(["get_application"]);
  });
});
