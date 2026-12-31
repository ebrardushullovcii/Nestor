import { JobFilterSchema, ResumeDraftSchema } from "@nestor/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { createApplicationStore } from "../applications/application-store";

import { createHomeStore } from "../overview/home";

import { createNeedsYouStore } from "../needs-you/needs-you";
import { createPreferencesStore } from "./preferences-store";
import { createProfileStore } from "./profile-store";
import { createResumeStore } from "../resumes/resumes";
import { createTrackerStore } from "../tracker/tracker";
import type { JobStore } from "../shared/store";
import { openJobStore } from "../open-job-store";
import { readOpenEmployerNeedsYouRows } from "../needs-you/employers/employer-needs-you-rows";

const stores: JobStore[] = [];

function makeStore(): JobStore {
  const store = openJobStore(":memory:");
  stores.push(store);
  return store;
}

afterEach(() => {
  while (stores.length) stores.pop()!.close();
});

describe("profile-audit persistence & integrity fixes", () => {
  it("syncFitContext skips found rows already scored against the new contextFingerprint", () => {
    const store = makeStore();
    store
      .sql(
        `INSERT INTO jobs(id,stage,stage_at,title,company,location,fit_score,fit_stale,found_at,seen_at,source_label,url)
         VALUES
           (1,'found',1,'Senior Engineer','Acme','Remote',82,0,1,1,'Board','https://synthetic.test/1'),
           (2,'found',1,'Backend Engineer','Beta','Remote',75,0,1,1,'Board','https://synthetic.test/2')`,
      )
      .run();
    store
      .sql(
        `INSERT INTO job_details(job_id,description,fit_json) VALUES
           (1,'desc',?),
           (2,'desc',?)`,
      )
      .run(
        JSON.stringify({
          score: 82,
          summary: "Current",
          reasons: [],
          gaps: [],
          scoredAt: "2026-12-21T00:00:00.000Z",
          contextFingerprint: "fp_new",
        }),
        JSON.stringify({
          score: 75,
          summary: "Old",
          reasons: [],
          gaps: [],
          scoredAt: "2026-12-10T00:00:00.000Z",
          contextFingerprint: "fp_old",
        }),
      );
    store
      .sql(
        `INSERT INTO fit_context(id,fingerprint,scoring_fingerprint) VALUES (1,'fp_old','score_old:28')`,
      )
      .run();

    expect(store.syncFitContext("fp_new", "score_new:28")).toBe(true);
    const stale = store
      .sql("SELECT id, fit_stale FROM jobs ORDER BY id")
      .all() as Array<{ id: number; fit_stale: number }>;
    expect(stale).toEqual([
      { id: 1, fit_stale: 0 },
      { id: 2, fit_stale: 4 },
    ]);
  });

  it("tracker_on_submit clears obsolete hide_owner/stage_note and settles queued resumes on applied jobs", () => {
    const store = makeStore();
    store
      .sql(
        `INSERT INTO jobs(id,stage,stage_at,hide_owner,closed_from_stage,stage_note,title,company,location,found_at,seen_at,source_label,url)
         VALUES (1,'hidden',1,'person','shortlisted','Old hide','Engineer','Acme','Remote',1,1,'Board','https://synthetic.test/1')`,
      )
      .run();
    store
      .sql(
        `INSERT INTO resumes(job_id,level,state,updated_at,draft_json)
         VALUES (1,'aggressive','queued',1,'{"id":"d1"}')`,
      )
      .run();
    store
      .sql(
        `INSERT INTO applications(id,job_id,mode,state,attempt,queued_at,updated_at)
         VALUES (1,1,'autonomous_submit','running',1,1,1)`,
      )
      .run();

    store
      .sql(
        `UPDATE applications SET state='submitted', submitted_at=100, updated_at=100 WHERE id=1`,
      )
      .run();

    const job = store
      .sql(
        "SELECT stage, hide_owner, closed_from_stage, stage_note, fit_stale FROM jobs WHERE id=1",
      )
      .get();
    expect(job).toEqual({
      stage: "applied",
      hide_owner: null,
      closed_from_stage: null,
      stage_note: null,
      fit_stale: 0,
    });
    const resume = store
      .sql("SELECT state, error FROM resumes WHERE job_id=1")
      .get();
    expect(resume).toEqual({ state: "ready", error: null });
  });

  it("bulk requeue() only requeues writing rows in shortlisted/resume and settles orphans outside active stages", () => {
    const store = makeStore();
    const resumes = createResumeStore(store);
    store
      .sql(
        `INSERT INTO jobs(id,stage,stage_at,title,company,location,found_at,seen_at,source_label,url)
         VALUES
           (1,'shortlisted',1,'Shortlisted','Acme','Remote',1,1,'Board','https://synthetic.test/1'),
           (2,'applied',1,'Applied','Beta','Remote',1,1,'Board','https://synthetic.test/2'),
           (3,'hidden',1,'HiddenWithDraft','Gamma','Remote',1,1,'Board','https://synthetic.test/3'),
           (4,'hidden',1,'HiddenEmpty','Delta','Remote',1,1,'Board','https://synthetic.test/4')`,
      )
      .run();
    store
      .sql(
        `INSERT INTO resumes(job_id,level,state,updated_at,draft_json) VALUES
           (1,'tailored','writing',1,NULL),
           (2,'aggressive','queued',1,'{"id":"sent"}'),
           (3,'aggressive','writing',1,'{"id":"old"}'),
           (4,'aggressive','queued',1,NULL)`,
      )
      .run();

    resumes.requeue();

    const rows = store
      .sql("SELECT job_id, state FROM resumes ORDER BY job_id")
      .all();
    expect(rows).toEqual([
      { job_id: 1, state: "queued" },
      { job_id: 2, state: "ready" },
      { job_id: 3, state: "ready" },
    ]);
  });

  it("applyNoResponseAutomation moves only eligible quiet applied rows to no_reply and keeps manual_status_at null", () => {
    const store = makeStore();
    const tracker = createTrackerStore(store);
    const now = Date.UTC(2026, 11, 21, 0, 0, 0);
    const dayMs = 86_400_000;
    store
      .sql(
        `INSERT OR REPLACE INTO profile_settings(id, application_crm_no_response_automation_enabled, application_crm_no_response_automation_after_days)
         VALUES (1, 1, 30)`,
      )
      .run();
    store
      .sql(
        `INSERT INTO jobs(id,stage,stage_at,title,company,location,found_at,seen_at,source_label,url) VALUES
           (1,'applied',1,'Old Quiet','Acme','Remote',1,1,'Board','https://synthetic.test/1'),
           (2,'applied',1,'Recent','Beta','Remote',1,1,'Board','https://synthetic.test/2'),
           (3,'applied',1,'Old Ambiguous','Gamma','Remote',1,1,'Board','https://synthetic.test/3'),
           (4,'applied',1,'Old With Next','Delta','Remote',1,1,'Board','https://synthetic.test/4')`,
      )
      .run();
    store
      .sql(
        `INSERT INTO tracker(job_id,status,status_at,applied_at,next_at,next_title) VALUES
           (1,'applied',?,?,NULL,NULL),
           (2,'applied',?,?,NULL,NULL),
           (3,'applied',?,?,NULL,NULL),
           (4,'applied',?,?,?,'Follow up')`,
      )
      .run(
        now - 35 * dayMs,
        now - 35 * dayMs,
        now - 10 * dayMs,
        now - 10 * dayMs,
        now - 40 * dayMs,
        now - 40 * dayMs,
        now - 40 * dayMs,
        now - 40 * dayMs,
        now + 2 * dayMs,
      );
    store
      .sql(
        `INSERT INTO tracker_reply_ambiguous(id,recorded_at,outcome,title,summary) VALUES (1,?,'rejected','Gamma','Ambiguous')`,
      )
      .run(now - 5 * dayMs);
    store
      .sql(
        `INSERT INTO tracker_reply_candidates(message_index,job_id,fingerprint) VALUES (1,3,'fp1')`,
      )
      .run();

    const result = tracker.applyNoResponseAutomation(now);
    expect(result.changed).toBe(1);
    expect(result.undoId).not.toBeNull();

    const statuses = store
      .sql(
        "SELECT job_id, status, status_source, manual_status_at FROM tracker ORDER BY job_id",
      )
      .all();
    expect(statuses).toEqual([
      {
        job_id: 1,
        status: "no_reply",
        status_source: "apply",
        manual_status_at: null,
      },
      {
        job_id: 2,
        status: "applied",
        status_source: "manual",
        manual_status_at: null,
      },
      {
        job_id: 3,
        status: "applied",
        status_source: "manual",
        manual_status_at: null,
      },
      {
        job_id: 4,
        status: "applied",
        status_source: "manual",
        manual_status_at: null,
      },
    ]);
  });

  it("reconciles renamed/synthetic preferredLinkIds and prunes deleted links", () => {
    const store = makeStore();
    const profileStore = createProfileStore(store);
    profileStore.patch({
      fields: {
        portfolioUrl: "https://example.dev/",
        linkedinUrl: "https://www.linkedin.com/in/test-user/",
      },
    });
    profileStore.records.upsert({
      collection: "links",
      record: {
        id: "link_portfolio_https_example_dev",
        label: "Portfolio",
        url: "https://example.dev/",
        kind: "portfolio",
        isDraft: false,
      },
    });
    profileStore.records.upsert({
      collection: "links",
      record: {
        id: "link_linkedin_https_www_linkedin_com_in_test_user",
        label: "LinkedIn",
        url: "https://www.linkedin.com/in/test-user/",
        kind: "linkedin",
        isDraft: false,
      },
    });

    profileStore.patch({
      lists: {
        "applicationIdentity.preferredLinkIds": [
          "link_portfolio_https_example_dev",
          "link_linkedin_https_www_linkedin_com_in_old_slug",
          "contact_portfolio",
          "deleted_orphan_id",
        ],
      },
    });

    expect(profileStore.read().applicationIdentity.preferredLinkIds).toEqual([
      "link_portfolio_https_example_dev",
      "link_linkedin_https_www_linkedin_com_in_test_user",
    ]);

    profileStore.records.remove(
      "links",
      "link_linkedin_https_www_linkedin_com_in_test_user",
    );
    expect(profileStore.read().applicationIdentity.preferredLinkIds).toEqual([
      "link_portfolio_https_example_dev",
    ]);
  });

  it("classifies freshly re-shortlisted unapproved Aggressive drafts as needs_approval even with older stopped or not_sent application rows", () => {
    const store = makeStore();
    const resumes = createResumeStore(store);

    store
      .sql(
        `INSERT INTO jobs(id,stage,stage_at,title,company,location,fit_score,fit_stale,found_at,seen_at,source_label,url)
         VALUES
           (1,'shortlisted',5000,'Role A','Acme','Remote',88,0,1,1,'Board','https://synthetic.test/a'),
           (2,'shortlisted',5000,'Role B','Beta','Remote',87,0,1,1,'Board','https://synthetic.test/b'),
           (3,'shortlisted',2000,'Role C','Gamma','Remote',85,0,1,1,'Board','https://synthetic.test/c')`,
      )
      .run();

    // Older stopped/skipped & not_sent application rows (t = 1_000) vs stopped-after (t = 9_000)
    store
      .sql(
        `INSERT INTO applications (job_id, mode, state, disposition, attempt, queued_at, updated_at, error)
         VALUES
           (1, 'confirm_before_submit', 'stopped', 'skipped', 1, 1000, 1000, 'Skipped in Needs you.'),
           (2, 'confirm_before_submit', 'stopped', NULL, 1, 1000, 1000, 'You reported that this application was not sent.'),
           (3, 'confirm_before_submit', 'stopped', 'skipped', 1, 1000, 9000, 'Skipped in Needs you.')`,
      )
      .run();

    // Fresh unapproved Aggressive drafts written at t = 5_000
    store
      .sql(
        `INSERT INTO resumes (job_id, level, state, updated_at, draft_json)
         VALUES
           (1, 'aggressive', 'ready', 5000, '{}'),
           (2, 'aggressive', 'ready', 5000, '{}'),
           (3, 'aggressive', 'ready', 5000, '{}')`,
      )
      .run();

    const counts = resumes.statusCounts(
      JobFilterSchema.parse({ stage: "shortlisted" }),
    );
    expect(counts.needs_approval).toBe(2);
    expect(counts.stopped).toBe(1);
    expect(counts.not_sent ?? 0).toBe(0);
  });

  it("keeps legitimate empty-form ready applications (e.g. Gmail drafts) actionable across Needs you, Applications, and Home while excluding legacy declined and archived ready rows", () => {
    const store = makeStore();
    const applications = createApplicationStore(store);
    const needsYou = createNeedsYouStore(store, () => {});
    const home = createHomeStore(store);

    store
      .sql(
        `INSERT INTO jobs(id,stage,stage_at,title,company,location,fit_score,fit_stale,found_at,seen_at,source_label,url)
         VALUES
           (1,'applied',1,'Electron Engineer','Northwind Labs','Remote',85,0,1,1,'Board','https://synthetic.test/northwind'),
           (2,'applied',1,'Declined Role','LegacyCo','Remote',70,0,1,1,'Board','https://synthetic.test/legacy'),
           (3,'applied',1,'Archived Ready','OldCo','Remote',75,0,1,1,'Board','https://synthetic.test/old')`,
      )
      .run();

    store
      .sql(
        `INSERT INTO applications(id,job_id,mode,state,attempt,queued_at,updated_at,error)
         VALUES
           (10,1,'confirm_before_submit','ready',4,1000,4000,NULL),
           (11,2,'confirm_before_submit','ready',1,1000,3000,'Did not apply: Canadian residence required.'),
           (12,3,'confirm_before_submit','ready',1,1000,2000,NULL)`,
      )
      .run();

    const emptyReview = JSON.stringify({
      siteLabel: "JobBoard",
      pageUrl: "https://synthetic.test/northwind",
      answers: [],
      observedFieldKeys: [],
      intermediateSaved: false,
      attachments: [],
      letter: null,
      waitingOnYou: [],
      preparedAt: "2026-12-21T14:44:36.000Z",
    });
    const filledReview = JSON.stringify({
      siteLabel: "Board",
      pageUrl: "https://synthetic.test/old",
      answers: [{ question: "Name", answer: "Test", source: "profile" }],
      observedFieldKeys: [],
      intermediateSaved: false,
      attachments: [],
      letter: null,
      waitingOnYou: [],
      preparedAt: "2026-12-21T14:00:00.000Z",
    });

    store
      .sql(
        `INSERT INTO application_details(application_id,attempt,resume_artifact_json,execution_json,review_json,profile_digest)
         VALUES
           (10,4,'{}',?,?,'d1'),
           (11,1,'{}',?,?,'d1'),
           (12,1,'{}',?,?,'d1')`,
      )
      .run(
        JSON.stringify({
          state: "ready",
          summary: "Verified prepared Gmail draft with resume attached.",
          detail: "Verified prepared Gmail draft with resume attached.",
        }),
        emptyReview,
        JSON.stringify({
          state: "ready",
          summary: "Did not apply: Canadian residence required.",
          detail: "Did not apply: Canadian residence required.",
        }),
        emptyReview,
        JSON.stringify({ state: "ready", summary: "Ready on site." }),
        filledReview,
      );

    // Archive Job 3
    store
      .sql(
        `INSERT OR REPLACE INTO tracker(job_id,status,status_at,archived_at)
         VALUES (3,'not_sent',1000,5000)`,
      )
      .run();

    expect(needsYou.counts().applicationActions).toBe(1);
    const readyPage = applications.listApplications({ state: "ready" });
    expect(readyPage.rows.map((r) => r.jobId)).toEqual([1]);
    expect(readyPage.rows[0]?.status).toMatchObject({
      lane: "ready",
      live: true,
    });
    expect(home.summary({ utcOffsetMinutes: 0 })).toMatchObject({
      applications: { lanes: { ready: 1, working: 0, not_sent: 1 } },
    });
    expect(createTrackerStore(store).counts().ready).toBe(1);
    // A legacy declined row reads as what it is, never as "Ready to send" or
    // its resume's "Approved"; an archived one is named only in Archived.
    expect(store.searchPalette("Declined")[0]?.applicationReason).toBe(
      "declined",
    );
    expect(store.searchPalette("Archived")[0]?.applicationReason).toBeNull();
  });

  it("refreshes application mode on explicit manual retryPreparation while preserving mode on automatic retries", () => {
    const store = makeStore();
    const applications = createApplicationStore(store);

    store
      .sql(
        `INSERT INTO jobs(id,stage,stage_at,title,company,location,found_at,seen_at,source_label,url)
         VALUES (1,'applied',1,'Electron Engineer','Northwind Labs','Remote',1,1,'Board','https://synthetic.test/northwind')`,
      )
      .run();
    store
      .sql(
        `INSERT INTO applications(id,job_id,mode,state,attempt,queued_at,updated_at)
         VALUES (10,1,'confirm_before_submit','ready',4,1000,2000)`,
      )
      .run();
    store
      .sql(
        `INSERT INTO application_instructions(application_id,conversation_id,mode)
         VALUES (10,'conv-1','confirm_before_submit')`,
      )
      .run();

    // Automatic retry preserves existing mode
    expect(
      applications.retryPreparation(10, 4, {
        automatic: true,
        mode: "autonomous_submit",
      }),
    ).toBe(true);
    expect(applications.getApplication(10)?.mode).toBe("confirm_before_submit");

    // Put back to ready, then explicit person retry switches to current mode and clears stale instruction
    store.sql("UPDATE applications SET state='ready' WHERE id=10").run();
    expect(
      applications.retryPreparation(10, 4, { mode: "autonomous_submit" }),
    ).toBe(true);
    expect(applications.getApplication(10)?.mode).toBe("autonomous_submit");
    expect(applications.instructionFor(10)).toBeNull();
  });

  it("excludes archived applications from Needs you answerProgress and dismisses their answer runs on archive", () => {
    const store = makeStore();
    const tracker = createTrackerStore(store);
    const needsYou = createNeedsYouStore(store, () => {});

    store
      .sql(
        `INSERT INTO jobs(id,stage,stage_at,title,company,location,found_at,seen_at,source_label,url)
         VALUES
           (1,'applied',1,'Role A','Harbor Cloud','Remote',1,1,'Board','https://synthetic.test/a'),
           (2,'applied',1,'Role B','ArchiveNext','Remote',1,1,'Board','https://synthetic.test/b'),
           (3,'applied',1,'Role C','ActiveCo','Remote',1,1,'Board','https://synthetic.test/c')`,
      )
      .run();
    store
      .sql(
        `INSERT INTO applications(id,job_id,mode,state,attempt,queued_at,updated_at)
         VALUES
           (10,1,'autonomous_submit','stopped',1,1000,1000),
           (11,2,'autonomous_submit','stopped',1,1000,1000),
           (12,3,'autonomous_submit','submitted',1,1000,1000)`,
      )
      .run();
    store
      .sql(
        `INSERT OR REPLACE INTO tracker(job_id,status,status_at,archived_at)
         VALUES
           (1,'not_sent',1000,2000),
           (2,'not_sent',1000,NULL),
           (3,'applied',1000,NULL)`,
      )
      .run();
    store
      .sql(
        `INSERT INTO needs_you(id,kind,answer_key,country,site_origin,prompt,prompt_key,input,options_json,opened_at,resolved_at)
         VALUES (1,'question','q1','','','Prompt','pk','text','[]',1000,1500)`,
      )
      .run();
    store
      .sql(
        `INSERT INTO application_answer_runs(id,application_id,task_id,origin,answered_attempt,queued_at,started_at,dismissed)
         VALUES
           (1,10,1,'reply',1,1000,1200,0),
           (2,11,1,'reply',1,1000,1200,0),
           (3,12,1,'reply',1,1000,1200,0)`,
      )
      .run();

    // Job 1 is already archived: excluded immediately at read time
    expect(needsYou.answerProgress().map((r) => r.jobId)).toEqual([3, 2]);

    // Archiving Job 2 dismisses its answer run too
    const archive = tracker.setArchived([2], true);
    expect(archive.changed).toBe(1);
    expect(needsYou.answerProgress().map((r) => r.jobId)).toEqual([3]);
    expect(
      (
        store
          .sql("SELECT dismissed FROM application_answer_runs WHERE id = 2")
          .get() as { dismissed: number }
      ).dismissed,
    ).toBe(1);
    expect(tracker.undoChange(archive.undoId!, 2)).toEqual({
      changed: 2,
      skipped: 0,
    });
    expect(needsYou.answerProgress().map((r) => r.jobId)).toEqual([3, 2]);
    expect(tracker.list({ company: "ActiveCo" }).total).toBe(1);
  });

  it("tracks assessment/interview event statuses and optional notes without downgrading assessment stage on completion", () => {
    const store = makeStore();
    const tracker = createTrackerStore(store);
    const now = Date.UTC(2026, 11, 21, 14, 0, 0);

    store
      .sql(
        `INSERT INTO jobs(id,stage,stage_at,title,company,location,found_at,seen_at,source_label,url)
         VALUES (1,'applied',1,'Backend Engineer','Boreal Systems','Remote',1,1,'Board','https://synthetic.test/boreal')`,
      )
      .run();
    store
      .sql(
        `INSERT INTO tracker(job_id,status,status_at,applied_at)
         VALUES (1,'assessment',?,?)`,
      )
      .run(now - 3600_000, now - 86_400_000);

    const added = tracker.addEvent({
      jobId: 1,
      kind: "assessment",
      title: "Personality assessment",
      body: "Assessment portal link received",
      dueAt: null,
      place: null,
      eventStatus: "open",
    });
    expect(added.eventStatus).toBe("open");
    expect(added.doneAt).toBeNull();
    expect(tracker.schedule().undated.map((item) => item.jobId)).toContain(1);

    const updated = tracker.updateEvent({
      id: added.id,
      eventStatus: "submitted",
      body: "Finished assessment, felt strong.",
    });
    expect(updated.eventStatus).toBe("submitted");
    expect(updated.doneAt).not.toBeNull();
    expect(updated.body).toBe("Finished assessment, felt strong.");

    // Stage stays Assessment with quiet sub-status 'submitted' and leaves Needs a date
    const row = tracker.getRow(1);
    expect(row?.status).toBe("assessment");
    expect(row?.stageEventStatus).toBe("submitted");
    expect(tracker.schedule().undated.map((item) => item.jobId)).not.toContain(
      1,
    );

    // Assessment completion reply keeps stage at Assessment (never moves back to replied)
    const replyResult = tracker.applyReplyFindings({
      findings: [
        {
          jobId: 1,
          outcome: "assessment_completed",
          title: "Completed assessments for your application at Boreal Systems",
          summary: "Assessment completion confirmation received.",
          receivedAt: new Date(now).toISOString(),
          dueAt: null,
          place: null,
          rescheduleEventId: null,
          cancelEventIds: [],
          messageRef: {
            messageDate: "2026-12-21",
            subjectKey:
              "completed assessments for your application at boreal systems",
          },
        },
      ],
      now,
      source: "mailbox",
    });
    expect(replyResult.updatedApplications).toBe(1);
    expect(tracker.getRow(1)?.status).toBe("assessment");
    expect(tracker.getRow(1)?.stageEventStatus).toBe("submitted");
    expect(tracker.schedule().undated.map((item) => item.jobId)).not.toContain(
      1,
    );
  });

  it("restores bulk-apply eligibility for approved jobs re-approved after an older Needs you skip while keeping un-reapproved skips and closed/uncertain rows excluded", () => {
    const store = makeStore();
    const resumes = createResumeStore(store);
    const applications = createApplicationStore(store);

    store
      .sql(
        `INSERT INTO jobs(id,stage,stage_at,title,company,location,fit_score,fit_stale,found_at,seen_at,source_label,url)
         VALUES
           (1,'resume',5000,'Reapproved Role','AlphaCo','Remote',88,0,1,1,'Board','https://synthetic.test/1'),
           (2,'resume',1000,'Still Skipped Role','BetaCo','Remote',85,0,1,1,'Board','https://synthetic.test/2'),
           (3,'resume',5000,'Closed Role','GammaCo','Remote',84,0,1,1,'Board','https://synthetic.test/3'),
           (4,'resume',5000,'Uncertain Role','DeltaCo','Remote',83,0,1,1,'Board','https://synthetic.test/4')`,
      )
      .run();

    store
      .sql(
        `INSERT INTO resumes(job_id,level,state,updated_at,approved_at,draft_json)
         VALUES
           (1,'aggressive','ready',5000,5000,'{}'),
           (2,'aggressive','ready',1000,1000,'{}'),
           (3,'aggressive','ready',5000,5000,'{}'),
           (4,'aggressive','ready',5000,5000,'{}')`,
      )
      .run();

    store
      .sql(
        `INSERT INTO applications(job_id,mode,state,disposition,posting_closed,attempt,queued_at,updated_at,error,submission_outcome_json)
         VALUES
           (1,'autonomous_submit','stopped','skipped',0,1,1000,2000,'Skipped in Needs you.',NULL),
           (2,'autonomous_submit','stopped','skipped',0,1,1000,9000,'Skipped in Needs you.',NULL),
           (3,'autonomous_submit','stopped','skipped',1,1,1000,2000,'Posting closed.',NULL),
           (4,'autonomous_submit','stopped',NULL,0,1,1000,2000,'Outcome uncertain.','{"outcome":"outcome_uncertain"}')`,
      )
      .run();

    expect(
      createHomeStore(store).summary({ utcOffsetMinutes: 0 }).readyToApply,
    ).toBe(1);
    const bulkIds = resumes.bulkApplyReadyIds([1, 2, 3, 4]);
    expect([...bulkIds]).toEqual([1]);
    const counts = resumes.statusCounts(
      JobFilterSchema.parse({ stage: "resume" }),
    );
    expect(counts.resume_ready).toBe(1);
    expect(counts.stopped).toBe(2);
    expect(counts.closed).toBe(1);

    const queued = applications.applyJobs({
      selection: {
        filter: JobFilterSchema.parse({ stage: "resume" }),
        except: [],
      },
      bulk: true,
    });
    expect(queued.queued).toBe(1);
    const stateOf = (jobId: number) =>
      (
        store
          .sql("SELECT state FROM applications WHERE job_id = ?")
          .get(jobId) as { state: string } | undefined
      )?.state;
    expect(stateOf(1)).toBe("queued");
    expect(stateOf(2)).toBe("stopped");
    expect(stateOf(3)).toBe("stopped");
    expect(stateOf(4)).toBe("stopped");
  });

  it("counts blocked browser handoffs on Home, including parked work, and protects uncertain sends", () => {
    const store = makeStore();
    const home = createHomeStore(store);
    const apps = createApplicationStore(store);
    store
      .sql(
        `INSERT INTO jobs(id,stage,stage_at,title,company,location,found_at,seen_at,source_label,url)
      SELECT value,'resume',1,'Role ' || value,'Acme','Remote',1,1,'Board','https://example.test/' || value
      FROM json_each('[1,2,3]')`,
      )
      .run();
    store
      .sql(
        `INSERT INTO resumes(job_id,level,state,updated_at,approved_at,draft_json)
      SELECT id,'tailored','ready',1,1,'{}' FROM jobs`,
      )
      .run();
    store
      .sql(
        `INSERT INTO applications(id,job_id,mode,state,disposition,attempt,queued_at,updated_at,submission_outcome_json)
      VALUES (1,1,'confirm_before_submit','needs_you','blocked',1,1,2,NULL),
             (2,2,'confirm_before_submit','failed',NULL,1,1,2,'{"outcome":"outcome_uncertain"}'),
             (3,3,'confirm_before_submit','failed',NULL,1,1,2,NULL)`,
      )
      .run();
    store.sql("UPDATE tracker SET archived_at=3 WHERE job_id=3").run();
    store
      .sql(
        `INSERT INTO needs_you(id,kind,answer_key,country,site_origin,prompt,input,options_json,opened_at,blocked_url)
      VALUES (1,'other','q','','','Open in browser','text','[]',1,'https://example.test/1')`,
      )
      .run();
    store
      .sql(
        "INSERT INTO application_needs_you(application_id,attempt,field_key,task_id) VALUES(1,1,'q',1)",
      )
      .run();
    expect(home.summary({ utcOffsetMinutes: 0 })).toMatchObject({
      applications: { lanes: { needs_you: 1, parked: 0, working: 0 } },
      needsYou: { applicationHandoffs: 1 },
    });
    expect(
      apps.applyJobs({
        selection: { ids: [2] },
        skipEmployersWithOpenNeedsYou: true,
      }).skipped,
    ).toMatchObject([
      { jobId: 2, reason: "application_exists", applicationState: "uncertain" },
    ]);
    expect(apps.applyJobs({ selection: { ids: [3] }, bulk: true }).queued).toBe(
      0,
    );
    expect(createTrackerStore(store).getRow(3)?.archivedAt).toBeTruthy();
    store.sql("UPDATE needs_you SET parked_at=4 WHERE id=1").run();
    expect(home.summary({ utcOffsetMinutes: 0 })).toMatchObject({
      applications: { lanes: { needs_you: 0, parked: 1, working: 0 } },
      needsYou: { applicationHandoffs: 0 },
    });
  });

  it("resumes only active siblings and keeps the captured mode and chat instruction through refill", () => {
    const store = makeStore();
    const apps = createApplicationStore(store);
    const needs = apps.needsYou;
    createPreferencesStore(store).settings.patch({
      fields: { applicationAutomationMode: "autonomous_submit" },
    });
    store
      .sql(
        `INSERT INTO jobs(id,stage,stage_at,title,company,location,found_at,seen_at,source_label,url)
      VALUES (1,'resume',1,'One','Acme','Remote',1,1,'Board','https://example.test/1'),
             (2,'resume',1,'Two','Beta','Remote',1,1,'Board','https://example.test/2')`,
      )
      .run();
    store
      .sql(
        `INSERT INTO applications(id,job_id,mode,state,attempt,queued_at,updated_at)
      VALUES (1,1,'confirm_before_submit','failed',1,1,1),
             (2,2,'confirm_before_submit','needs_you',1,1,1)`,
      )
      .run();
    store.sql("UPDATE tracker SET archived_at=2 WHERE job_id=1").run();
    store
      .sql(
        "INSERT INTO application_instructions(application_id,conversation_id,mode) VALUES(2,'chat','prepare_only')",
      )
      .run();
    store
      .sql(
        `INSERT INTO needs_you(id,kind,answer_key,country,site_origin,prompt,prompt_key,input,options_json,opened_at)
      VALUES (1,'question','q1','','','Shared','pk1','text','[]',1),
             (2,'question','q2','','','Archived','pk2','text','[]',1)`,
      )
      .run();
    store
      .sql(
        `INSERT INTO application_needs_you(application_id,attempt,field_key,task_id)
      VALUES (1,1,'q1',1),(2,1,'q1',1),(1,1,'q2',2)`,
      )
      .run();
    expect(readOpenEmployerNeedsYouRows(store).map((row) => row.jobId)).toEqual(
      [2],
    );
    expect(needs.counts()).toMatchObject({ blocked: 1, cards: 1, question: 1 });
    expect(needs.list().rows.map((row) => row.id)).toEqual([1]);
    expect(needs.list({ employer: "Acme" }).rows).toEqual([]);
    expect(needs.triage().total).toBe(1);
    expect(needs.details(1)?.applications.map((row) => row.id)).toEqual([2]);
    expect(
      createHomeStore(store).summary({ utcOffsetMinutes: 0 }),
    ).toMatchObject({
      applications: { lanes: { needs_you: 1, working: 0 } },
    });
    store.sql("DELETE FROM application_needs_you WHERE task_id=2").run();
    expect(needs.answer({ id: 1, answer: "Yes", remember: false }).queued).toBe(
      1,
    );
    expect(apps.getApplication(1)).toMatchObject({
      state: "failed",
      mode: "confirm_before_submit",
    });
    expect(createTrackerStore(store).getRow(1)?.archivedAt).toBeTruthy();
    expect(apps.getApplication(2)).toMatchObject({
      state: "queued",
      mode: "confirm_before_submit",
    });
    expect(apps.instructionFor(2)).toEqual({
      conversationId: "chat",
      mode: "prepare_only",
    });
    store.sql("UPDATE applications SET state='ready' WHERE id=2").run();
    expect(apps.reprepareForReview(2, 1)).toBe(true);
    expect(apps.getApplication(2)?.mode).toBe("confirm_before_submit");
    expect(apps.instructionFor(2)).toEqual({
      conversationId: "chat",
      mode: "prepare_only",
    });
    expect(apps.isReviewRefill(2)).toBe(true);
  });

  it("narrows autonomous work on a Settings change and on a review refill followed by automatic retry", () => {
    const store = makeStore();
    const apps = createApplicationStore(store);
    const { settings } = createPreferencesStore(store);
    settings.patch({
      fields: { applicationAutomationMode: "confirm_before_submit" },
    });
    store
      .sql(
        `INSERT INTO jobs(id,stage,stage_at,title,company,location,found_at,seen_at,source_label,url)
      VALUES (1,'resume',1,'One','Acme','Remote',1,1,'Board','https://example.test/1')`,
      )
      .run();
    store
      .sql(
        `INSERT INTO applications(id,job_id,mode,state,attempt,queued_at,updated_at)
      VALUES (1,1,'autonomous_submit','needs_you',1,1,1)`,
      )
      .run();
    store
      .sql(
        `INSERT INTO needs_you(id,kind,answer_key,country,site_origin,prompt,input,options_json,opened_at)
      VALUES (1,'question','q','','','Question','text','[]',1)`,
      )
      .run();
    store
      .sql(
        "INSERT INTO application_needs_you(application_id,attempt,field_key,task_id) VALUES(1,1,'q',1)",
      )
      .run();
    expect(
      apps.needsYou.answer({ id: 1, answer: "Yes", remember: false }).queued,
    ).toBe(1);
    expect(apps.getApplication(1)?.mode).toBe("confirm_before_submit");
    settings.patch({
      fields: { applicationAutomationMode: "autonomous_submit" },
    });
    store
      .sql(
        "UPDATE applications SET state='ready', mode='autonomous_submit' WHERE id=1",
      )
      .run();
    expect(apps.reprepareForReview(1, 1)).toBe(true);
    store.sql("UPDATE applications SET state='failed' WHERE id=1").run();
    expect(apps.retryPreparation(1, 1, { automatic: true })).toBe(true);
    expect(apps.getApplication(1)?.mode).toBe("confirm_before_submit");
  });

  it("uses one undo for notes, completion and stage, including old nullable snapshots", () => {
    const store = makeStore();
    const tracker = createTrackerStore(store);
    store
      .sql(
        `INSERT INTO jobs(id,stage,stage_at,title,company,location,found_at,seen_at,source_label,url)
      VALUES (1,'applied',1,'Role','Acme','Remote',1,1,'Board','https://example.test/1')`,
      )
      .run();
    store
      .sql(
        "INSERT INTO tracker(job_id,status,status_at,applied_at) VALUES(1,'assessment',5,1)",
      )
      .run();
    store
      .sql(
        "INSERT INTO tracker_events(id,job_id,kind,at,title) VALUES(1,1,'assessment',3,'Round A')",
      )
      .run();
    const edit = tracker.updateEvent({
      id: 1,
      body: "Passed",
      eventStatus: "passed",
      nextStatus: "interview",
    });
    expect(tracker.getRow(1)?.status).toBe("interview");
    store
      .sql(
        `UPDATE tracker_undo SET items_json=json_remove(items_json,
      '$[0].after.rescheduled_at', '$[0].after.previous_due_at', '$[0].after.due_at_precision')
      WHERE id=?`,
      )
      .run(edit.undoId);
    expect(tracker.undoChange(edit.undoId!)).toEqual({
      changed: 3,
      skipped: 0,
    });
    expect(tracker.getRow(1)?.status).toBe("assessment");
    expect(
      store.sql("SELECT done_at, body FROM tracker_events WHERE id=1").get(),
    ).toEqual({ done_at: null, body: null });
    tracker.updateEvent({ id: 1, eventStatus: "submitted" });
    expect(tracker.schedule().undated).toHaveLength(0);
  });

  it("targets mailbox rounds, records cancellations and permits explicit stage corrections", () => {
    const store = makeStore();
    const tracker = createTrackerStore(store);
    store
      .sql(
        `INSERT INTO jobs(id,stage,stage_at,title,company,location,found_at,seen_at,source_label,url)
      VALUES (1,'applied',1,'Role','Acme','Remote',1,1,'Board','https://example.test/1')`,
      )
      .run();
    store
      .sql(
        "INSERT INTO tracker(job_id,status,status_at,applied_at) VALUES(1,'offer',5,1)",
      )
      .run();
    store
      .sql(
        `INSERT INTO tracker_events(id,job_id,kind,at,title,source) VALUES
      (1,1,'assessment',2,'Round A','mailbox'), (2,1,'assessment',3,'Round B','mailbox'),
      (3,1,'interview',4,'Panel','mailbox')`,
      )
      .run();
    const base = {
      jobId: 1,
      summary: null,
      receivedAt: "2026-12-21T10:00:00.000Z",
      dueAt: null,
      place: null,
      rescheduleEventId: null,
      cancelEventIds: [],
    };
    const message = (title: string) => ({
      ...base,
      title,
      messageRef: { messageDate: "2026-12-21", subjectKey: title },
    });
    tracker.applyReplyFindings({
      findings: [
        {
          ...message("Round not specified"),
          outcome: "assessment_completed",
          stageChange: "keep",
        },
        {
          ...message("Unknown round"),
          outcome: "assessment_completed",
          completeEventId: null,
          stageChange: "keep",
        },
      ],
      source: "mailbox",
      now: Date.now(),
    });
    expect(
      store
        .sql(
          "SELECT id,done_at,event_status FROM tracker_events WHERE kind='assessment' ORDER BY id",
        )
        .all(),
    ).toEqual([
      { id: 1, done_at: null, event_status: null },
      { id: 2, done_at: null, event_status: null },
    ]);
    expect(
      store.sql("SELECT id FROM tracker_events WHERE kind='reply'").all(),
    ).toHaveLength(2);
    tracker.applyReplyFindings({
      findings: [
        {
          ...message("Round A received"),
          outcome: "assessment_completed",
          completeEventId: 1,
          stageChange: "keep",
        },
        {
          ...message("Panel cancelled"),
          outcome: "replied",
          cancelEventIds: [3],
          keepCurrentStatus: true,
        },
      ],
      source: "mailbox",
      now: Date.now(),
    });
    expect(
      store
        .sql("SELECT event_status FROM tracker_events WHERE id<=3 ORDER BY id")
        .all(),
    ).toEqual([
      { event_status: "submitted" },
      { event_status: null },
      { event_status: "cancelled" },
    ]);
    expect(tracker.getRow(1)?.status).toBe("offer");
    tracker.applyReplyFindings({
      findings: [
        {
          ...message("Correction"),
          outcome: "replied",
          stageChange: "reopen_or_correct",
        },
      ],
      source: "mailbox",
      now: Date.now(),
    });
    expect(tracker.getRow(1)?.status).toBe("replied");
    tracker.applyReplyFindings({
      findings: [
        {
          ...message("Already settled"),
          outcome: "assessment_completed",
          completeEventId: 1,
          keepCurrentStatus: true,
        },
      ],
      source: "mailbox",
      now: Date.now(),
    });
    expect(
      store.sql("SELECT done_at FROM tracker_events WHERE id=2").get()?.done_at,
    ).toBeNull();
    expect(tracker.getRow(1)?.status).toBe("replied");
    tracker.applyReplyFindings({
      findings: [
        {
          ...message("Last assessment received"),
          outcome: "assessment_completed",
          stageChange: "keep",
        },
      ],
      source: "mailbox",
      now: Date.now(),
    });
    expect(
      store.sql("SELECT event_status FROM tracker_events WHERE id=2").get()
        ?.event_status,
    ).toBe("submitted");
    expect(tracker.getRow(1)?.status).toBe("replied");
  });

  it("records mailbox corrections without overriding withdrawals, newer personal edits or a keep instruction", () => {
    const store = makeStore();
    const tracker = createTrackerStore(store);
    store
      .sql(
        `INSERT INTO jobs(id,stage,stage_at,title,company,location,found_at,seen_at,source_label,url)
      SELECT value,'applied',1,'Role ' || value,'Acme','Remote',1,1,'Board','https://example.test/' || value
      FROM json_each('[1,2,3,4]')`,
      )
      .run();
    const manualAt = Date.parse("2026-12-21T11:00:00Z");
    store
      .sql(
        `INSERT INTO tracker(job_id,status,status_at,applied_at,manual_status_at)
      VALUES (1,'withdrawn',5,1,5),(2,'offer',?,1,?),(3,'offer',5,1,NULL),(4,'offer',5,1,NULL)`,
      )
      .run(manualAt, manualAt);
    tracker.applyReplyFindings({
      source: "mailbox",
      now: Date.now(),
      findings: [1, 2, 3, 4].map((jobId) => ({
        jobId,
        outcome: "replied" as const,
        title: "Update",
        summary: null,
        receivedAt: "2026-12-21T10:00:00.000Z",
        dueAt: null,
        place: null,
        rescheduleEventId: null,
        cancelEventIds: [],
        keepCurrentStatus: jobId === 3,
        stageChange:
          jobId === 4 ? ("advance" as const) : ("reopen_or_correct" as const),
        messageRef: {
          messageDate: "2026-12-21",
          subjectKey: `update ${jobId}`,
        },
      })),
    });
    expect([1, 2, 3, 4].map((id) => tracker.getRow(id)?.status)).toEqual([
      "withdrawn",
      "offer",
      "offer",
      "replied",
    ]);
    expect(
      store.sql("SELECT id FROM tracker_events WHERE kind='reply'").all(),
    ).toHaveLength(4);
  });

  it("reports current bulk pacing on reapproved failures and exposes pending receipt and closed states", () => {
    const store = makeStore();
    const apps = createApplicationStore(store);
    store
      .sql(
        `INSERT INTO jobs(id,stage,stage_at,title,company,location,found_at,seen_at,source_label,url)
      SELECT value,'resume',50,'Engineer ' || value,'Acme','Remote',1,1,'Board','https://example.test/' || value
      FROM json_each('[1,2,3,4,5,6]')`,
      )
      .run();
    store
      .sql(
        `INSERT INTO resumes(job_id,level,state,updated_at,approved_at,draft_json)
      SELECT id,'tailored','ready',40,40,'{}' FROM jobs`,
      )
      .run();
    store
      .sql(
        `INSERT INTO applications(id,job_id,mode,state,queued_at,updated_at,disposition,posting_closed)
      SELECT id,id,'confirm_before_submit',
        CASE id WHEN 1 THEN 'failed' WHEN 2 THEN 'submitting' WHEN 3 THEN 'uncertain' ELSE 'stopped' END,
        1,5,CASE WHEN id IN (1,5) THEN 'skipped' END,id=4 FROM jobs`,
      )
      .run();
    store
      .sql("UPDATE applications SET submission_outcome_json=? WHERE id=6")
      .run(JSON.stringify({ outcome: "outcome_uncertain" }));
    store
      .sql(
        "INSERT INTO application_receipt_checks(application_id,attempt) VALUES (3,0)",
      )
      .run();
    store.sql("UPDATE jobs SET stage='shortlisted' WHERE id=5").run();
    store.sql("UPDATE resumes SET approved_at=NULL WHERE job_id=5").run();
    expect(
      [
        ...createResumeStore(store).bulkApplyReadyIds([1, 2, 3, 4, 5, 6]),
      ].sort(),
    ).toEqual([1, 5]);
    const result = apps.applyJobs(
      { selection: { ids: [1, 4, 5] }, bulk: true },
      "confirm_before_submit",
      { conversationId: "chat", mode: "confirm_before_submit" },
      { maxApplicationsPerEmployerPerWeek: 1 },
    );
    expect(
      result.skipped.map((s) => [s.jobId, s.reason, s.applicationState]),
    ).toEqual([
      [1, "employer_pacing_limit", null],
      [4, "application_exists", "closed"],
      [5, "employer_pacing_limit", null],
    ]);
    // 6 stopped after an uncertain press: the press is history, not work.
    expect(
      Object.fromEntries(
        store.searchPalette("Engineer").map((r) => [r.id, r.applicationReason]),
      ),
    ).toEqual({
      1: null,
      2: "sending",
      3: "checking_send",
      4: "closed",
      5: "skipped",
      6: "stopped",
    });
    store
      .sql(
        "UPDATE jobs SET stage=CASE id WHEN 4 THEN 'found' ELSE 'hidden' END WHERE id IN (4,5)",
      )
      .run();
    expect(
      store
        .searchPalette("Engineer")
        .filter((row) => [4, 5].includes(row.id))
        .map((row) => row.applicationReason),
    ).toEqual([null, null]);
  });

  it.each(["queued", "writing"])(
    "restores the Aggressive draft and PDF when leaving during a %s level change",
    (state) => {
      const store = makeStore();
      const resumes = createResumeStore(store);
      store
        .sql(
          `INSERT INTO jobs(id,stage,stage_at,title,company,location,found_at,seen_at,source_label,url)
      VALUES (1,'shortlisted',1,'One','Acme','Remote',1,1,'Board','https://example.test/1')`,
        )
        .run();
      const draft = ResumeDraftSchema.parse({
        id: "draft-1",
        jobId: "1",
        status: "draft",
        templateId: "classic_ats",
        createdAt: "2026-12-13T10:00:00.000Z",
        updatedAt: "2026-12-13T10:00:00.000Z",
      });
      resumes.startWriting(1, "aggressive");
      resumes.finishWriting(1, draft);
      if (state === "writing")
        resumes.approve(1, "/tmp/one.pdf", "a".repeat(64));
      const before = resumes.get(1)!;
      expect(resumes.setLevel(1, "light")).toMatchObject({
        level: "light",
        draft: before.draft,
      });
      if (state === "writing") {
        store.sql("UPDATE resumes SET state='writing' WHERE job_id=1").run();
        store.sql("DELETE FROM resume_pdf_assets WHERE job_id=1").run();
      }
      store.moveJobs({ selection: { ids: [1] }, to: "found" });
      expect(resumes.get(1)).toMatchObject({
        state: "ready",
        level: "aggressive",
        draft: before.draft,
        previousLevel: null,
        approvedAt: before.approvedAt,
        pdfPath: before.pdfPath,
        pdfSha256: before.pdfSha256,
      });
      store.moveJobs({ selection: { ids: [1] }, to: "shortlisted" });
      expect(resumes.applyReadyIds([1]).size).toBe(0);
    },
  );

  it("settles active resume writes during moves out of the shortlist", () => {
    const store = makeStore();
    store
      .sql(
        `INSERT INTO jobs(id,stage,stage_at,title,company,location,found_at,seen_at,source_label,url)
      VALUES (1,'resume',1,'One','Acme','Remote',1,1,'Board','https://example.test/1'),
             (2,'shortlisted',1,'Two','Beta','Remote',1,1,'Board','https://example.test/2')`,
      )
      .run();
    store
      .sql(
        `INSERT INTO resumes(job_id,level,state,updated_at,draft_json)
      VALUES (1,'tailored','writing',1,'{}'),(2,'tailored','writing',1,NULL)`,
      )
      .run();
    store
      .sql(
        `INSERT INTO jobs(id,stage,stage_at,title,company,location,found_at,seen_at,source_label,url)
      VALUES (3,'shortlisted',1,'Three','Beta','Remote',1,1,'Board','https://example.test/3')`,
      )
      .run();
    store
      .sql(
        `INSERT INTO resumes(job_id,level,state,updated_at,previous_json)
      VALUES (3,'tailored','queued',1,'{"level":"original","draft":null}')`,
      )
      .run();
    store.moveJobs({ selection: { ids: [1, 3] }, to: "found" });
    store.moveJobs({ selection: { ids: [2] }, to: "hidden" });
    expect(
      store
        .sql(
          "SELECT job_id,level,state,draft_json FROM resumes ORDER BY job_id",
        )
        .all(),
    ).toEqual([
      { job_id: 1, level: "tailored", state: "ready", draft_json: "{}" },
      { job_id: 3, level: "original", state: "ready", draft_json: null },
    ]);
  });

  it("keeps Home unconfirmed aligned with Needs you while receipt check is pending and aligns readyToApply with employer Needs you blockers", () => {
    const store = makeStore();
    const home = createHomeStore(store);
    const needsYou = createNeedsYouStore(store, () => {});
    store
      .sql(
        `INSERT INTO jobs(id,stage,stage_at,title,company,location,found_at,seen_at,source_label,url)
      VALUES
        (1,'applied',100,'Backend Engineer','eCom','Remote',1,1,'Board','https://example.test/1'),
        (2,'applied',100,'Platform Engineer','Acme Corp','Remote',1,1,'Board','https://example.test/2'),
        (3,'resume',100,'Staff Engineer','Acme Corp','Remote',1,1,'Board','https://example.test/3'),
        (4,'resume',100,'Frontend Engineer','Beta Labs','Remote',1,1,'Board','https://example.test/4')`,
      )
      .run();
    store
      .sql(
        `INSERT INTO tracker(job_id,status,applied_at,status_at)
      VALUES (1,'applying',NULL,100),(2,'applying',NULL,100)`,
      )
      .run();
    store
      .sql(
        `INSERT INTO resumes(job_id,level,state,updated_at,approved_at,draft_json)
      VALUES (3,'tailored','ready',100,100,'{}'),(4,'tailored','ready',100,100,'{}')`,
      )
      .run();
    store
      .sql(
        `INSERT INTO applications(id,job_id,mode,state,attempt,queued_at,updated_at,submission_outcome_json)
      VALUES
        (1,1,'autonomous_submit','uncertain',0,100,100,'{"outcome":"outcome_uncertain"}'),
        (2,2,'autonomous_submit','needs_you',0,100,100,NULL)`,
      )
      .run();
    store
      .sql(
        "INSERT INTO application_receipt_checks(application_id,attempt,interruption) VALUES (1,0,NULL)",
      )
      .run();
    store
      .sql(
        `INSERT INTO needs_you(id,kind,answer_key,country,site_origin,prompt,prompt_key,input,options_json,opened_at)
      VALUES (1,'question','notice','','https://example.test','Notice period?','notice','text','[]',100)`,
      )
      .run();
    store
      .sql(
        `INSERT INTO application_needs_you(application_id,task_id,attempt,field_key) VALUES (2,1,0,'notice')`,
      )
      .run();

    // Pending automatic receipt check must stay out of BOTH Needs you and Home unconfirmed.
    expect(needsYou.counts().applicationActions ?? 0).toBe(0);
    expect(
      home.summary({ utcOffsetMinutes: 0 }).applications.lanes.unconfirmed,
    ).toBe(0);
    // Job 3 (Acme Corp) is blocked behind sibling job 2's open Needs you task; only job 4 is readyToApply.
    expect(home.summary({ utcOffsetMinutes: 0 }).readyToApply).toBe(1);

    // Once the automatic check is interrupted, both Needs you and Home unconfirmed flip to 1 together.
    store
      .sql(
        "UPDATE application_receipt_checks SET interruption='failed' WHERE application_id=1",
      )
      .run();
    expect(needsYou.counts().applicationActions).toBe(1);
    expect(
      home.summary({ utcOffsetMinutes: 0 }).applications.lanes.unconfirmed,
    ).toBe(1);

    // Archiving sibling job 2 unblocks job 3 in Home readyToApply.
    store.sql("UPDATE tracker SET archived_at=200 WHERE job_id=2").run();
    expect(home.summary({ utcOffsetMinutes: 0 }).readyToApply).toBe(2);
  });
});
