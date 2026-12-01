import type { FoundJob } from "@nestor/contracts";
import { expect, test } from "vitest";
import { openJobStore } from "./job-store";

const listing: FoundJob = {
  title: "Platform Engineer",
  company: "Synthetic Employer",
  location: "Remote, Worldwide",
  workModes: ["remote"],
  url: "https://board.example.test/jobs/one",
  applyUrl: "https://employer.example.test/jobs/one",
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
};

test("employer evidence stays in the urgent fit queue after a job moves to Applied", () => {
  const store = openJobStore(":memory:");
  try {
    const {
      added: [changed, historical, neverScored],
    } = store.saveFoundJobs({
      searchId: null,
      jobs: [
        listing,
        {
          ...listing,
          title: "Support Engineer",
          url: "https://board.example.test/jobs/two",
          applyUrl: null,
          sourceJobId: "two",
        },
        {
          ...listing,
          title: "Data Engineer",
          url: "https://board.example.test/jobs/three",
          applyUrl: null,
          sourceJobId: "three",
        },
      ],
    });
    const scoredIds = [changed!, historical!];
    store.syncFitContext("original-profile");
    store.setFit(
      scoredIds.map((id) => ({
        id,
        score: 78,
        summary: "Worldwide eligibility",
        reasons: [],
        gaps: [],
      })),
    );
    store.setStage([historical!, neverScored!], "applied");
    const evidence = {
      pageUrl: "https://employer.example.test/jobs/one",
      quote: "Remote, Canada; Remote, United States",
    };
    store.recordEmployerPageLocation(changed!, evidence);
    store.setStage([changed!], "applied");

    store.syncFitContext("updated-profile");
    expect(store.unscoredJobIds(10, { includeBackground: false })).toEqual([
      changed,
    ]);
    expect(store.unscoredJobIds(10)).toEqual([changed]);
    expect(store.getJobForFit(changed!)).toMatchObject({
      stage: "applied",
      fitStale: true,
      facts: { employerPageLocation: evidence },
    });
    expect(store.getJob(historical!)?.fitStale).toBe(false);

    store.setFit([
      {
        id: changed!,
        score: 25,
        summary: "Employer limits remote eligibility",
        reasons: [],
        gaps: [],
      },
    ]);
    expect(store.unscoredJobIds(10)).toEqual([]);
    expect(store.getJob(changed!)).toMatchObject({
      stage: "applied",
      fitScore: 25,
      fitStale: false,
    });
  } finally {
    store.close();
  }
});
