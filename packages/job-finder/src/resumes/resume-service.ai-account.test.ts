import {
  AI_ACCESS_MESSAGES,
  AI_MODEL_NOT_CONFIGURED_MESSAGE,
  AI_SERVICE_PAUSED_MESSAGE,
  AiProviderNotConfiguredError,
  NO_AI_PROVIDER_REASON,
  createDeterministicJobFinderAiClient,
  createJobFinderAiClientFromEnvironment,
  ModelRequestHttpError,
  type AiAccessStatus,
} from "@nestor/ai-providers";
import {
  JobFilterSchema,
  NESTOR_REQUEST_REJECTED_MESSAGE,
  type FoundJob,
} from "@nestor/contracts";
import {
  createPreferencesStore,
  createResumeStore,
  openJobStore,
  type JobStore,
} from "@nestor/db/job-store";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { AiAccessWatch } from "../internal/ai-access-watch";
import { createSeed } from "../test-fixtures";
import { createResumeService } from "./resume-service";

function found(n: number): FoundJob {
  return {
    title: `Senior Product Designer ${n}`,
    company: `Signal Systems ${n}`,
    location: "Remote",
    workModes: ["remote"],
    url: `https://board.example.test/jobs/${n}`,
    applyUrl: null,
    sourceId: "board",
    sourceLabel: "Example Board",
    sourceJobId: String(n),
    facts: { fullListingRead: true },
    postedAt: null,
    salaryText: null,
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    seniority: null,
    employmentType: null,
    summary: null,
    description:
      "Own the design system across web and mobile. Partner with engineering on React components, run research, lead accessibility reviews and mentor designers. ".repeat(
        3,
      ),
  };
}

/** The AI account as the scripted provider leaves it, driven by the test. */
function scriptedAccess() {
  let status: AiAccessStatus = "unknown";
  const changes = new Set<(status: AiAccessStatus) => void>();
  const rechecks: Array<() => boolean> = [];
  const watch: AiAccessWatch = {
    status: () => status,
    onChange: (listener) => {
      changes.add(listener);
      return () => changes.delete(listener);
    },
    onRefused: () => () => undefined,
    onRecheck: (recheck) => {
      rechecks.push(recheck);
      return () => rechecks.splice(rechecks.indexOf(recheck), 1);
    },
    letCallsThrough: vi.fn(),
  };
  return {
    watch,
    set(next: AiAccessStatus) {
      status = next;
      for (const listener of changes) listener(next);
    },
    recheck: () => rechecks.some((recheck) => recheck()),
  };
}

/** What the provider said when the account ran out of credit (synthetic link). */
const outOfCredit = () =>
  new Error("The AI could not write this resume.", {
    cause: new ModelRequestHttpError(
      "Insufficient balance. Top up at https://model.example.test/console/account-test/billing?credits=1.",
      402,
      null,
    ),
  });

const stores: JobStore[] = [];
const stops: Array<() => void> = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
  for (const store of stores.splice(0)) store.close();
});

