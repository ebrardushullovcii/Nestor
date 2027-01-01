import type { IpcMainInvokeEvent } from "electron";
import { beforeAll, describe, expect, it, vi } from "vitest";

import {
  ApplicationAuthorityEnvelopeSchema,
  ApplicationAuthorityReadinessSchema,
  SubmissionOutcomeRecordSchema,
  type SubmissionOutcomeResolutionInput,
} from "@nestor/contracts";
import type { JobFinderApplicationAuthorityService } from "../services/job-finder";
import { createJobFinderAuthorityOperations } from "./job-finder-authority";

const storeMocks = vi.hoisted(() => ({
  getApplication: vi.fn(),
  getSubmissionReceipt: vi.fn(),
  getSubmissionIdempotencyRecord: vi.fn(),
  resolveSubmissionOutcome:
    vi.fn<(input: SubmissionOutcomeResolutionInput) => Promise<unknown>>(),
  sendPrepared: vi.fn(),
  reportSendByPerson: vi.fn(),
  ownSendReport: vi.fn(),
  undoOwnSendReport: vi.fn(),
}));
vi.mock("electron", () => ({
  shell: { openExternal: vi.fn(), openPath: vi.fn(), showItemInFolder: vi.fn() },
}));
vi.mock("../services/job-finder/applications/application-store", () => ({
  getApplicationStore: () => ({
    getApplication: storeMocks.getApplication,
    getSubmissionReceipt: storeMocks.getSubmissionReceipt,
    ownSendReport: storeMocks.ownSendReport,
    undoOwnSendReport: storeMocks.undoOwnSendReport,
  }),
}));
vi.mock("../services/send-guards", () => ({
  getSendGuards: () => ({
    getSubmissionIdempotencyRecord: storeMocks.getSubmissionIdempotencyRecord,
    resolveSubmissionOutcome: storeMocks.resolveSubmissionOutcome,
  }),
}));
vi.mock("../services/applications", () => ({
  getApplicationService: () => ({
    sendPrepared: storeMocks.sendPrepared,
    reportSendByPerson: storeMocks.reportSendByPerson,
  }),
}));
import { executeApplicationStoreCommand } from "./application-store";

function createHarness() {
  const service = {
    getReadiness: vi.fn(),
    approveCurrentAnswers: vi.fn(),
    list: vi.fn(() => Promise.resolve([])),
    get: vi.fn(() => Promise.resolve(null)),
    create: vi.fn(),
    update: vi.fn(),
    replaceUsed: vi.fn(),
    revoke: vi.fn(),
    resolveSubmissionOutcome: vi.fn(),
  } satisfies JobFinderApplicationAuthorityService;
  const handlers = createJobFinderAuthorityOperations({ service });
  return { handlers, service };
}

