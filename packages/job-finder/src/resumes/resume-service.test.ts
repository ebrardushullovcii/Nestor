import {
  completeTailoredResumeDraft,
  createDeterministicJobFinderAiClient,
  ModelRequestHttpError,
  runResumeGenerationAgentTask,
} from "@nestor/ai-providers";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  createFreshStartCandidateProfile,
  DiscoveryRunResultSchema,
  JobSearchSettingsSchema,
  type FoundJob,
  type JobPosting,
  type ResumeRenderDocument,
} from "@nestor/contracts";
import type { AgentDiscoveryOptions } from "@nestor/browser-runtime";
import {
  createResumeStore,
  createProfileStore,
  openJobStore,
  approveOriginalResumesForTests,
  type JobStore,
} from "@nestor/db/job-store";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createSeed } from "../test-fixtures";
import { createResumeService, type ResumeServiceDeps } from "./resume-service";
import { resumeWriterWaitingForProfile } from "./resume-writer-profile-wait";
import {
  assistantJobListPage,
  assistantJobListResult,
  assistantJobCounts,
  readAssistantJobs,
  countAssistantJobs,
} from "./resume-commands";
import { writeResume } from "./write-resume";
import { createDocumentManager } from "../test-runtimes";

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
      "Own the design system across web and mobile. Partner with engineering on React components, run research, lead accessibility reviews and mentor designers. Figma, prototyping, design tokens and usability testing every week. ".repeat(
        3,
      ),
  };
}

/**
 * Nestor's browser, where the model reads a requested vacancy: each read
 * returns the next of these postings, read in full (or nothing at all).
 */
function browserReads(...reads: Array<Partial<JobPosting> | Error | null>) {
  const seed = createSeed();
  const runAgentDiscovery = vi.fn(
    (_source: string, options: AgentDiscoveryOptions) => {
      const read = reads.shift();
      if (read instanceof Error) return Promise.reject(read);
      return Promise.resolve(
        DiscoveryRunResultSchema.parse({
          source: "target_site",
          startedAt: "2026-11-07T03:47:11.000Z",
          completedAt: "2026-11-07T03:47:40.000Z",
          querySummary: "Requested listing",
          warning: read ? null : "The vacancy page did not show its text.",
          jobs: read
            ? [
                {
                  ...seed.savedJobs[0]!,
                  canonicalUrl: options.requestedListing!.url,
                  title: options.requestedListing!.title,
                  listingDetailFetch: {
                    attemptedAt: "2026-11-07T03:47:40.000Z",
                    outcome: "enriched",
                    method: "page_text",
                    detail: "Read this listing page in full.",
                  },
                  ...read,
                },
              ]
            : [],
        }),
      );
    },
  );
  return { runAgentDiscovery };
}

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

function setup(
  overrides: Partial<ResumeServiceDeps> = {},
  filePath = ":memory:",
) {
  const store: JobStore = openJobStore(filePath);
  const seed = createSeed();
  const renderResumeArtifact = vi.fn(() =>
    Promise.resolve({
      format: "pdf" as const,
      fileName: "resume.pdf",
      storagePath: "/exports/resume.pdf",
      sha256: "a".repeat(64),
      pageCount: 1,
      warnings: [],
    }),
  );
  const service = createResumeService({
    store,
    aiClient: createDeterministicJobFinderAiClient(),
    documentManager: {
      listResumeTemplates: () => [],
      renderResumeArtifact: renderResumeArtifact as never,
      renderResumePreview: vi.fn(),
    },
    readInputs: () =>
      Promise.resolve({
        profile: seed.profile,
        searchPreferences: seed.searchPreferences,
        settings: seed.settings,
      }),
    ...overrides,
  });
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    service.stop();
    store.close();
  };
  cleanups.push(close);
  const [id] = store.saveFoundJobs({ searchId: null, jobs: [found(1)] }).added;
  service.start();
  return { store, service, id: id!, renderResumeArtifact, close };
}

const waitFor = (assertion: () => void) =>
  vi.waitFor(assertion, { timeout: 5_000 });

const stageOf = (store: JobStore, id: number) => store.getJob(id)?.stage;

