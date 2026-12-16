import {
  AssistantTrackerViewSchema,
  TRACKER_QUIET_DAYS,
  trackerFilterStatusValues,
  type HomeSummary,
  type JobSearchStatus,
  type TrackerFilterStatus,
} from "@nestor/contracts";
import { describe, expect, it } from "vitest";

import {
  applicationsViewHref,
  describeApply,
  firstRunPath,
  nextSteps,
  shortlistedViewHref,
} from "./home-screen";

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
  it("links each waiting application group to the right jobs without suggesting a second attempt", () => {
    const steps = nextSteps({
      ...summary(0),
      shortlisted: {
        statusCounts: { apply_paused: 2 },
        approvedStatusCounts: { apply_paused: 1 },
        retryCounts: { failures: 0, postings: 0 },
      },
    });
    expect(steps.map(({ text, to }) => [text, to])).toEqual([
      [
        "2 applications waiting for AI access",
        "/job-finder/review-queue?tab=shortlisted&status=apply_paused",
      ],
      [
        "1 application waiting for AI access",
        "/job-finder/review-queue?tab=approved&status=apply_paused",
      ],
    ]);
    for (const step of steps) expect(step.detail).toContain("retry automatically");
  });

  it("keeps the new, failed and uncertain jobs on separate Approved links", () => {
    const steps = nextSteps({
      ...summary(0),
      readyToApply: 2,
      shortlisted: {
        statusCounts: { apply_failed: 3 },
        retryCounts: { failures: 0, postings: 0 },
        approvedStatusCounts: { approved_ready: 2, apply_failed: 1, uncertain: 4 },
      },
    });
    expect(steps.map(({ id, to }) => [id, to])).toEqual([
      ["approved-uncertain", "/job-finder/review-queue?tab=approved&status=uncertain"],
      ["shortlisted-apply-failed", "/job-finder/review-queue?status=apply_failed"],
      ["approved-apply-failed", "/job-finder/review-queue?tab=approved&status=apply_failed"],
      ["apply", "/job-finder/review-queue?tab=approved&status=approved_ready"],
    ]);
    expect(steps.at(-1)?.text).toBe("Apply to 2 approved jobs");
  });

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
  it("counts an answered form awaiting approval only once", () => {
    expect(describeApply({
      ...summary(0),
      applyWorking: 1,
      applyWaiting: { needsYou: 0, ready: 0, resumeApproval: 1 },
    })).toBe("1 application awaiting resume approval.");
  });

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

  it("shows pending fit scoring on Home when saved jobs are stuck without scores after Stop", () => {
    const found = summary(0);
    found.jobs.found = 4;
    const steps = nextSteps(found, "completed", {
      search: {
        search: { state: "stopped", sourcesDone: 2, sourcesTotal: 2 } as never,
        parked: null,
        fitRunning: false,
        fitChecking: 4,
      },
    });
    expect(steps[0]).toEqual({
      id: "fit-pending",
      text: "4 found jobs still need a fit score",
      detail:
        "Saved listings are kept. Open Find jobs to judge fit without reading sites again.",
      action: "Open Find jobs",
      to: "/job-finder/discovery",
    });

    // When both sites and fit stopped early, one combined stopped-search step names both.
    const both = nextSteps(found, "completed", {
      search: {
        search: { state: "stopped", sourcesDone: 1, sourcesTotal: 2 } as never,
        parked: null,
        fitRunning: false,
        fitChecking: 4,
      },
    });
    expect(both.map((step) => step.id)).toEqual(["search-stopped", "triage"]);
    expect(both[0]!.detail).toContain("4 saved jobs also need a fit score.");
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

describe("Home's follow-up steps", () => {
  const view = (to: string) => {
    const url = new URL(to, "https://app.test");
    expect(url.pathname).toBe("/job-finder/applications");
    return AssistantTrackerViewSchema.parse(
      JSON.parse(url.searchParams.get("applications")!),
    );
  };

  it("opens Applications filtered to exactly the due rows it counts and agrees in number at volume", () => {
    const one = summary(0);
    one.followUpsDue = 1;
    expect(nextSteps(one)[0]).toMatchObject({
      id: "follow-ups",
      text: "Follow up on 1 application",
      detail:
        "A reminder or interview you set has come due. Log what happened, tick it done, or move its date.",
    });

    const due = summary(0);
    due.followUpsDue = 45;
    const [step] = nextSteps(due);
    expect(step).toMatchObject({
      id: "follow-ups",
      text: "Follow up on 45 applications",
      detail:
        "Reminders or interviews you set have come due. Log what happened, tick them done, or move their dates.",
    });
    expect(view(step!.to)).toMatchObject({
      due: true,
      quietForDays: null,
      statuses: [],
      archived: false,
      sort: "next",
    });
  });

  it("names quiet applications with nothing scheduled and opens the Quiet filter", () => {
    const quiet = summary(0);
    quiet.quietApplied = 180;
    const [step] = nextSteps(quiet);
    expect(step).toMatchObject({
      id: "quiet",
      text: `Check 180 applications with no news for ${TRACKER_QUIET_DAYS}+ days`,
    });
    // A logged note keeps a row Quiet, so the copy never claims nothing
    // was logged.
    expect(step!.detail).not.toMatch(/nothing logged/iu);
    expect(step!.detail).toMatch(/note doesn’t count/u);
    expect(view(step!.to)).toMatchObject({
      due: false,
      quietForDays: TRACKER_QUIET_DAYS,
      archived: false,
    });
    // Older summaries without the count add no step.
    expect(nextSteps(summary(0))).toEqual([]);
  });

  it("builds a full view so links never keep an earlier filter", () => {
    expect(view(applicationsViewHref({ sort: "next" }))).toEqual({
      statuses: [],
      tag: null,
      text: "",
      due: false,
      quietForDays: null,
      archived: false,
      sort: "next",
    });
  });
});

describe("Home's structured Shortlisted steps", () => {
  it("separates Aggressive pending drafts, ready resumes, write failures, AI access, unverified postings, and ruled-out postings without calling exclusions 'couldn’t be written'", () => {
    const home = summary(5);
    home.resumes = { writing: 2, toReview: 5, failed: 3 };
    home.shortlisted = {
      statusCounts: {
        needs_approval: 2,
        resume_ready: 3,
        ai_access: 1,
        write_failed: 2,
        unverified: 4,
        closed: 5,
        place: 3,
        person_exclusion: 4,
        not_a_listing: 1,
        mismatch: 1,
        writing: 2,
      },
      retryCounts: { failures: 3, postings: 18 },
      exclusionKinds: { duplicate: 2, cooldown: 1 },
    };

    const steps = nextSteps(home);
    const serialized = JSON.stringify(steps);
    expect(serialized).not.toContain("couldn’t be written");
    expect(serialized).not.toContain("couldn't be written");

    expect(steps.map((step) => step.id)).toEqual([
      "shortlisted-needs-approval",
      "review",
      "shortlisted-ai-access",
      "shortlisted-write-failed",
      "shortlisted-unverified",
      "shortlisted-posting-verdicts",
    ]);

    expect(steps[0]).toMatchObject({
      id: "shortlisted-needs-approval",
      text: "Review and approve 2 Aggressive resumes",
      to: shortlistedViewHref({ shortlistStatus: "needs_approval" }),
    });
    expect(steps[1]).toMatchObject({
      id: "review",
      text: "Review 3 resumes or apply now",
      detail: "Ready to review or apply directly · 2 still being written.",
      to: shortlistedViewHref({ shortlistStatus: "resume_ready" }),
    });
    expect(steps[2]).toMatchObject({
      id: "shortlisted-ai-access",
      text: "Retry 1 resume paused by AI access",
      to: shortlistedViewHref({ shortlistStatus: "ai_access" }),
    });
    expect(steps[3]).toMatchObject({
      id: "shortlisted-write-failed",
      text: "Retry 2 failed resumes",
      to: shortlistedViewHref({ shortlistStatus: "write_failed" }),
    });
    expect(steps[4]).toMatchObject({
      id: "shortlisted-unverified",
      text: "Recheck 4 unverified postings",
      to: shortlistedViewHref({ shortlistStatus: "unverified" }),
    });
    expect(steps[5]).toMatchObject({
      id: "shortlisted-posting-verdicts",
      text: "Review 14 ruled-out shortlisted postings",
      action: "Open closed",
      to: shortlistedViewHref({ shortlistStatus: "closed" }),
    });
    expect(steps[5]!.detail).toContain("5 closed");
    expect(steps[5]!.detail).toContain("3 location restriction");
    expect(steps[5]!.detail).toContain(
      "4 eligibility restriction (2 already applied, 1 employer cooldown, 1 other)",
    );
    expect(steps[5]!.links).toEqual([
      {
        label: "Posting closed (5)",
        to: "/job-finder/review-queue?status=closed",
      },
      {
        label: "Location restriction (3)",
        to: "/job-finder/review-queue?status=place",
      },
      {
        label: "Eligibility restriction (4)",
        to: "/job-finder/review-queue?status=person_exclusion",
      },
      {
        label: "Intake closed (1)",
        to: "/job-finder/review-queue?status=not_a_listing",
      },
      {
        label: "Different role (1)",
        to: "/job-finder/review-queue?status=mismatch",
      },
    ]);
  });

  it("keeps legacy person_exclusion rows honest without guessing subtypes and targets single categories directly", () => {
    const home = summary(0);
    home.shortlisted = {
      statusCounts: { person_exclusion: 3 },
      retryCounts: { failures: 0, postings: 3 },
    };
    const [step] = nextSteps(home);
    expect(step).toMatchObject({
      id: "shortlisted-posting-person_exclusion",
      text: "Review 3 shortlisted jobs with an eligibility restriction",
      to: "/job-finder/review-queue?status=person_exclusion",
    });
    expect(step?.links).toBeUndefined();
    expect(step?.detail).not.toContain("cooldown");
    expect(step?.detail).not.toContain("already applied");
  });

  it("surfaces write-on-demand shortlisted jobs truthfully even alongside ready resumes instead of claiming they are being written", () => {
    const home = summary(2);
    home.shortlisted = {
      statusCounts: { resume_ready: 2, on_demand: 4, can_apply: 6 },
      retryCounts: { failures: 0, postings: 0 },
    };
    const steps = nextSteps(home);
    expect(steps.map((step) => step.id)).toEqual([
      "review",
      "shortlisted-on-demand",
    ]);
    expect(steps[1]).toMatchObject({
      id: "shortlisted-on-demand",
      text: "Apply to 4 shortlisted jobs on demand",
      to: "/job-finder/review-queue?status=on_demand",
    });
  });
});
