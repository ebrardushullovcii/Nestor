import {
  trackerFilterStatusValues,
  type HomeSummary,
  type JobSearchStatus,
  type TrackerFilterStatus,
} from "@nestor/contracts";
import { describe, expect, it } from "vitest";

import { describeApply, firstRunPath, nextSteps } from "./home-screen";

const noStatuses = Object.fromEntries(
  trackerFilterStatusValues.map((status) => [status, 0]),
) as Record<TrackerFilterStatus, number>;

function summary(toReview: number): HomeSummary {
  return {
    jobs: { found: 0, hidden: 0, shortlisted: 0, resume: 0, applied: 0 },
    tracker: noStatuses,
    resumes: { writing: 0, toReview, failed: 0 },
    readyToApply: 0,
    applyWorking: 0,
    applyWaiting: { needsYou: 0, ready: 0 },
    needsYou: {
      questions: 0,
      signIns: 0,
      signInSites: 0,
      checks: 0,
      applicationHandoffs: 0,
    },
    interviewsThisWeek: 0,
    followUpsDue: 0,
    foundToday: 0,
    days: [],
    recent: noStatuses,
    upcoming: [],
  };
}

describe("Home's next steps", () => {
  it("makes the resume count and its pronoun agree", () => {
    expect(nextSteps(summary(1)).map((step) => step.text)).toEqual([
      "Read 1 resume and approve it",
    ]);
    expect(nextSteps(summary(3)).map((step) => step.text)).toEqual([
      "Read 3 resumes and approve them",
    ]);
  });

  it("counts every shortlisted job, as Shortlisted does, while resumes are written", () => {
    const writing = summary(1);
    writing.resumes = { writing: 2, toReview: 1, failed: 0 };
    expect(nextSteps(writing)[0]).toMatchObject({
      text: "Review 3 shortlisted jobs",
      detail: "1 resume ready to read · 2 being written.",
    });
  });

  it("counts sign-ins by job site, as Needs you does, and names both when they differ", () => {
    const grouped = summary(0);
    grouped.needsYou = {
      questions: 0,
      signIns: 52,
      signInSites: 2,
      checks: 0,
      applicationHandoffs: 0,
    };
    expect(nextSteps(grouped)[0]).toMatchObject({
      text: "Sign in to 2 job sites",
      detail:
        "52 sign-ins on these sites; searching or applying there waits until you sign in.",
    });
    const one = summary(0);
    one.needsYou = {
      questions: 0,
      signIns: 3,
      signInSites: 3,
      checks: 0,
      applicationHandoffs: 0,
    };
    expect(nextSteps(one)[0]).toMatchObject({
      text: "Sign in to 3 job sites",
      detail: "Searching or applying there waits until you do.",
    });
  });

  it("shows application handoffs and site checks as separate actions", () => {
    const home = summary(0);
    home.needsYou.applicationHandoffs = 2;
    home.needsYou.checks = 1;
    expect(nextSteps(home).map((step) => step.text)).toEqual([
      "Pass 1 site check",
      "Finish 2 applications in your browser",
    ]);
    home.needsYou.checks = 0;
    expect(nextSteps(home).map((step) => step.text)).toEqual([
      "Finish 2 applications in your browser",
    ]);
  });

  it("puts setting up the profile first until setup is finished", () => {
    expect(nextSteps(summary(2), "not_started")[0]).toMatchObject({
      text: "Set up your profile",
      action: "Set up",
      to: "/job-finder/profile/setup",
    });
    expect(nextSteps(summary(0), "in_progress").map((s) => s.action)).toEqual([
      "Continue setup",
    ]);
    expect(nextSteps(summary(0), "completed")).toEqual([]);
    // An unknown setup state never nags.
    expect(nextSteps(summary(0))).toEqual([]);
  });
});

describe("what Apply is doing", () => {
  it("never counts work waiting on the person as Apply's", () => {
    expect(
      describeApply({
        ...summary(0),
        applyWorking: 3,
        applyWaiting: { needsYou: 1, ready: 2 },
      }),
    ).toBe("1 application waiting on you · 2 ready to send.");
    // Leading alone, the count names what it counts.
    expect(
      describeApply({
        ...summary(0),
        applyWorking: 3,
        applyWaiting: { needsYou: 3, ready: 0 },
      }),
    ).toBe("3 applications waiting on you.");
    expect(
      describeApply({
        ...summary(0),
        applyWorking: 2,
        applyWaiting: { needsYou: 0, ready: 1 },
      }),
    ).toBe("Apply is working on 1 application · 1 ready to send.");
  });
});

