import type * as AiProviders from "@nestor/ai-providers";
import { createDeterministicJobFinderAiClient } from "@nestor/ai-providers";
import type {
  BrowserSessionRuntime,
  ExecuteApplicationFlowInput,
} from "@nestor/browser-runtime";
import {
  ApplyExecutionResultSchema,
  type ApplyExecutionResult,
} from "@nestor/contracts";
import { createApplicationStore } from "@nestor/db/applications";
import {
  createResumeStore,
  createSendGuards,
  openJobStore,
} from "@nestor/db/job-store";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSeed } from "../test-fixtures";
import {
  createApplicationService,
  type ApplicationServiceDeps,
} from "./application-service";

type WaitObserver = (wait: AiProviders.ModelRequestWait | null) => void;

// The transport reports through this hook (see model-request-wait.test.ts);
// here only the observer Apply hands it is captured, per running flow.
const observers = vi.hoisted(() => [] as WaitObserver[]);
vi.mock("@nestor/ai-providers", async (importOriginal) => {
  const actual = await importOriginal<typeof AiProviders>();
  return {
    ...actual,
    withModelRequestWait: <T>(onChange: WaitObserver, work: () => T): T => {
      observers.push(onChange);
      return actual.withModelRequestWait(onChange, work);
    },
  };
});

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  observers.length = 0;
  while (cleanups.length) await cleanups.pop()?.();
});

async function harness() {
  const dir = await mkdtemp(path.join(tmpdir(), "nestor-model-wait-"));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  const imported = path.join(dir, "imported.txt");
  await writeFile(imported, "Synthetic imported resume");
  const pdfPath = path.join(dir, "resume.pdf");
  const pdfBytes = Buffer.from("%PDF-1.4 Synthetic");
  await writeFile(pdfPath, pdfBytes);

  const jobs = openJobStore(":memory:");
  cleanups.push(() => jobs.close());
  const resumes = createResumeStore(jobs);
  const applications = createApplicationStore(jobs);
  const seed = createSeed();
  seed.profile.baseResume.storagePath = imported;
  seed.profile.baseResume.sha256 = createHash("sha256")
    .update("Synthetic imported resume")
    .digest("hex");
  const url = "https://replica.example.test/jobs/1";
  const ids = jobs.saveFoundJobs({
    searchId: null,
    jobs: [
      {
        title: "Analyst",
        company: "Replica",
        location: "Remote",
        workModes: ["remote"],
        url,
        applyUrl: url,
        sourceId: "replica",
        sourceLabel: "Replica",
        sourceJobId: "job-1",
        postedAt: null,
        salaryText: null,
        salaryMin: null,
        salaryMax: null,
        salaryCurrency: null,
        seniority: null,
        employmentType: null,
        summary: null,
        description: "Synthetic posting",
      },
    ],
  }).added;
  jobs.setStage(ids, "shortlisted");
  resumes.startWriting(ids[0]!, "original");
  resumes.finishWriting(ids[0]!, null);
  resumes.approve(ids[0]!, null);

  const finish: Array<(result: ApplyExecutionResult) => void> = [];
  const execute = vi.fn(
    (
      _source: "target_site",
      _input: ExecuteApplicationFlowInput,
      options?: { signal?: AbortSignal },
    ) =>
      new Promise<ApplyExecutionResult>((resolve, reject) => {
        options?.signal?.addEventListener(
          "abort",
          () => reject(new DOMException("Aborted", "AbortError")),
          { once: true },
        );
        finish.push(resolve);
      }),
  );
  const browser: BrowserSessionRuntime = {
    getSessionState: vi.fn().mockResolvedValue({
      source: "target_site",
      status: "ready",
      label: "Browser ready",
      detail: "Browser ready",
      updatedAt: new Date().toISOString(),
    }),
    openSession: vi.fn(),
    closeSession: vi.fn(),
    runDiscovery: vi.fn(),
    executeEasyApply: vi.fn(),
    executeApplicationFlow: execute,
    hasApplicationPageBinding: vi.fn().mockResolvedValue(false),
    handApplicationPageToPerson: vi.fn().mockResolvedValue(undefined),
    releaseApplicationPageBinding: vi.fn().mockResolvedValue(undefined),
  };
  const service = createApplicationService({
    jobs,
    applications,
    authorityRepository: createSendGuards(jobs),
    browser,
    aiClient: createDeterministicJobFinderAiClient(),
    documentManager: {
      renderResumeArtifact: vi.fn().mockResolvedValue({
        fileName: "resume.pdf",
        storagePath: pdfPath,
        format: "pdf" as const,
        sha256: createHash("sha256").update(pdfBytes).digest("hex"),
      }),
    } as unknown as ApplicationServiceDeps["documentManager"],
    readInputs: () =>
      Promise.resolve({
        profile: seed.profile,
        settings: seed.settings,
        searchPreferences: seed.searchPreferences,
      }),
    authorizeSending: vi.fn().mockResolvedValue(null),
    isPaused: () => Promise.resolve(false),
    isHoldingCurrent: () => Promise.resolve(false),
    concurrency: 1,
    onError: vi.fn(),
  });
  cleanups.push(() => service.stop());
  const row = () => applications.forJobs(ids)[0]!;
  return { jobs, applications, service, ids, finish, row, url };
}

describe("Apply's AI request wait", () => {
  it("is shown while the flow runs, cleared when it ends, and never after", async () => {
    const h = await harness();
    await h.service.start();
    h.applications.applyJobs({ selection: { ids: h.ids } });
    await vi.waitFor(() => expect(h.finish).toHaveLength(1));
    expect(observers).toHaveLength(1);
    const report = observers[0]!;
    expect(h.row()).toMatchObject({ state: "running" });
    expect(h.row().modelWait).toBeUndefined();

    report("reconnecting");
    expect(h.row().modelWait).toBe("reconnecting");
    report(null);
    expect(h.row().modelWait).toBeUndefined();
    report("waiting");
    expect(h.row().modelWait).toBe("waiting");

    h.finish[0]!(
      ApplyExecutionResultSchema.parse({
        state: "ready",
        summary: "Prepared",
        detail: "Prepared",
        submittedAt: null,
        outcome: null,
        nextActionLabel: "Open form",
        replay: { lastUrl: h.url },
      }),
    );
    await vi.waitFor(() => expect(h.row().state).toBe("ready"));
    // The run ended: the wait is gone and a late report cannot bring it back.
    report("reconnecting");
    h.jobs
      .sql("UPDATE applications SET state = 'running' WHERE id = ?")
      .run(h.row().id);
    expect(h.row().modelWait).toBeUndefined();
  });

  it("Stop clears the wait", async () => {
    const h = await harness();
    await h.service.start();
    h.applications.applyJobs({ selection: { ids: h.ids } });
    await vi.waitFor(() => expect(h.finish).toHaveLength(1));
    observers[0]!("reconnecting");
    expect(h.row().modelWait).toBe("reconnecting");
    const { id, attempt } = h.row();
    const report = vi.spyOn(h.applications, "setModelWait");
    // Stopping aborts the running flow; its wait goes with it.
    h.service.stop();
    await vi.waitFor(() =>
      expect(report).toHaveBeenLastCalledWith(id, attempt, null),
    );
    expect(h.row()).toMatchObject({ state: "running", attempt });
    expect(h.row().modelWait).toBeUndefined();
  });
});
