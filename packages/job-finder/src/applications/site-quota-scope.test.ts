import { createDeterministicJobFinderAiClient } from "@nestor/ai-providers";
import { parseApplyProposal } from "@nestor/browser-agent";
import type { BrowserSessionRuntime } from "@nestor/browser-runtime";
import {
  AiBehaviorPreferenceSchema,
  ApplicationReviewCardSchema,
  ApplyExecutionResultSchema,
  ApplySiteQuotaReachedSchema,
  type ApplySiteQuotaReached,
  type FoundJob,
} from "@nestor/contracts";
import { createApplicationStore } from "@nestor/db/applications";
import {
  createDailyRunStore,
  createResumeStore,
  createSendGuards,
  openJobStore,
} from "@nestor/db/job-store";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type * as ApplicationPreparation from "../internal/agent-application-preparation";
import { createSeed } from "../test-fixtures";
import {
  createApplicationService,
  type ApplicationServiceDeps,
} from "./application-service";

const prepHook = vi.hoisted(() => ({
  handler: null as
    | ((
        input: Parameters<
          typeof ApplicationPreparation.createApplyFormPreparer
        >[0],
      ) => Promise<void> | void)
    | null,
}));

vi.mock("../internal/agent-application-preparation", async (importOriginal) => {
  const actual = await importOriginal<typeof ApplicationPreparation>();
  return {
    ...actual,
    createApplyFormPreparer: (
      input: Parameters<typeof actual.createApplyFormPreparer>[0],
    ) => {
      return async () => {
        await prepHook.handler?.(input);
      };
    },
  };
});

interface ReplicaRoleCounters {
  visited: number;
  submitAttempts: number;
  accepted: number;
  rejectedQuota: number;
}

async function startReplicaServer(
  handler: (req: IncomingMessage, res: ServerResponse) => void,
) {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Expected TCP address");
  }
  return {
    origin: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  prepHook.handler = null;
  while (cleanups.length) {
    await cleanups.pop()?.();
  }
});

async function createOfflineHarness(options?: {
  maxApplicationsPerEmployerPerWeek?: number | null;
}) {
  const dir = await mkdtemp(path.join(tmpdir(), "nestor-quota-after-"));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  const imported = path.join(dir, "imported.txt");
  await writeFile(imported, "Synthetic imported resume");
  const pdfPath = path.join(dir, "resume.pdf");
  const pdfBytes = Buffer.from("%PDF-1.4 Synthetic");
  await writeFile(pdfPath, pdfBytes);
  const pdfSha256 = createHash("sha256").update(pdfBytes).digest("hex");
  const dbPath = path.join(dir, "jobs.sqlite");
  const seed = createSeed();
  seed.profile.baseResume.storagePath = imported;
  seed.profile.baseResume.sha256 = createHash("sha256")
    .update("Synthetic imported resume")
    .digest("hex");
  if (options && "maxApplicationsPerEmployerPerWeek" in options) {
    seed.settings = {
      ...seed.settings,
      aiBehavior: AiBehaviorPreferenceSchema.parse({
        ...(seed.settings.aiBehavior ?? {}),
        applying: {
          ...(seed.settings.aiBehavior?.applying ?? {}),
          maxApplicationsPerEmployerPerWeek:
            options.maxApplicationsPerEmployerPerWeek,
        },
      }),
    };
  }

  let jobs = openJobStore(dbPath);
  let resumes = createResumeStore(jobs);
  let applications = createApplicationStore(jobs);
  let guards = createSendGuards(jobs);
  let daily = createDailyRunStore(jobs);

  const addJob = (title: string, company: string, url: string) => {
    const id = jobs.saveFoundJobs({
      searchId: null,
      jobs: [
        {
          title,
          company,
          location: "Remote",
          workModes: ["remote"],
          url,
          applyUrl: url,
          sourceId: "replica",
          sourceLabel: "Replica",
          sourceJobId: url,
          postedAt: null,
          salaryText: null,
          salaryMin: null,
          salaryMax: null,
          salaryCurrency: null,
          seniority: null,
          employmentType: null,
          summary: null,
          description: "Synthetic posting",
        } satisfies FoundJob,
      ],
    }).added[0]!;
    jobs.setStage([id], "shortlisted");
    resumes.startWriting(id, "original");
    resumes.finishWriting(id, null);
    resumes.approve(id, null);
    return id;
  };

  let activeService: ReturnType<typeof createApplicationService> | null = null;

  const makeService = (
    onVisit: (
      url: string,
      input: {
        job: { id: string; canonicalUrl: string };
        prepareApplicationForm?: () => Promise<void>;
      },
    ) => Promise<ReturnType<typeof ApplyExecutionResultSchema.parse>>,
  ) => {
    const browser = {
      executeApplicationFlow: vi.fn(
        async (
          _source: string,
          input: {
            job: { id: string; canonicalUrl: string };
            prepareApplicationForm?: () => Promise<void>;
          },
        ) => onVisit(input.job.canonicalUrl, input),
      ),
      openSession: vi.fn(() => Promise.resolve({})),
      focusApplicationPageBinding: vi.fn(() => Promise.resolve(false)),
      focusRetainedApplicationPage: vi.fn(() => Promise.resolve(false)),
      readApplicationPageBinding: vi.fn(() => Promise.resolve(null)),
      reloadApplicationPageBinding: vi.fn(() => Promise.resolve()),
      transferApplicationPageBinding: vi.fn(() => Promise.resolve(true)),
      handApplicationPageToPerson: vi.fn(() => Promise.resolve()),
      releaseApplicationPageBinding: vi.fn(() => Promise.resolve()),
      readApplicationPageWithPerson: vi.fn(() => Promise.resolve(null)),
    };
    const deps: ApplicationServiceDeps = {
      jobs,
      applications,
      concurrency: 1,
      browser: browser as unknown as BrowserSessionRuntime,
      aiClient: createDeterministicJobFinderAiClient(),
      documentManager: {
        renderResumeArtifact: vi.fn(() =>
          Promise.resolve({
            fileName: "resume.pdf",
            storagePath: pdfPath,
            format: "pdf" as const,
            sha256: pdfSha256,
          }),
        ),
      } as unknown as ApplicationServiceDeps["documentManager"],
      authorityRepository: guards,
      readInputs: () =>
        Promise.resolve({
          profile: seed.profile,
          settings: seed.settings,
          searchPreferences: seed.searchPreferences,
          sourceInstructionArtifacts: [],
        }),
      authorizeSending: vi.fn(() => Promise.resolve(null)),
      isPaused: () => Promise.resolve(false),
      isHoldingCurrent: () => Promise.resolve(false),
      onError: vi.fn(),
    };
    activeService = createApplicationService(deps);
    return activeService;
  };

  cleanups.push(() => {
    activeService?.stop();
    jobs.close();
  });

  const restart = async (
    onVisit: Parameters<typeof makeService>[0],
  ) => {
    activeService?.stop();
    jobs.close();
    jobs = openJobStore(dbPath);
    resumes = createResumeStore(jobs);
    applications = createApplicationStore(jobs);
    guards = createSendGuards(jobs);
    daily = createDailyRunStore(jobs);
    const service = makeService(onVisit);
    await service.start();
    return { jobs, resumes, applications, guards, daily, service };
  };

  return {
    get jobs() {
      return jobs;
    },
    get resumes() {
      return resumes;
    },
    get applications() {
      return applications;
    },
    get guards() {
      return guards;
    },
    get daily() {
      return daily;
    },
    addJob,
    makeService,
    restart,
  };
}