describe("Home's next steps while the AI or a search is stopped", () => {
  const parkedSearch = (parked: JobSearchStatus["parked"]) => ({
    search: { state: "running" } as never,
    parked,
  });

  it("says a search paused on Nestor's own error, with what happens next", () => {
    const steps = nextSteps(summary(0), "completed", {
      search: parkedSearch({
        owner: "nestor",
        requestRejected: true,
        message: "Nestor sent an invalid request to the AI provider.",
        providerMessage: null,
      }),
    });
    expect(steps.map((step) => step.text)).toEqual([
      "Your search is paused: Nestor sent an invalid AI request",
    ]);
    expect(steps[0]!.detail).toMatch(/Nestor's error.*restarts.*Try again/);
    expect(steps[0]!.to).toBe("/job-finder/discovery");
  });

  it("puts the AI account step first and does not repeat it as a paused search", () => {
    const steps = nextSteps(summary(2), "completed", {
      aiAccount: [
        {
          id: "funding:1",
          owner: "person",
          reason: "funding",
          provider: "https://api.example.test",
          providerMessage: null,
          actionUrl: null,
        } as never,
      ],
      search: parkedSearch({
        owner: "person",
        message: "Your AI account refused.",
        providerMessage: null,
      }),
    });
    expect(steps.map((step) => step.id)).toEqual(["ai-account", "review"]);
    expect(steps[0]!.text).toBe("Top up your AI account");
  });

  it("says nothing about a search that is running normally", () => {
    expect(
      nextSteps(summary(0), "completed", {
        search: { search: { state: "running" } as never, parked: null },
      }),
    ).toEqual([]);
  });

  it("shows a stopped search with unfinished sites ahead of sorting found jobs", () => {
    const found = summary(0);
    found.jobs.found = 1;
    found.foundToday = 1;
    const steps = nextSteps(found, "completed", {
      search: {
        search: {
          state: "stopped",
          sourcesDone: 1,
          sourcesTotal: 2,
        } as never,
        parked: null,
      },
    });
    expect(steps).toEqual([
      {
        id: "search-stopped",
        text: "Your search stopped early",
        detail:
          "1 of 2 sites finished; 1 site left to read. Jobs found so far are kept. Open Find jobs to continue unfinished sites.",
        action: "Open Find jobs",
        to: "/job-finder/discovery",
      },
      {
        id: "triage",
        text: "Sort 1 found job",
        detail: "1 new today.",
        action: "Sort",
        to: "/job-finder/discovery",
      },
    ]);
  });

  it("does not emit a stopped-search step when all sites finished or counts are invalid", () => {
    const found = summary(0);
    found.jobs.found = 1;
    for (const counts of [
      { sourcesDone: 2, sourcesTotal: 2 },
      { sourcesDone: 3, sourcesTotal: 2 },
      { sourcesDone: 0, sourcesTotal: 0 },
      { sourcesDone: -1, sourcesTotal: 2 },
      { sourcesDone: 0, sourcesTotal: -1 },
    ]) {
      const steps = nextSteps(found, "completed", {
        search: {
          search: { state: "stopped", ...counts } as never,
          parked: null,
        },
      });
      expect(steps.map((step) => step.id)).toEqual(["triage"]);
    }
  });
});

describe("firstRunPath", () => {
  it("keeps step 2 unfinished with a warning when a search stopped with sites left", () => {
    const found = summary(0);
    found.jobs.found = 1;
    const path = firstRunPath(found, "completed", {
      search: {
        state: "stopped",
        sourcesDone: 1,
        sourcesTotal: 2,
      } as never,
      parked: null,
    });
    expect(path[1]).toEqual({
      id: "search",
      text: "Search your job sites",
      detail: "Stopped with 1 site left to search. Open Find jobs to continue.",
      done: false,
      warning: true,
    });
  });

  it("marks step 2 done when a stopped search finished every site and saved jobs", () => {
    const found = summary(0);
    found.jobs.found = 1;
    const path = firstRunPath(found, "completed", {
      search: {
        state: "stopped",
        sourcesDone: 2,
        sourcesTotal: 2,
      } as never,
      parked: null,
    });
    expect(path[1]).toEqual({
      id: "search",
      text: "Search your job sites",
      detail: "Every job found is checked for fit.",
      done: true,
    });
  });

  it("keeps step 2 unfinished while the first search is still running with saved jobs", () => {
    const found = summary(0);
    found.jobs.found = 1;
    const path = firstRunPath(found, "completed", {
      search: {
        state: "running",
        sourcesDone: 1,
        sourcesTotal: 2,
      } as never,
      parked: null,
    });
    expect(path[1]).toEqual({
      id: "search",
      text: "Search your job sites",
      detail: "Searching now. Every job found is checked for fit.",
      done: false,
    });
  });

  it("keeps provider-paused search status and warning intact", () => {
    const found = summary(0);
    found.jobs.found = 1;
    const path = firstRunPath(found, "completed", {
      search: {
        state: "running",
        sourcesDone: 1,
        sourcesTotal: 2,
      } as never,
      parked: {
        owner: "nestor",
        requestRejected: true,
        message: "Nestor sent an invalid request to the AI provider.",
        providerMessage: null,
      },
    });
    expect(path[1]).toEqual({
      id: "search",
      text: "Search your job sites",
      detail: "Paused: Nestor sent an invalid AI request.",
      done: false,
      warning: true,
    });
  });
});
