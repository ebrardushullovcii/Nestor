import path from "node:path";
import { ApplyExecutionResultSchema, type FoundJob } from "@nestor/contracts";
import { afterEach, describe, expect, it } from "vitest";
import {
  createApplicationStore,
  readSameUrlSendLedgerMatches,
} from "../applications/application-store";
import { approveOriginalResumesForTests } from "../job-store";
import type { JobStore } from "../shared/store";
import { openJobStore } from "../open-job-store";
import { readFitCompanyApplicationHistory } from "../applications/history/fit-company-application-history";

const stores: JobStore[] = [];
function open(): JobStore {
  const store = openJobStore(":memory:");
  stores.push(store);
  return store;
}

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

function listing(overrides: Partial<FoundJob>): FoundJob {
  return {
    title: "Senior Platform Engineer",
    company: "Helios",
    location: "Remote",
    workModes: ["remote"],
    url: "https://board-alpha.test/job/senior-platform-engineer/",
    applyUrl: null,
    sourceId: "9",
    sourceLabel: "board-alpha.test",
    sourceJobId: null,
    postedAt: null,
    salaryText: null,
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    seniority: null,
    employmentType: null,
    summary: null,
    description: "Build distributed backend systems.",
    facts: { fullListingRead: true },
    ...overrides,
  };
}

function resumeArtifactFor(jobId: number) {
  return {
    id: `resume_${jobId}`,
    jobId: String(jobId),
    source: "original_upload" as const,
    fileName: "resume.pdf",
    sourceDocumentId: null,
    exportArtifactId: null,
    filePath: path.resolve(`resume-${jobId}.pdf`),
    approvedAt: new Date(0).toISOString(),
  };
}

function startApp(store: JobStore, jobId: number) {
  const applications = createApplicationStore(store);
  store.setStage([jobId], "shortlisted");
  approveOriginalResumesForTests(store, [jobId]);
  applications.applyJobs({ selection: { ids: [jobId] } });
  const claimed = applications.claimNext();
  if (!claimed || claimed.jobId !== jobId) {
    throw new Error(`Expected claimed application for job ${jobId}`);
  }
  return { applications, app: claimed };
}