describe("Job Finder authority IPC routes", () => {
  // A route loads the application service on first use. Reading its source
  // takes seconds on a cold run and is no part of what a test times.
  beforeAll(() => import("@nestor/job-finder/applications"), 60_000);

  it.each(["pay_only", "stale_revision", "changed_send_scope"] as const)(
    "pay changes through the authority editor never replace sending permission: %s",
    async (scenario) => {
      const { handlers, service } = createHarness();
      const policy = {
        mode: "prepare_only" as const,
        scope: { campaignId: null, jobIds: [] },
        maxApplicationsPerRun: 10,
        intermediateMutationsAuthorized: false,
        allowedResumeSha256: [],
        allowedOrigins: ["https://synthetic.example.test"],
        expiresAt: null,
      };
      const current = ApplicationAuthorityEnvelopeSchema.parse({
        ...policy,
        id: "authority_used",
        status: "active",
        revision: 1,
        createdAt: "2026-10-04T09:00:00.000Z",
        revokedAt: null,
        decisionPolicy: null,
      });
      const input = {
        ...policy,
        id: current.id,
        expectedRevision: scenario === "stale_revision" ? 2 : 1,
        preApprovedAttestationKinds: [],
        salaryDisclosure: "answer_from_profile" as const,
        ...(scenario === "changed_send_scope"
          ? { scope: { campaignId: null, jobIds: ["another_job"] } }
          : {}),
      };
      service.update.mockResolvedValueOnce({ status: "stale", current });
      const replacement = { ...current, id: "authority_new" };
      service.replaceUsed.mockResolvedValueOnce({
        status: "applied",
        envelope: replacement,
      });
      const result = await handlers.get(
        "job-finder:update-application-authority-envelope",
      )!({} as IpcMainInvokeEvent, input);
      expect(service.replaceUsed).not.toHaveBeenCalled();
      expect(result).toEqual({ status: "stale", current });
    },
  );

  it("exposes readiness and only accepts the literal current-answer approval", async () => {
    const { handlers, service } = createHarness();
    const readiness = ApplicationAuthorityReadinessSchema.parse({
      generatedAt: "2026-08-28T10:00:00.000Z",
      executionCapability: "prepare_only",
      elevatedExecutionAvailable: false,
      answerApprovalStatus: "missing_answers",
      currentAnswers: {
        sourceProfileRevision: 1,
        digest: null,
        entryCount: 0,
        kinds: [],
        missingRequiredKinds: [],
      },
      approvedSnapshot: null,
      activeAuthority: null,
      blockers: [{ code: "no_reusable_answers", remediation: "profile" }],
    });
    service.getReadiness.mockResolvedValueOnce(readiness);
    await expect(
      handlers.get("job-finder:get-application-authority-readiness")!(
        {} as IpcMainInvokeEvent,
        {},
      ),
    ).resolves.toEqual(readiness);
    expect(service.getReadiness).toHaveBeenCalledOnce();

    service.approveCurrentAnswers.mockResolvedValueOnce({
      status: "blocked",
      snapshot: null,
      readiness,
    });
    await expect(
      handlers.get("job-finder:approve-current-application-answers")!(
        {} as IpcMainInvokeEvent,
        { expectedProfileRevision: 1, confirmedCurrentAnswers: true },
      ),
    ).resolves.toEqual({ status: "blocked", snapshot: null, readiness });
    expect(service.approveCurrentAnswers).toHaveBeenCalledWith({
      expectedProfileRevision: 1,
      confirmedCurrentAnswers: true,
    });
    await expect(
      handlers.get("job-finder:approve-current-application-answers")!(
        {} as IpcMainInvokeEvent,
        { expectedProfileRevision: 1, confirmedCurrentAnswers: false },
      ),
    ).rejects.toThrow();
  });

  it("registers only typed management channels and forwards safe list/get inputs", async () => {
    const { handlers, service } = createHarness();
    expect([...handlers.keys()]).toEqual([
      "job-finder:get-application-authority-readiness",
      "job-finder:approve-current-application-answers",
      "job-finder:list-application-authority-envelopes",
      "job-finder:get-application-authority-envelope",
      "job-finder:create-application-authority-envelope",
      "job-finder:update-application-authority-envelope",
      "job-finder:revoke-application-authority-envelope",
      "job-finder:resolve-submission-outcome",
    ]);
    expect(
      [...handlers.keys()].some((channel) => /execute|grant|arm/.test(channel)),
    ).toBe(false);

    const event = {} as IpcMainInvokeEvent;
    await handlers.get("job-finder:list-application-authority-envelopes")!(
      event,
      { status: "active" },
    );
    await handlers.get("job-finder:get-application-authority-envelope")!(
      event,
      { id: "authority_1" },
    );
    expect(service.list).toHaveBeenCalledWith({ status: "active" });
    expect(service.get).toHaveBeenCalledWith({ id: "authority_1" });
  });

  it("rejects malformed and legacy authority payloads before the service", async () => {
    const { handlers, service } = createHarness();
    const event = {} as IpcMainInvokeEvent;

    await expect(
      handlers.get("job-finder:create-application-authority-envelope")!(event, {
        mode: "prepare_only",
        scope: { campaignId: null, jobIds: [] },
        maxApplicationsPerRun: 1,
        intermediateMutationsAuthorized: false,
        allowedResumeSha256: [],
        allowedOrigins: ["https://jobs.example.com"],
        expiresAt: null,
        allowAutoSubmitOverride: true,
      }),
    ).rejects.toThrow();
    expect(service.create).not.toHaveBeenCalled();
  });

  it("rejects malformed service output instead of sending it to the renderer", async () => {
    const { handlers, service } = createHarness();
    service.revoke.mockResolvedValueOnce({
      status: "applied",
      envelope: { id: "not-a-valid-envelope" },
    } as never);

    await expect(
      handlers.get("job-finder:revoke-application-authority-envelope")!(
        {} as IpcMainInvokeEvent,
        { id: "authority_1", expectedRevision: 1 },
      ),
    ).rejects.toThrow();
  });

  it("accepts only the redacted operator-verification command", async () => {
    const { handlers, service } = createHarness();
    service.resolveSubmissionOutcome.mockResolvedValueOnce({
      status: "missing",
      outcome: null,
      idempotency: null,
    });
    const handler = handlers.get("job-finder:resolve-submission-outcome")!;
    const event = {} as IpcMainInvokeEvent;

    await expect(
      handler(event, {
        uncertainOutcomeId: "outcome_uncertain",
        resolution: "submitted",
        confirmedByPerson: true,
      }),
    ).resolves.toEqual({
      status: "missing",
      outcome: null,
      idempotency: null,
    });
    expect(service.resolveSubmissionOutcome).toHaveBeenCalledWith({
      uncertainOutcomeId: "outcome_uncertain",
      resolution: "submitted",
      confirmedByPerson: true,
    });

    await expect(
      handler(event, {
        uncertainOutcomeId: "outcome_uncertain",
        resolution: "submitted",
        confirmedByPerson: true,
        evidence: [{ summary: "renderer forged evidence" }],
      }),
    ).rejects.toThrow();
  });

  it("reopen-confirmed-send appends an uncertain revision of the confirmed call and never sends", async () => {
    const at = "2026-12-05T10:00:00.000Z";
    const confirmed = SubmissionOutcomeRecordSchema.parse({
      id: "confirmed_7",
      preflightId: "pre_7",
      idempotencyKey: "send_7",
      authorityEnvelopeId: "application_7",
      authorityRevision: 1,
      runId: "application_run_7",
      jobId: "70",
      resultId: "application_7_attempt_1",
      applicationRecordId: "application_7",
      outcome: "submitted",
      attemptedAt: at,
      verifiedAt: at,
      evidence: [
        {
          id: "ev_7",
          kind: "employer_site_state",
          observedAt: at,
          destination: { origin: "https://replica.test", safePath: "/jobs/7" },
          artifactRefId: null,
          summary: "Application scheduled. Undo · 5:00",
        },
      ],
      retry: { eligible: false, blockReason: "submission_confirmed" },
    });
    storeMocks.getApplication.mockReturnValue({
      id: 7,
      jobId: 70,
      state: "submitted",
      attempt: 1,
    });
    storeMocks.getSubmissionReceipt.mockReturnValue(confirmed);
    storeMocks.getSubmissionIdempotencyRecord.mockResolvedValue({
      idempotencyKey: "send_7",
      outcomeId: "confirmed_7",
      revision: 1,
    });
    storeMocks.resolveSubmissionOutcome.mockImplementation((input) =>
      Promise.resolve({ status: "recorded", outcome: input.outcome }),
    );

    const result = (await executeApplicationStoreCommand(
      "reopen-confirmed-send",
      { id: 7, note: "Only said scheduled" },
    )) as { reopened: boolean; outcome?: { outcome: string } };
    expect(result).toMatchObject({
      reopened: true,
      outcome: { outcome: "outcome_uncertain" },
    });
    const [call] = storeMocks.resolveSubmissionOutcome.mock.calls[0]!;
    expect(call).toMatchObject({
      expectedOutcomeId: "confirmed_7",
      expectedIdempotencyRevision: 1,
      outcome: {
        idempotencyKey: "send_7",
        outcome: "outcome_uncertain",
        verifiedAt: null,
        browserAction: { reason: "reopened_for_check" },
      },
    });
    expect(call.outcome.evidence[0]!.summary).toContain("Only said scheduled");
    expect(storeMocks.sendPrepared).not.toHaveBeenCalled();
    expect(storeMocks.reportSendByPerson).not.toHaveBeenCalled();

    storeMocks.getApplication.mockReturnValue({
      id: 7,
      jobId: 70,
      state: "uncertain",
      attempt: 1,
    });
    expect(
      await executeApplicationStoreCommand("reopen-confirmed-send", { id: 7 }),
    ).toEqual({ reopened: false, reason: "not_confirmed" });
    expect(storeMocks.resolveSubmissionOutcome).toHaveBeenCalledTimes(1);
  });

  it("undo-own-send-report only corrects the person's own report: no send, no ledger write, no work started", async () => {
    storeMocks.sendPrepared.mockClear();
    storeMocks.reportSendByPerson.mockClear();
    storeMocks.resolveSubmissionOutcome.mockClear();
    storeMocks.ownSendReport.mockReturnValue({ undoable: true });
    storeMocks.undoOwnSendReport.mockReturnValue({ undone: true });

    expect(
      await executeApplicationStoreCommand("own-send-report", { id: 7 }),
    ).toEqual({ undoable: true });
    expect(
      await executeApplicationStoreCommand("undo-own-send-report", { id: 7 }),
    ).toEqual({ undone: true });
    expect(storeMocks.undoOwnSendReport).toHaveBeenCalledExactlyOnceWith(7);
    // The store's own record is all it touches: the send guards, the
    // application service and its runtime are never reached.
    expect(storeMocks.resolveSubmissionOutcome).not.toHaveBeenCalled();
    expect(storeMocks.sendPrepared).not.toHaveBeenCalled();
    expect(storeMocks.reportSendByPerson).not.toHaveBeenCalled();

    storeMocks.undoOwnSendReport.mockReturnValue({
      undone: false,
      reason: "employer_replied",
    });
    expect(
      await executeApplicationStoreCommand("undo-own-send-report", { id: 7 }),
    ).toEqual({ undone: false, reason: "employer_replied" });
    // Nothing but the application's id reaches the store.
    await expect(
      executeApplicationStoreCommand("undo-own-send-report", {
        id: 7,
        sent: false,
      }),
    ).rejects.toThrow();
    expect(storeMocks.undoOwnSendReport).toHaveBeenCalledTimes(2);
  });
});
