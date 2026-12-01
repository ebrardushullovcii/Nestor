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
    expect(store.getJob(changed!)).toMatchObject({
      location: "Remote, Canada; Remote, United States",
      facts: {
        listingLocation: "Remote, Worldwide",
        employerPageLocation: evidence,
      },
    });
    store.setStage([changed!], "applied");

    store.syncFitContext("updated-profile");
    expect(store.unscoredJobIds(10, { includeBackground: false })).toEqual([
      changed,
    ]);
    expect(store.unscoredJobIds(10)).toEqual([changed]);
    expect(store.getJobForFit(changed!)).toMatchObject({
      stage: "applied",
      location: "Remote, Canada; Remote, United States",
      fitStale: true,
      facts: {
        listingLocation: "Remote, Worldwide",
        employerPageLocation: evidence,
      },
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