function setup(input: {
  store?: JobStore;
  writes: Array<"refused" | "busy" | "invalid" | "ok">;
  access: ReturnType<typeof scriptedAccess>;
  jobs?: number;
}) {
  const store = input.store ?? openJobStore(":memory:");
  if (!input.store) stores.push(store);
  const seed = createSeed();
  const base = createDeterministicJobFinderAiClient();
  const writes = [...input.writes];
  const createResumeDraft = vi.fn(
    (request: Parameters<typeof base.createResumeDraft>[0]) => {
      const next = writes.shift() ?? "ok";
      if (next === "refused") return Promise.reject(outOfCredit());
      if (next === "invalid")
        return Promise.reject(
          new Error("The AI could not write this resume.", {
            cause: new ModelRequestHttpError(
              "Request schema rejected",
              422,
              null,
            ),
          }),
        );
      if (next === "busy")
        return Promise.reject(
          new Error("The AI could not write this resume.", {
            cause: new ModelRequestHttpError("Overloaded", 503, null),
          }),
        );
      return base.createResumeDraft(request);
    },
  );
  const service = createResumeService({
    store,
    aiClient: { ...base, createResumeDraft },
    aiAccess: input.access.watch,
    documentManager: {
      listResumeTemplates: () => [],
      renderResumeArtifact: vi.fn() as never,
      renderResumePreview: vi.fn(),
    },
    readInputs: () =>
      Promise.resolve({
        profile: seed.profile,
        searchPreferences: seed.searchPreferences,
        settings: seed.settings,
      }),
  });
  stops.push(() => service.stop());
  const ids = input.store
    ? []
    : store.saveFoundJobs({
        searchId: null,
        jobs: Array.from({ length: input.jobs ?? 1 }, (_, n) => found(n + 1)),
      }).added;
  service.start();
  return { store, service, ids, createResumeDraft };
}

const waitFor = (assertion: () => void) =>
  vi.waitFor(assertion, { timeout: 5_000 });

