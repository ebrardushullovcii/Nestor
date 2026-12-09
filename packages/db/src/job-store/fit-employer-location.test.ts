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

test("employer evidence queues found jobs for urgent fit while keeping shortlisted/resume/applied jobs locked from background rescoring", () => {
  const store = openJobStore(":memory:");
  try {
    const {
      added: [foundOpen, activeResume, movedToApplied, historical, neverScored],
    } = store.saveFoundJobs({
      searchId: null,
      jobs: [
        listing,
        {
          ...listing,
          title: "Backend Engineer",
          url: "https://board.example.test/jobs/resume-one",
          applyUrl: "https://employer.example.test/jobs/resume-one",
          sourceJobId: "resume-one",
        },
        {
          ...listing,
          title: "Staff Engineer",
          url: "https://board.example.test/jobs/applied-one",
          applyUrl: "https://employer.example.test/jobs/applied-one",
          sourceJobId: "applied-one",
        },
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
    const scoredIds = [foundOpen!, activeResume!, movedToApplied!, historical!];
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
    store.setStage([activeResume!], "resume");
    store.setStage([historical!, neverScored!], "applied");
    const evidence = {
      pageUrl: "https://employer.example.test/jobs/one",
      quote: "Remote, Canada; Remote, United States",
    };
    store.recordEmployerPageLocation(foundOpen!, evidence);
    store.recordEmployerPageLocation(activeResume!, {
      pageUrl: "https://employer.example.test/jobs/resume-one",
      quote: "Remote, Canada; Remote, United States",
    });
    store.recordEmployerPageLocation(movedToApplied!, {
      pageUrl: "https://employer.example.test/jobs/applied-one",
      quote: "Remote, Canada; Remote, United States",
    });
    expect(store.getJob(foundOpen!)).toMatchObject({
      location: "Remote, Canada; Remote, United States",
      facts: {
        listingLocation: "Remote, Worldwide",
        employerPageLocation: evidence,
      },
    });
    expect(store.getJob(activeResume!)).toMatchObject({
      stage: "resume",
      location: "Remote, Canada; Remote, United States",
      fitScore: 78,
      fitStale: false,
    });
    store.setStage([movedToApplied!], "applied");

    store.syncFitContext("updated-profile");
    // Found job stays durably queued; resume and applied rows persist facts without background rescoring.
    expect(store.unscoredJobIds(10)).toEqual([foundOpen]);
    expect(store.getJobForFit(foundOpen!)).toMatchObject({
      stage: "found",
      location: "Remote, Canada; Remote, United States",
      fitStale: true,
      facts: {
        listingLocation: "Remote, Worldwide",
        employerPageLocation: evidence,
      },
    });
    expect(store.getJobForFit(activeResume!)).toBeNull();
    expect(store.getJobForFit(movedToApplied!)).toBeNull();
    expect(store.getJob(movedToApplied!)).toMatchObject({
      stage: "applied",
      location: "Remote, Canada; Remote, United States",
      fitScore: 78,
      fitStale: false,
    });
    expect(store.getJob(historical!)?.fitStale).toBe(false);

    store.setFit([
      {
        id: foundOpen!,
        score: 25,
        summary: "Employer limits remote eligibility",
        reasons: [],
        gaps: [],
      },
    ]);
    expect(store.unscoredJobIds(10)).toEqual([]);
    expect(store.getJob(foundOpen!)).toMatchObject({
      stage: "found",
      location: "Remote, Canada; Remote, United States",
      fitScore: 25,
      fitStale: false,
    });
  } finally {
    store.close();
  }
});

test("recordEmployerPageLocation keeps verbatim quote in facts, normalizes concise location labels, and avoids overwriting jobs.location with raw policy prose", () => {
  const store = openJobStore(":memory:");
  try {
    const [proseOnlyId, structuredId, prefixedId] = store.saveFoundJobs({
      searchId: null,
      jobs: [
        {
          ...listing,
          title: "Jane Engineer",
          url: "https://board.example.test/jobs/jane",
          applyUrl: "https://employer.example.test/jobs/jane",
          sourceJobId: "jane",
          location: "Northern America, Europe",
        },
        {
          ...listing,
          title: "UK Engineer",
          url: "https://board.example.test/jobs/uk",
          applyUrl: "https://employer.example.test/jobs/uk",
          sourceJobId: "uk",
          location: "Remote, Worldwide",
        },
        {
          ...listing,
          title: "Poland Engineer",
          url: "https://board.example.test/jobs/pl",
          applyUrl: "https://employer.example.test/jobs/pl",
          sourceJobId: "pl",
          location: "Remote",
        },
      ],
    }).added;
    const longQuote =
      "Candidates must legally reside in and work physically from Canada (Ontario, British Columbia, Alberta, or Quebec) with no exceptions for international remote contractors.";
    store.recordEmployerPageLocation(proseOnlyId!, {
      pageUrl: "https://employer.example.test/jobs/jane",
      quote: longQuote,
    });
    const proseOnly = store.getJob(proseOnlyId!);
    expect(proseOnly?.location).toBe("Northern America, Europe");
    expect(proseOnly?.fitStale).toBe(true);
    expect(proseOnly?.facts.listingLocation).toBe("Northern America, Europe");
    expect(proseOnly?.facts.employerPageLocation?.quote).toBe(longQuote);

    const ukQuote =
      "Location: Remote, Candidates can be located anywhere in the United Kingdom.";
    store.recordEmployerPageLocation(structuredId!, {
      pageUrl: "https://employer.example.test/jobs/uk",
      quote: ukQuote,
      location: "Location: Remote, United Kingdom",
    });
    const structured = store.getJob(structuredId!);
    expect(structured?.location).toBe("Remote, United Kingdom");
    expect(structured?.facts.listingLocation).toBe("Remote, Worldwide");
    expect(structured?.facts.employerPageLocation?.quote).toBe(ukQuote);

    store.recordEmployerPageLocation(prefixedId!, {
      pageUrl: "https://employer.example.test/jobs/pl",
      quote: "locations Krakow WFH - Poland",
    });
    const prefixed = store.getJob(prefixedId!);
    expect(prefixed?.location).toBe("Krakow WFH - Poland");
    expect(prefixed?.facts.employerPageLocation?.quote).toBe(
      "locations Krakow WFH - Poland",
    );
  } finally {
    store.close();
  }
});