describe("resumes on the store", () => {
  it("reads a title-only job's script-rendered posting in Nestor's browser, and verifies live again on rewrite", async () => {
    // Teambase on Workable: the saved text is the title, and the posting
    // exists only once the site's script has rendered it.
    const body =
      "Deliver features end-to-end across API, UI, database and tests in ASP.NET MVC 5 and .NET 10 with Vue 3 on Azure.";
    const browserRuntime = browserReads(
      {
        description: body,
        keySkills: ["C#", "Vue 3"],
      },
      {
        description: body,
        keySkills: ["C#", "Vue 3"],
      },
    );
    const base = createDeterministicJobFinderAiClient();
    const createResumeDraft = vi.fn(
      (input: Parameters<typeof base.createResumeDraft>[0]) =>
        base.createResumeDraft(input),
    );
    const { store, service } = setup({
      aiClient: { ...base, createResumeDraft },
      browserRuntime,
    });
    const [id] = store.saveFoundJobs({
      searchId: null,
      jobs: [
        {
          ...found(2),
          url: "https://apply.workable.com/teambase-dmcc/j/667853CDEF/",
          description: found(2).title,
          facts: {},
        },
      ],
    }).added;
    store.moveJobs({ selection: { ids: [id!] }, to: "shortlisted" });
    await waitFor(() => expect(service.get(id!).resume?.state).toBe("ready"));
    expect(browserRuntime.runAgentDiscovery).toHaveBeenCalledOnce();
    const [, options] = browserRuntime.runAgentDiscovery.mock.calls[0]!;
    expect(options.requestedListing).toMatchObject({
      url: "https://apply.workable.com/teambase-dmcc/j/667853CDEF/",
      title: found(2).title,
    });
    expect(options.dedicatedPage).toBe(true);
    expect(createResumeDraft.mock.calls[0]?.[0].job.description).toBe(body);
    expect(store.getJob(id!)?.description).toBe(body);
    expect(store.getJob(id!)?.facts).toMatchObject({
      fullListingRead: true,
      keySkills: ["C#", "Vue 3"],
    });
    service.rewrite(id!);
    await waitFor(() => expect(createResumeDraft).toHaveBeenCalledTimes(2));
    expect(browserRuntime.runAgentDiscovery).toHaveBeenCalledTimes(2);
  });
  it.each(["light", "tailored", "aggressive"] as const)(
    "%s writes a fresh replica draft without turning listing customers into skills",
    async (level) => {
      const seed = createSeed();
      seed.profile.experiences[0]!.achievements = Array.from(
        { length: 60 },
        (_, index) => `Complete canonical accomplishment ${index}.`,
      );
      seed.profile.baseResume.textContent = Array.from(
        { length: 60 },
        (_, index) => `Complete imported source fact ${index}.`,
      ).join("\n");
      const manager = createDocumentManager();
      const base = createDeterministicJobFinderAiClient();
      const { store, id } = setup();
      const summary =
        "Product designer building accessible component libraries.";
      const chatWithTools = vi.fn(() =>
        Promise.resolve({
          toolCalls: [
            {
              id: "write_replica",
              type: "function" as const,
              function: {
                name: "compose_resume_proposal",
                arguments: JSON.stringify({
                  proposal: {
                    summary: {
                      text: summary,
                      evidenceRefs: ["profile:summary"],
                    },
                    coreSkills: ["React", "TypeScript"],
                    languagePresentation: {
                      language: "English",
                      translations: [],
                    },
                  },
                }),
              },
            },
          ],
        }),
      );
      const draft = await writeResume(
        {
          documentManager: manager,
          aiClient: {
            ...base,
            createResumeDraft: (request) => {
              expect(request.evidence).toBeUndefined();
              expect(request.profile.experiences[0]!.achievements).toContain(
                "Complete canonical accomplishment 59.",
              );
              expect(request.resumeText).toContain(
                "Complete imported source fact 59.",
              );
              return runResumeGenerationAgentTask({
                client: { ...base, chatWithTools },
                request,
                substantivePrompt: "Write the resume for the replica posting.",
              });
            },
          },
        },
        {
          ...seed,
          level,
          job: {
            ...store.getJob(id)!,
            url: "http://127.0.0.1:47950/greenhouse/job/1",
            description:
              "Build accessible React and TypeScript components. Our customers include Beacon Media and Cedar Shipping.",
            facts: {
              ...store.getJob(id)!.facts,
              fullListingRead: true,
              keySkills: ["React", "TypeScript"],
            },
          },
        },
      );
      expect(chatWithTools).toHaveBeenCalledOnce();
      expect(
        draft?.sections.find((section) => section.kind === "summary")?.text,
      ).toBe(summary);
      const skills = draft?.sections
        .filter((section) => section.kind === "skills")
        .flatMap((section) => section.bullets.map((bullet) => bullet.text));
      expect(skills).toContain("React");
      expect(skills).not.toContain("Beacon Media");
      expect(skills).not.toContain("Cedar Shipping");
    },
  );
  it("reads a partial card's posting before writing, and verifies live again on rewrite", async () => {
    const body =
      "Actual complete requirements, including accessibility and design systems.";
    const browserRuntime = browserReads(
      { description: body },
      { description: body },
    );
    const { store, service } = setup({ browserRuntime });
    const [id] = store.saveFoundJobs({
      searchId: null,
      jobs: [{ ...found(2), facts: { fullListingRead: false } }],
    }).added;
    expect(store.getJob(id!)!.description.length).toBeGreaterThan(400);
    store.moveJobs({ selection: { ids: [id!] }, to: "shortlisted" });
    await waitFor(() => expect(service.get(id!).resume?.state).toBe("ready"));
    expect(store.getJob(id!)?.description).toBe(body);
    expect(store.getJob(id!)?.facts.fullListingRead).toBe(true);
    service.rewrite(id!);
    await waitFor(() =>
      expect(browserRuntime.runAgentDiscovery).toHaveBeenCalledTimes(2),
    );
    await waitFor(() => expect(service.get(id!).resume?.state).toBe("ready"));
  });

  it("fails closed without calling resume_writer when live verification fails, even with saved text", async () => {
    const body =
      "Verified open posting requirements for TypeScript and React systems.";
    const browserRuntime = browserReads(new Error("Posting unavailable"), {
      description: body,
    });
    const base = createDeterministicJobFinderAiClient();
    const write = vi.fn((input: Parameters<typeof base.createResumeDraft>[0]) =>
      base.createResumeDraft(input),
    );
    const { store, service } = setup({
      aiClient: { ...base, createResumeDraft: write },
      browserRuntime,
    });
    const [id] = store.saveFoundJobs({
      searchId: null,
      jobs: [{ ...found(2), facts: { fullListingRead: true } }],
    }).added;
    store.moveJobs({ selection: { ids: [id!] }, to: "shortlisted" });
    await waitFor(() => expect(service.get(id!).resume?.state).toBe("failed"));
    expect(browserRuntime.runAgentDiscovery).toHaveBeenCalledOnce();
    expect(write).not.toHaveBeenCalled();
    expect(service.get(id!).resume?.error).toContain("Posting unavailable");

    service.rewrite(id!);
    await waitFor(() => expect(service.get(id!).resume?.state).toBe("ready"));
    expect(browserRuntime.runAgentDiscovery).toHaveBeenCalledTimes(2);
    expect(write).toHaveBeenCalledOnce();
    expect(write.mock.calls[0]?.[0].job.description).toBe(body);
  });

  it("verifies live before writing even when a full saved posting body exists", async () => {
    const body =
      "Live verified posting body confirming this role is open for applications.";
    const browserRuntime = browserReads({ description: body });
    const base = createDeterministicJobFinderAiClient();
    const write = vi.fn((input: Parameters<typeof base.createResumeDraft>[0]) =>
      base.createResumeDraft(input),
    );
    const { store, service } = setup({
      aiClient: { ...base, createResumeDraft: write },
      browserRuntime,
    });
    const [id] = store.saveFoundJobs({
      searchId: null,
      jobs: [{ ...found(2), facts: {} }],
    }).added;
    store.moveJobs({ selection: { ids: [id!] }, to: "shortlisted" });
    await waitFor(() => expect(service.get(id!).resume?.state).toBe("ready"));
    expect(browserRuntime.runAgentDiscovery).toHaveBeenCalledOnce();
    expect(write.mock.calls[0]?.[0].job.description).toBe(body);
    expect(write.mock.calls[0]?.[0].job.detailQuality).toBe("detail_enriched");
  });

  it("keeps a title-only job retryable when its posting cannot be read", async () => {
    const browserRuntime = browserReads(null, null);
    const base = createDeterministicJobFinderAiClient();
    const write = vi.fn((input: Parameters<typeof base.createResumeDraft>[0]) =>
      base.createResumeDraft(input),
    );
    const { store, service } = setup({
      aiClient: { ...base, createResumeDraft: write },
      browserRuntime,
    });
    const [id] = store.saveFoundJobs({
      searchId: null,
      jobs: [{ ...found(2), description: found(2).title, facts: {} }],
    }).added;
    store.moveJobs({ selection: { ids: [id!] }, to: "shortlisted" });
    await waitFor(() => expect(service.get(id!).resume?.state).toBe("failed"));
    expect(service.get(id!).resume?.error).toContain(
      "The vacancy page did not show its text.",
    );
    expect(write).not.toHaveBeenCalled();
    service.rewrite(id!);
    await waitFor(() =>
      expect(browserRuntime.runAgentDiscovery).toHaveBeenCalledTimes(2),
    );
  });

  it("does not write a resume when the reading model says the page is another role", async () => {
    const browserRuntime = browserReads({
      title: "Intern Operations Planner",
      description: "Support the planning team as an intern.",
      requestedListingMatch: {
        same: false,
        reason: "This page is the intern vacancy, not the lead role.",
      },
    });
    const base = createDeterministicJobFinderAiClient();
    const write = vi.fn((input: Parameters<typeof base.createResumeDraft>[0]) =>
      base.createResumeDraft(input),
    );
    const { store, service } = setup({
      aiClient: { ...base, createResumeDraft: write },
      browserRuntime,
    });
    const [id] = store.saveFoundJobs({
      searchId: null,
      jobs: [
        {
          ...found(2),
          title: "Lead Operations Planner",
          description: "Lead Operations Planner",
          facts: {},
        },
      ],
    }).added;
    store.moveJobs({ selection: { ids: [id!] }, to: "shortlisted" });
    await waitFor(() => expect(service.get(id!).resume?.state).toBe("failed"));
    expect(service.get(id!).resume?.error).toContain(
      "This page is the intern vacancy, not the lead role.",
    );
    expect(write).not.toHaveBeenCalled();
  });

  it("does not fall back to saved posting text when the reading model says the page is another role", async () => {
    const browserRuntime = browserReads({
      title: "Intern Operations Planner",
      description: "Support the planning team as an intern.",
      requestedListingMatch: {
        same: false,
        reason:
          "This page redirected to the intern vacancy, not the lead role.",
      },
    });
    const base = createDeterministicJobFinderAiClient();
    const write = vi.fn((input: Parameters<typeof base.createResumeDraft>[0]) =>
      base.createResumeDraft(input),
    );
    const { store, service } = setup({
      aiClient: { ...base, createResumeDraft: write },
      browserRuntime,
    });
    const [id] = store.saveFoundJobs({
      searchId: null,
      jobs: [
        {
          ...found(3),
          title: "Lead Operations Planner",
          // Full saved description beyond heading, but fullListingRead: false triggers live read.
          description:
            "Lead quarterly capacity planning, coordinate global supply operations, and mentor senior planners across regions.",
          facts: { fullListingRead: false },
        },
      ],
    }).added;
    store.moveJobs({ selection: { ids: [id!] }, to: "shortlisted" });
    await waitFor(() => expect(service.get(id!).resume?.state).toBe("failed"));
    expect(service.get(id!).resume?.error).toBe(
      "The listing opened a different role: This page redirected to the intern vacancy, not the lead role. Check the job link before writing its resume.",
    );
    expect(write).not.toHaveBeenCalled();
  });

  it("writes from a reworded posting title the reading model says is the same posting", async () => {
    const browserRuntime = browserReads({
      title: "Operations Planning Lead (m/w/d)",
      description:
        "Lead the operations planning team, own the quarterly plan and coach two planners.",
      requestedListingMatch: {
        same: true,
        reason: "The same lead planning vacancy at this employer, reworded.",
      },
    });
    const base = createDeterministicJobFinderAiClient();
    const write = vi.fn((input: Parameters<typeof base.createResumeDraft>[0]) =>
      base.createResumeDraft(input),
    );
    const { store, service } = setup({
      aiClient: { ...base, createResumeDraft: write },
      browserRuntime,
    });
    const [id] = store.saveFoundJobs({
      searchId: null,
      jobs: [
        {
          ...found(2),
          title: "Lead Operations Planner",
          description: "Lead Operations Planner",
          facts: {},
        },
      ],
    }).added;
    store.moveJobs({ selection: { ids: [id!] }, to: "shortlisted" });
    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    expect(service.get(id!).resume?.state).not.toBe("failed");
    expect(
      browserRuntime.runAgentDiscovery.mock.calls[0]?.[1].requestedListing,
    ).toMatchObject({ title: "Lead Operations Planner" });
    expect(store.getJob(id!)?.description).toContain("own the quarterly plan");
  });

  it("reads and paginates the whole Shortlisted screen, with approved as a subset", () => {
    const { store, id } = setup();
    const added = store.saveFoundJobs({
      searchId: null,
      jobs: [found(2), found(3), found(4), found(5)],
    }).added;
    store.moveJobs({ selection: { ids: [id] }, to: "shortlisted" });
    approveOriginalResumesForTests(store, added.slice(0, 2));
    store.setStage([added[2]!], "applied");
    const seen: number[] = [];
    let cursor: string | null = null;
    do {
      const page = assistantJobListPage(
        store,
        readAssistantJobs(store, { stage: "shortlisted", limit: 1, cursor }),
      );
      expect(page.total).toBe(3);
      expect(page.counts).toMatchObject({ shortlisted: 3, approvedResumes: 2 });
      seen.push(...page.rows.map((row) => row.id));
      cursor = page.nextCursor;
    } while (cursor);
    expect(seen.sort()).toEqual([id, ...added.slice(0, 2)].sort());
    expect(countAssistantJobs(store, { stage: "shortlisted" })).toBe(3);
    expect(
      countAssistantJobs(store, { stage: "shortlisted", text: "Systems 2" }),
    ).toBe(1);
    expect(
      readAssistantJobs(store, { stage: "shortlisted", text: "Systems 2" })
        .rows[0],
    ).toMatchObject({ id: added[0], stage: "resume" });
    expect(assistantJobCounts(store.stageCounts())).toMatchObject({
      shortlisted: 3,
      approvedResumes: 2,
    });
    expect(store.listJobs({ stage: "shortlisted" }).total).toBe(1);
    expect(readAssistantJobs(store, { stage: "resume" }).total).toBe(2);
    expect(assistantJobListResult(store, { stage: "shortlisted" }).summary)
      .toContain("Resumes approved on this page: 2 of 3");
    const filtered = assistantJobListResult(store, {
      stage: "shortlisted",
      text: "Systems 2",
      limit: 1,
    });
    expect(filtered.summary).toContain("Resumes approved on this page: 1 of 1");
    expect(filtered.data.counts.approvedResumes).toBe(2);
  });
  it("names the query an empty, partial or past-the-end jobs page answered", () => {
    const { store } = setup();
    store.saveFoundJobs({ searchId: null, jobs: [found(2), found(3)] });
    const empty = assistantJobListResult(store, { stage: "shortlisted" });
    expect(empty.summary).toBe(
      "No jobs in Shortlisted (To review and Approved) (no other filter). Its counts are unfiltered stage totals.",
    );
    expect(
      assistantJobListResult(store, { stage: "found", text: "Nowhere" })
        .summary,
    ).toMatch(/^No jobs in Find jobs matching text "Nowhere"\./u);
    const first = assistantJobListResult(store, { stage: "found", limit: 2 });
    expect(first.summary).toBe(
      "3 jobs in Find jobs (no other filter). This page has 2; pass nextCursor for more. Its counts are unfiltered stage totals.",
    );
    expect(first.label).toBe(
      "Jobs in Find jobs (no other filter) (one page: 2 of 3)",
    );
    const last = assistantJobListResult(store, {
      stage: "found",
      limit: 2,
      cursor: first.data.nextCursor,
    });
    expect(last.summary).toContain("This page has 1, the last page.");
    // A cursor taken after the only matching job leaves a page past the end.
    let cursor: string | null = null;
    let target: { title: string; after: string } | null = null;
    do {
      const page: ReturnType<typeof assistantJobListResult>["data"] =
        assistantJobListResult(store, { stage: "found", limit: 1, cursor })
          .data;
      cursor = page.nextCursor;
      if (!target && cursor && page.rows[0])
        target = { title: page.rows[0].title, after: cursor };
    } while (cursor);
    expect(
      assistantJobListResult(store, {
        stage: "found",
        text: target!.title,
        cursor: target!.after,
      }).summary,
    ).toBe(
      `No rows on this page: the cursor is past the last of the 1 job in Find jobs matching text "${target!.title}". Its counts are unfiltered stage totals.`,
    );
  });
  it("reports a ready unapproved draft separately from approved-stage counts", async () => {
    const { store, service, id } = setup();
    store.moveJobs({ selection: { ids: [id] }, to: "shortlisted" });
    await waitFor(() => expect(service.get(id).resume?.state).toBe("ready"));
    const page = assistantJobListPage(
      store,
      store.listJobs({ stage: "shortlisted" }),
    );
    expect(page.rows[0]).toMatchObject({
      id,
      resumeStatus: "to_review",
      resumeError: null,
    });
    expect(page.counts.approvedResumes).toBe(0);
    expect(page.counts).not.toHaveProperty("resume");
    await service.approve(id);
    expect(
      assistantJobListPage(store, store.listJobs({ stage: "resume" })).rows[0]
        ?.resumeStatus,
    ).toBe("approved");
  });
  it("spends zero provider calls for a shortlist undone inside the grace period", async () => {
    vi.useFakeTimers();
    const base = createDeterministicJobFinderAiClient();
    const createResumeDraft = vi.fn(
      (input: Parameters<typeof base.createResumeDraft>[0]) =>
        base.createResumeDraft(input),
    );
    const { store, id, service } = setup({
      aiClient: { ...base, createResumeDraft },
    });
    try {
      const move = store.moveJobs({
        selection: { ids: [id] },
        to: "shortlisted",
      });
      await vi.advanceTimersByTimeAsync(900);
      store.undoMove(move.moveId!);
      await vi.advanceTimersByTimeAsync(3_000);
      expect(createResumeDraft).not.toHaveBeenCalled();
      expect(service.get(id).resume).toBeNull();
    } finally {
      service.stop();
      vi.useRealTimers();
    }
  });

  it("rechecks shortlisting after waiting for the profile before any provider request", async () => {
    vi.useFakeTimers();
    const base = createDeterministicJobFinderAiClient();
    const createResumeDraft = vi.fn(
      (input: Parameters<typeof base.createResumeDraft>[0]) =>
        base.createResumeDraft(input),
    );
    let release!: (
      value: Awaited<ReturnType<ResumeServiceDeps["readInputs"]>>,
    ) => void;
    const readInputs = () =>
      new Promise<Awaited<ReturnType<ResumeServiceDeps["readInputs"]>>>(
        (resolve) => {
          release = resolve;
        },
      );
    const { store, service, id } = setup({
      aiClient: { ...base, createResumeDraft },
      readInputs,
    });
    try {
      const move = store.moveJobs({
        selection: { ids: [id] },
        to: "shortlisted",
      });
      await vi.advanceTimersByTimeAsync(1500);
      store.undoMove(move.moveId!);
      release(createSeed());
      await vi.advanceTimersByTimeAsync(0);
      expect(createResumeDraft).not.toHaveBeenCalled();
      expect(service.get(id).resume).toBeNull();
    } finally {
      service.stop();
      vi.useRealTimers();
    }
  });

  it("cancels a later Undo and ignores even a provider that returns after cancellation", async () => {
    vi.useFakeTimers();
    const base = createDeterministicJobFinderAiClient();
    let signal: AbortSignal | undefined;
    let finish!: () => void;
    const createResumeDraft: typeof base.createResumeDraft = async (input) => {
      signal = input.signal;
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
      return base.createResumeDraft({
        ...input,
        signal: new AbortController().signal,
      });
    };
    const { store, id, service } = setup({
      aiClient: { ...base, createResumeDraft },
    });
    try {
      const move = store.moveJobs({
        selection: { ids: [id] },
        to: "shortlisted",
      });
      await vi.advanceTimersByTimeAsync(1_500);
      expect(signal).toBeDefined();
      store.undoMove(move.moveId!);
      expect(signal?.aborted).toBe(true);
      finish();
      await vi.advanceTimersByTimeAsync(100);
      expect(service.get(id).resume?.draft).toBeNull();
      expect(service.get(id).resume?.approvedAt).toBeNull();
    } finally {
      service.stop();
      vi.useRealTimers();
    }
  });

  it("starts an explicit rewrite immediately during the automatic grace period", async () => {
    vi.useFakeTimers();
    const base = createDeterministicJobFinderAiClient();
    const createResumeDraft = vi.fn(
      (input: Parameters<typeof base.createResumeDraft>[0]) =>
        base.createResumeDraft(input),
    );
    const { store, id, service } = setup({
      aiClient: { ...base, createResumeDraft },
    });
    try {
      store.moveJobs({ selection: { ids: [id] }, to: "shortlisted" });
      service.rewrite(id);
      await vi.advanceTimersByTimeAsync(0);
      expect(createResumeDraft).toHaveBeenCalledOnce();
    } finally {
      service.stop();
      vi.useRealTimers();
    }
  });
  it("keeps the last tailored approval available to Undo after choosing Original", async () => {
    const { store, service, id } = setup();
    store.moveJobs({ selection: { ids: [id] }, to: "shortlisted" });
    await waitFor(() => expect(service.get(id).resume?.state).toBe("ready"));
    const before = await service.approve(id);
    const original = service.setLevel(id, "original");
    expect(original).toMatchObject({
      level: "original",
      state: "ready",
      draft: null,
      approvedAt: null,
    });
    expect(service.undoLevel(id, original.levelChangeId!)).toMatchObject({
      level: before.level,
      draft: before.draft,
      approvedAt: before.approvedAt,
      pdfPath: before.pdfPath,
      pdfSha256: before.pdfSha256,
    });
  });

  it("makes Original approvable while its old tailored write is still running", async () => {
    const base = createDeterministicJobFinderAiClient();
    let writeSignal: AbortSignal | undefined;
    const createResumeDraft: typeof base.createResumeDraft = (input) => {
      writeSignal = input.signal;
      return new Promise((_resolve, reject) => {
        input.signal?.addEventListener("abort", () =>
          reject(new DOMException("Stopped", "AbortError")),
        );
      });
    };
    const { store, service, id, renderResumeArtifact } = setup({
      aiClient: { ...base, createResumeDraft },
    });
    store.moveJobs({ selection: { ids: [id] }, to: "shortlisted" });
    await waitFor(() => expect(writeSignal).toBeDefined());

    expect(service.setLevel(id, "original")).toMatchObject({
      level: "original",
      state: "ready",
      draft: null,
    });
    expect(writeSignal?.aborted).toBe(true);
    const approved = await service.approve(id);
    expect(approved.approvedAt).not.toBeNull();
    expect(approved.draft).toBeNull();
    expect(renderResumeArtifact).not.toHaveBeenCalled();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(service.get(id).resume?.approvedAt).toBe(approved.approvedAt);
    expect(stageOf(store, id)).toBe("resume");
  });
  it.each(["light", "tailored", "aggressive"] as const)(
    "%s preserves the writer's visibility choice for saved work history",
    async (level) => {
      const seed = createSeed();
      const { store, id } = setup();
      const base = createDeterministicJobFinderAiClient();
      const draft = await writeResume(
        {
          aiClient: {
            ...base,
            createResumeDraft: async (input) => ({
              ...(await base.createResumeDraft(input)),
              experienceEntries: [],
              coverageMetadata: input.profile.experiences.map((role) => ({
                profileRecordId: role.id,
                classification: "omitted" as const,
                careerFamilyFit: "unrelated" as const,
                reasons: ["Shorten unrelated work."],
                reviewGuidance: [],
                coversMeaningfulGap: false,
              })),
            }),
          },
          documentManager: {
            listResumeTemplates: () => [],
            renderResumeArtifact: () =>
              Promise.reject(new Error("No preview needed")),
          },
        },
        { ...seed, job: store.getJob(id)!, level },
      );
      const section = draft?.sections.find(
        (section) => section.kind === "experience",
      );
      expect(section?.included).toBe(true);
      expect(section?.entries.filter((entry) => entry.included)).toEqual([]);
      for (const role of seed.profile.experiences.filter(
        (role) => !role.isDraft,
      )) {
        const entry = section?.entries.find(
          (entry) => entry.profileRecordId === role.id,
        );
        expect(entry).toMatchObject({
          title: role.title,
          subtitle: role.companyName,
          startDate: role.startDate,
          endDate: role.endDate,
          isCurrent: role.isCurrent,
          summary: role.summary?.trim() || null,
          included: false,
        });
        expect(entry?.bullets.map((bullet) => bullet.text)).toEqual(
          role.achievements,
        );
      }
    },
  );

  it.each([
    ["Product designer using Kubernetes for the listed platform work.", true],
    ["Product designer with 8 years of experience.", true],
    ["Product designer who improved throughput by 999999 percent.", true],
  ] as const)(
    "preserves the model's Aggressive output for %s",
    async (text, keep) => {
      const seed = createSeed();
      const profile = { ...seed.profile, yearsExperience: 7 };
      const base = createDeterministicJobFinderAiClient();
      const checkResumeClaims = vi.fn<
        NonNullable<typeof base.checkResumeClaims>
      >(() =>
        Promise.reject(new Error("Aggressive must not call the model checker")),
      );
      const { store, id } = setup();
      const job = {
        ...store.getJob(id)!,
        description:
          "The job asks for Kubernetes and 8 years of experience. " +
          store.getJob(id)!.description,
      };
      const draft = await writeResume(
        {
          aiClient: {
            ...base,
            checkResumeClaims,
            createResumeDraft: async (input) => ({
              ...(await base.createResumeDraft(input)),
              summary: text,
            }),
          },
          documentManager: {
            listResumeTemplates: () => [],
            renderResumeArtifact: () =>
              Promise.reject(new Error("No preview needed")),
          },
        },
        { ...seed, profile, job, level: "aggressive" },
      );
      expect(checkResumeClaims).not.toHaveBeenCalled();
      expect(
        draft?.sections.find((section) => section.kind === "summary")?.text,
      ).toBe(keep ? text : profile.summary);
    },
  );

  it("keeps a real skill that contains a number in Aggressive", async () => {
    const seed = createSeed();
    const base = createDeterministicJobFinderAiClient();
    const { store, id } = setup();
    const draft = await writeResume(
      {
        aiClient: {
          ...base,
          createResumeDraft: async (input) => {
            const written = await base.createResumeDraft(input);
            return {
              ...written,
              coreSkills: [...written.coreSkills, "SCORM 1.2"],
            };
          },
        },
        documentManager: {
          listResumeTemplates: () => [],
          renderResumeArtifact: () =>
            Promise.reject(new Error("No preview needed")),
        },
      },
      { ...seed, job: store.getJob(id)!, level: "aggressive" },
    );
    const skills = draft?.sections
      .filter((section) => section.kind === "skills")
      .flatMap((section) =>
        section.bullets
          .filter((bullet) => bullet.included)
          .map((bullet) => bullet.text),
      );
    expect(skills).toContain("SCORM 1.2");
  });

  it("shares the writer's paused state with Daily until the profile changes", async () => {
    vi.useFakeTimers();
    const seed = createSeed();
    const { store, id, service } = setup({
      readInputs: () =>
        Promise.resolve({
          ...seed,
          profile: createFreshStartCandidateProfile(),
        }),
    });
    try {
      store.moveJobs({ selection: { ids: [id] }, to: "shortlisted" });
      expect(resumeWriterWaitingForProfile(store)).toBe(false);
      await vi.advanceTimersByTimeAsync(1_500);
      expect(resumeWriterWaitingForProfile(store)).toBe(true);
      createProfileStore(store).patch({ fields: { headline: "Designer" } });
      expect(resumeWriterWaitingForProfile(store)).toBe(false);
    } finally {
      service.stop();
      vi.useRealTimers();
    }
  });

  it.each(["profile facts", "resume source"] as const)(
    "keeps revoked drafts queued through an empty Profile cutover, then wakes on %s",
    async (recovery) => {
      const seed = createSeed();
      let profile = seed.profile;
      const readInputs = vi.fn(() =>
        Promise.resolve({
          profile,
          searchPreferences: seed.searchPreferences,
          settings: seed.settings,
        }),
      );
      const { store, service, id } = setup({ readInputs });
      store.moveJobs({ selection: { ids: [id] }, to: "shortlisted" });
      await waitFor(() => expect(service.get(id).resume?.state).toBe("ready"));
      const before = service.get(id).resume!.draft!;
      await service.approve(id);
      expect(service.get(id).resume?.approvedAt).not.toBeNull();
      service.stop();
      profile = createFreshStartCandidateProfile();
      const profileStore = createProfileStore(store);
      readInputs.mockClear();
      service.start();
      await waitFor(() => expect(readInputs).toHaveBeenCalled());
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(service.get(id).resume).toMatchObject({
        state: "queued",
        approvedAt: null,
        draft: { status: "stale", sections: before.sections },
      });
      expect(readInputs).toHaveBeenCalledTimes(1);
      if (recovery === "profile facts") {
        profile = {
          ...profile,
          headline: "Product Designer",
          skills: ["Figma"],
        };
        profileStore.patch({
          fields: { headline: profile.headline },
          lists: { skills: profile.skills },
        });
      } else {
        profile = {
          ...profile,
          baseResume: {
            ...profile.baseResume,
            textContent:
              "Synthetic Product Designer. Figma, user research and accessibility.",
          },
        };
        profileStore.setResumeSource(profile.baseResume);
      }
      await waitFor(() => expect(service.get(id).resume?.state).toBe("ready"));
      expect(readInputs.mock.calls.length).toBeGreaterThan(1);
    },
  );

  it("keeps cleared header and role fields through a targeted rewrite, reopen, another edit and export", async () => {
    const directory = mkdtempSync(path.join(tmpdir(), "resume-edits-"));
    cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
    const file = path.join(directory, "jobs.sqlite");
    const documents: ResumeRenderDocument[] = [];
    const seed = createSeed();
    const profile = {
      ...seed.profile,
      headline: "Profile headline",
      currentLocation: "Profile city",
      summary: "First source.",
    };
    const role = profile.experiences[0]!;
    const deps: Partial<ResumeServiceDeps> = {
      readInputs: () =>
        Promise.resolve({
          profile,
          settings: seed.settings,
          searchPreferences: seed.searchPreferences,
        }),
      aiClient: {
        ...createDeterministicJobFinderAiClient(),
        createResumeDraft: (request) =>
          Promise.resolve(
            completeTailoredResumeDraft(
              request.currentResume
                ? {
                    edits: [
                      {
                        fieldId: "section_summary:text",
                        text: "New opening.",
                        evidenceRefs: ["profile:summary"],
                      },
                    ],
                  }
                : {
                    summary: {
                      text: "My opening.",
                      evidenceRefs: ["profile:summary"],
                    },
                    experienceEntries: [
                      {
                        profileRecordId: role.id,
                        bullets: [
                          {
                            text: "Built an accessible editor.",
                            evidenceRefs: ["profile:summary"],
                            jobRef: "description",
                          },
                        ],
                      },
                    ],
                  },
              request,
            ),
          ),
      },
      documentManager: {
        listResumeTemplates: () => [],
        renderResumePreview: ({ renderDocument }) => {
          documents.push(renderDocument);
          return Promise.resolve({ html: "<p>Preview</p>" });
        },
        renderResumeArtifact: ({ renderDocument, targetPath }) => {
          documents.push(renderDocument);
          return Promise.resolve({
            format: "pdf",
            fileName: "resume.pdf",
            storagePath: targetPath ?? "/exports/resume.pdf",
            sha256: "a".repeat(64),
          });
        },
      },
    };
    const { service, store, id, close } = setup(deps, file);
    store.moveJobs({ selection: { ids: [id] }, to: "shortlisted" });
    await waitFor(() => expect(service.get(id).resume?.state).toBe("ready"));
    const approved = await service.approve(id);
    const roles = approved.draft!.sections.find(
      (s) => s.kind === "experience",
    )!;
    const entry = roles.entries.find((r) => r.profileRecordId === role.id)!;
    const bullet = entry.bullets[0]!;
    const first = service.edit({
      jobId: id,
      expectedUpdatedAt: approved.updatedAt,
      identity: {
        location: null,
        headline: null,
        email: "chosen@example.test",
      },
      sections: [
        { id: "section_summary", fields: { text: "My edited opening." } },
        {
          id: roles.id,
          entries: [
            {
              id: entry.id,
              fields: { startDate: "2024", title: "Edited title" },
              bullets: [
                { id: bullet.id, fields: { text: "Edited accomplishment." } },
              ],
            },
          ],
        },
      ],
    });
    expect(first.approvedAt).toBeNull();
    expect(first.pdfPath).toBeNull();
    expect
      .soft(
        first
          .draft!.sections.find((s) => s.id === roles.id)!
          .entries.find((r) => r.id === entry.id)!.dateRange,
      )
      .toBeNull();
    profile.summary = "New source.";
    service.rewriteWithNote(id, "Rewrite the opening only.");
    await waitFor(() => expect(service.get(id).resume?.state).toBe("ready"));
    close();
    const reopened = setup(deps, file).service;
    const saved = reopened.get(id).resume!;
    const next = reopened.edit({
      jobId: id,
      expectedUpdatedAt: saved.updatedAt,
      identity: { phone: "555-0100" },
    }).draft!;
    expect(next.writerReview?.lastRevision).toEqual([
      {
        fieldId: "section_summary:text",
        before: "My edited opening.",
        after: "New opening.",
      },
    ]);
    const review = next.writerReview!;
    const oldLine = review.lines.find((line) => line.fieldId === bullet.id)!;
    expect(
      review.sources.find((source) => source.id === oldLine.evidenceRefs[0])
        ?.text,
    ).toBe("First source.");
    expect(
      review.sources.find((source) => source.id === "profile:summary")?.text,
    ).toBe("New source.");
    expect
      .soft(
        next.sections
          .find((s) => s.kind === "summary")!
          .sourceRefs.find((ref) => ref.sourceId === "tailor_base:summary")
          ?.snippet,
      )
      .toBe("First source.");
    await reopened.preview(id, next);
    await reopened.exportPdf(id, "/exports/latest.pdf");
    expect(documents.at(-1)).toEqual(documents.at(-2));
    const document = documents.at(-1)!;
    expect.soft(document).toMatchObject({ location: null, headline: null });
    expect(document.contactItems.map((item) => item.text)).toEqual(
      expect.arrayContaining(["555-0100", "chosen@example.test"]),
    );
    expect(
      document.sections
        .find((s) => s.id === roles.id)!
        .entries.find((r) => r.id === entry.id),
    ).toMatchObject({
      title: "Edited title",
      startDate: "2024",
      bullets: [{ id: bullet.id, text: "Edited accomplishment." }],
    });
    expect(JSON.stringify(document)).not.toContain("First source.");
  });

  it("edits one summary without reproducing or dropping the rest, with an exact Undo", async () => {
    const { store, service, id } = setup();
    store.moveJobs({ selection: { ids: [id] }, to: "shortlisted" });
    await waitFor(() => expect(service.get(id).resume?.state).toBe("ready"));
    const before = service.get(id).resume!;
    const summary = before.draft!.sections.find(
      (section) => section.kind === "summary",
    )!;
    const edit = service.edit({
      jobId: id,
      expectedUpdatedAt: before.updatedAt,
      sections: [{ id: summary.id, fields: { text: "My exact summary." } }],
    });
    expect(edit.draft).toEqual({
      ...before.draft,
      sections: before.draft!.sections.map((section) =>
        section.id === summary.id
          ? { ...section, text: "My exact summary." }
          : section,
      ),
    });
    expect(service.undoChange(id, edit.undoId!).draft).toEqual(before.draft);
  });

  it("rejects partial full-draft saves and nonexistent edit targets without changing the resume", async () => {
    const { store, service, id } = setup();
    store.moveJobs({ selection: { ids: [id] }, to: "shortlisted" });
    await waitFor(() => expect(service.get(id).resume?.state).toBe("ready"));
    const before = service.get(id).resume!;
    expect(() =>
      service.saveDraft(
        id,
        { ...before.draft!, sections: [] },
        before.updatedAt,
      ),
    ).toThrow("remove existing resume content");
    expect(() =>
      service.edit({
        jobId: id,
        expectedUpdatedAt: before.updatedAt,
        sections: [{ id: "missing", fields: { text: "No" } }],
      }),
    ).toThrow("no longer exists");
    expect(service.get(id).resume).toEqual(before);
  });
  it("keeps edit Undo and its previous approval, PDF and stage after reopening the store", async () => {
    const directory = mkdtempSync(path.join(tmpdir(), "resume-undo-"));
    cleanups.unshift(() => rmSync(directory, { recursive: true, force: true }));
    const filePath = path.join(directory, "jobs.sqlite");
    const { store, service, id, close } = setup({}, filePath);
    store.moveJobs({ selection: { ids: [id] }, to: "shortlisted" });
    await waitFor(() => expect(service.get(id).resume?.state).toBe("ready"));
    const firstApproval = await service.approve(id);
    service.undoChange(id, firstApproval.undoId!);
    expect(store.getJob(id)?.stage).toBe("shortlisted");
    expect(service.get(id).resume?.approvedAt).toBeNull();
    await service.approve(id);
    const before = service.get(id).resume!;
    const edited = service.saveDraft(
      id,
      { ...before.draft!, targetPageCount: 3 },
      before.updatedAt,
    );
    expect(store.getJob(id)?.stage).toBe("shortlisted");
    expect(createResumeStore(store).pdfPathsInUse()).toContain(before.pdfPath);
    close();
    const reopened = openJobStore(filePath);
    cleanups.push(() => reopened.close());
    const restored = createResumeStore(reopened).undoChange(id, edited.undoId!);
    expect(restored).toMatchObject({
      draft: before.draft,
      approvedAt: before.approvedAt,
      pdfPath: before.pdfPath,
      pdfSha256: before.pdfSha256,
    });
    expect(reopened.getJob(id)?.stage).toBe("resume");
  });

  it("refuses an older edit Undo after another save or a later job move", async () => {
    const { store, service, id } = setup();
    store.moveJobs({ selection: { ids: [id] }, to: "shortlisted" });
    await waitFor(() => expect(service.get(id).resume?.state).toBe("ready"));
    const before = service.get(id).resume!;
    const first = service.saveDraft(
      id,
      { ...before.draft!, targetPageCount: 1 },
      before.updatedAt,
    );
    const next = service.saveDraft(
      id,
      { ...before.draft!, targetPageCount: 3 },
      first.updatedAt,
    );
    expect(() => service.undoChange(id, first.undoId!)).toThrow(
      "changed since",
    );
    expect(service.get(id).resume?.draft?.targetPageCount).toBe(3);
    store.setStage([id], "applied");
    expect(() => service.undoChange(id, next.undoId!)).toThrow("changed since");
    expect(store.getJob(id)?.stage).toBe("applied");
  });

  it("undoes approval and then its preceding edit, each against the exact restored version", async () => {
    const { store, service, id } = setup();
    store.moveJobs({ selection: { ids: [id] }, to: "shortlisted" });
    await waitFor(() => expect(service.get(id).resume?.state).toBe("ready"));
    const before = service.get(id).resume!;
    const edit = service.saveDraft(
      id,
      { ...before.draft!, targetPageCount: 3 },
      before.updatedAt,
    );
    const approval = await service.approve(id);
    service.undoChange(id, approval.undoId!);
    expect(service.undoChange(id, edit.undoId!).draft).toEqual(before.draft);
  });

  it.each([false, true])(
    "keeps an edit unapproved after moving to Find jobs and shortlisting again (same clock: %s)",
    async (sameClock) => {
      const { store, service, id } = setup();
      store.moveJobs({ selection: { ids: [id] }, to: "shortlisted" });
      await waitFor(() => expect(service.get(id).resume?.state).toBe("ready"));
      const approved = await service.approve(id);
      const edit = service.saveDraft(
        id,
        { ...approved.draft!, targetPageCount: 3 },
        approved.updatedAt,
      );
      const clock = vi
        .spyOn(Date, "now")
        .mockReturnValue(
          sameClock
            ? Date.parse(edit.updatedAt)
            : Date.parse(edit.updatedAt) + 1000,
        );
      try {
        store.moveJobs({ selection: { ids: [id] }, to: "found" });
        store.moveJobs({ selection: { ids: [id] }, to: "shortlisted" });
        const beforeUndo = service.get(id);
        expect(() => service.undoChange(id, edit.undoId!)).toThrow(
          "changed since",
        );
        expect(service.get(id)).toEqual(beforeUndo);
        expect(beforeUndo.job.stage).toBe("shortlisted");
        expect(beforeUndo.resume).toMatchObject({
          approvedAt: null,
          pdfPath: null,
          updatedAt: edit.updatedAt,
        });
      } finally {
        clock.mockRestore();
      }
    },
  );

  it("does not approve a draft edited while its PDF is rendering", async () => {
    const { store, service, id, renderResumeArtifact } = setup();
    store.moveJobs({ selection: { ids: [id] }, to: "shortlisted" });
    await waitFor(() => expect(service.get(id).resume?.state).toBe("ready"));
    const before = service.get(id).resume!;
    renderResumeArtifact.mockImplementationOnce(() => {
      service.saveDraft(
        id,
        { ...before.draft!, targetPageCount: 3 },
        before.updatedAt,
      );
      return Promise.resolve({
        format: "pdf",
        fileName: "resume.pdf",
        storagePath: "/exports/stale.pdf",
        sha256: "a".repeat(64),
        pageCount: 1,
        warnings: [],
      });
    });
    await expect(service.approve(id)).rejects.toThrow("changed since");
    expect(service.get(id).resume).toMatchObject({
      approvedAt: null,
      draft: { targetPageCount: 3 },
    });
    expect(store.getJob(id)?.stage).toBe("shortlisted");
  });
  it("also keeps a level Undo from restoring approval across a triage round trip", async () => {
    const { store, service, id } = setup();
    store.moveJobs({ selection: { ids: [id] }, to: "shortlisted" });
    await waitFor(() => expect(service.get(id).resume?.state).toBe("ready"));
    await service.approve(id);
    const level = service.setLevel(id, "light");
    await waitFor(() => expect(service.get(id).resume?.state).toBe("ready"));
    store.moveJobs({ selection: { ids: [id] }, to: "found" });
    store.moveJobs({ selection: { ids: [id] }, to: "shortlisted" });
    const current = service.get(id);
    expect(() => service.undoLevel(id, level.levelChangeId!)).toThrow(
      "changed since",
    );
    expect(service.get(id)).toEqual(current);
    expect(current.resume?.approvedAt).toBeNull();
    expect(current.job.stage).toBe("shortlisted");
  });
  it("keeps each level Undo bound to its own change after writing finishes", async () => {
    const { store, service, id } = setup();
    store.moveJobs({ selection: { ids: [id] }, to: "shortlisted" });
    await waitFor(() => expect(service.get(id).resume?.state).toBe("ready"));
    const original = service.get(id).resume!.level;
    const first = service.setLevel(id, "aggressive");
    await waitFor(() => expect(service.get(id).resume?.state).toBe("ready"));
    expect(service.undoLevel(id, first.levelChangeId!)).toMatchObject({
      level: original,
    });
    const second = service.setLevel(id, "light");
    service.setLevel(id, "aggressive");
    expect(() => service.undoLevel(id, second.levelChangeId!)).toThrow(
      "changed since",
    );
    expect(service.get(id).resume?.level).toBe("aggressive");
  });

  it("keeps a later editor save when an older level change is undone", async () => {
    const { store, service, id } = setup();
    store.moveJobs({ selection: { ids: [id] }, to: "shortlisted" });
    await waitFor(() => expect(service.get(id).resume?.state).toBe("ready"));
    const changed = service.setLevel(id, "light");
    await waitFor(() => expect(service.get(id).resume?.state).toBe("ready"));
    const current = service.get(id).resume!;
    const { undoId: _undoId, ...saved } = service.saveDraft(
      id,
      current.draft!,
      current.updatedAt,
    );
    expect(_undoId).not.toBeNull();
    expect(() => service.undoLevel(id, changed.levelChangeId!)).toThrow(
      "changed since",
    );
    expect(service.get(id).resume).toEqual(saved);
  });

  it("writes a resume after the shortlist Undo grace period, and approving it hands the job to Apply", async () => {
    const { store, service, id } = setup();
    expect(service.get(id).resume).toBeNull();

    store.moveJobs({ selection: { ids: [id] }, to: "shortlisted" });
    await waitFor(() => expect(service.get(id).resume?.state).toBe("ready"));
    expect(service.get(id).resume?.draft?.sections.length).toBeGreaterThan(0);

    const approved = await service.approve(id);
    expect(approved.approvedAt).not.toBeNull();
    expect(approved.pdfPath).toBe("/exports/resume.pdf");
    expect(approved.pdfSha256).toBe("a".repeat(64));
    expect(stageOf(store, id)).toBe("resume");
  });

  it("puts an approved resume back, approval included, when a level change is undone", async () => {
    const { store, service, id } = setup();
    store.moveJobs({ selection: { ids: [id] }, to: "shortlisted" });
    await waitFor(() => expect(service.get(id).resume?.state).toBe("ready"));
    await service.approve(id);
    const level = service.get(id).resume!.level;

    const changed = service.setLevel(id, "aggressive");
    expect(changed.approvedAt).toBeNull();
    expect(changed.previousLevel).toBe(level);
    expect(stageOf(store, id)).toBe("shortlisted");

    const undone = service.undoLevel(id);
    expect(undone.level).toBe(level);
    expect(undone.approvedAt).not.toBeNull();
    expect(undone.pdfSha256).toBe("a".repeat(64));
    expect(stageOf(store, id)).toBe("resume");
  });

  it("stops writing when the job is moved back to Find jobs, and writes again if it returns", async () => {
    const aiClient = createDeterministicJobFinderAiClient();
    let started = 0;
    const slowClient = {
      ...aiClient,
      createResumeDraft: (
        input: Parameters<typeof aiClient.createResumeDraft>[0],
      ) => {
        started += 1;
        return new Promise<never>((_resolve, reject) => {
          input.signal?.addEventListener("abort", () =>
            reject(new DOMException("Stopped", "AbortError")),
          );
        });
      },
    };
    const { store, service, id } = setup({ aiClient: slowClient as never });
    store.moveJobs({ selection: { ids: [id] }, to: "shortlisted" });
    await waitFor(() => expect(service.get(id).resume?.state).toBe("writing"));

    store.moveJobs({ selection: { ids: [id] }, to: "found" });
    await waitFor(() => expect(service.get(id).resume?.state).toBe("queued"));

    store.moveJobs({ selection: { ids: [id] }, to: "shortlisted" });
    await waitFor(() => expect(started).toBe(2));
  });

  it("says why a resume could not be written, and writes it again on request", async () => {
    const aiClient = createDeterministicJobFinderAiClient();
    let fail = true;
    const flaky = {
      ...aiClient,
      createResumeDraft: (
        input: Parameters<typeof aiClient.createResumeDraft>[0],
      ) =>
        fail
          ? Promise.reject(new Error("The model returned nothing."))
          : aiClient.createResumeDraft(input),
    };
    const { store, service, id } = setup({ aiClient: flaky as never });
    store.moveJobs({ selection: { ids: [id] }, to: "shortlisted" });
    await waitFor(() => expect(service.get(id).resume?.state).toBe("failed"));
    expect(service.get(id).resume?.error).toContain(
      "The model returned nothing.",
    );

    fail = false;
    service.rewrite(id);
    await waitFor(() => expect(service.get(id).resume?.state).toBe("ready"));
  });
});

