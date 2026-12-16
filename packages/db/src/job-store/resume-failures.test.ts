import {
  JobFilterSchema,
  ResumeDraftSchema,
  type FoundJob,
} from "@nestor/contracts";
import { afterEach, describe, expect, it } from "vitest";

import { openJobStore, type JobStore } from "./job-store";
import {
  createResumeStore,
  hasVerifiedListingMarker,
  readResumeFailure,
  readResumePostingResult,
} from "./resumes";

const stores: JobStore[] = [];
function open(): JobStore {
  const store = openJobStore(":memory:");
  stores.push(store);
  return store;
}

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

function found(n: number): FoundJob {
  return {
    title: `Backend Engineer ${n}`,
    company: `Acme ${n}`,
    location: "Remote",
    workModes: ["remote"],
    url: `https://board.example.test/jobs/${n}`,
    applyUrl: null,
    sourceId: "board",
    sourceLabel: "Board",
    sourceJobId: String(n),
    postedAt: null,
    salaryText: null,
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    seniority: null,
    employmentType: null,
    summary: null,
    description: `Build distributed TypeScript services for Acme ${n}.`,
  };
}

function makeDraft(jobId: number, label: string) {
  return ResumeDraftSchema.parse({
    id: `draft-${jobId}-${label}`,
    jobId: String(jobId),
    status: "draft",
    templateId: "classic_ats",
    createdAt: "2026-12-13T10:00:00.000Z",
    updatedAt: "2026-12-13T10:00:00.000Z",
  });
}