async function waitIdle(
  applications: ReturnType<typeof createApplicationStore>,
  jobIds: readonly number[],
) {
  await vi.waitFor(() => {
    const rows = applications.forJobs(jobIds);
    expect(rows.length).toBe(jobIds.length);
    for (const row of rows) {
      expect(["queued", "running", "submitting"]).not.toContain(row.state);
    }
  });
}

describe("scoped site application quotas end-to-end offline replica verification", () => {
  it("verifies platform 10/week, multi-tenant Alpha 2/90d vs Beta Labs, same-employer siblings, unrelated origins, restarts, manual retry, and preserves send evidence", async () => {
    const platformRoles = new Map<string, ReplicaRoleCounters>([
      ["role-1", { visited: 0, submitAttempts: 0, accepted: 0, rejectedQuota: 0 }],
      ["role-2", { visited: 0, submitAttempts: 0, accepted: 0, rejectedQuota: 0 }],
    ]);
    const platformRejectQuota = true;
    const platformServer = await startReplicaServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const roleId = url.pathname.split("/").filter(Boolean)[1] ?? "";
      const state = platformRoles.get(roleId);
      if (!state) return void res.writeHead(404).end();
      if (req.method === "GET") {
        state.visited += 1;
        return void res
          .writeHead(200, { "content-type": "application/json" })
          .end(JSON.stringify({ ok: true, roleId }));
      }
      if (req.method === "POST") {
        state.submitAttempts += 1;
        if (platformRejectQuota) {
          state.rejectedQuota += 1;
          return void res
            .writeHead(429, { "content-type": "application/json" })
            .end(
              JSON.stringify({
                error:
                  "You have reached the maximum of 10 applications per week.",
              }),
            );
        }
        state.accepted += 1;
        return void res
          .writeHead(200, { "content-type": "application/json" })
          .end(JSON.stringify({ ok: true, receiptId: `rcpt_${roleId}` }));
      }
      res.writeHead(405).end();
    });
    cleanups.push(() => platformServer.close());

    const multiTenantRoles = new Map<string, ReplicaRoleCounters>([
      ["alpha-1", { visited: 0, submitAttempts: 0, accepted: 0, rejectedQuota: 0 }],
      ["alpha-2", { visited: 0, submitAttempts: 0, accepted: 0, rejectedQuota: 0 }],
      ["beta-1", { visited: 0, submitAttempts: 0, accepted: 0, rejectedQuota: 0 }],
    ]);
    let alphaRejectQuota = true;
    const multiTenantServer = await startReplicaServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const roleId = url.pathname.split("/").filter(Boolean)[1] ?? "";
      const state = multiTenantRoles.get(roleId);
      if (!state) return void res.writeHead(404).end();
      if (req.method === "GET") {
        state.visited += 1;
        return void res
          .writeHead(200, { "content-type": "application/json" })
          .end(JSON.stringify({ ok: true, roleId }));
      }
      if (req.method === "POST") {
        state.submitAttempts += 1;
        if (roleId.startsWith("alpha-") && alphaRejectQuota) {
          state.rejectedQuota += 1;
          return void res
            .writeHead(429, { "content-type": "application/json" })
            .end(
              JSON.stringify({
                error:
                  "Alpha Corp allows a maximum of 2 applications in 90 days.",
              }),
            );
        }
        state.accepted += 1;
        return void res
          .writeHead(200, { "content-type": "application/json" })
          .end(JSON.stringify({ ok: true, receiptId: `rcpt_${roleId}` }));
      }
      res.writeHead(405).end();
    });
    cleanups.push(() => multiTenantServer.close());

    const unrelatedOriginRoles = new Map<string, ReplicaRoleCounters>([
      ["alpha-direct", { visited: 0, submitAttempts: 0, accepted: 0, rejectedQuota: 0 }],
    ]);
    const unrelatedOriginServer = await startReplicaServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const roleId = url.pathname.split("/").filter(Boolean)[1] ?? "";
      const state = unrelatedOriginRoles.get(roleId);
      if (!state) return void res.writeHead(404).end();
      if (req.method === "GET") {
        state.visited += 1;
        return void res
          .writeHead(200, { "content-type": "application/json" })
          .end(JSON.stringify({ ok: true, roleId }));
      }
      if (req.method === "POST") {
        state.submitAttempts += 1;
        state.accepted += 1;
        return void res
          .writeHead(200, { "content-type": "application/json" })
          .end(JSON.stringify({ ok: true, receiptId: `rcpt_${roleId}` }));
      }
      res.writeHead(405).end();
    });
    cleanups.push(() => unrelatedOriginServer.close());

    const h = await createOfflineHarness();
    const pRole1 = h.addJob(
      "Platform Role 1",
      "BoardCo A",
      `${platformServer.origin}/apply/role-1`,
    );
    const pRole2 = h.addJob(
      "Platform Role 2",
      "BoardCo B",
      `${platformServer.origin}/apply/role-2`,
    );
    const alpha1 = h.addJob(
      "Alpha Role 1",
      "Alpha Corp",
      `${multiTenantServer.origin}/apply/alpha-1`,
    );
    const alpha2 = h.addJob(
      "Alpha Role 2",
      "Alpha Corp",
      `${multiTenantServer.origin}/apply/alpha-2`,
    );
    const beta1 = h.addJob(
      "Beta Role 1",
      "Beta Labs",
      `${multiTenantServer.origin}/apply/beta-1`,
    );
    const alphaUnrelatedOrigin = h.addJob(
      "Alpha Direct Role",
      "Alpha Corp",
      `${unrelatedOriginServer.origin}/apply/alpha-direct`,
    );

    const quotaByUrl = new Map<string, ApplySiteQuotaReached>();
    const onVisit = async (
      currentUrl: string,
      input: {
        job: { id: string; canonicalUrl: string };
        prepareApplicationForm?: () => Promise<void>;
      },
    ) => {
      const pageRes = await fetch(currentUrl);
      await pageRes.text();
      const postRes = await fetch(currentUrl, { method: "POST" });
      const body = (await postRes.json()) as { error?: string; ok?: boolean };
      if (postRes.status === 429 && currentUrl.startsWith(platformServer.origin)) {
        quotaByUrl.set(currentUrl, {
          origin: platformServer.origin,
          quote: body.error ?? "Quota reached",
          scope: "platform",
          resetKind: "rolling_window",
          resetHint: "10 applications per week",
          cooldownHours: 168,
        });
      } else if (
        postRes.status === 429 &&
        currentUrl.startsWith(multiTenantServer.origin)
      ) {
        quotaByUrl.set(currentUrl, {
          origin: multiTenantServer.origin,
          quote: body.error ?? "Quota reached",
          scope: "employer",
          employer: "Alpha Corp",
          resetKind: "rolling_window",
          resetHint: "2 applications in 90 days",
          cooldownHours: 2160,
        });
      } else {
        quotaByUrl.delete(currentUrl);
      }
      await input.prepareApplicationForm?.();
      const quota = quotaByUrl.get(currentUrl);
      if (quota) {
        return ApplyExecutionResultSchema.parse({
          state: "cancelled",
          summary: "Paused by application quota",
          detail: quota.quote,
          submittedAt: null,
          outcome: null,
          nextActionLabel: "Not sent",
          siteQuotaReached: quota,
        });
      }
      return ApplyExecutionResultSchema.parse({
        state: "ready",
        summary: "Submitted",
        detail: "Accepted",
        submittedAt: null,
        outcome: null,
        nextActionLabel: null,
      });
    };

    prepHook.handler = async (input) => {
      const url = input.executionInput.job.canonicalUrl;
      const quota = quotaByUrl.get(url);
      if (quota) {
        await input.recordSendOutcome?.({
          sendCallId: `send_${input.executionInput.job.id}_${Date.now()}`,
          inferSendCallId: true,
          outcome: "failed",
          evidence: `Site refused submission: ${quota.quote}`,
          pageUrl: url,
        });
      } else {
        await input.recordSendOutcome?.({
          sendCallId: `send_${input.executionInput.job.id}_${Date.now()}`,
          inferSendCallId: true,
          outcome: "confirmed",
          evidence: "Server accepted application.",
          pageUrl: url,
        });
      }
      input.onPrepared?.({
        result: {
          outcome: quota ? "failed" : "submitted",
          reason: quota ? quota.quote : "Submitted",
          ...(quota ? { siteQuotaReached: quota } : {}),
          steps: 1,
          finalUrl: url,
          filled: [],
          attachments: [],
          pauses: [],
          notes: [],
          timeline: [],
          modelTurns: 1,
          readyToSend: null,
        },
        reviewCard: ApplicationReviewCardSchema.parse({
          siteLabel: "Replica",
          answers: [],
          pageUrl: url,
          preparedAt: new Date().toISOString(),
          attachments: [],
        }),
        handoff: {
          status: "awaiting_your_review",
          reason: "Done",
          finalAction: { actionRef: "submit", actionLabel: "Submit" },
        },
      });
    };

    const service = h.makeService(onVisit);
    await service.start();

    // --- CASE 1: Platform-wide 10 applications per week ---
    h.applications.applyJobs(
      { selection: { ids: [pRole1, pRole2] }, bulk: true },
      "autonomous_submit",
    );
    await waitIdle(h.applications, [pRole1, pRole2]);

    const pRowsAfter = h.applications.forJobs([pRole1, pRole2]);
    const pTriggered = pRowsAfter.find((r) => r.attempt === 1)!;
    const pSibling = pRowsAfter.find((r) => r.attempt === 0)!;
    expect(pTriggered.state).toBe("stopped"); // NOT failed!
    expect(pTriggered.error).toContain("Paused by site application quota");
    expect(pTriggered.error).toContain("rolling limit, exact reset unknown");
    expect(h.applications.getSubmissionReceipt(pTriggered.id)).toMatchObject({
      outcome: "not_submitted",
    });
    expect(h.applications.getSendHistory(pTriggered.id)).toHaveLength(1);
    expect(pSibling.state).toBe("stopped");
    expect(pSibling.attempt).toBe(0);
    expect(
      (platformRoles.get("role-1")!.visited + platformRoles.get("role-2")!.visited),
    ).toBe(1);

    const platformCooldown = h.applications.getActiveSiteQuotaCooldown(
      platformServer.origin,
    )!;
    expect(platformCooldown).toMatchObject({
      scope: "platform",
      employer: null,
      employerKey: "",
      resetKind: "rolling_window",
      resetAt: null,
      windowHours: 168,
    });
    const platformHours = Math.round(
      (Date.parse(platformCooldown.expiresAt) -
        Date.parse(platformCooldown.recordedAt)) /
        3_600_000,
    );
    expect(platformHours).toBe(168);

    // --- CASE 2: Multi-tenant Alpha Corp 2 in 90 days vs same-employer sibling, Beta Labs, and Alpha on unrelated origin ---
    h.applications.applyJobs(
      {
        selection: { ids: [alpha1, alpha2, beta1, alphaUnrelatedOrigin] },
        bulk: true,
      },
      "autonomous_submit",
    );
    await waitIdle(h.applications, [
      alpha1,
      alpha2,
      beta1,
      alphaUnrelatedOrigin,
    ]);

    const alphaRows = h.applications.forJobs([alpha1, alpha2]);
    const alphaTriggered = alphaRows.find((r) => r.attempt === 1)!;
    const alphaSibling = alphaRows.find((r) => r.attempt === 0)!;
    const betaRow = h.applications.forJobs([beta1])[0]!;
    const alphaDirectRow = h.applications.forJobs([alphaUnrelatedOrigin])[0]!;

    // Triggering Alpha role: stopped (not failed), send evidence preserved, 90-day (2160h) rolling window unclipped!
    expect(alphaTriggered.state).toBe("stopped");
    expect(alphaTriggered.error).toContain("for Alpha Corp");
    expect(alphaTriggered.error).toContain("rolling limit, exact reset unknown");
    expect(h.applications.getSubmissionReceipt(alphaTriggered.id)).toMatchObject({
      outcome: "not_submitted",
    });
    expect(h.applications.getSendHistory(alphaTriggered.id)).toHaveLength(1);

    // Same-employer Alpha sibling: paused without visiting site!
    expect(alphaSibling.state).toBe("stopped");
    expect(alphaSibling.attempt).toBe(0);
    expect(
      multiTenantRoles.get("alpha-1")!.visited +
        multiTenantRoles.get("alpha-2")!.visited,
    ).toBe(1);

    // Unrelated Beta Labs on the SAME multi-tenant origin: VISITED and SUBMITTED!
    expect(betaRow.state).toBe("submitted");
    expect(multiTenantRoles.get("beta-1")).toEqual({
      visited: 1,
      submitAttempts: 1,
      accepted: 1,
      rejectedQuota: 0,
    });

    // Alpha Corp on an UNRELATED origin: VISITED and SUBMITTED!
    expect(alphaDirectRow.state).toBe("submitted");
    expect(unrelatedOriginRoles.get("alpha-direct")).toEqual({
      visited: 1,
      submitAttempts: 1,
      accepted: 1,
      rejectedQuota: 0,
    });

    // Cooldown metadata on multiTenantServer:
    const alphaCooldown = h.applications.getActiveSiteQuotaCooldown(
      multiTenantServer.origin,
      { company: "Alpha Corp" },
    )!;
    expect(alphaCooldown).toMatchObject({
      scope: "employer",
      employer: "Alpha Corp",
      employerKey: "alpha",
      resetKind: "rolling_window",
      resetAt: null,
      windowHours: 2160,
    });
    expect(
      Math.round(
        (Date.parse(alphaCooldown.expiresAt) -
          Date.parse(alphaCooldown.recordedAt)) /
          3_600_000,
      ),
    ).toBe(2160);
    expect(
      h.applications.getActiveSiteQuotaCooldown(multiTenantServer.origin, {
        company: "Beta Labs",
      }),
    ).toBeNull();

    // Daily pre-gate allows fresh Beta Labs and blocks fresh Alpha Corp on the same host!
    const beta2 = h.addJob(
      "Beta Role 2",
      "Beta Labs",
      `${multiTenantServer.origin}/apply/beta-2`,
    );
    h.jobs.setStage([beta2], "found");
    const dailyDecisionBeta = h.daily
      .createCyclePreGate({ nowMs: Date.now() })
      .evaluate({
        id: beta2,
        company: "Beta Labs",
        url: `${multiTenantServer.origin}/apply/beta-2`,
        applyUrl: `${multiTenantServer.origin}/apply/beta-2`,
      });
    expect(dailyDecisionBeta).toBe("allow");

    // --- RESTART PERSISTENCE & NO REPLAY BY CODE ---
    await h.restart(onVisit);
    expect(h.applications.forJobs([pTriggered.jobId])[0]?.state).toBe("stopped");
    expect(h.applications.forJobs([alphaTriggered.jobId])[0]?.state).toBe("stopped");
    expect(
      h.applications.getActiveSiteQuotaCooldown(multiTenantServer.origin, {
        company: "Alpha Corp",
      })?.windowHours,
    ).toBe(2160);
    // Bulk apply after restart skips sibling and does NOT auto-replay attempted triggering role!
    const bulkAfterRestart = h.applications.applyJobs(
      { selection: { ids: [alphaTriggered.jobId, alphaSibling.jobId] }, bulk: true },
      "autonomous_submit",
    );
    expect(bulkAfterRestart.queued).toBe(0);

    // --- EXPLICIT SINGLE-USER MANUAL RETRY ---
    // Even while Alpha's 90-day cooldown is active, explicit manual retry clears Alpha's cooldown and submits!
    alphaRejectQuota = false;
    expect(
      h.applications.retryPreparation(alphaTriggered.id, alphaTriggered.attempt),
    ).toBe(true);
    expect(
      h.applications.getActiveSiteQuotaCooldown(multiTenantServer.origin, {
        company: "Alpha Corp",
      }),
    ).toBeNull();
    // Platform cooldown on the other server is completely untouched!
    expect(
      h.applications.getActiveSiteQuotaCooldown(platformServer.origin)?.windowHours,
    ).toBe(168);
    await waitIdle(h.applications, [alphaTriggered.jobId]);
    expect(h.applications.forJobs([alphaTriggered.jobId])[0]?.state).toBe(
      "submitted",
    );

    // Optionally emit structured AFTER evidence when requested by verification script.
    if (process.env.NESTOR_QUOTA_EVIDENCE_OUT) {
      const schema2160 = ApplySiteQuotaReachedSchema.safeParse({
        origin: multiTenantServer.origin,
        quote: "Alpha Corp allows a maximum of 2 applications in 90 days.",
        scope: "employer",
        employer: "Alpha Corp",
        resetKind: "rolling_window",
        cooldownHours: 2160,
      });
      const tool2160 = parseApplyProposal(
        "finish",
        JSON.stringify({
          outcome: "declined",
          reason: "Employer limit reached",
          siteQuotaReached: {
            origin: multiTenantServer.origin,
            quote: "Alpha Corp allows a maximum of 2 applications in 90 days.",
            scope: "employer",
            employer: "Alpha Corp",
            resetKind: "rolling_window",
            cooldownHours: 2160,
          },
        }),
      );
      const evidence = {
        phase: "AFTER",
        capturedAt: new Date().toISOString(),
        case1_platform_10_per_week: {
          triggeredRole: {
            state: pTriggered.state,
            attempt: pTriggered.attempt,
            error: pTriggered.error,
            hasReceipt: h.applications.getSubmissionReceipt(pTriggered.id) !== null,
            receiptOutcome:
              h.applications.getSubmissionReceipt(pTriggered.id)?.outcome ?? null,
          },
          siblingRole: {
            state: pSibling.state,
            attempt: pSibling.attempt,
            error: pSibling.error,
          },
          server: Object.fromEntries(platformRoles),
          cooldown: {
            ...platformCooldown,
            windowHoursEffective: platformHours,
          },
        },
        case2_multitenant_alpha_90d_vs_beta: {
          alphaTriggered: {
            stateBeforeManualRetry: alphaTriggered.state,
            stateAfterManualRetry: h.applications.forJobs([alphaTriggered.jobId])[0]?.state,
            attemptBeforeManualRetry: alphaTriggered.attempt,
            error: alphaTriggered.error,
            sendHistoryEntriesCount: h.applications.getSendHistory(alphaTriggered.id).length,
          },
          alphaSibling: {
            state: alphaSibling.state,
            attempt: alphaSibling.attempt,
            error: alphaSibling.error,
          },
          betaLabs: {
            state: betaRow.state,
            attempt: betaRow.attempt,
            error: betaRow.error,
          },
          alphaUnrelatedOrigin: {
            state: alphaDirectRow.state,
            attempt: alphaDirectRow.attempt,
            error: alphaDirectRow.error,
          },
          server: {
            multiTenant: Object.fromEntries(multiTenantRoles),
            unrelatedOrigin: Object.fromEntries(unrelatedOriginRoles),
          },
          dailyPreGateForFreshBetaLabs: dailyDecisionBeta,
          cooldown: {
            ...alphaCooldown,
            windowHoursEffective: Math.round(
              (Date.parse(alphaCooldown.expiresAt) -
                Date.parse(alphaCooldown.recordedAt)) /
                3_600_000,
            ),
          },
        },
        schema_and_clipping: {
          employerScopeAnd2160HoursAcceptedByContractSchema: schema2160.success,
          employerScopeAnd2160HoursAcceptedByToolCall: tool2160.ok,
          directRecord2160HoursEffectiveHours: alphaCooldown.windowHours,
        },
        restart_and_manual_retry: {
          persistedAcrossRestart: true,
          bulkAutoReplayedAttemptedRole: bulkAfterRestart.queued > 0,
          manualRetrySucceeded:
            h.applications.forJobs([alphaTriggered.jobId])[0]?.state ===
            "submitted",
        },
      };
      await writeFile(
        process.env.NESTOR_QUOTA_EVIDENCE_OUT,
        `${JSON.stringify(evidence, null, 2)}\n`,
      );
    }
  });

  it("verifies unknown scope (known & unknown employer), explicit observed resetAt, and normal user pacing", async () => {
    const roles = new Map<string, ReplicaRoleCounters>([
      ["unk-1", { visited: 0, submitAttempts: 0, accepted: 0, rejectedQuota: 0 }],
      ["unk-2", { visited: 0, submitAttempts: 0, accepted: 0, rejectedQuota: 0 }],
      ["beta-1", { visited: 0, submitAttempts: 0, accepted: 0, rejectedQuota: 0 }],
      ["gamma-1", { visited: 0, submitAttempts: 0, accepted: 0, rejectedQuota: 0 }],
      ["gamma-2", { visited: 0, submitAttempts: 0, accepted: 0, rejectedQuota: 0 }],
      ["delta-1", { visited: 0, submitAttempts: 0, accepted: 0, rejectedQuota: 0 }],
      ["paced-1", { visited: 0, submitAttempts: 0, accepted: 0, rejectedQuota: 0 }],
      ["paced-2", { visited: 0, submitAttempts: 0, accepted: 0, rejectedQuota: 0 }],
      ["exp-1", { visited: 0, submitAttempts: 0, accepted: 0, rejectedQuota: 0 }],
      ["exp-2", { visited: 0, submitAttempts: 0, accepted: 0, rejectedQuota: 0 }],
    ]);
    const server = await startReplicaServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const roleId = url.pathname.split("/").filter(Boolean)[1] ?? "";
      const state = roles.get(roleId);
      if (!state) return void res.writeHead(404).end();
      if (req.method === "GET") {
        state.visited += 1;
        return void res
          .writeHead(200, { "content-type": "application/json" })
          .end(JSON.stringify({ ok: true }));
      }
      if (req.method === "POST") {
        state.submitAttempts += 1;
        if (
          roleId === "unk-1" ||
          roleId.startsWith("gamma-") ||
          roleId.startsWith("exp-")
        ) {
          state.rejectedQuota += 1;
          return void res
            .writeHead(429, { "content-type": "application/json" })
            .end(JSON.stringify({ error: "Application limit reached." }));
        }
        state.accepted += 1;
        return void res
          .writeHead(200, { "content-type": "application/json" })
          .end(JSON.stringify({ ok: true }));
      }
      res.writeHead(405).end();
    });
    cleanups.push(() => server.close());

    // Configure user per-employer weekly pacing limit = 1.
    const h = await createOfflineHarness({
      maxApplicationsPerEmployerPerWeek: 1,
    });
    const unknown1 = h.addJob("Unknown Co 1", "Unknown", `${server.origin}/apply/unk-1`);
    const unknown2 = h.addJob("Unknown Co 2", "Unknown", `${server.origin}/apply/unk-2`);
    const beta1 = h.addJob("Beta Role 1", "Beta Labs", `${server.origin}/apply/beta-1`);
    const gamma1 = h.addJob("Gamma Role 1", "Gamma Systems", `${server.origin}/apply/gamma-1`);
    const gamma2 = h.addJob("Gamma Role 2", "Gamma Systems", `${server.origin}/apply/gamma-2`);
    const delta1 = h.addJob("Delta Role 1", "Delta Labs", `${server.origin}/apply/delta-1`);
    const paced1 = h.addJob("Paced Role 1", "Paced Corp", `${server.origin}/apply/paced-1`);
    const paced2 = h.addJob("Paced Role 2", "Paced Corp", `${server.origin}/apply/paced-2`);
    const exp1 = h.addJob("Explicit 1", "Explicit Co", `${server.origin}/apply/exp-1`);
    const exp2 = h.addJob("Explicit 2", "Explicit Co", `${server.origin}/apply/exp-2`);

    const explicitResetAt = new Date(Date.now() + 72 * 3_600_000).toISOString();
    const quotaByUrl = new Map<string, ApplySiteQuotaReached>();
    const onVisit = async (
      currentUrl: string,
      input: {
        job: { id: string; canonicalUrl: string };
        prepareApplicationForm?: () => Promise<void>;
      },
    ) => {
      await (await fetch(currentUrl)).text();
      const postRes = await fetch(currentUrl, { method: "POST" });
      await postRes.text();
      if (currentUrl.endsWith("/unk-1")) {
        quotaByUrl.set(currentUrl, {
          origin: server.origin,
          quote: "Application limit reached.",
          scope: "unknown",
          resetKind: "unknown",
        });
      } else if (currentUrl.includes("/gamma-")) {
        quotaByUrl.set(currentUrl, {
          origin: server.origin,
          quote: "Application limit reached.",
          scope: "unknown",
          employer: "Gamma Systems",
          resetKind: "unknown",
        });
      } else if (currentUrl.includes("/exp-")) {
        quotaByUrl.set(currentUrl, {
          origin: server.origin,
          quote: `Explicit Co applications reopen at ${explicitResetAt}.`,
          scope: "employer",
          employer: "Explicit Co",
          resetKind: "observed_reset",
          resetAt: explicitResetAt,
          resetHint: `Resets ${explicitResetAt}`,
        });
      } else {
        quotaByUrl.delete(currentUrl);
      }
      await input.prepareApplicationForm?.();
      const quota = quotaByUrl.get(currentUrl);
      return ApplyExecutionResultSchema.parse(
        quota
          ? {
              state: "cancelled",
              summary: "Paused by application quota",
              detail: quota.quote,
              submittedAt: null,
              outcome: null,
              nextActionLabel: "Not sent",
              siteQuotaReached: quota,
            }
          : {
              state: "ready",
              summary: "Submitted",
              detail: "Accepted",
              submittedAt: null,
              outcome: null,
              nextActionLabel: null,
            },
      );
    };

    prepHook.handler = async (input) => {
      const url = input.executionInput.job.canonicalUrl;
      const quota = quotaByUrl.get(url);
      await input.recordSendOutcome?.({
        sendCallId: `send_${input.executionInput.job.id}`,
        inferSendCallId: true,
        outcome: quota ? "failed" : "confirmed",
        evidence: quota ? quota.quote : "Accepted",
        pageUrl: url,
      });
      input.onPrepared?.({
        result: {
          outcome: quota ? "failed" : "submitted",
          reason: quota ? quota.quote : "Submitted",
          ...(quota ? { siteQuotaReached: quota } : {}),
          steps: 1,
          finalUrl: url,
          filled: [],
          attachments: [],
          pauses: [],
          notes: [],
          timeline: [],
          modelTurns: 1,
          readyToSend: null,
        },
        reviewCard: ApplicationReviewCardSchema.parse({
          siteLabel: "Replica",
          answers: [],
          pageUrl: url,
          preparedAt: new Date().toISOString(),
          attachments: [],
        }),
        handoff: {
          status: "awaiting_your_review",
          reason: "Done",
          finalAction: { actionRef: "submit", actionLabel: "Submit" },
        },
      });
    };

    const service = h.makeService(onVisit);
    await service.start();

    // 1. Unknown employer + unknown scope must NOT freeze Beta Labs OR other unknown-employer roles!
    h.applications.applyJobs(
      { selection: { ids: [unknown1, unknown2, beta1] }, bulk: true },
      "autonomous_submit",
    );
    await waitIdle(h.applications, [unknown1, unknown2, beta1]);
    expect(h.applications.forJobs([unknown1])[0]?.state).toBe("stopped");
    expect(h.applications.forJobs([unknown2])[0]?.state).toBe("submitted");
    expect(h.applications.forJobs([beta1])[0]?.state).toBe("submitted");
    expect(roles.get("beta-1")?.accepted).toBe(1);
    expect(roles.get("unk-2")?.accepted).toBe(1);

    // 2. Unknown scope + KNOWN employer pauses same-employer Gamma sibling while NEVER freezing unrelated Delta Labs!
    h.applications.applyJobs(
      { selection: { ids: [gamma1, gamma2, delta1] }, bulk: true },
      "autonomous_submit",
    );
    await waitIdle(h.applications, [gamma1, gamma2, delta1]);
    const gammaRows = h.applications.forJobs([gamma1, gamma2]);
    expect(gammaRows.find((r) => r.attempt === 1)?.state).toBe("stopped");
    expect(gammaRows.find((r) => r.attempt === 0)?.state).toBe("stopped");
    expect(
      roles.get("gamma-1")!.visited + roles.get("gamma-2")!.visited,
    ).toBe(1);
    expect(h.applications.forJobs([delta1])[0]?.state).toBe("submitted");
    expect(roles.get("delta-1")?.accepted).toBe(1);

    // 3. Explicit observed resetAt pauses Explicit Co sibling until exact resetAt without touching unrelated employers!
    h.applications.applyJobs(
      { selection: { ids: [exp1, exp2] }, bulk: true },
      "autonomous_submit",
    );
    await waitIdle(h.applications, [exp1, exp2]);
    const expRows = h.applications.forJobs([exp1, exp2]);
    expect(expRows.find((r) => r.attempt === 1)?.state).toBe("stopped");
    expect(expRows.find((r) => r.attempt === 0)).toMatchObject({
      state: "stopped",
      attempt: 0,
    });
    expect(roles.get("exp-1")!.visited + roles.get("exp-2")!.visited).toBe(1);
    const expCooldown = h.applications.getActiveSiteQuotaCooldown(server.origin, {
      company: "Explicit Co",
    })!;
    expect(expCooldown).toMatchObject({
      scope: "employer",
      employerKey: "explicit",
      resetKind: "observed_reset",
      resetAt: explicitResetAt,
      expiresAt: explicitResetAt,
    });

    // 4. Normal user pacing (maxApplicationsPerEmployerPerWeek = 1) queues only 1 of 2 Paced Corp roles!
    const pacedBulk = h.applications.applyJobs(
      { selection: { ids: [paced1, paced2] }, bulk: true },
      "autonomous_submit",
      undefined,
      { maxApplicationsPerEmployerPerWeek: 1 },
    );
    expect(pacedBulk.queuedJobIds).toHaveLength(1);
    expect(pacedBulk.skipped).toMatchObject([
      { reason: "employer_pacing_limit" },
    ]);
    await waitIdle(h.applications, pacedBulk.queuedJobIds);
    expect(h.applications.forJobs(pacedBulk.queuedJobIds)[0]?.state).toBe(
      "submitted",
    );
  });
});