it.each(["light", "tailored", "aggressive"] as const)(
  "%s retains the complete model-written summary without a second model veto",
  async (level) => {
    const seed = createSeed();
    const base = createDeterministicJobFinderAiClient();
    const { store, id } = setup();
    const summary =
      "The model's full written result. " +
      "Detailed evidence remains. ".repeat(200);
    const checkResumeClaims = vi.fn<NonNullable<typeof base.checkResumeClaims>>(
      () => Promise.reject(new Error("No side-model veto")),
    );
    const draft = await writeResume(
      {
        aiClient: {
          ...base,
          checkResumeClaims,
          createResumeDraft: async (input) => ({
            ...(await base.createResumeDraft(input)),
            summary,
          }),
        },
        documentManager: {
          listResumeTemplates: () => [],
          renderResumeArtifact: () =>
            Promise.reject(new Error("No preview needed")),
        },
      },
      { ...seed, job: store.getJob(id)!, level },
    );
    expect(
      draft?.sections.find((section) => section.kind === "summary")?.text,
    ).toBe(summary.trim());
    expect(checkResumeClaims).not.toHaveBeenCalled();
  },
);

it("recovers a 183-job shortlist after a startup read error, interruption and isolated writer failures", async () => {
  vi.useFakeTimers();
  try {
    const seed = createSeed();
    const base = createDeterministicJobFinderAiClient();
    const attempts = new Map<number, number>();
    const readInputs = vi
      .fn(() => Promise.resolve(seed))
      .mockRejectedValueOnce(
        new Error("Profile store temporarily unavailable"),
      );
    const createResumeDraft = vi.fn(
      async (input: Parameters<typeof base.createResumeDraft>[0]) => {
        const n = Number(input.job.sourceJobId);
        attempts.set(n, (attempts.get(n) ?? 0) + 1);
        if (n === 7 || n === 156)
          throw new Error("Could not render this job's PDF");
        if (n === 54 && attempts.get(n) === 1) {
          throw new ModelRequestHttpError("Overloaded", 503, null);
        }
        if (n === 12 && attempts.get(n) === 1) {
          await new Promise<void>((resolve) =>
            input.signal!.addEventListener("abort", () => resolve(), {
              once: true,
            }),
          );
        }
        return base.createResumeDraft(input);
      },
    );
    const { store, service, id } = setup({
      readInputs,
      aiClient: { ...base, createResumeDraft },
    });
    const ids = [
      id,
      ...store.saveFoundJobs({
        searchId: null,
        jobs: Array.from({ length: 182 }, (_, i) => found(i + 2)),
      }).added,
    ];
    expect(ids).toHaveLength(183);
    store.moveJobs({ selection: { ids }, to: "shortlisted" });
    await vi.advanceTimersByTimeAsync(32_000);
    expect(service.get(12).resume?.state).toBe("writing");
    expect(service.get(7).resume?.state).toBe("failed");
    expect(service.get(183).resume?.state).not.toBe("ready");
    service.stop();
    service.start();
    await vi.advanceTimersByTimeAsync(60_000);
    const statuses = createResumeStore(store).statuses(ids);
    expect(
      ids.filter((jobId) => statuses.get(jobId)?.state === "ready"),
    ).toHaveLength(181);
    expect(
      ids.filter((jobId) => statuses.get(jobId)?.state === "failed"),
    ).toEqual([7, 156]);
    expect(attempts.size).toBe(183);
    expect([...attempts].filter(([, count]) => count > 1)).toEqual([
      [12, 2],
      [54, 2],
    ]);
    expect(service.get(183).resume?.draft?.jobId).toBe("183");
  } finally {
    vi.useRealTimers();
  }
}, 30_000);

