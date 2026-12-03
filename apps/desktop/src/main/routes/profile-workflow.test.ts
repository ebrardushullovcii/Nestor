import { EventEmitter } from "node:events";
import type { IpcMain } from "electron";
import { describe, expect, it, vi } from "vitest";
import {
  PROFILE_WORKFLOW_CHECK_SITE_CHANNEL,
  PROFILE_WORKFLOW_CANCEL_SITE_CHECK_CHANNEL,
  ProfileWorkflowCheckSiteInputSchema,
  ProfileWorkflowCommandSchema,
  type SourceInstructionArtifact,
  type SourceDebugRunRecord,
} from "@nestor/contracts";

vi.mock("../services/job-store", () => ({ getJobStore: vi.fn() }));
vi.mock("../services/job-finder/runtime", () => ({
  startJobFinderRuntime: vi.fn(),
}));
vi.mock("./profile-workflow-requests", () => ({
  checkSiteForRequest: vi.fn(),
}));
const { checkSiteForRequest } = await import("./profile-workflow-requests");
const {
  describeResumeImport,
  describeSiteCheck,
  siteCheckOutcome,
  registerProfileWorkflowRoutes,
} = await import("./profile-workflow");

const run = (state: string, extra: object = {}) =>
  ({
    id: `run_${state}`,
    targetId: "7",
    state,
    updatedAt: "2026-10-26T12:00:00.000Z",
    finalSummary: null,
    manualPrerequisiteSummary: null,
    phaseSummaries: [],
    ...extra,
  }) as unknown as SourceDebugRunRecord;

describe("profile workflow commands", () => {
  it("accepts only the listed commands, each with its own input", () => {
    expect(
      ProfileWorkflowCommandSchema.safeParse({ type: "read" }).success,
    ).toBe(true);
    for (const command of [
      { type: "save_profile", profile: {} },
      { type: "read", extra: true },
      { type: "save_setup_state", state: { status: "done" } },
      { type: "apply_review_action", input: { reviewItemId: "x" } },
      {},
      null,
    ])
      expect(ProfileWorkflowCommandSchema.safeParse(command).success).toBe(
        false,
      );
    expect(
      ProfileWorkflowCheckSiteInputSchema.safeParse({
        targetId: "7",
        requestId: "r",
        extra: 1,
      }).success,
    ).toBe(false);
  });
});

describe("siteCheckOutcome", () => {
  const completed = run("completed", { instructionArtifactId: "new" });
  const artifact = (
    status: SourceInstructionArtifact["status"],
    basedOnRunId = completed.id,
  ) => ({ id: "new", status, basedOnRunId }) as SourceInstructionArtifact;

  it("uses the instruction saved by the current run", () => {
    expect(siteCheckOutcome(completed, [artifact("validated")])).toBe(
      "validated",
    );
    expect(siteCheckOutcome(completed, [artifact("draft")])).toBe("draft");
    expect(siteCheckOutcome(completed, [artifact("validated", "older")])).toBe(
      "skipped",
    );
  });

  it("reports manual steps, recorded failures, and cancellations distinctly", () => {
    expect(siteCheckOutcome(run("paused_manual"), [])).toBe("blocked");
    expect(
      siteCheckOutcome(
        run("failed", {
          phaseSummaries: [{ completionMode: "blocked_site_protection" }],
        }),
        [],
      ),
    ).toBe("blocked");
    expect(siteCheckOutcome(run("failed"), [])).toBe("failed");
    expect(siteCheckOutcome(run("cancelled"), [])).toBe("skipped");
  });

  it("counts a failed replay that saved a draft as failed", () => {
    const failed = run("failed", { instructionArtifactId: "new" });
    expect(siteCheckOutcome(failed, [artifact("draft", failed.id)])).toBe(
      "failed",
    );
    expect(
      siteCheckOutcome(completed, [
        {
          ...artifact("draft"),
          verification: {
            outcome: "failed",
          } as SourceInstructionArtifact["verification"],
        },
      ]),
    ).toBe("failed");
  });

  it.each(["cancelled", "interrupted"])(
    "counts a %s check as skipped even with saved guidance",
    (state) => {
      const stopped = run(state, { instructionArtifactId: "new" });
      expect(
        siteCheckOutcome(stopped, [artifact("validated", stopped.id)]),
      ).toBe("skipped");
    },
  );
});

describe("describeSiteCheck", () => {
  it.each([
    [null, "The site check finished without saving reusable guidance."],
    [run("idle"), "Checking this site now."],
    [run("running"), "Still checking this site."],
    [
      run("paused_manual", { manualPrerequisiteSummary: "Sign in first." }),
      "Sign in first.",
    ],
    [
      run("failed", { finalSummary: "Blocked by a sign-in." }),
      "Blocked by a sign-in.",
    ],
    [run("cancelled"), "The site check was cancelled before it could finish."],
    [run("completed", { finalSummary: "Saved guidance." }), "Saved guidance."],
  ])("%#", (checked, sentence) => {
    expect(describeSiteCheck(checked)).toBe(sentence);
  });
});

describe("describeResumeImport", () => {
  const imported = (extractionStatus: string, errorMessage?: string) =>
    ({
      profile: { baseResume: { fileName: "cv.pdf", extractionStatus } },
      latestResumeImportRun: errorMessage ? { errorMessage } : null,
    }) as unknown as Parameters<typeof describeResumeImport>[0];

  it("only a ready import claims extracted details", () => {
    expect(describeResumeImport(imported("ready"))).toContain(
      "Review the extracted details",
    );
    expect(describeResumeImport(imported("needs_text"))).toContain(
      "no text could be read",
    );
    expect(describeResumeImport(imported("failed", "It broke."))).toBe(
      "It broke.",
    );
    expect(describeResumeImport(imported("not_started"))).toContain(
      "not been extracted yet",
    );
  });
});

it.each([
  { windowMatches: true, requestId: "current", cancelled: true },
  { windowMatches: false, requestId: "current", cancelled: false },
  { windowMatches: true, requestId: "older", cancelled: false },
])(
  "routes an early Stop by sender and request id: %j",
  async ({ windowMatches, requestId, cancelled }) => {
    const handlers = new Map<
      string,
      (event: unknown, payload: unknown) => Promise<unknown>
    >();
    const ipc = Object.assign(new EventEmitter(), {
      handle: (
        key: string,
        handler: (event: unknown, payload: unknown) => Promise<unknown>,
      ) => handlers.set(key, handler),
    });
    registerProfileWorkflowRoutes(ipc as unknown as IpcMain);
    const event = { sender: {} };
    vi.mocked(checkSiteForRequest).mockRejectedValueOnce(
      new Error("check ended"),
    );
    const checking = handlers.get(PROFILE_WORKFLOW_CHECK_SITE_CHANNEL)!(event, {
      targetId: "7",
      requestId: "current",
    });
    ipc.emit(
      PROFILE_WORKFLOW_CANCEL_SITE_CHECK_CHANNEL,
      windowMatches ? event : { sender: {} },
      requestId,
    );
    await expect(checking).rejects.toThrow("check ended");
    expect(vi.mocked(checkSiteForRequest).mock.lastCall?.[2].aborted).toBe(
      cancelled,
    );
    expect(ipc.listenerCount(PROFILE_WORKFLOW_CANCEL_SITE_CHECK_CHANNEL)).toBe(
      0,
    );
  },
);