describe("resume failure persistence and recovery", () => {
  it("pages current scores ahead of earlier posting scores without dropping or hiding jobs", () => {
    const store = open();
    const resumes = createResumeStore(store);
    const { added } = store.saveFoundJobs({ searchId: null, jobs: [1, 2, 3, 4].map(found) });
    store.setStage(added, "shortlisted");
    const [closed, active, failed, older] = added as [number, number, number, number];
    for (const [index, id] of added.entries())
      store.sql("UPDATE jobs SET fit_score=?, stage_at=? WHERE id=?").run(95 - index, 100 - index, id);
    for (const id of [closed, older])
      resumes.failWriting(id, "Closed", resumes.startWritingLease(id, "tailored")!, {
        postingResult: { category: "closed", reason: "Filled." },
      });
    resumes.failWriting(failed, "Could not write", resumes.startWritingLease(failed, "tailored")!, {
      failure: { stage: "write", kind: "generation", verifiedListing: true },
    });
    const query = { stage: "shortlisted", limit: 1 } as const;
    const ids: number[] = [];
    let cursor: string | null = null;
    do {
      const page = store.listJobs({ ...query, workModes: ["remote"], cursor });
      expect(page.total).toBe(4);
      ids.push(page.rows[0]!.id);
      cursor = page.nextCursor;
    } while (cursor && ids.length < 5);
    expect(ids).toEqual([active, failed, closed, older]);
    expect(store.listJobs({ stage: "shortlisted", sort: "recent" }).rows[0]?.id).toBe(closed);
    const pinned = { stage: "shortlisted", firstJobId: older, limit: 1 } as const;
    const first = store.listJobs(pinned);
    expect(first.rows[0]?.id).toBe(older);
    expect(store.listJobs({ ...pinned, cursor: first.nextCursor }).rows[0]?.id).toBe(active);
  });

  it("shows the same rolling employer usage in Found and Shortlisted as bulk Apply", () => {
    const store = open();
    const { added } = store.saveFoundJobs({
      searchId: null,
      jobs: [1, 2, 3, 4].map((n) => ({ ...found(n), company: n === 1 ? "Acme, Inc." : "Acme" })),
    });
    store.sql("INSERT OR REPLACE INTO profile_settings (id, ai_behavior_applying_max_applications_per_employer_per_week) VALUES (1, 2)").run();
    const now = Date.now();
    const insert = store.sql(`INSERT INTO applications (job_id, mode, state, queued_at, updated_at)
      VALUES (?, 'confirm_before_submit', ?, ?, ?)`);
    insert.run(added[0]!, "submitted", now, now);
    insert.run(added[1]!, "running", now, now);
    insert.run(added[2]!, "submitted", now, now - 8 * 86400000);
    expect(store.listJobs({ stage: "found" }).rows.find((row) => row.id === added[3])?.employerPacing)
      .toEqual({ used: 2, limit: 2 });
    store.setStage([added[3]!], "shortlisted");
    expect(store.listJobs({ stage: "shortlisted" }).rows[0]?.employerPacing).toEqual({ used: 2, limit: 2 });
    store.sql("UPDATE profile_settings SET ai_behavior_applying_max_applications_per_employer_per_week=NULL").run();
    expect(store.listJobs({ stage: "shortlisted" }).rows[0]?.employerPacing).toBeUndefined();
  });

  it("stores structured failure kinds, exclusionKind, and statusCounts without polluting postingResult", () => {
    const store = open();
    const { added } = store.saveFoundJobs({
      searchId: null,
      jobs: Array.from({ length: 7 }, (_, i) => found(i + 1)),
    });
    store.setStage(added, "shortlisted");
    const resumes = createResumeStore(store);

    const [
      placeId,
      cooldownId,
      closedId,
      siteProtectionId,
      aiVerifyId,
      aiWriteId,
      genFailId,
    ] = added as [number, number, number, number, number, number, number];

    const l1 = resumes.startWritingLease(placeId, "tailored")!;
    resumes.failWriting(placeId, "The posting is region-ineligible: US only.", l1, {
      postingResult: { category: "place", reason: "US only." },
    });

    const l2 = resumes.startWritingLease(cooldownId, "tailored")!;
    resumes.failWriting(
      cooldownId,
      "The posting is excluded for this candidate: 90-day cooldown active.",
      l2,
      {
        postingResult: {
          category: "person_exclusion",
          reason: "90-day cooldown active.",
          exclusionKind: "cooldown",
        },
      },
    );

    const l3 = resumes.startWritingLease(closedId, "tailored")!;
    resumes.failWriting(closedId, "The posting is closed: Filled.", l3, {
      postingResult: { category: "closed", reason: "Filled." },
    });

    const l4 = resumes.startWritingLease(siteProtectionId, "tailored")!;
    resumes.failWriting(
      siteProtectionId,
      "Could not verify this posting because a site security check blocked access.",
      l4,
      {
        recoverableRead: true,
        failure: { stage: "verify", kind: "site_protection" },
      },
    );

    const l5 = resumes.startWritingLease(aiVerifyId, "tailored")!;
    resumes.failWriting(aiVerifyId, "Out of credit.", l5, {
      failure: { stage: "verify", kind: "ai_access", accessReason: "funding" },
    });

    const l6 = resumes.startWritingLease(aiWriteId, "tailored")!;
    expect(resumes.markListingVerified(aiWriteId, l6)).toBe(true);
    resumes.failWriting(aiWriteId, "Retired model.", l6, {
      failure: {
        stage: "write",
        kind: "ai_access",
        accessReason: "route",
        verifiedListing: true,
      },
    });

    const l7 = resumes.startWritingLease(genFailId, "tailored")!;
    expect(resumes.markListingVerified(genFailId, l7)).toBe(true);
    resumes.failWriting(
      genFailId,
      "The resume could not be written: Model returned malformed JSON.",
      l7,
      {
        failure: { stage: "write", kind: "generation", verifiedListing: true },
      },
    );

    expect(resumes.get(cooldownId)?.postingResult).toEqual({
      category: "person_exclusion",
      reason: "90-day cooldown active.",
      exclusionKind: "cooldown",
    });
    expect(resumes.get(siteProtectionId)).toMatchObject({
      recoverableRead: true,
      failure: { stage: "verify", kind: "site_protection" },
    });
    expect(resumes.get(siteProtectionId)?.postingResult).toBeUndefined();
    expect(resumes.get(aiVerifyId)).toMatchObject({
      failure: { stage: "verify", kind: "ai_access", accessReason: "funding" },
    });
    expect(resumes.get(aiVerifyId)?.recoverableRead).toBeUndefined();
    expect(resumes.get(aiVerifyId)?.postingResult).toBeUndefined();
    expect(resumes.get(aiWriteId)).toMatchObject({
      failure: {
        stage: "write",
        kind: "ai_access",
        accessReason: "route",
        verifiedListing: true,
      },
    });
    expect(resumes.get(aiWriteId)?.recoverableRead).toBeUndefined();
    expect(resumes.get(aiWriteId)?.postingResult).toBeUndefined();
    expect(resumes.get(genFailId)).toMatchObject({
      failure: { stage: "write", kind: "generation", verifiedListing: true },
    });
    expect(resumes.get(genFailId)?.recoverableRead).toBeUndefined();
    expect(resumes.get(genFailId)?.postingResult).toBeUndefined();

    // Structured non-verdict metadata must never be misread as a postingResult.
    const rawGen = (
      store
        .sql("SELECT posting_result_json FROM resumes WHERE job_id = ?")
        .get(genFailId) as { posting_result_json: string | null }
    ).posting_result_json;
    expect(readResumePostingResult(rawGen, "The posting is closed: quoted")).toBeUndefined();
    expect(readResumeFailure(rawGen)).toEqual({
      stage: "write",
      kind: "generation",
      verifiedListing: true,
    });
    expect(hasVerifiedListingMarker(rawGen)).toBe(true);

    const filter = JobFilterSchema.parse({ stage: "shortlisted" });
    expect(resumes.statusCounts(filter)).toMatchObject({
      place: 1,
      person_exclusion: 1,
      closed: 1,
      unverified: 1,
      ai_access: 2,
      write_failed: 1,
      can_apply: 1,
    });
    expect(
      store.countJobs(
        JobFilterSchema.parse({ stage: "shortlisted", shortlistStatus: "ai_access" }),
      ),
    ).toBe(2);
    expect(
      store.countJobs(
        JobFilterSchema.parse({
          stage: "shortlisted",
          shortlistStatus: "write_failed",
        }),
      ),
    ).toBe(1);
    expect(resumes.retryCounts(filter)).toEqual({ failures: 3, postings: 4 });
  });

  it("preserves verifiedListing across Stage 2 failure, requeue, and restart, while clearing it on Stage 1 failures and ready rewrites", () => {
    const store = open();
    const { added } = store.saveFoundJobs({
      searchId: null,
      jobs: [found(1), found(2)],
    });
    store.setStage(added, "shortlisted");
    const [stage2Id, stage1Id] = added as [number, number];
    const resumes = createResumeStore(store);

    // Stage 1 succeeds -> interrupted mid-Stage-2 (restart) -> resumes at Stage 2.
    const lease1 = resumes.startWritingLease(stage2Id, "tailored")!;
    expect(lease1.listingVerified).toBe(false);
    expect(resumes.markListingVerified(stage2Id, lease1)).toBe(true);
    expect(resumes.isListingVerified(stage2Id)).toBe(true);
    resumes.releaseWriteLease(stage2Id, lease1);
    resumes.requeue(); // startup sweep after restart
    expect(resumes.isListingVerified(stage2Id)).toBe(true);

    const lease2 = resumes.startWritingLease(stage2Id, "tailored")!;
    expect(lease2.listingVerified).toBe(true);

    // Stage 2 fails -> requeueFailed keeps verifiedListing = true.
    resumes.failWriting(stage2Id, "The resume could not be written: boom", lease2, {
      failure: { stage: "write", kind: "generation", verifiedListing: true },
    });
    expect(resumes.requeueFailed(stage2Id)).toBe(true);
    expect(resumes.isListingVerified(stage2Id)).toBe(true);
    const lease3 = resumes.startWritingLease(stage2Id, "tailored")!;
    expect(lease3.listingVerified).toBe(true);

    // Finishing clears verifiedListing, and rewriting a ready resume starts fresh at Stage 1.
    expect(resumes.finishWriting(stage2Id, makeDraft(stage2Id, "Engineer"), lease3)).toBe(
      true,
    );
    expect(resumes.isListingVerified(stage2Id)).toBe(false);
    resumes.setLevel(stage2Id, "light");
    expect(resumes.isListingVerified(stage2Id)).toBe(false);

    // Stage 1 failure clears verifiedListing on requeueFailed.
    const s1Lease = resumes.startWritingLease(stage1Id, "tailored")!;
    resumes.failWriting(stage1Id, "Site blocked", s1Lease, {
      recoverableRead: true,
      failure: { stage: "verify", kind: "site_protection" },
    });
    expect(resumes.requeueFailed(stage1Id)).toBe(true);
    expect(resumes.isListingVerified(stage1Id)).toBe(false);
    const s1Retry = resumes.startWritingLease(stage1Id, "tailored")!;
    expect(s1Retry.listingVerified).toBe(false);
  });

  it("preserves prior ready resume across repeated level switches and failures, and never fabricates a ready restore point from a failed row", () => {
    const store = open();
    const { added } = store.saveFoundJobs({
      searchId: null,
      jobs: [found(1), found(2)],
    });
    store.setStage(added, "shortlisted");
    const [neverReadyId, hadReadyId] = added as [number, number];
    const resumes = createResumeStore(store);

    // 1. Job that failed on its very first write (no ready draft ever existed).
    const firstLease = resumes.startWritingLease(neverReadyId, "tailored")!;
    resumes.failWriting(neverReadyId, "Writer failed", firstLease, {
      failure: { stage: "write", kind: "generation", verifiedListing: true },
    });
    const switched = resumes.setLevel(neverReadyId, "light");
    expect(switched.previousLevel).toBeNull();
    expect(switched.levelChangeId).toBeNull();
    // Keeps Stage 1 verified marker when switching level after a Stage 2 failure.
    expect(resumes.isListingVerified(neverReadyId)).toBe(true);

    // 2. Job with an approved ready Tailored resume -> switch to Aggressive -> fails -> switch to Light -> fails -> restore Tailored!
    const readyLease = resumes.startWritingLease(hadReadyId, "tailored")!;
    resumes.finishWriting(
      hadReadyId,
      makeDraft(hadReadyId, "Approved Tailored"),
      readyLease,
    );
    resumes.approve(hadReadyId, "/exports/tailored.pdf", "a".repeat(64));

    const toAggressive = resumes.setLevel(hadReadyId, "aggressive");
    expect(toAggressive.previousLevel).toBe("tailored");
    const aggLease = resumes.startWritingLease(hadReadyId, "aggressive")!;
    resumes.failWriting(hadReadyId, "Aggressive write failed", aggLease, {
      failure: { stage: "write", kind: "generation", verifiedListing: true },
    });

    const toLight = resumes.setLevel(hadReadyId, "light");
    expect(toLight.previousLevel).toBe("tailored");
    expect(toLight.levelChangeId).not.toBe(toAggressive.levelChangeId);
    expect(() =>
      resumes.undoLevel(hadReadyId, toAggressive.levelChangeId!),
    ).toThrow("changed since");

    const lightLease = resumes.startWritingLease(hadReadyId, "light")!;
    resumes.failWriting(hadReadyId, "Light write failed", lightLease, {
      failure: { stage: "write", kind: "generation", verifiedListing: true },
    });

    const restored = resumes.undoLevel(hadReadyId, toLight.levelChangeId!);
    expect(restored.state).toBe("ready");
    expect(restored.level).toBe("tailored");
    expect(restored.draft?.id).toBe(`draft-${hadReadyId}-Approved Tailored`);
    expect(restored.approvedAt).not.toBeNull();
    expect(store.getJob(hadReadyId)?.stage).toBe("resume");
  });
});