it("retries an explicit write after overload even with automatic writing off", async () => {
  vi.useFakeTimers();
  try {
    const seed = createSeed();
    seed.settings.writeResumesOnShortlist = false;
    const base = createDeterministicJobFinderAiClient();
    const createResumeDraft = vi
      .fn(base.createResumeDraft.bind(base))
      .mockRejectedValueOnce(
        new ModelRequestHttpError("Overloaded", 503, null),
      );
    const { store, service, id } = setup({
      readInputs: () => Promise.resolve(seed),
      aiClient: { ...base, createResumeDraft },
    });
    store.moveJobs({ selection: { ids: [id] }, to: "shortlisted" });
    service.rewrite(id);
    await vi.advanceTimersByTimeAsync(32_000);
    expect(service.get(id).resume?.state).toBe("ready");
    expect(createResumeDraft).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});

it("recovers a requested write after a profile read fails before taking a lease", async () => {
  vi.useFakeTimers();
  try {
    const seed = createSeed();
    seed.settings.writeResumesOnShortlist = false;
    const readInputs = vi.fn(() => Promise.resolve(seed));
    const { store, service, id } = setup({ readInputs });
    store.moveJobs({ selection: { ids: [id] }, to: "shortlisted" });
    await vi.advanceTimersByTimeAsync(0);
    readInputs.mockRejectedValueOnce(
      new Error("Transient profile read failure"),
    );
    service.rewrite(id);
    await vi.advanceTimersByTimeAsync(0);
    expect(service.get(id).resume).toBeNull();
    store.notify({ cause: "settings", stages: [], ids: null, searchId: null });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(service.get(id).resume?.state).toBe("ready");
  } finally {
    vi.useRealTimers();
  }
});

it("retries a parked rewrite without replacing its Undo or carrying the note across a level change", async () => {
  vi.useFakeTimers();
  try {
    const base = createDeterministicJobFinderAiClient();
    const createResumeDraft = vi.fn(base.createResumeDraft.bind(base));
    const { store, service, id } = setup({
      aiClient: { ...base, createResumeDraft },
    });
    store.moveJobs({ selection: { ids: [id] }, to: "shortlisted" });
    service.setLevel(id, "tailored");
    await vi.advanceTimersByTimeAsync(0);
    createResumeDraft.mockRejectedValueOnce(
      new ModelRequestHttpError("Request rejected", 422, null),
    );
    const first = service.rewriteWithNote(id, "Shorten the summary.");
    await vi.advanceTimersByTimeAsync(0);
    expect(service.get(id).resume).toMatchObject({
      state: "queued",
      levelChangeId: first!.levelChangeId,
    });
    createResumeDraft.mockRejectedValueOnce(
      new Error("Isolated render failure"),
    );
    service.rewrite(id);
    await vi.advanceTimersByTimeAsync(0);
    expect(service.get(id).resume).toMatchObject({
      state: "failed",
      levelChangeId: first!.levelChangeId,
    });
    expect(
      createResumeDraft.mock.calls.at(-1)?.[0].currentResume,
    ).toBeDefined();
    service.setLevel(id, "light");
    await vi.advanceTimersByTimeAsync(0);
    expect(service.get(id).resume).toMatchObject({
      level: "light",
      state: "ready",
    });
    expect(
      createResumeDraft.mock.calls.at(-1)?.[0].currentResume,
    ).toBeUndefined();
    expect(
      createResumeDraft.mock.calls
        .at(-1)?.[0]
        .researchContext?.companyNotes.join(" "),
    ).not.toContain("Shorten the summary");
  } finally {
    vi.useRealTimers();
  }
});

it("caps automatic background resume writers to bounded overlap while a job search is running, without blocking explicit rewrites", async () => {
  const releases: Array<() => void> = [];
  const base = createDeterministicJobFinderAiClient();
  const createResumeDraft = vi.fn(
    async (input: Parameters<typeof base.createResumeDraft>[0]) => {
      await new Promise<void>((resolve) => {
        releases.push(resolve);
      });
      return base.createResumeDraft(input);
    },
  );
  const { store, service } = setup({
    aiClient: { ...base, createResumeDraft },
  });
  const search = store.searches.start(JobSearchSettingsSchema.parse({}), 1);
  const ids = store.saveFoundJobs({
    searchId: search.id,
    jobs: [found(10), found(11), found(12), found(13)],
  }).added;
  store.moveJobs({ selection: { ids }, to: "shortlisted" });
  // On standard speed, up to 2 automatic pure-AI writers overlap safely with
  // active search while the remaining 2 stay queued until search ends.
  await waitFor(() => expect(createResumeDraft).toHaveBeenCalledTimes(2));
  await new Promise((resolve) => setTimeout(resolve, 400));
  expect(createResumeDraft).toHaveBeenCalledTimes(2);

  // Explicit user-triggered rewrite still starts immediately even while search is running.
  service.rewrite(ids[3]!);
  await waitFor(() => expect(createResumeDraft).toHaveBeenCalledTimes(3));

  // Finish the search and release in-flight writers; the remaining deferred job finishes automatically.
  store.searches.finish(search.id, "done");
  while (releases.length > 0) releases.shift()!();
  await waitFor(() => expect(createResumeDraft).toHaveBeenCalledTimes(4));
  while (releases.length > 0) releases.shift()!();
  await waitFor(() =>
    expect(
      ids.every((jobId) => service.get(jobId).resume?.state === "ready"),
    ).toBe(true),
  );
});

it("does not throttle automatic background resume writers while a job search is parked with an error", async () => {
  const releases: Array<() => void> = [];
  const base = createDeterministicJobFinderAiClient();
  const createResumeDraft = vi.fn(
    async (input: Parameters<typeof base.createResumeDraft>[0]) => {
      await new Promise<void>((resolve) => {
        releases.push(resolve);
      });
      return base.createResumeDraft(input);
    },
  );
  const { store, service } = setup({
    aiClient: { ...base, createResumeDraft },
  });
  const search = store.searches.start(JobSearchSettingsSchema.parse({}), 1);
  store.searches.setRunningError(
    search.id,
    "Paused until the person confirms login.",
  );
  const ids = store.saveFoundJobs({
    searchId: search.id,
    jobs: [found(20), found(21)],
  }).added;
  store.moveJobs({ selection: { ids }, to: "shortlisted" });

  // Both background writers start concurrently because the search is parked, not active.
  await waitFor(() => expect(createResumeDraft).toHaveBeenCalledTimes(2));
  while (releases.length > 0) releases.shift()!();
  await waitFor(() =>
    expect(
      ids.every((jobId) => service.get(jobId).resume?.state === "ready"),
    ).toBe(true),
  );
});

it("defers background writers queued before a search started once the search is running", async () => {
  const releases: Array<() => void> = [];
  const base = createDeterministicJobFinderAiClient();
  const createResumeDraft = vi.fn(
    async (input: Parameters<typeof base.createResumeDraft>[0]) => {
      await new Promise<void>((resolve) => {
        releases.push(resolve);
      });
      return base.createResumeDraft(input);
    },
  );
  const { store, service } = setup({
    aiClient: { ...base, createResumeDraft },
  });
  // Shortlist 8 jobs BEFORE any search starts so 6 acquire limiter slots and 2 wait on writers.acquire().
  const ids = store.saveFoundJobs({
    searchId: null,
    jobs: Array.from({ length: 8 }, (_, index) => found(30 + index)),
  }).added;
  store.moveJobs({ selection: { ids }, to: "shortlisted" });
  await waitFor(() => expect(createResumeDraft).toHaveBeenCalledTimes(6));

  // Start a search while those 6 writers are active and 2 are waiting on the limiter.
  const search = store.searches.start(JobSearchSettingsSchema.parse({}), 1);

  // Release 2 of the 6 active writers (4 still active >= MAX_WRITERS_DURING_SEARCH).
  releases.shift()!();
  releases.shift()!();
  await new Promise((resolve) => setTimeout(resolve, 250));
  // The 2 pre-queued writers must defer instead of bypassing the active-search cap.
  expect(createResumeDraft).toHaveBeenCalledTimes(6);

  // Finish the search and release remaining writers; the 2 deferred jobs complete.
  store.searches.finish(search.id, "done");
  while (releases.length > 0) releases.shift()!();
  await waitFor(() => expect(createResumeDraft).toHaveBeenCalledTimes(8));
  while (releases.length > 0) releases.shift()!();
  await waitFor(() =>
    expect(
      ids.every((jobId) => service.get(jobId).resume?.state === "ready"),
    ).toBe(true),
  );
});

it("uses live isSearchActive override so a parked search without a stored error does not throttle resumes", async () => {
  const releases: Array<() => void> = [];
  const base = createDeterministicJobFinderAiClient();
  const createResumeDraft = vi.fn(
    async (input: Parameters<typeof base.createResumeDraft>[0]) => {
      await new Promise<void>((resolve) => {
        releases.push(resolve);
      });
      return base.createResumeDraft(input);
    },
  );
  const { store, service } = setup({
    aiClient: { ...base, createResumeDraft },
    isSearchActive: () => false,
  });
  // Store still has state='running' with error=null (e.g. parked on provider refusal),
  // but the live runner reports inactive.
  const search = store.searches.start(JobSearchSettingsSchema.parse({}), 1);
  const ids = store.saveFoundJobs({
    searchId: search.id,
    jobs: [found(40), found(41)],
  }).added;
  store.moveJobs({ selection: { ids }, to: "shortlisted" });

  await waitFor(() => expect(createResumeDraft).toHaveBeenCalledTimes(2));
  while (releases.length > 0) releases.shift()!();
  await waitFor(() =>
    expect(
      ids.every((jobId) => service.get(jobId).resume?.state === "ready"),
    ).toBe(true),
  );
});

it("does not let search recheck timer bypass provider rate-limit backoff", async () => {
  vi.useFakeTimers();
  try {
    let attempts = 0;
    let searchActive = true;
    const base = createDeterministicJobFinderAiClient();
    const createResumeDraft = vi.fn(
      (input: Parameters<typeof base.createResumeDraft>[0]) => {
        attempts += 1;
        if (attempts === 1) {
          return Promise.reject(
            new ModelRequestHttpError("Rate limited", 429, null),
          );
        }
        return base.createResumeDraft(input);
      },
    );
    const { store, service } = setup({
      aiClient: { ...base, createResumeDraft },
      isSearchActive: () => searchActive,
    });
    const ids = store.saveFoundJobs({
      searchId: null,
      jobs: [found(50), found(51), found(52)],
    }).added;
    store.moveJobs({ selection: { ids }, to: "shortlisted" });

    // First automatic job hits 429 and arms retryTimer = 30s, blocking the remaining
    // queued jobs from starting during provider backoff.
    await vi.advanceTimersByTimeAsync(2_500);
    expect(createResumeDraft).toHaveBeenCalledTimes(1);

    // Search ends during provider backoff; advancing past SEARCH_RECHECK_MS (2s)
    // but before BUSY_RETRY_MS (30s) must not fire any early retry or wake queued jobs.
    searchActive = false;
    await vi.advanceTimersByTimeAsync(15_000);
    expect(createResumeDraft).toHaveBeenCalledTimes(1);

    // Once the 30s backoff expires, all 3 queued jobs resume and finish cleanly
    // (1 failed 429 attempt + 3 successful writes = 4 calls).
    await vi.advanceTimersByTimeAsync(20_000);
    expect(createResumeDraft).toHaveBeenCalledTimes(4);
    expect(
      ids.every((jobId) => service.get(jobId).resume?.state === "ready"),
    ).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

it("caps automatic shortlist writes to bounded search overlap if Quick Search starts during readInputs before paid work", async () => {
  vi.useFakeTimers();
  try {
    const seed = createSeed();
    let searchActive = false;
    let readCount = 0;
    const releases: Array<() => void> = [];
    const base = createDeterministicJobFinderAiClient();
    const createResumeDraft = vi.fn(
      async (input: Parameters<typeof base.createResumeDraft>[0]) => {
        await new Promise<void>((resolve) => {
          releases.push(resolve);
        });
        return base.createResumeDraft(input);
      },
    );
    const { store, service } = setup({
      aiClient: { ...base, createResumeDraft },
      isSearchActive: () => searchActive,
      readInputs: () => {
        readCount += 1;
        if (readCount === 2) {
          // Simulate Quick Search starting once while shortlisted jobs are in readInputs.
          searchActive = true;
        }
        return Promise.resolve({
          profile: seed.profile,
          searchPreferences: seed.searchPreferences,
          settings: seed.settings,
        });
      },
    });
    const ids = store.saveFoundJobs({
      searchId: null,
      jobs: [found(52), found(53), found(54), found(55)],
    }).added;
    store.moveJobs({ selection: { ids }, to: "shortlisted" });

    // Wait past the shortlist debounce: Quick Search started mid-readInputs, so
    // only writeDuringSearch (2 on standard) enter paid resume_writer; the rest wait.
    await vi.advanceTimersByTimeAsync(2_500);
    expect(createResumeDraft).toHaveBeenCalledTimes(2);

    // Once search finishes, the remaining deferred writes start and finish cleanly.
    searchActive = false;
    await vi.advanceTimersByTimeAsync(3_000);
    expect(createResumeDraft).toHaveBeenCalledTimes(4);
    while (releases.length > 0) releases.shift()!();
    await vi.advanceTimersByTimeAsync(50);
    expect(
      ids.every((jobId) => service.get(jobId).resume?.state === "ready"),
    ).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

it.each([
  { searchPages: null, expected: 6 },
  { searchPages: 1, expected: 1 },
])("bounds ten Maximum posting reads by the effective search page setting ($searchPages)", async ({ searchPages, expected }) => {
  const seed = createSeed();
  seed.settings.speedLevel = "maximum";
  seed.settings.speedLimits = { searchPages, applyAtOnce: null, waitingPages: null };
  const browser = browserReads(...Array.from({ length: 10 }, () => ({})));
  let release!: () => void;
  const barrier = new Promise<void>((resolve) => {
    release = resolve;
  });
  let active = 0;
  let peak = 0;
  const runAgentDiscovery = vi.fn(async (source: string, options: AgentDiscoveryOptions) => {
    peak = Math.max(peak, ++active);
    try {
      await barrier;
      return await browser.runAgentDiscovery(source, options);
    } finally {
      active--;
    }
  });
  const { store, service } = setup({
    browserRuntime: { runAgentDiscovery },
    readInputs: () => Promise.resolve(seed),
  });
  const ids = store.saveFoundJobs({
    searchId: null,
    jobs: Array.from({ length: 10 }, (_, i) => found(100 + i)),
  }).added;
  store.moveJobs({ selection: { ids }, to: "shortlisted" });
  try {
    await waitFor(() => expect(active).toBeGreaterThanOrEqual(expected));
    expect(active).toBe(expected);
  } finally {
    release();
  }
  await waitFor(() => expect(ids.every((id) => service.get(id).resume?.state === "ready")).toBe(true));
  expect(peak).toBe(expected);
  expect(runAgentDiscovery).toHaveBeenCalledTimes(10);
});

it("pipelines Stage 1 browser verification and Stage 2 pure-AI writing independently, scales with Speed, and overlaps safely with active Apply", async () => {
  const seed = createSeed();
  seed.settings.speedLevel = "maximum";
  const base = createDeterministicJobFinderAiClient();
  const writerReleases = new Map<number, () => void>();
  const verifyOrder: number[] = [];
  const writeOrder: number[] = [];
  let maxConcurrentWriters = 0;
  let activeWriters = 0;
  let applyActive = true;
  const applyListeners = new Set<(active: boolean) => void>();

  const runAgentDiscovery = vi.fn(
    (
      _source: string,
      discoveryOptions: { requestedListing?: { url: string; title: string } },
    ) => {
      const url = discoveryOptions.requestedListing!.url;
      const num = Number(url.split("/").pop());
      verifyOrder.push(num);
      return Promise.resolve({
        source: "target_site" as const,
        startedAt: "2026-12-08T08:00:00.000Z",
        completedAt: "2026-12-08T08:00:01.000Z",
        querySummary: "Pre-writer verification",
        warning: null,
        inventoryCompleteness: "complete" as const,
        jobs: [
          {
            ...seed.savedJobs[0]!,
            canonicalUrl: url,
            title: discoveryOptions.requestedListing!.title,
            description: `Verified live posting ${num} with full requirements.`,
            listingDetailFetch: {
              attemptedAt: "2026-12-08T08:00:01.000Z",
              outcome: "enriched" as const,
              method: "page_text" as const,
              detail: "Read live posting.",
            },
          },
        ],
      });
    },
  );

  const createResumeDraft = vi.fn(
    async (input: Parameters<typeof base.createResumeDraft>[0]) => {
      const num = Number(input.job.canonicalUrl.split("/").pop());
      writeOrder.push(num);
      activeWriters += 1;
      if (activeWriters > maxConcurrentWriters)
        maxConcurrentWriters = activeWriters;
      try {
        await new Promise<void>((resolve) => {
          writerReleases.set(num, resolve);
        });
        return await base.createResumeDraft(input);
      } finally {
        activeWriters -= 1;
      }
    },
  );

  const { store, service } = setup({
    aiClient: { ...base, createResumeDraft },
    browserRuntime: { runAgentDiscovery } as never,
    readInputs: () =>
      Promise.resolve({
        profile: seed.profile,
        searchPreferences: seed.searchPreferences,
        settings: seed.settings,
      }),
    isApplyActive: () => applyActive,
    onApplyActivityChange: (listener) => {
      applyListeners.add(listener);
      return () => {
        applyListeners.delete(listener);
      };
    },
  });

  // Shortlist 12 jobs while Apply is active on Maximum speed:
  // Stage 2 admits up to writeDuringApply (6), and Stage 1 verifies ahead into
  // the 4-job handoff buffer (10 verified total) even while all 6 writers stay blocked!
  const ids = store.saveFoundJobs({
    searchId: null,
    jobs: Array.from({ length: 12 }, (_, idx) => found(60 + idx)),
  }).added;
  store.moveJobs({ selection: { ids }, to: "shortlisted" });

  await waitFor(() => expect(createResumeDraft).toHaveBeenCalledTimes(6));
  // Decoupled pipelining proof: Stage 1 kept verifying beyond the 6 busy writers!
  await waitFor(() =>
    expect(runAgentDiscovery.mock.calls.length).toBeGreaterThanOrEqual(10),
  );
  // While Apply is active, Stage 2 stays bounded at writeDuringApply = 6.
  expect(createResumeDraft).toHaveBeenCalledTimes(6);

  // Apply finishes -> onApplyActivityChange(false) immediately wakes Stage 2 up to
  // Maximum speed (16 > old hardcoded 6), so all 12 jobs run concurrently in Stage 2!
  applyActive = false;
  for (const listener of applyListeners) listener(false);
  await waitFor(() => expect(createResumeDraft).toHaveBeenCalledTimes(12));
  expect(maxConcurrentWriters).toBe(12);

  for (const release of writerReleases.values()) release();
  await waitFor(() =>
    expect(
      ids.every((jobId) => service.get(jobId).resume?.state === "ready"),
    ).toBe(true),
  );
});

it("keeps automatic writers behind explicit jobs bounded by provider 429 backoff and active Apply limits", async () => {
  vi.useFakeTimers();
  try {
    const base = createDeterministicJobFinderAiClient();
    const writerReleases = new Map<number, () => void>();
    const startedNums: number[] = [];
    let activeAutoCount = 0;
    let maxAutoDuringApply = 0;
    let applyActive = false;
    let failFirstExplicitWith429 = true;
    const explicitNums = new Set([80, 81, 82, 83, 84, 85]);

    const createResumeDraft = vi.fn(
      async (input: Parameters<typeof base.createResumeDraft>[0]) => {
        const num = Number(input.job.canonicalUrl.split("/").pop());
        startedNums.push(num);
        if (num === 80 && failFirstExplicitWith429) {
          failFirstExplicitWith429 = false;
          throw new ModelRequestHttpError("Rate limited", 429, null);
        }
        const isAuto = !explicitNums.has(num);
        if (isAuto) {
          activeAutoCount += 1;
          if (applyActive && activeAutoCount > maxAutoDuringApply) {
            maxAutoDuringApply = activeAutoCount;
          }
        }
        try {
          await new Promise<void>((resolve) => {
            writerReleases.set(num, resolve);
          });
          return await base.createResumeDraft(input);
        } finally {
          if (isAuto) activeAutoCount -= 1;
        }
      },
    );

    const { store, service } = setup({
      aiClient: { ...base, createResumeDraft },
      isApplyActive: () => applyActive,
    });

    // Save 6 explicit jobs (80..85) and 4 automatic jobs (86..89).
    const explicitIds = store.saveFoundJobs({
      searchId: null,
      jobs: Array.from({ length: 6 }, (_, i) => found(80 + i)),
    }).added;
    const autoIds = store.saveFoundJobs({
      searchId: null,
      jobs: Array.from({ length: 4 }, (_, i) => found(86 + i)),
    }).added;

    // Move explicit jobs to shortlisted and start them immediately so they occupy all 6 Standard writer slots.
    store.moveJobs({ selection: { ids: explicitIds }, to: "shortlisted" });
    for (const id of explicitIds.slice(1)) service.rewrite(id);
    // Job 80 fails with 429 -> arms 30s retryTimer and halves limiter capacity from 6 -> 3.
    service.rewrite(explicitIds[0]!);
    await vi.advanceTimersByTimeAsync(100);
    // Start 80 again explicitly so 6 explicit jobs hold the limiter while retryTimer is armed.
    service.rewrite(explicitIds[0]!);
    await vi.advanceTimersByTimeAsync(100);

    // Now shortlist the 4 automatic jobs (86..89) and advance past the 1500ms shortlist delay
    // while retryTimer (30s) is still active.
    store.moveJobs({ selection: { ids: autoIds }, to: "shortlisted" });
    await vi.advanceTimersByTimeAsync(2_000);

    // Release ALL 6 explicit jobs while still inside the 30s backoff window.
    for (const num of explicitNums) {
      writerReleases.get(num)?.();
      writerReleases.delete(num);
    }
    await vi.advanceTimersByTimeAsync(500);
    // Zero automatic jobs may start during provider 429 backoff.
    expect(startedNums.filter((n) => !explicitNums.has(n))).toEqual([]);

    // Activate Apply (Standard cap = 2) before the 30s backoff expires.
    applyActive = true;
    await vi.advanceTimersByTimeAsync(31_000);
    // Only 2 automatic writers may run concurrently while Apply is active (never 3 or 4).
    expect(maxAutoDuringApply).toBe(2);
    expect(activeAutoCount).toBe(2);

    // Drain remaining automatic writers cleanly.
    applyActive = false;
    while (writerReleases.size > 0) {
      for (const [num, release] of [...writerReleases.entries()]) {
        writerReleases.delete(num);
        release();
      }
      await vi.advanceTimersByTimeAsync(500);
    }
    expect(
      [...explicitIds, ...autoIds].every(
        (id) => service.get(id).resume?.state === "ready",
      ),
    ).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

it("does not start parked Stage 2 jobs after writeResumesOnShortlist is turned off", async () => {
  const seed = createSeed();
  let writeOnShortlist = true;
  const applyActive = true;
  const base = createDeterministicJobFinderAiClient();
  const writerReleases: Array<() => void> = [];

  const runAgentDiscovery = vi.fn(
    (
      _source: string,
      discoveryOptions: { requestedListing?: { url: string; title: string } },
    ) => {
      const url = discoveryOptions.requestedListing!.url;
      return Promise.resolve({
        source: "target_site" as const,
        startedAt: "2026-12-08T08:00:00.000Z",
        completedAt: "2026-12-08T08:00:01.000Z",
        querySummary: "Pre-writer verification",
        warning: null,
        inventoryCompleteness: "complete" as const,
        jobs: [
          {
            ...seed.savedJobs[0]!,
            canonicalUrl: url,
            title: discoveryOptions.requestedListing!.title,
            description: "Verified live posting for Stage 2 deferral check.",
            listingDetailFetch: {
              attemptedAt: "2026-12-08T08:00:01.000Z",
              outcome: "enriched" as const,
              method: "page_text" as const,
              detail: "Read live posting.",
            },
          },
        ],
      });
    },
  );

  const createResumeDraft = vi.fn(
    async (input: Parameters<typeof base.createResumeDraft>[0]) => {
      await new Promise<void>((resolve) => {
        writerReleases.push(resolve);
      });
      return base.createResumeDraft(input);
    },
  );

  const { store, service } = setup({
    aiClient: { ...base, createResumeDraft },
    browserRuntime: { runAgentDiscovery } as never,
    isApplyActive: () => applyActive,
    readInputs: () =>
      Promise.resolve({
        profile: seed.profile,
        searchPreferences: seed.searchPreferences,
        settings: {
          ...seed.settings,
          writeResumesOnShortlist: writeOnShortlist,
        },
      }),
  });

  // Shortlist 3 jobs with Apply active on Standard (writeDuringApply = 2):
  // Jobs 1 & 2 enter Stage 2, and Job 3 completes Stage 1 verification and parks in writeWaiters.
  const ids = store.saveFoundJobs({
    searchId: null,
    jobs: [found(90), found(91), found(92)],
  }).added;
  store.moveJobs({ selection: { ids }, to: "shortlisted" });

  await waitFor(() => expect(createResumeDraft).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(runAgentDiscovery).toHaveBeenCalledTimes(3));

  // Turn off writeResumesOnShortlist while Job 3 is parked waiting for Stage 2.
  writeOnShortlist = false;
  store.notify({
    cause: "settings",
    stages: [],
    ids: [],
    searchId: null,
  });
  await new Promise((resolve) => setTimeout(resolve, 100));

  // Release the 2 running writers -> parked Job 3 must NOT start Stage 2!
  while (writerReleases.length > 0) writerReleases.shift()!();
  await new Promise((resolve) => setTimeout(resolve, 250));
  expect(createResumeDraft).toHaveBeenCalledTimes(2);
  expect(
    ids.filter((id) => service.get(id).resume?.state === "ready"),
  ).toHaveLength(2);
  const deferredId = ids.find(
    (id) => service.get(id).resume?.state !== "ready",
  )!;
  expect(service.get(deferredId).resume?.state).toBe("queued");
});

it("keeps the Stage 1 to Stage 2 handoff buffer strictly bounded at 4 verified jobs when all writers are occupied", async () => {
  const seed = createSeed();
  seed.settings.speedLevel = "standard";
  const base = createDeterministicJobFinderAiClient();
  const writerReleases: Array<() => void> = [];

  const runAgentDiscovery = vi.fn(
    (
      _source: string,
      discoveryOptions: { requestedListing?: { url: string; title: string } },
    ) => {
      const url = discoveryOptions.requestedListing!.url;
      return Promise.resolve({
        source: "target_site" as const,
        startedAt: "2026-12-08T08:00:00.000Z",
        completedAt: "2026-12-08T08:00:01.000Z",
        querySummary: "Pre-writer verification",
        warning: null,
        inventoryCompleteness: "complete" as const,
        jobs: [
          {
            ...seed.savedJobs[0]!,
            canonicalUrl: url,
            title: discoveryOptions.requestedListing!.title,
            description: "Verified live posting for handoff buffer bound test.",
            listingDetailFetch: {
              attemptedAt: "2026-12-08T08:00:01.000Z",
              outcome: "enriched" as const,
              method: "page_text" as const,
              detail: "Read live posting.",
            },
          },
        ],
      });
    },
  );

  const createResumeDraft = vi.fn(
    async (input: Parameters<typeof base.createResumeDraft>[0]) => {
      await new Promise<void>((resolve) => {
        writerReleases.push(resolve);
      });
      return base.createResumeDraft(input);
    },
  );

  const { store, service } = setup({
    aiClient: { ...base, createResumeDraft },
    browserRuntime: { runAgentDiscovery } as never,
    readInputs: () =>
      Promise.resolve({
        profile: seed.profile,
        searchPreferences: seed.searchPreferences,
        settings: seed.settings,
      }),
  });

  // Shortlist 14 jobs on Standard (write = 6, verify = 2, WRITER_BUFFER_SIZE = 4):
  // 6 occupy Stage 2 writers, and Stage 1 must stop at 4 buffered verified jobs
  // (10 total verifications, never 11..14) while all 6 writers remain blocked.
  const ids = store.saveFoundJobs({
    searchId: null,
    jobs: Array.from({ length: 14 }, (_, i) => found(100 + i)),
  }).added;
  store.moveJobs({ selection: { ids }, to: "shortlisted" });

  await waitFor(() => expect(createResumeDraft).toHaveBeenCalledTimes(6));
  await waitFor(() => expect(runAgentDiscovery).toHaveBeenCalledTimes(10));
  await new Promise((resolve) => setTimeout(resolve, 250));
  expect(runAgentDiscovery).toHaveBeenCalledTimes(10);
  expect(createResumeDraft).toHaveBeenCalledTimes(6);

  // Release 1 writer -> pulls 1 job from buffer and admits exactly 1 more verifier (11 total).
  writerReleases.shift()!();
  await waitFor(() => expect(createResumeDraft).toHaveBeenCalledTimes(7));
  await waitFor(() => expect(runAgentDiscovery).toHaveBeenCalledTimes(11));
  await new Promise((resolve) => setTimeout(resolve, 150));
  expect(runAgentDiscovery).toHaveBeenCalledTimes(11);

  // Drain all remaining jobs cleanly.
  while (!ids.every((id) => service.get(id).resume?.state === "ready")) {
    while (writerReleases.length > 0) writerReleases.shift()!();
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  expect(runAgentDiscovery).toHaveBeenCalledTimes(14);
  expect(createResumeDraft).toHaveBeenCalledTimes(14);
});