describe("runtime-observed apply destinations", () => {
  it("indexes exact runtime replay/blocker URLs on saveWork so future sightings targeting that exact destination merge without mutating jobs.apply_url", () => {
    const store = open();
    const formUrl =
      "https://helios.ats-example.test/o/senior-platform-engineer-17/c/new";
    const {
      added: [boardJobId],
    } = store.saveFoundJobs({
      searchId: "s1",
      jobs: [
        listing({
          company: "Helios",
          title: "Senior Platform Engineer",
          sourceId: "9",
          sourceJobId: "164561",
          url: "https://board-alpha.test/job/senior-platform-engineer/",
          applyUrl: "https://careers.helios.test/o/senior-platform-engineer-17",
        }),
      ],
    });
    const { applications, app } = startApp(store, boardJobId!);
    applications.saveWork(app.id, {
      attempt: app.attempt,
      resumeArtifact: resumeArtifactFor(boardJobId!),
      execution: ApplyExecutionResultSchema.parse({
        state: "paused",
        summary: "Waiting on required questions.",
        detail: "Form paused for missing facts.",
        submittedAt: null,
        outcome: null,
        nextActionLabel: "Answer questions",
        replay: { lastUrl: formUrl },
        blocker: {
          code: "missing_candidate_answer",
          summary: "Required questions need answers.",
          url: formUrl,
        },
      }),
      reviewCard: null,
      authorityEnvelopeId: null,
      profileDigest: "digest-1",
    });

    // Runtime observation indexes the exact apply target in job_keys without mutating jobs.apply_url.
    expect(store.getJob(boardJobId!)?.applyUrl).toBe(
      "https://careers.helios.test/o/senior-platform-engineer-17",
    );
    const keys = (
      store
        .sql("SELECT key FROM job_keys WHERE job_id = ?")
        .all(boardJobId!) as { key: string }[]
    ).map((r) => r.key);
    expect(keys).toContain(
      "url:helios.ats-example.test/o/senior-platform-engineer-17/c/new",
    );

    // Future direct ATS sighting pointing at the exact same form URL merges under a legal-name variant.
    const next = store.saveFoundJobs({
      searchId: "s2",
      jobs: [
        listing({
          company: "Helios Operations Limited",
          title: "Senior Platform Engineer",
          location: "Remote Worldwide",
          sourceId: "14",
          sourceLabel: "ats-example.test",
          sourceJobId: "2797907",
          url: "https://helios.ats-example.test/o/senior-platform-engineer-17",
          applyUrl: formUrl,
          facts: { fullListingRead: true, atsProvider: "ats-example" },
        }),
      ],
    });
    expect(next.added).toEqual([]);
    expect(next.ids).toEqual([boardJobId]);
    expect(store.getJob(boardJobId!)?.sightings).toHaveLength(2);
  });

  it("retains independent applications on existing redirected duplicates sharing exact lastUrl, indexes both, links relatedPostings, shares Needs You questions, and surfaces prior answers", () => {
    const store = open();
    const formUrl =
      "https://helios.ats-example.test/o/senior-platform-engineer-17/c/new";
    const {
      added: [boardJobId, atsJobId],
    } = store.saveFoundJobs({
      searchId: "s1",
      jobs: [
        listing({
          company: "Helios",
          title: "Senior Platform Engineer",
          sourceId: "9",
          sourceJobId: "164561",
          url: "https://board-alpha.test/job/senior-platform-engineer/",
          applyUrl: "https://careers.helios.test/o/senior-platform-engineer-17",
        }),
        listing({
          company: "Helios Operations Limited",
          title: "Senior Platform Engineer",
          location: "Remote Worldwide",
          sourceId: "14",
          sourceLabel: "ats-example.test",
          sourceJobId: "2797907",
          url: "https://helios.ats-example.test/o/senior-platform-engineer-17",
          applyUrl: null,
          facts: { fullListingRead: true, atsProvider: "ats-example" },
        }),
      ],
    });
    expect(boardJobId).toBeDefined();
    expect(atsJobId).toBeDefined();

    const { applications, app: app1 } = startApp(store, boardJobId!);
    const { app: app2 } = startApp(store, atsJobId!);
    for (const [jobId, app] of [
      [boardJobId!, app1],
      [atsJobId!, app2],
    ] as const) {
      applications.saveWork(app.id, {
        attempt: app.attempt,
        resumeArtifact: resumeArtifactFor(jobId),
        execution: ApplyExecutionResultSchema.parse({
          state: "paused",
          summary: "Waiting on required questions.",
          detail: "Form paused for missing facts.",
          submittedAt: null,
          outcome: null,
          nextActionLabel: "Answer questions",
          replay: { lastUrl: formUrl },
          blocker: {
            code: "missing_candidate_answer",
            summary: "Required questions need answers.",
            url: formUrl,
          },
        }),
        reviewCard: null,
        authorityEnvelopeId: null,
        profileDigest: "digest",
      });
      applications.block(app.id, app.attempt, "Waiting on required questions.");
    }

    // Reconciliation keeps independent applications apart while indexing both.
    const report = store.mergeSamePostings();
    expect(report.merged).toEqual([]);
    expect(report.keptApart).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          ids: [boardJobId, atsJobId],
          tables: expect.arrayContaining(["applications"]) as unknown,
        }),
      ]),
    );
    expect(store.getJob(boardJobId!)).not.toBeNull();
    expect(store.getJob(atsJobId!)).not.toBeNull();
    expect(store.getJob(boardJobId!)?.relatedPostings).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: atsJobId })]),
    );
    expect(store.getJob(atsJobId!)?.relatedPostings).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: boardJobId })]),
    );

    // History surfaces exact runtime-observed form URL on both applications.
    const history = applications.history();
    const h1 = history.applications.find((a) => a.id === app1.id);
    const h2 = history.applications.find((a) => a.id === app2.id);
    expect(h1?.recordedUrls).toContain(formUrl);
    expect(h2?.recordedUrls).toContain(formUrl);

    // Same-form question requests consolidate onto one Needs You task card despite employer spelling difference.
    const q1 = applications.needsYou.request({
      applicationId: app1.id,
      attempt: app1.attempt,
      fieldKey: "notice_period",
      key: "notice_period",
      kind: "question",
      scope: { siteOrigin: "https://helios.ats-example.test" },
      prompt: "What is your notice period?",
      input: "text",
      options: [],
      reusePrompt: true,
    });
    const q2 = applications.needsYou.request({
      applicationId: app2.id,
      attempt: app2.attempt,
      fieldKey: "notice_period",
      key: "notice_period",
      kind: "question",
      scope: { siteOrigin: "https://helios.ats-example.test" },
      prompt: "What is your notice period?",
      input: "text",
      options: [],
      reusePrompt: true,
    });
    expect(q1.status).toBe("needs_you");
    expect(q2.status).toBe("needs_you");
    if (q1.status === "needs_you" && q2.status === "needs_you") {
      expect(q2.task.id).toBe(q1.task.id);
    }

    // Both employer-scoped and one-role answers on app1 are surfaced to app2 via shared exact form URL.
    const q1Employer = applications.needsYou.request({
      applicationId: app1.id,
      attempt: app1.attempt,
      fieldKey: "why_helios",
      key: "why_helios",
      kind: "question",
      scope: { siteOrigin: "https://helios.ats-example.test" },
      prompt: "Why do you want to work at Helios?",
      input: "text",
      options: [],
      reusePrompt: true,
      answerScope: "employer",
    });
    const q1Only = applications.needsYou.request({
      applicationId: app1.id,
      attempt: app1.attempt,
      fieldKey: "preferred_timezone",
      key: "preferred_timezone",
      kind: "question",
      scope: { siteOrigin: "https://helios.ats-example.test" },
      prompt: "Which time zone do you work from?",
      input: "text",
      options: [],
      reusePrompt: true,
    });
    expect(q1Employer.status).toBe("needs_you");
    expect(q1Only.status).toBe("needs_you");
    if (q1Employer.status === "needs_you") {
      applications.needsYou.answer({
        id: q1Employer.task.id,
        answer: "Distributed peer-to-peer systems focus.",
        remember: false,
        answerScope: "employer",
      });
    }
    if (q1Only.status === "needs_you") {
      applications.needsYou.answer({
        id: q1Only.task.id,
        answer: "CET",
        remember: false,
      });
    }
    expect(
      applications.needsYou.earlierEmployerAnswers(
        app2.id,
        "https://helios.ats-example.test",
      ),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          prompt: "Why do you want to work at Helios?",
          answer: "Distributed peer-to-peer systems focus.",
        }),
      ]),
    );
    expect(
      applications.needsYou.priorOneRoleAnswers(
        app2.id,
        "https://helios.ats-example.test",
      ),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          prompt: "Which time zone do you work from?",
          answer: "CET",
        }),
      ]),
    );
  });

  it("keeps namesakes apart when only the host of earlier form URLs matches", () => {
    const store = open();
    const { added } = store.saveFoundJobs({
      searchId: "namesakes",
      jobs: ["west", "east"].map((side, i) =>
        listing({
          title: i === 0 ? "Backend Developer" : "Web Engineer",
          company: "Orbit",
          sourceJobId: String(i + 20),
          url: `https://${side}.test/roles/${i + 20}`,
          applyUrl: `https://${side}.test/apply/${i + 20}`,
        }),
      ),
    });
    expect(added).toHaveLength(2);
    const { applications, app: west } = startApp(store, added[0]!);
    const { app: east } = startApp(store, added[1]!);
    for (const app of [west, east]) {
      applications.saveWork(app.id, {
        attempt: app.attempt,
        resumeArtifact: resumeArtifactFor(app.jobId),
        reviewCard: null,
        profileDigest: "digest",
        authorityEnvelopeId: null,
        execution: ApplyExecutionResultSchema.parse({
          state: "paused",
          summary: "Answer needed.",
          detail: "Waiting on a question.",
          submittedAt: null,
          outcome: null,
          nextActionLabel: "Answer",
          replay: { lastUrl: `https://orbit.board.test/listing/${app.jobId}` },
        }),
      });
    }
    const ask = (
      app: typeof west,
      siteOrigin: string,
      key: string,
      employer = false,
    ) => {
      const result = applications.needsYou.request({
        applicationId: app.id,
        attempt: app.attempt,
        kind: "question",
        key,
        fieldKey: key,
        scope: { siteOrigin },
        prompt:
          key === "motivation"
            ? "Why this company?"
            : "Can you attend the team meeting?",
        input: "text",
        options: [],
        reusePrompt: true,
        ...(employer ? { answerScope: "employer" as const } : {}),
      });
      if (result.status !== "needs_you")
        throw new Error("Expected a question.");
      return result.task;
    };
    const westQuestion = ask(west, "https://west.test", "motivation");
    const eastQuestion = ask(east, "https://east.test", "motivation");
    expect(eastQuestion.id).not.toBe(westQuestion.id);
    const westMeeting = ask(west, "https://west.test", "meeting", true);
    applications.needsYou.answer({
      id: westMeeting.id,
      answer: "Yes",
      remember: false,
      answerScope: "employer",
    });
    applications.needsYou.answer({
      id: westQuestion.id,
      answer: "I like the western team.",
      remember: false,
    });
    expect(
      applications.needsYou.forApplication(east.id).map((task) => task.id),
    ).toEqual([eastQuestion.id]);
    expect(
      applications.needsYou.earlierEmployerAnswers(
        east.id,
        "https://east.test",
      ),
    ).toEqual([]);
    expect(
      applications.needsYou.priorOneRoleAnswers(east.id, "https://east.test"),
    ).toEqual([]);
  });

  it("preserves separately owned resumes on runtime-observed duplicates while merging unapplied copies", () => {
    const store = open();
    const formUrl =
      "https://helios.ats-example.test/o/senior-platform-engineer-17/c/new";
    const {
      added: [boardJobId, atsJobId],
    } = store.saveFoundJobs({
      searchId: "s1",
      jobs: [
        listing({
          company: "Helios",
          title: "Senior Platform Engineer",
          sourceId: "9",
          sourceJobId: "164561",
          url: "https://board-alpha.test/job/senior-platform-engineer/",
          applyUrl: "https://careers.helios.test/o/senior-platform-engineer-17",
        }),
        listing({
          company: "Helios Operations Limited",
          title: "Senior Platform Engineer",
          sourceId: "14",
          sourceLabel: "ats-example.test",
          sourceJobId: "2797907",
          url: "https://helios.ats-example.test/o/senior-platform-engineer-17",
          applyUrl: formUrl,
          facts: { fullListingRead: true, atsProvider: "ats-example" },
        }),
      ],
    });
    const { applications, app } = startApp(store, boardJobId!);
    applications.saveWork(app.id, {
      attempt: app.attempt,
      resumeArtifact: resumeArtifactFor(boardJobId!),
      execution: ApplyExecutionResultSchema.parse({
        state: "paused",
        summary: "Paused on form.",
        detail: "Waiting.",
        submittedAt: null,
        outcome: null,
        nextActionLabel: null,
        replay: { lastUrl: formUrl },
      }),
      reviewCard: null,
      authorityEnvelopeId: null,
      profileDigest: "digest",
    });
    // Give the second job its own resume record (mirrors Capmo 6038 / 10315 preservation).
    approveOriginalResumesForTests(store, [atsJobId!]);

    const keptReport = store.mergeSamePostings();
    expect(keptReport.merged).toEqual([]);
    expect(keptReport.keptApart).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          ids: [boardJobId, atsJobId],
          tables: ["resumes"],
        }),
      ]),
    );
    expect(store.getJob(boardJobId!)).not.toBeNull();
    expect(store.getJob(atsJobId!)).not.toBeNull();

    // Remove the unstarted resume draft; now the unapplied copy merges cleanly.
    store.sql("DELETE FROM resumes WHERE job_id = ?").run(atsJobId!);
    const mergedReport = store.mergeSamePostings();
    expect(mergedReport.merged).toEqual([
      { kept: boardJobId, merged: atsJobId },
    ]);
    expect(store.getJob(atsJobId!)).toBeNull();
  });

  it("preserves distinct same-board IDs and distinct application states resolving to the same external form while surfacing exact observed prior destination facts", () => {
    const store = open();
    const sharedFormUrl =
      "https://atlasgrid.ats-example.test/o/full-stack-engineer-1/c/new";
    const {
      added: [firstJobId, secondJobId],
    } = store.saveFoundJobs({
      searchId: "s1",
      jobs: [
        listing({
          company: "AtlasGrid",
          title: "Full Stack Engineer",
          sourceId: "5",
          sourceLabel: "board-beta.test",
          sourceJobId: "901",
          url: "https://board-beta.test/jobs/go/901",
        }),
        listing({
          company: "AtlasGrid",
          title: "Full Stack Engineer",
          sourceId: "5",
          sourceLabel: "board-beta.test",
          sourceJobId: "902",
          url: "https://board-beta.test/jobs/go/902",
        }),
      ],
    });
    const { applications, app: stoppedApp } = startApp(store, firstJobId!);
    applications.saveWork(stoppedApp.id, {
      attempt: stoppedApp.attempt,
      resumeArtifact: resumeArtifactFor(firstJobId!),
      execution: ApplyExecutionResultSchema.parse({
        state: "cancelled",
        summary: "Employer page reported a prior company application.",
        detail: "Not submitted after employer duplicate notice.",
        submittedAt: null,
        outcome: null,
        nextActionLabel: null,
        replay: { lastUrl: sharedFormUrl },
      }),
      reviewCard: null,
      authorityEnvelopeId: null,
      profileDigest: "digest-a",
    });
    applications.stop(
      stoppedApp.id,
      "Employer page reported an existing application to the company.",
    );

    const { app: waitingApp } = startApp(store, secondJobId!);
    applications.saveWork(waitingApp.id, {
      attempt: waitingApp.attempt,
      resumeArtifact: resumeArtifactFor(secondJobId!),
      execution: ApplyExecutionResultSchema.parse({
        state: "paused",
        summary: "Waiting on form facts.",
        detail: "Form paused.",
        submittedAt: null,
        outcome: null,
        nextActionLabel: "Answer questions",
        replay: { lastUrl: sharedFormUrl },
      }),
      reviewCard: null,
      authorityEnvelopeId: null,
      profileDigest: "digest-b",
    });
    const waitingTask = applications.needsYou.request({
      applicationId: waitingApp.id,
      attempt: waitingApp.attempt,
      fieldKey: "start_date",
      key: "start_date",
      kind: "question",
      scope: { siteOrigin: "https://atlasgrid.ats-example.test" },
      prompt: "When can you start?",
      input: "text",
      options: [],
      reusePrompt: true,
    });
    expect(waitingTask.status).toBe("needs_you");

    // Neither row is merged or hidden; distinct board IDs and distinct states stay intact.
    const report = store.mergeSamePostings();
    expect(report.merged).toEqual([]);
    expect(store.getJob(firstJobId!)).not.toBeNull();
    expect(store.getJob(secondJobId!)).not.toBeNull();
    expect(applications.getApplication(stoppedApp.id)?.state).toBe("stopped");
    expect(applications.getApplication(waitingApp.id)?.state).toBe("needs_you");
    const idKeys = store
      .sql(
        "SELECT key, job_id FROM job_keys WHERE key >= 'id:' AND key < 'id;' ORDER BY key",
      )
      .all() as { key: string; job_id: number }[];
    expect(idKeys).toEqual([
      { key: "id:5:901", job_id: firstJobId },
      { key: "id:5:902", job_id: secondJobId },
    ]);

    // Both jobs link via relatedPostings and expose exact observed form URLs in history and fit history.
    expect(store.getJob(secondJobId!)?.relatedPostings).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: firstJobId })]),
    );
    const history = applications.history();
    expect(
      history.applications.find((a) => a.id === stoppedApp.id)?.recordedUrls,
    ).toContain(sharedFormUrl);
    expect(
      history.applications.find((a) => a.id === waitingApp.id)?.recordedUrls,
    ).toContain(sharedFormUrl);

    const fitHistory = readFitCompanyApplicationHistory(store, [
      "AtlasGrid",
    ]).get("atlasgrid");
    expect(fitHistory?.priorStops).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          company: "AtlasGrid",
          recordedUrls: expect.arrayContaining([sharedFormUrl]) as unknown,
        }),
      ]),
    );

    // A third distinct board ID on the same board pointing to that form also stays separate.
    const third = store.saveFoundJobs({
      searchId: "s2",
      jobs: [
        listing({
          company: "AtlasGrid",
          title: "Full Stack Engineer",
          sourceId: "5",
          sourceLabel: "board-beta.test",
          sourceJobId: "903",
          url: "https://board-beta.test/jobs/go/903",
          applyUrl: sharedFormUrl,
        }),
      ],
    });
    expect(third.added).toHaveLength(1);
    expect(third.ids[0]).not.toBe(firstJobId);
    expect(third.ids[0]).not.toBe(secondJobId);
  });

  it("never infers parent/descendant equivalence, preserves distinct posting IDs and locations, and ignores generic entry, login, and challenge URLs", () => {
    const store = open();
    const {
      added: [
        roleA,
        roleB,
        parentPathJob,
        descendantPathJob,
        berlinJob,
        londonJob,
        genericA,
        genericB,
      ],
    } = store.saveFoundJobs({
      searchId: "s1",
      jobs: [
        listing({
          company: "Northwind",
          title: "Backend Engineer (Core)",
          sourceId: "1",
          url: "https://board-alpha.test/job/nw-role-1",
        }),
        listing({
          company: "Northwind",
          title: "Backend Engineer (Payments)",
          sourceId: "2",
          url: "https://board-beta.test/job/nw-role-2",
        }),
        listing({
          company: "Meridian",
          title: "Platform Team",
          sourceId: "1",
          url: "https://careers.meridian.test/careers/platform",
        }),
        listing({
          company: "Meridian",
          title: "Platform Engineer",
          sourceId: "2",
          url: "https://board-beta.test/job/meridian-platform-engineer",
          applyUrl: "https://careers.meridian.test/careers/platform/engineer",
        }),
        listing({
          company: "Kestrel",
          title: "Data Engineer",
          location: "Berlin, Germany",
          sourceId: "1",
          url: "https://board-alpha.test/job/kestrel-berlin",
          applyUrl: "https://careers.kestrel.test/intake/engineering-form",
        }),
        listing({
          company: "Kestrel",
          title: "Data Engineer",
          location: "London, UK",
          sourceId: "2",
          url: "https://board-beta.test/job/kestrel-london",
          applyUrl: "https://careers.kestrel.test/intake/engineering-form",
        }),
        listing({
          company: "Solstice",
          title: "Frontend Engineer",
          sourceId: "1",
          url: "https://board-alpha.test/job/solstice-a",
        }),
        listing({
          company: "Solstice",
          title: "Platform Engineer",
          sourceId: "2",
          url: "https://board-beta.test/job/solstice-b",
        }),
      ],
    });

    // Descendant path `/careers/platform/engineer` never collapses into `/careers/platform`,
    // and conflicting locations on a non-unique intake form stay separate.
    expect([
      roleA,
      roleB,
      parentPathJob,
      descendantPathJob,
      berlinJob,
      londonJob,
      genericA,
      genericB,
    ]).toHaveLength(8);
    expect(parentPathJob).toBeDefined();
    expect(descendantPathJob).toBeDefined();
    expect(parentPathJob).not.toBe(descendantPathJob);
    expect(berlinJob).toBeDefined();
    expect(londonJob).toBeDefined();
    expect(berlinJob).not.toBe(londonJob);
    expect(genericA).toBeDefined();
    expect(genericB).toBeDefined();

    // Exact observed destination matches in send ledger; distinct posting IDs and parent paths do not.
    const { applications, app: appA } = startApp(store, roleA!);
    const roleAForm =
      "https://northwind.ats-example.test/o/backend-role-1/c/new";
    applications.saveWork(appA.id, {
      attempt: appA.attempt,
      resumeArtifact: resumeArtifactFor(roleA!),
      execution: ApplyExecutionResultSchema.parse({
        state: "submitted",
        summary: "Sent.",
        detail: "Confirmed.",
        submittedAt: new Date(1000).toISOString(),
        outcome: "submitted",
        nextActionLabel: null,
        replay: { lastUrl: roleAForm },
      }),
      reviewCard: null,
      authorityEnvelopeId: null,
      profileDigest: "digest",
    });
    store
      .sql(
        "UPDATE applications SET state = 'submitted', submitted_at = 1000 WHERE id = ?",
      )
      .run(appA.id);

    const { app: appB } = startApp(store, roleB!);
    applications.saveWork(appB.id, {
      attempt: appB.attempt,
      resumeArtifact: resumeArtifactFor(roleB!),
      execution: ApplyExecutionResultSchema.parse({
        state: "paused",
        summary: "Waiting.",
        detail: "Paused.",
        submittedAt: null,
        outcome: null,
        nextActionLabel: null,
        replay: {
          lastUrl: "https://northwind.ats-example.test/o/backend-role-2/c/new",
        },
      }),
      reviewCard: null,
      authorityEnvelopeId: null,
      profileDigest: "digest",
    });

    expect(readSameUrlSendLedgerMatches(store, { urls: [roleAForm] })).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ applicationId: appA.id, jobId: roleA }),
      ]),
    );
    expect(
      readSameUrlSendLedgerMatches(store, {
        urls: [
          "https://northwind.ats-example.test/o/backend-role-1",
          "https://northwind.ats-example.test/o/backend-role-2/c/new",
        ],
      }),
    ).toEqual([]);

    // Generic entry, login, and challenge URLs are never indexed or recorded.
    const { app: gAppA } = startApp(store, genericA!);
    const { app: gAppB } = startApp(store, genericB!);
    for (const [jobId, app, badUrl, badBlocker] of [
      [
        genericA!,
        gAppA,
        "https://challenges.example.test/cdn-cgi/challenge-platform/h/b/orchestrate",
        "https://accounts.example.test/login",
      ],
      [
        genericB!,
        gAppB,
        "https://careers.solstice.test/apply/europe",
        "https://careers.solstice.test/checkpoint/challenge",
      ],
    ] as const) {
      applications.saveWork(app.id, {
        attempt: app.attempt,
        resumeArtifact: resumeArtifactFor(jobId),
        execution: ApplyExecutionResultSchema.parse({
          state: "paused",
          summary: "Blocked.",
          detail: "Verification page.",
          submittedAt: null,
          outcome: null,
          nextActionLabel: null,
          replay: { lastUrl: badUrl },
          blocker: {
            code: "browser_blocked",
            summary: "Verification required.",
            url: badBlocker,
          },
        }),
        reviewCard: null,
        authorityEnvelopeId: null,
        profileDigest: "digest",
      });
    }
    const report = store.mergeSamePostings();
    expect(report.merged).toEqual([]);
    expect(store.getJob(parentPathJob!)).not.toBeNull();
    expect(store.getJob(descendantPathJob!)).not.toBeNull();
    expect(store.getJob(parentPathJob!)?.relatedPostings ?? []).toEqual([]);
    expect(store.getJob(descendantPathJob!)?.relatedPostings ?? []).toEqual([]);
    expect(store.getJob(berlinJob!)).not.toBeNull();
    expect(store.getJob(londonJob!)).not.toBeNull();
    expect(store.getJob(genericA!)?.relatedPostings ?? []).toEqual([]);
    const history = applications.history();
    expect(
      history.applications.find((a) => a.id === gAppA.id)?.recordedUrls,
    ).toBeUndefined();
    expect(
      history.applications.find((a) => a.id === gAppB.id)?.recordedUrls,
    ).toBeUndefined();
  });
});
