import {
  AGGRESSIVE_APPROVAL_REQUIRED_ERROR,
  JobFilterSchema,
  ResumeDraftSchema,
} from "@nestor/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { createApplicationStore } from "../applications/application-store";
import { createDailyPreparation } from "../daily-run/daily-run-preparation";
import { createPreferencesStore, createResumeStore } from "../job-store";
import { invalidateProfileResumes } from "../profile/profile-effects";
import type { JobStore } from "../shared/store";
import { openJobStore } from "../open-job-store";

const stores: JobStore[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

function setupStore() {
  const store = openJobStore(":memory:");
  stores.push(store);
  const preferences = createPreferencesStore(store);
  const resumes = createResumeStore(store);
  const applications = createApplicationStore(store);
  const addShortlisted = (title: string, idSuffix: number) => {
    const info = store
      .sql(
        `INSERT INTO jobs(stage,stage_at,title,company,location,found_at,seen_at,source_label,url)
         VALUES('shortlisted',1,?,?,?,1,1,'Board',?)`,
      )
      .run(
        title,
        `Synthetic Co ${idSuffix}`,
        "Remote",
        `https://synthetic.test/jobs/${idSuffix}`,
      );
    return Number(info.lastInsertRowid);
  };
  const makeDraft = (jobId: number, suffix: string) =>
    ResumeDraftSchema.parse({
      id: `draft-${jobId}-${suffix}`,
      jobId: String(jobId),
      status: "draft",
      templateId: "classic_ats",
      createdAt: "2026-12-13T10:00:00.000Z",
      updatedAt: "2026-12-13T10:00:00.000Z",
    });
  return {
    store,
    preferences,
    resumes,
    applications,
    addShortlisted,
    makeDraft,
  };
}

describe("Aggressive exact-draft approval eligibility in job store", () => {
  it("checks only changed jobs and treats a legacy placeholder as missing attachment evidence", () => {
    const { store, resumes, applications, addShortlisted, makeDraft } =
      setupStore();
    const ids = [1, 2, 3].map((index) => {
      const id = addShortlisted(`Role ${index}`, index);
      resumes.startWriting(id, "aggressive");
      resumes.finishWriting(id, makeDraft(id, "original"));
      resumes.approve(id, `/tmp/role-${index}.pdf`, "a".repeat(64));
      return id;
    });
    expect(applications.applyJobs({ selection: { ids } }).queued).toBe(3);
    const rows = applications.forJobs(ids);
    const rowId = (id: number) => rows.find((row) => row.jobId === id)!.id;
    const [first, second, prepared] = ids as [number, number, number];
    for (const id of [first, second]) {
      resumes.saveDraft(
        id,
        makeDraft(id, "edited"),
        resumes.get(id)!.updatedAt,
      );
    }
    expect(applications.unstartedAwaitingApproval([first])).toEqual([
      rowId(first),
    ]);
    expect(applications.unstartedAwaitingApproval([])).toEqual([]);
    expect(applications.unstartedAwaitingApproval(null).sort()).toEqual(
      [rowId(first), rowId(second)].sort(),
    );
    const app = rowId(prepared);
    store
      .sql("UPDATE applications SET state='ready', attempt=2 WHERE id=?")
      .run(app);
    store
      .sql(
        `INSERT INTO application_details
      (application_id,attempt,resume_artifact_json,execution_json,profile_digest)
      VALUES (?,2,'{}','{}','test')`,
      )
      .run(app);
    expect(applications.preparedForResumeReview([first, second])).toEqual([]);
    expect(applications.preparedForResumeReview([prepared])).toEqual([
      { id: app, jobId: prepared, attempt: 2 },
    ]);
    expect(applications.getResumeArtifact(app, 2)).toBeNull();
    expect(applications.getWork(app)).toBeNull();
    for (const invalid of ['{"id":"incomplete"}', '{"id":']) {
      store
        .sql(
          "UPDATE application_details SET resume_artifact_json=? WHERE application_id=?",
        )
        .run(invalid, app);
      expect(() => applications.getResumeArtifact(app, 2)).toThrow();
    }
  });

  it("blocks unapproved Aggressive drafts from apply readiness and bulk/single apply while keeping Original, Light and Tailored autonomous", () => {
    const { store, resumes, applications, addShortlisted, makeDraft } =
      setupStore();
    const aggressiveId = addShortlisted("Aggressive Role", 1);
    const tailoredId = addShortlisted("Tailored Role", 2);
    const lightId = addShortlisted("Light Role", 3);
    const originalId = addShortlisted("Original Role", 4);

    resumes.startWriting(aggressiveId, "aggressive");
    resumes.finishWriting(aggressiveId, makeDraft(aggressiveId, "v1"));
    resumes.startWriting(tailoredId, "tailored");
    resumes.finishWriting(tailoredId, makeDraft(tailoredId, "v1"));
    resumes.startWriting(lightId, "light");
    resumes.finishWriting(lightId, makeDraft(lightId, "v1"));
    resumes.startWriting(originalId, "original");
    resumes.finishWriting(originalId, null);

    const filter = JobFilterSchema.parse({ stage: "shortlisted" });
    const counts = resumes.statusCounts(filter);
    expect(counts.needs_approval).toBe(1);
    expect(counts.can_apply).toBe(3);

    const readySet = resumes.applyReadyIds([
      aggressiveId,
      tailoredId,
      lightId,
      originalId,
    ]);
    expect(readySet.has(aggressiveId)).toBe(false);
    expect(readySet.has(tailoredId)).toBe(true);
    expect(readySet.has(lightId)).toBe(true);
    expect(readySet.has(originalId)).toBe(true);

    // Explicit single-job apply on unapproved Aggressive skips with resume_approval_required.
    const singleSkip = applications.applyJobs({
      selection: { ids: [aggressiveId] },
    });
    expect(singleSkip.queued).toBe(0);
    expect(singleSkip.notReady).toBe(1);
    expect(singleSkip.skipped).toEqual([
      expect.objectContaining({
        jobId: aggressiveId,
        reason: "resume_approval_required",
      }),
    ]);

    // Filter-based bulk apply queues Original/Light/Tailored and skips unapproved Aggressive.
    const bulkResult = applications.applyJobs({
      selection: { filter },
    });
    expect(bulkResult.queued).toBe(3);
    expect(bulkResult.notReady).toBe(1);
    expect(bulkResult.skipped).toEqual([
      expect.objectContaining({
        jobId: aggressiveId,
        reason: "resume_approval_required",
      }),
    ]);

    // Approving the exact Aggressive draft unlocks eligibility.
    const approved = resumes.approve(
      aggressiveId,
      "/tmp/synthetic-aggressive.pdf",
      "a".repeat(64),
    );
    expect(approved?.approvedAt).toBeTruthy();
    expect(resumes.applyReadyIds([aggressiveId]).has(aggressiveId)).toBe(true);
    expect(resumes.statusCounts(filter).needs_approval ?? 0).toBe(0);

    // Editing the approved Aggressive draft clears approval and revokes eligibility immediately.
    const saved = resumes.saveDraft(
      aggressiveId,
      makeDraft(aggressiveId, "edited"),
      approved.updatedAt,
    );
    expect(saved.approvedAt).toBeNull();
    expect(resumes.applyReadyIds([aggressiveId]).has(aggressiveId)).toBe(false);
    const afterEditApply = applications.applyJobs({
      selection: { ids: [aggressiveId] },
    });
    expect(afterEditApply.queued).toBe(0);
    expect(afterEditApply.skipped[0]?.reason).toBe("resume_approval_required");

    // Re-approving then regenerating via setLevel + finishWriting also clears approval.
    resumes.approve(
      aggressiveId,
      "/tmp/synthetic-aggressive-2.pdf",
      "b".repeat(64),
    );
    expect(resumes.applyReadyIds([aggressiveId]).has(aggressiveId)).toBe(true);
    resumes.setLevel(aggressiveId, "aggressive");
    resumes.startWriting(aggressiveId, "aggressive");
    resumes.finishWriting(aggressiveId, makeDraft(aggressiveId, "v2"));
    expect(resumes.get(aggressiveId)?.approvedAt).toBeNull();
    expect(resumes.applyReadyIds([aggressiveId]).has(aggressiveId)).toBe(false);

    // Re-approving then profile invalidation clears approval and drops eligibility.
    resumes.approve(
      aggressiveId,
      "/tmp/synthetic-aggressive-3.pdf",
      "c".repeat(64),
    );
    expect(resumes.applyReadyIds([aggressiveId]).has(aggressiveId)).toBe(true);
    invalidateProfileResumes(store);
    expect(resumes.get(aggressiveId)?.approvedAt).toBeNull();
    expect(resumes.applyReadyIds([aggressiveId]).has(aggressiveId)).toBe(false);
  });

  it("prevents on-demand writeResumesOnShortlist=false from bypassing Aggressive approval while preserving on-demand for Tailored", () => {
    const { preferences, resumes, applications, addShortlisted } = setupStore();
    preferences.settings.patch({
      fields: {
        writeResumesOnShortlist: false,
        resumeApplicationMode: "tailored_per_job",
      },
    });
    preferences.goals.patch({ fields: { tailoringMode: "aggressive" } });

    const defaultAggressiveJob = addShortlisted("Default Aggressive Role", 10);
    const explicitTailoredJob = addShortlisted("Explicit Tailored Role", 11);
    resumes.setLevel(explicitTailoredJob, "tailored");

    const readySet = resumes.applyReadyIds([
      defaultAggressiveJob,
      explicitTailoredJob,
    ]);
    expect(readySet.has(defaultAggressiveJob)).toBe(false);
    expect(readySet.has(explicitTailoredJob)).toBe(true);

    const result = applications.applyJobs({
      selection: { ids: [defaultAggressiveJob, explicitTailoredJob] },
    });
    expect(result.queued).toBe(1);
    expect(result.skipped).toEqual([
      expect.objectContaining({
        jobId: defaultAggressiveJob,
        reason: "resume_approval_required",
      }),
    ]);

    // Daily preparation report also surfaces resume_approval_required for on-demand Aggressive.
    const { store } = setupStore();
    const prefs2 = createPreferencesStore(store);
    prefs2.settings.patch({
      fields: {
        writeResumesOnShortlist: false,
        resumeApplicationMode: "tailored_per_job",
      },
    });
    prefs2.goals.patch({ fields: { tailoringMode: "aggressive" } });
    const info = store
      .sql(
        `INSERT INTO jobs(stage,stage_at,title,company,location,found_at,seen_at,source_label,url)
         VALUES('shortlisted',1,'Daily Agg','Synth Co','Remote',1,1,'Board','https://synthetic.test/jobs/daily')`,
      )
      .run();
    const dailyJobId = Number(info.lastInsertRowid);
    store
      .sql(
        `INSERT INTO daily_run_cycles (
           id, trigger, status, phase, started_at,
           found_count, shortlisted_count, applied_count, sent_count,
           needs_you_count, skipped_blocked_employers_count, skipped_cap_count
         ) VALUES ('cycle-1', 'manual', 'running', 'searching', 1, 0, 0, 0, 0, 0, 0, 0)`,
      )
      .run();
    store
      .sql(
        `INSERT INTO daily_run_shortlist(cycle_id, job_id) VALUES('cycle-1', ?)`,
      )
      .run(dailyJobId);
    const prep = createDailyPreparation(store).report("cycle-1", 1, 0, 10);
    expect(prep.counts.resume_approval_required).toBe(1);
    expect(prep.jobs[0]?.reason).toBe("resume_approval_required");
  });

  it("keeps needs_approval status and bulk recovery intact after Aggressive approval stop and filtered counts", () => {
    const { resumes, applications, addShortlisted, makeDraft } = setupStore();
    const aggId = addShortlisted("Aggressive Stopped Role", 20);
    const tailoredId = addShortlisted("Tailored Ready Role", 21);

    resumes.startWriting(aggId, "aggressive");
    resumes.finishWriting(aggId, makeDraft(aggId, "v1"));
    const approved = resumes.approve(aggId, "/tmp/agg-v1.pdf", "d".repeat(64));
    resumes.startWriting(tailoredId, "tailored");
    resumes.finishWriting(tailoredId, makeDraft(tailoredId, "v1"));

    // Queue Aggressive, then stop for approval after edit -> status must be needs_approval, not stopped!
    expect(applications.applyJobs({ selection: { ids: [aggId] } }).queued).toBe(
      1,
    );
    const appRow = applications.listApplications().rows[0]!;
    const edited = resumes.saveDraft(
      aggId,
      makeDraft(aggId, "v2"),
      approved.updatedAt,
    );
    expect(
      applications.stop(appRow.id, AGGRESSIVE_APPROVAL_REQUIRED_ERROR),
    ).toBe(true);

    const shortlistedFilter = JobFilterSchema.parse({ stage: "shortlisted" });
    const counts = resumes.statusCounts(shortlistedFilter);
    expect(counts.needs_approval).toBe(1);
    expect(counts.stopped ?? 0).toBe(0);
    expect(counts.resume_ready).toBe(1);

    // Filtered countReadyAggressive only counts Aggressive drafts matching the active status filter.
    expect(resumes.countReadyAggressive(shortlistedFilter)).toBe(1);
    expect(
      resumes.countReadyAggressive(
        JobFilterSchema.parse({
          stage: "shortlisted",
          shortlistStatus: "resume_ready",
        }),
      ),
    ).toBe(0);
    expect(
      resumes.countReady(
        JobFilterSchema.parse({
          stage: "shortlisted",
          shortlistStatus: "resume_ready",
        }),
      ),
    ).toBe(1);

    // Re-approving the edited draft restores bulk eligibility (canApplyInBulk = true).
    resumes.approve(aggId, "/tmp/agg-v2.pdf", "e".repeat(64), edited.updatedAt);
    expect(resumes.bulkApplyReadyIds([aggId]).has(aggId)).toBe(true);
    expect(
      resumes.statusCounts(JobFilterSchema.parse({ stage: "resume" }))
        .resume_ready,
    ).toBe(1);
    expect(
      applications.applyJobs({ selection: { ids: [aggId] }, bulk: true })
        .queued,
    ).toBe(1);
  });
});
