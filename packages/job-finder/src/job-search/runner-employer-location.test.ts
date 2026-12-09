import {
  createFreshStartCandidateProfile,
  JobSearchPreferencesSchema,
} from "@nestor/contracts";
import { openJobStore } from "@nestor/db/job-store";
import { expect, test, vi } from "vitest";
import type { JobSearchEngine } from "./engine";
import { recordEmployerPageLocation } from "./employer-page-location";
import { createJobSearchRunner } from "./runner";

test("employer location recorded on a found job automatically refreshes fit", async () => {
  const stage = "found" as const;
  const store = openJobStore(":memory:");
  const fitJobs = vi.fn<JobSearchEngine["fitJobs"]>(({ jobs }) =>
    Promise.resolve(
      jobs.map(({ id }) => ({
        id,
        score: 25,
        summary: "The employer lists Canada and the United States.",
        reasons: [],
        gaps: [],
      })),
    ),
  );
  const runner = createJobSearchRunner({
    store,
    engine: {
      collectSource: vi.fn(),
      screenCards: vi.fn(),
      readListings: vi.fn(),
      fitJobs,
    },
    readContext: () =>
      Promise.resolve({
        profile: createFreshStartCandidateProfile(),
        searchPreferences: JobSearchPreferencesSchema.parse({
          minimumSalaryUsd: null,
          approvalMode: "review_before_submit",
          tailoringMode: "balanced",
        }),
        sources: [],
        sourceInstructionArtifacts: [],
      }),
  });
  try {
    const [id] = store.saveFoundJobs({
      searchId: null,
      jobs: [
        {
          title: "Platform Engineer",
          company: "Synthetic Employer",
          location: "Remote, Worldwide",
          workModes: ["remote"],
          url: "https://board.example.test/jobs/one",
          applyUrl: null,
          sourceId: "board",
          sourceLabel: "Board",
          sourceJobId: "one",
          postedAt: null,
          salaryText: null,
          salaryMin: null,
          salaryMax: null,
          salaryCurrency: null,
          seniority: null,
          employmentType: null,
          summary: null,
          description: "Maintain the deployment platform.",
        },
      ],
    }).added;
    store.setFit([
      {
        id: id!,
        score: 78,
        summary: "Worldwide eligibility",
        reasons: [],
        gaps: [],
      },
    ]);
    const evidence = {
      pageUrl: "https://employer.example.test/jobs/one",
      quote: "Remote, Canada; Remote, United States",
    };
    recordEmployerPageLocation(store, id!, evidence);

    await vi.waitFor(() =>
      expect(store.getJob(id!)).toMatchObject({
        stage,
        fitScore: 25,
        fitStale: false,
        fitSummary: "The employer lists Canada and the United States.",
      }),
    );
    expect(fitJobs).toHaveBeenCalledOnce();
    expect(fitJobs.mock.calls[0]?.[0].jobs).toMatchObject([
      {
        id,
        stage,
        location: "Remote, Canada; Remote, United States",
        facts: {
          listingLocation: "Remote, Worldwide",
          employerPageLocation: evidence,
        },
      },
    ]);
  } finally {
    runner.suspend();
    store.close();
  }
});

test.each(["shortlisted", "resume", "applied"] as const)(
  "employer location recorded on a %s job persists facts without background-rescoring it",
  async (stage) => {
    const store = openJobStore(":memory:");
    const fitJobs = vi.fn<JobSearchEngine["fitJobs"]>(() => Promise.resolve([]));
    const runner = createJobSearchRunner({
      store,
      engine: {
        collectSource: vi.fn(),
        screenCards: vi.fn(),
        readListings: vi.fn(),
        fitJobs,
      },
      readContext: () =>
        Promise.resolve({
          profile: createFreshStartCandidateProfile(),
          searchPreferences: JobSearchPreferencesSchema.parse({
            minimumSalaryUsd: null,
            approvalMode: "review_before_submit",
            tailoringMode: "balanced",
          }),
          sources: [],
          sourceInstructionArtifacts: [],
        }),
    });
    try {
      const [id] = store.saveFoundJobs({
        searchId: null,
        jobs: [
          {
            title: "Platform Engineer",
            company: "Synthetic Employer",
            location: "Remote, Worldwide",
            workModes: ["remote"],
            url: `https://board.example.test/jobs/${stage}-one`,
            applyUrl: null,
            sourceId: "board",
            sourceLabel: "Board",
            sourceJobId: `${stage}-one`,
            postedAt: null,
            salaryText: null,
            salaryMin: null,
            salaryMax: null,
            salaryCurrency: null,
            seniority: null,
            employmentType: null,
            summary: null,
            description: "Maintain the deployment platform.",
          },
        ],
      }).added;
      store.setFit([
        {
          id: id!,
          score: 78,
          summary: "Worldwide eligibility",
          reasons: [],
          gaps: [],
        },
      ]);
      store.setStage([id!], stage);
      const evidence = {
        pageUrl: `https://employer.example.test/jobs/${stage}-one`,
        quote: "Remote, Canada; Remote, United States",
      };
      recordEmployerPageLocation(store, id!, evidence);

      expect(await runner.scoreUnscored()).toBe(0);
      expect(fitJobs).not.toHaveBeenCalled();
      expect(store.getJob(id!)).toMatchObject({
        stage,
        location: "Remote, Canada; Remote, United States",
        fitScore: 78,
        fitStale: false,
        facts: {
          listingLocation: "Remote, Worldwide",
          employerPageLocation: evidence,
        },
      });
    } finally {
      runner.suspend();
      store.close();
    }
  },
);