describe("resumes when the AI account refuses calls", () => {
  it("keeps Nestor's rejected resume request queued until restart", async () => {
    const access = scriptedAccess();
    const { store, service, ids, createResumeDraft } = setup({
      access,
      writes: ["invalid", "ok"],
    });
    const [id] = ids as [number];
    store.moveJobs({ selection: { ids }, to: "shortlisted" });
    await waitFor(() =>
      expect(service.get(id).resume).toMatchObject({
        state: "queued",
        error: NESTOR_REQUEST_REJECTED_MESSAGE,
      }),
    );
    access.set("available");
    expect(access.recheck()).toBe(false);
    expect(createResumeDraft).toHaveBeenCalledOnce();
    service.stop();
    service.start();
    await waitFor(() =>
      expect(service.get(id).resume).toMatchObject({
        state: "ready",
        error: null,
      }),
    );
    expect(createResumeDraft).toHaveBeenCalledTimes(2);
  });
  it("says the account ran out of credit, waits without failing the queue, and writes the resume by itself once calls go through", async () => {
    const access = scriptedAccess();
    const { store, service, ids, createResumeDraft } = setup({
      access,
      writes: ["refused"],
      jobs: 2,
    });
    const [first, second] = ids as [number, number];
    store.moveJobs({ selection: { ids: [first] }, to: "shortlisted" });
    await waitFor(() =>
      expect(service.get(first).resume?.state).toBe("failed"),
    );
    expect(service.get(first).resume?.error).toBe(AI_ACCESS_MESSAGES.funding);

    // The transport reported the refusal: new writes wait in the queue.
    access.set("blocked");
    store.moveJobs({ selection: { ids: [second] }, to: "shortlisted" });
    await new Promise((resolve) => setTimeout(resolve, 1_700));
    expect(createResumeDraft).toHaveBeenCalledOnce();
    expect(service.get(second).resume?.state ?? "queued").toBe("queued");

    // Calls go through again: each waiting resume is written once.
    access.set("available");
    await waitFor(() => {
      expect(service.get(first).resume?.state).toBe("ready");
      expect(service.get(second).resume?.state).toBe("ready");
    });
    expect(createResumeDraft).toHaveBeenCalledTimes(3);
    access.set("available");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(createResumeDraft).toHaveBeenCalledTimes(3);
  });

  it("checks with one waiting resume while the account still refuses", async () => {
    const access = scriptedAccess();
    const { store, service, ids, createResumeDraft } = setup({
      access,
      writes: ["refused", "refused"],
      jobs: 1,
    });
    store.moveJobs({ selection: { ids }, to: "shortlisted" });
    await waitFor(() =>
      expect(service.get(ids[0]!).resume?.state).toBe("failed"),
    );
    access.set("blocked");
    expect(access.recheck()).toBe(true);
    await waitFor(() => expect(createResumeDraft).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(service.get(ids[0]!).resume?.error).toBe(
        AI_ACCESS_MESSAGES.funding,
      ),
    );
  });

  it("keeps an ordinary outage a retry: the resume is never failed or handed to the person", async () => {
    const access = scriptedAccess();
    const { store, service, ids } = setup({ access, writes: ["busy"] });
    store.moveJobs({ selection: { ids }, to: "shortlisted" });
    await waitFor(() =>
      expect(service.get(ids[0]!).resume?.state).toBe("queued"),
    );
    await new Promise((resolve) => setTimeout(resolve, 1_700));
    expect(service.get(ids[0]!).resume?.state).not.toBe("failed");
    expect(service.get(ids[0]!).resume?.error ?? null).toBeNull();
  });

  it("writes a resume an earlier run left failed for the account at the next start", async () => {
    const store = openJobStore(":memory:");
    stores.push(store);
    const [id] = store.saveFoundJobs({
      searchId: null,
      jobs: [found(9)],
    }).added as [number];
    store.moveJobs({ selection: { ids: [id] }, to: "shortlisted" });
    // How the earlier version recorded the refusal.
    store
      .sql(
        `INSERT INTO resumes (job_id, level, state, updated_at, error)
         VALUES (?, 'tailored', 'failed', ?, ?)`,
      )
      .run(
        id,
        Date.now(),
        "The AI service is unavailable right now. Nothing was changed. Try again after the service is restored.",
      );
    const access = scriptedAccess();
    const { service } = setup({ store, access, writes: ["ok"] });
    await waitFor(() => expect(service.get(id).resume?.state).toBe("ready"));
  });

  it("auto-recovers a legacy failed resume whose credit error was prefixed with 'The resume could not be written:'", async () => {
    const store = openJobStore(":memory:");
    stores.push(store);
    const [id] = store.saveFoundJobs({
      searchId: null,
      jobs: [found(2587)],
    }).added as [number];
    store.moveJobs({ selection: { ids: [id] }, to: "shortlisted" });
    store
      .sql(
        `INSERT INTO resumes (job_id, level, state, updated_at, error)
         VALUES (?, 'tailored', 'failed', ?, ?)`,
      )
      .run(
        id,
        Date.now(),
        `The resume could not be written: ${AI_ACCESS_MESSAGES.funding}`,
      );
    const access = scriptedAccess();
    const { service } = setup({ store, access, writes: ["ok"] });
    await waitFor(() => expect(service.get(id).resume?.state).toBe("ready"));
  });

  it("preserves an unwrapped AI access message without double-prefixing when a plain Error carries it", async () => {
    const store = openJobStore(":memory:");
    stores.push(store);
    const seed = createSeed();
    const base = createDeterministicJobFinderAiClient();
    const access = scriptedAccess();
    let failFirst = true;
    const createResumeDraft = vi.fn(
      (request: Parameters<typeof base.createResumeDraft>[0]) => {
        if (failFirst) {
          failFirst = false;
          return Promise.reject(new Error(AI_ACCESS_MESSAGES.funding));
        }
        return base.createResumeDraft(request);
      },
    );
    const service = createResumeService({
      store,
      aiClient: { ...base, createResumeDraft },
      aiAccess: access.watch,
      documentManager: {
        listResumeTemplates: () => [],
        renderResumeArtifact: vi.fn() as never,
        renderResumePreview: vi.fn(),
      },
      readInputs: () =>
        Promise.resolve({
          profile: seed.profile,
          searchPreferences: seed.searchPreferences,
          settings: seed.settings,
        }),
    });
    stops.push(() => service.stop());
    const [id] = store.saveFoundJobs({
      searchId: null,
      jobs: [found(42)],
    }).added as [number];
    service.start();
    store.moveJobs({ selection: { ids: [id] }, to: "shortlisted" });
    await waitFor(() => expect(service.get(id).resume?.state).toBe("failed"));
    expect(service.get(id).resume?.error).toBe(AI_ACCESS_MESSAGES.funding);

    access.set("available");
    await waitFor(() => expect(service.get(id).resume?.state).toBe("ready"));
  });

  it("preserves ai_access failures across cold launch with writeResumesOnShortlist disabled and deferred readInputs, and keeps untouched rows failed even when access becomes available or another row is retried manually", async () => {
    const store = openJobStore(":memory:");
    stores.push(store);
    const seed = createSeed();
    seed.settings.writeResumesOnShortlist = false;
    createPreferencesStore(store).settings.patch({
      fields: { writeResumesOnShortlist: false },
    });

    const [kestrelId, solsticeId] = store.saveFoundJobs({
      searchId: null,
      jobs: [found(101), found(102)],
    }).added as [number, number];
    store.moveJobs({ selection: { ids: [kestrelId, solsticeId] }, to: "shortlisted" });

    const resumes = createResumeStore(store);
    const kLease = resumes.startWritingLease(kestrelId, "tailored")!;
    resumes.failWriting(kestrelId, AI_ACCESS_MESSAGES.funding, kLease, {
      failure: { stage: "verify", kind: "ai_access", accessReason: "funding" },
    });
    const sLease = resumes.startWritingLease(solsticeId, "tailored")!;
    resumes.markListingVerified(solsticeId, sLease);
    resumes.failWriting(solsticeId, AI_ACCESS_MESSAGES.route, sLease, {
      failure: {
        stage: "write",
        kind: "ai_access",
        accessReason: "route",
        verifiedListing: true,
      },
    });

    let resolveInputs!: () => void;
    const inputsGate = new Promise<void>((resolve) => {
      resolveInputs = resolve;
    });
    const access = scriptedAccess();
    const base = createDeterministicJobFinderAiClient();
    const createResumeDraft = vi.fn(
      async (request: Parameters<typeof base.createResumeDraft>[0]) => {
        const draft = await base.createResumeDraft(request);
        access.set("available");
        return draft;
      },
    );

    const service = createResumeService({
      store,
      aiClient: { ...base, createResumeDraft },
      aiAccess: access.watch,
      documentManager: {
        listResumeTemplates: () => [],
        renderResumeArtifact: vi.fn() as never,
        renderResumePreview: vi.fn(),
      },
      readInputs: async () => {
        await inputsGate;
        return {
          profile: seed.profile,
          searchPreferences: seed.searchPreferences,
          settings: seed.settings,
        };
      },
    });
    stops.push(() => service.stop());

    // Cold launch: access.status() is "unknown" and readInputs has not resolved yet.
    service.start();
    expect(service.get(kestrelId).resume).toMatchObject({
      state: "failed",
      error: AI_ACCESS_MESSAGES.funding,
      failure: { stage: "verify", kind: "ai_access", accessReason: "funding" },
    });
    expect(service.get(solsticeId).resume).toMatchObject({
      state: "failed",
      error: AI_ACCESS_MESSAGES.route,
      failure: {
        stage: "write",
        kind: "ai_access",
        accessReason: "route",
        verifiedListing: true,
      },
    });

    // Resolve deferred readInputs (writeResumesOnShortlist = false): still preserved, zero calls!
    resolveInputs();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(createResumeDraft).not.toHaveBeenCalled();
    expect(
      resumes.statusCounts(JobFilterSchema.parse({ stage: "shortlisted" })),
    ).toMatchObject({ ai_access: 2 });
    expect(service.get(kestrelId).resume?.state).toBe("failed");
    expect(service.get(solsticeId).resume?.state).toBe("failed");

    // Deliberate single/manual retry on kestrel succeeds and flips access -> "available".
    // solstice (not manually requested, auto-write disabled) must NOT be silently cleared to queued/on_demand!
    service.rewrite(kestrelId);
    await waitFor(() =>
      expect(service.get(kestrelId).resume?.state).toBe("ready"),
    );
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(createResumeDraft).toHaveBeenCalledTimes(1);
    expect(service.get(solsticeId).resume).toMatchObject({
      state: "failed",
      error: AI_ACCESS_MESSAGES.route,
      failure: {
        stage: "write",
        kind: "ai_access",
        accessReason: "route",
        verifiedListing: true,
      },
    });
    expect(
      resumes.statusCounts(JobFilterSchema.parse({ stage: "shortlisted" })),
    ).toMatchObject({ resume_ready: 1, ai_access: 1 });
    expect(
      resumes.statusCounts(JobFilterSchema.parse({ stage: "shortlisted" }))
        .on_demand ?? 0,
    ).toBe(0);
  });

  it("recovers an in-session manual retry that hit ai_access when writeResumesOnShortlist is disabled without silently clearing untouched ai_access rows", async () => {
    const store = openJobStore(":memory:");
    stores.push(store);
    const seed = createSeed();
    seed.settings.writeResumesOnShortlist = false;
    createPreferencesStore(store).settings.patch({
      fields: { writeResumesOnShortlist: false },
    });

    const [manualId, untouchedId] = store.saveFoundJobs({
      searchId: null,
      jobs: [found(111), found(112)],
    }).added as [number, number];
    store.moveJobs({ selection: { ids: [manualId, untouchedId] }, to: "shortlisted" });

    const resumes = createResumeStore(store);
    const lease = resumes.startWritingLease(untouchedId, "tailored")!;
    resumes.failWriting(untouchedId, AI_ACCESS_MESSAGES.route, lease, {
      failure: { stage: "write", kind: "ai_access", accessReason: "route" },
    });

    const access = scriptedAccess();
    const base = createDeterministicJobFinderAiClient();
    let refuseOnce = true;
    const createResumeDraft = vi.fn(
      (request: Parameters<typeof base.createResumeDraft>[0]) => {
        if (refuseOnce) {
          refuseOnce = false;
          access.set("blocked");
          return Promise.reject(outOfCredit());
        }
        return base.createResumeDraft(request);
      },
    );

    const service = createResumeService({
      store,
      aiClient: { ...base, createResumeDraft },
      aiAccess: access.watch,
      documentManager: {
        listResumeTemplates: () => [],
        renderResumeArtifact: vi.fn() as never,
        renderResumePreview: vi.fn(),
      },
      readInputs: () =>
        Promise.resolve({
          profile: seed.profile,
          searchPreferences: seed.searchPreferences,
          settings: seed.settings,
        }),
    });
    stops.push(() => service.stop());
    service.start();
    await new Promise((resolve) => setTimeout(resolve, 50));

    // User manually asks to write manualId -> hits 402 -> blocked.
    service.rewrite(manualId);
    await waitFor(() =>
      expect(service.get(manualId).resume).toMatchObject({
        state: "failed",
        failure: { stage: "write", kind: "ai_access", accessReason: "funding" },
      }),
    );

    // Recheck probes only the in-session manual request, not untouchedId.
    expect(access.recheck()).toBe(true);
    await waitFor(() =>
      expect(service.get(manualId).resume?.state).toBe("ready"),
    );
    access.set("available");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(createResumeDraft).toHaveBeenCalledTimes(2);
    expect(service.get(untouchedId).resume).toMatchObject({
      state: "failed",
      error: AI_ACCESS_MESSAGES.route,
      failure: { stage: "write", kind: "ai_access", accessReason: "route" },
    });
  });

  it("on cold launch with automatic writing enabled and unknown access, probes at most one refused write (never blanket-retrying), preserves the rest on refusal, and recovers all once provider access succeeds", async () => {
    const store = openJobStore(":memory:");
    stores.push(store);
    const seed = createSeed();
    seed.settings.writeResumesOnShortlist = true;

    const [firstId, secondId, thirdId] = store.saveFoundJobs({
      searchId: null,
      jobs: [found(201), found(202), found(203)],
    }).added as [number, number, number];
    store.moveJobs({
      selection: { ids: [firstId, secondId, thirdId] },
      to: "shortlisted",
    });

    const resumes = createResumeStore(store);
    for (const [id, reason] of [
      [firstId, "funding"],
      [secondId, "route"],
      [thirdId, "authentication"],
    ] as const) {
      const lease = resumes.startWritingLease(id, "tailored")!;
      resumes.failWriting(id, AI_ACCESS_MESSAGES[reason], lease, {
        failure: { stage: "write", kind: "ai_access", accessReason: reason },
      });
    }

    let resolveInputs!: () => void;
    const inputsGate = new Promise<void>((resolve) => {
      resolveInputs = resolve;
    });
    const access = scriptedAccess();
    const base = createDeterministicJobFinderAiClient();
    let probeShouldFail = true;
    const calledJobIds: string[] = [];
    const createResumeDraft = vi.fn(
      async (request: Parameters<typeof base.createResumeDraft>[0]) => {
        calledJobIds.push(request.job.sourceJobId);
        if (probeShouldFail) {
          probeShouldFail = false;
          access.set("blocked");
          throw outOfCredit();
        }
        const draft = await base.createResumeDraft(request);
        access.set("available");
        return draft;
      },
    );

    const service = createResumeService({
      store,
      aiClient: { ...base, createResumeDraft },
      aiAccess: access.watch,
      documentManager: {
        listResumeTemplates: () => [],
        renderResumeArtifact: vi.fn() as never,
        renderResumePreview: vi.fn(),
      },
      readInputs: async () => {
        await inputsGate;
        return {
          profile: seed.profile,
          searchPreferences: seed.searchPreferences,
          settings: seed.settings,
        };
      },
    });
    stops.push(() => service.stop());

    // Before syncWriteOnShortlist resolves, zero rows are cleared.
    service.start();
    expect(service.get(firstId).resume?.state).toBe("failed");
    expect(service.get(secondId).resume?.state).toBe("failed");
    expect(service.get(thirdId).resume?.state).toBe("failed");

    // Once settings resolve (writeOnShortlist=true, access="unknown"), ONLY the oldest row probes!
    resolveInputs();
    await waitFor(() => expect(createResumeDraft).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(service.get(firstId).resume?.state).toBe("failed"));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(calledJobIds).toEqual([String(firstId)]);
    expect(service.get(secondId).resume).toMatchObject({
      state: "failed",
      failure: { stage: "write", kind: "ai_access", accessReason: "route" },
    });
    expect(service.get(thirdId).resume).toMatchObject({
      state: "failed",
      failure: {
        stage: "write",
        kind: "ai_access",
        accessReason: "authentication",
      },
    });

    // When a recheck succeeds and marks access "available", all remaining refused writes recover (no stranded work).
    expect(access.recheck()).toBe(true);
    await waitFor(() => {
      expect(service.get(firstId).resume?.state).toBe("ready");
      expect(service.get(secondId).resume?.state).toBe("ready");
      expect(service.get(thirdId).resume?.state).toBe("ready");
    });
    expect(createResumeDraft).toHaveBeenCalledTimes(4);
  });

  it("labels unconfigured model failures (AiProviderNotConfiguredError and NO_AI_PROVIDER_REASON) honestly as ai_access/route (not generation or HTTP 404), does not loop, and omits accessReason for Nestor's bundled key", async () => {
    const store = openJobStore(":memory:");
    stores.push(store);
    const seed = createSeed();
    seed.settings.writeResumesOnShortlist = false;
    createPreferencesStore(store).settings.patch({
      fields: { writeResumesOnShortlist: false },
    });

    const [unconfiguredEnvId, plainNoProviderId, nestorPausedId] =
      store.saveFoundJobs({
        searchId: null,
        jobs: [found(301), found(302), found(303)],
      }).added as [number, number, number];
    store.moveJobs({
      selection: {
        ids: [unconfiguredEnvId, plainNoProviderId, nestorPausedId],
      },
      to: "shortlisted",
    });

    const unconfiguredClient = createJobFinderAiClientFromEnvironment({});
    const access = scriptedAccess();
    const createResumeDraft = vi.fn(
      (request: Parameters<typeof unconfiguredClient.createResumeDraft>[0]) => {
        if (request.job.title === found(301).title) {
          return unconfiguredClient.createResumeDraft(request);
        }
        if (request.job.title === found(302).title) {
          return Promise.reject(new Error(NO_AI_PROVIDER_REASON));
        }
        return Promise.reject(
          new Error("Wrapped refusal", {
            cause: new ModelRequestHttpError(
              "Insufficient balance",
              402,
              null,
              "nestor",
            ),
          }),
        );
      },
    );

    const service = createResumeService({
      store,
      aiClient: { ...unconfiguredClient, createResumeDraft },
      aiAccess: access.watch,
      documentManager: {
        listResumeTemplates: () => [],
        renderResumeArtifact: vi.fn() as never,
        renderResumePreview: vi.fn(),
      },
      readInputs: () =>
        Promise.resolve({
          profile: seed.profile,
          searchPreferences: seed.searchPreferences,
          settings: seed.settings,
        }),
    });
    stops.push(() => service.stop());
    service.start();

    service.rewrite(unconfiguredEnvId);
    service.rewrite(plainNoProviderId);
    service.rewrite(nestorPausedId);

    await waitFor(() => {
      expect(service.get(unconfiguredEnvId).resume?.state).toBe("failed");
      expect(service.get(plainNoProviderId).resume?.state).toBe("failed");
      expect(service.get(nestorPausedId).resume?.state).toBe("failed");
    });

    // Wait briefly to confirm no retry loop occurs while access stays "unknown".
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(createResumeDraft).toHaveBeenCalledTimes(3);

    for (const id of [unconfiguredEnvId, plainNoProviderId]) {
      const resume = service.get(id).resume;
      expect(resume).toMatchObject({
        state: "failed",
        error: AI_MODEL_NOT_CONFIGURED_MESSAGE,
        failure: { stage: "write", kind: "ai_access", accessReason: "route" },
      });
      expect(resume?.error).toContain("Settings > AI");
      expect(resume?.error).not.toContain("HTTP 404");
      expect(resume?.error).not.toContain("The resume could not be written:");
    }

    // Nestor's bundled key failure has no person step (accessReason omitted).
    expect(service.get(nestorPausedId).resume).toMatchObject({
      state: "failed",
      error: AI_SERVICE_PAUSED_MESSAGE,
      failure: { stage: "write", kind: "ai_access" },
    });
    expect(
      service.get(nestorPausedId).resume?.failure?.accessReason,
    ).toBeUndefined();

    // Verify cold-launch unknown probe with unconfigured model stops after 1 attempt (no cascade).
    service.stop();
    seed.settings.writeResumesOnShortlist = true;
    createPreferencesStore(store).settings.patch({
      fields: { writeResumesOnShortlist: true },
    });
    createResumeDraft.mockClear();
    service.start();
    await waitFor(() => expect(createResumeDraft).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(createResumeDraft).toHaveBeenCalledTimes(1);
    expect(
      service.get(unconfiguredEnvId).resume?.failure?.kind,
    ).toBe("ai_access");
    expect(
      service.get(plainNoProviderId).resume?.failure?.kind,
    ).toBe("ai_access");

    // Verify AiProviderNotConfiguredError instance is recognized directly too.
    expect(new AiProviderNotConfiguredError().message).toBe(
      NO_AI_PROVIDER_REASON,
    );
  });
});
