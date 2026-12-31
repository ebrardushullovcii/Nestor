import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ResumeDraft } from "@nestor/contracts";
import { afterEach, expect, it } from "vitest";

import { invalidateProfileResumes } from "../profile/profile-effects";
import {
  compactStoredResumeDraftJson,
  hydrateStoredPreviousJson,
  hydrateStoredResumeChangeBeforeJson,
} from "../documents/resume-source-refs";
import { createResumeStore, rebaseResumePdfPath } from "./resumes";
import type { JobStore } from "../shared/store";
import { openJobStore } from "../open-job-store";
import { hydrateStoredResumeDraftObject } from "../documents/draft-source-refs";

const stores: JobStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

it("reads a saved draft that still holds claimConfirmations and drops them", () => {
  const store = openJobStore(":memory:");
  stores.push(store);
  const resumes = createResumeStore(store);
  store
    .sql(
      `INSERT INTO jobs(id,stage,stage_at,title,company,location,found_at,seen_at,source_label,url) VALUES(1,'shortlisted',1,'Analyst','Synthetic Employer','Berlin',1,1,'Board','https://synthetic.test/jobs/1')`,
    )
    .run();
  resumes.startWriting(1, "tailored");
  const saved = readFileSync(
    path.join(__dirname, "..", "stored-json", "resume-draft.full.json"),
    "utf8",
  );
  const row = JSON.parse(saved) as {
    id: string;
    claimConfirmations: unknown[];
  };
  expect(row.claimConfirmations).toHaveLength(1);
  store
    .sql("UPDATE resumes SET state='ready', draft_json=? WHERE job_id=1")
    .run(saved);

  const draft = resumes.get(1)?.draft;

  expect(draft?.id).toBe(row.id);
  expect(draft).not.toHaveProperty("claimConfirmations");
});

it("rebases relocated /tmp/.../documents/resumes/... PDF paths at startup and read time", () => {
  const profileDir = realpathSync(
    mkdtempSync(path.join(os.tmpdir(), "nestor-rebase-pdf-")),
  );
  try {
    const dbPath = path.join(profileDir, "job-finder.sqlite");
    const generatedDir = path.join(
      profileDir,
      "documents",
      "resumes",
      "generated",
    );
    mkdirSync(generatedDir, { recursive: true });
    const activePdf = path.join(generatedDir, "resume-1.pdf");
    const pdfBytes = "%PDF-1.4\n";
    writeFileSync(activePdf, pdfBytes);

    const deadTmpPdf =
      "/tmp/nestor-verify-jff-live-profile/documents/resumes/generated/resume-1.pdf";
    const missingPdf =
      "/tmp/nestor-verify-jff-live-profile/documents/resumes/generated/missing.pdf";
    const sha = createHash("sha256").update(pdfBytes).digest("hex");

    // Direct helper checks: rebased when missing at old path and present in active profile dir.
    expect(rebaseResumePdfPath(deadTmpPdf, profileDir)).toBe(activePdf);
    expect(rebaseResumePdfPath(missingPdf, profileDir)).toBe(missingPdf);
    expect(
      rebaseResumePdfPath(
        "documents/resumes/generated/resume-1.pdf",
        profileDir,
      ),
    ).toBe(activePdf);

    // Seed a database with dead /tmp paths in both resumes and resume_pdf_assets.
    const store = openJobStore(dbPath);
    stores.push(store);
    store
      .sql(
        `INSERT INTO jobs(id,stage,stage_at,title,company,location,found_at,seen_at,source_label,url)
         VALUES(1,'resume',1,'Engineer','Northfield','Remote',1,1,'Board','https://synthetic.test/jobs/1')`,
      )
      .run();
    store
      .sql(
        `INSERT INTO resumes(job_id,level,state,updated_at,approved_at,pdf_path)
         VALUES(1,'tailored','ready',100,100,?)`,
      )
      .run(deadTmpPdf);
    store
      .sql(
        `INSERT INTO resume_pdf_assets(job_id,path,approved_at,sha256)
         VALUES(1,?,100,?)`,
      )
      .run(deadTmpPdf, sha);

    const resumes = createResumeStore(store);
    const loaded = resumes.get(1);
    expect(loaded?.pdfPath).toBe(activePdf);
    expect(loaded?.pdfSha256).toBe(sha);
    expect(resumes.pdfPathsInUse()).toContain(activePdf);

    // Verify startup repair persisted the rebased path in SQLite.
    expect(
      store.sql("SELECT path FROM resume_pdf_assets WHERE job_id = 1").get(),
    ).toEqual({ path: activePdf });
    expect(
      store.sql("SELECT pdf_path FROM resumes WHERE job_id = 1").get(),
    ).toEqual({ pdf_path: activePdf });

    // Also verify legacy /tmp/nestor-verify-... paths inside application_details.resume_artifact_json
    // are re-homed cleanly without breaking JSON parsing.
    const flatTmpPdf = "/tmp/nestor-verify-flat-run/resume-1.pdf";
    expect(rebaseResumePdfPath(flatTmpPdf, profileDir)).toBe(activePdf);

    store
      .sql(
        `INSERT INTO applications(id,job_id,mode,state,attempt,queued_at,updated_at)
         VALUES(10,1,'autonomous_submit','submitted',1,100,100)`,
      )
      .run();
    store
      .sql(
        `INSERT INTO application_details(application_id,attempt,resume_artifact_json,profile_digest)
         VALUES(10,1,?,'digest')`,
      )
      .run(
        JSON.stringify({
          id: "art-1",
          jobId: "1",
          source: "tailored_export",
          fileName: "resume-1.pdf",
          filePath: flatTmpPdf,
          sha256: sha,
          approvedAt: null,
        }),
      );
    store.close();
    stores.pop();

    const reopened = openJobStore(dbPath);
    stores.push(reopened);
    createResumeStore(reopened);
    const updatedRow = reopened
      .sql(
        "SELECT resume_artifact_json FROM application_details WHERE application_id = 10",
      )
      .get() as { resume_artifact_json: string };
    expect(JSON.parse(updatedRow.resume_artifact_json)).toMatchObject({
      filePath: activePdf,
      sha256: sha,
    });
  } finally {
    for (const store of stores.splice(0)) store.close();
    rmSync(profileDir, { recursive: true, force: true });
  }
});

it("does not mark an already-applied job's resume as failed via failWriting", () => {
  const store = openJobStore(":memory:");
  stores.push(store);
  const resumes = createResumeStore(store);
  store
    .sql(
      `INSERT INTO jobs(id,stage,stage_at,title,company,location,found_at,seen_at,source_label,url)
       VALUES(1,'applied',1,'Engineer','Northfield','Remote',1,1,'Board','https://synthetic.test/jobs/1')`,
    )
    .run();
  store
    .sql(
      `INSERT INTO resumes(job_id,level,state,updated_at) VALUES(1,'tailored','writing',100)`,
    )
    .run();
  resumes.failWriting(1, "Insufficient credits");
  expect(resumes.get(1)?.state).toBe("writing");
  expect(resumes.get(1)?.error).toBeNull();
});

function buildRepeatedSourceRefsDraft(jobId: number): ResumeDraft {
  const sharedRefs = [
    {
      id: `resume_source_${jobId}_job`,
      sourceKind: "job" as const,
      sourceId: String(jobId),
      snippet: "Build reliable TypeScript and SQLite desktop systems.",
    },
    {
      id: `resume_source_${jobId}_cv`,
      sourceKind: "resume" as const,
      sourceId: "resume_base_1",
      snippet: "Staff engineer with 10 years building distributed tools.",
    },
  ];
  const skillRefs = Array.from({ length: 12 }, (_, index) => ({
    id: `resume_source_${jobId}_skill_${index}`,
    sourceKind: "profile" as const,
    sourceId: "profile:1:skills",
    snippet: `Skill ${index} with extended profile provenance description`,
  }));
  const allSkillRefs = [...sharedRefs, ...skillRefs];

  return {
    id: `resume_draft_${jobId}`,
    jobId: String(jobId),
    status: "needs_review",
    templateId: "classic_ats",
    identity: {
      fullName: "Ada Lovelace",
      headline: "Staff Software Engineer",
      location: "Berlin",
      email: "ada@example.test",
      phone: null,
      portfolioUrl: null,
      linkedinUrl: null,
      githubUrl: null,
      personalWebsiteUrl: null,
      additionalLinks: [],
    },
    sections: [
      {
        id: "section_summary",
        kind: "summary",
        label: "Summary",
        text: "Staff engineer focused on local-first systems.",
        bullets: [],
        entries: [],
        origin: "ai_generated",
        locked: false,
        included: true,
        sortOrder: 0,
        entryOrderMode: "chronology",
        profileRecordId: null,
        sourceRefs: allSkillRefs,
        updatedAt: "2026-10-26T09:00:00.000Z",
      },
      {
        id: "section_skills",
        kind: "skills",
        label: "Core Skills",
        text: null,
        bullets: Array.from({ length: 10 }, (_, index) => ({
          id: `section_skills_bullet_${index + 1}`,
          text: `Skill ${index}`,
          origin: "ai_generated" as const,
          locked: false,
          included: true,
          sourceRefs: allSkillRefs,
          lastGeneratedContentHash: null,
          updatedAt: "2026-10-26T09:00:00.000Z",
        })),
        entries: [],
        origin: "ai_generated",
        locked: false,
        included: true,
        sortOrder: 1,
        entryOrderMode: "chronology",
        profileRecordId: null,
        sourceRefs: allSkillRefs,
        updatedAt: "2026-10-26T09:00:00.000Z",
      },
      {
        id: "section_experience",
        kind: "experience",
        label: "Experience",
        text: null,
        bullets: [],
        entries: [
          {
            id: "experience_1",
            entryType: "experience",
            title: "Staff Engineer",
            subtitle: "Northfield",
            location: "Remote",
            dateRange: "Jan 2022 – Present",
            startDate: "2022-01",
            endDate: null,
            isCurrent: true,
            summary: "Led storage architecture.",
            bullets: [
              {
                id: "experience_1_bullet_1",
                text: "Cut storage size by 90% with lossless deduplication.",
                origin: "ai_generated",
                locked: false,
                included: true,
                sourceRefs: [
                  ...sharedRefs,
                  {
                    id: `resume_source_${jobId}_ach_0`,
                    sourceKind: "profile",
                    sourceId: "experience:1:achievement:0",
                    snippet:
                      "Reduced SQLite footprint while preserving parity.",
                  },
                ],
                lastGeneratedContentHash: null,
                updatedAt: "2026-10-26T09:00:00.000Z",
              },
            ],
            origin: "ai_generated",
            locked: false,
            included: true,
            sortOrder: 0,
            profileRecordId: "exp_1",
            sourceRefs: sharedRefs,
            updatedAt: "2026-10-26T09:00:00.000Z",
          },
        ],
        origin: "ai_generated",
        locked: false,
        included: true,
        sortOrder: 2,
        entryOrderMode: "chronology",
        profileRecordId: null,
        sourceRefs: sharedRefs,
        updatedAt: "2026-10-26T09:00:00.000Z",
      },
    ],
    targetPageCount: 1,
    generationMethod: "ai",
    approvedAt: null,
    approvedExportId: null,
    staleReason: null,
    workHistoryReviewAcknowledgments: [],
    issueApprovals: [],
    createdAt: "2026-10-26T09:00:00.000Z",
    updatedAt: "2026-10-26T09:00:00.000Z",
  };
}

it("losslessly deduplicates sourceRefs across finishWriting, saveDraft, undoChange, setLevel, undoLevel, and profile-effects", () => {
  const store = openJobStore(":memory:");
  stores.push(store);
  const resumes = createResumeStore(store);
  store
    .sql(
      `INSERT INTO jobs(id,stage,stage_at,title,company,location,found_at,seen_at,source_label,url)
       VALUES
         (1,'shortlisted',1,'Engineer','Northfield','Remote',1,1,'Board','https://synthetic.test/jobs/1'),
         (2,'shortlisted',1,'Senior Engineer','Northfield','Remote',1,1,'Board','https://synthetic.test/jobs/2')`,
    )
    .run();

  const draft1 = buildRepeatedSourceRefsDraft(1);
  const draft2 = buildRepeatedSourceRefsDraft(2);
  const rawLength1 = JSON.stringify(draft1).length;

  expect(resumes.startWriting(1, "tailored")).toBe("tailored");
  expect(resumes.finishWriting(1, draft1)).toBe(true);
  expect(resumes.startWriting(2, "tailored")).toBe("tailored");
  expect(resumes.finishWriting(2, draft2)).toBe(true);

  const storedRow1 = store
    .sql("SELECT draft_json FROM resumes WHERE job_id = 1")
    .get() as { draft_json: string };
  expect(storedRow1.draft_json.length).toBeLessThan(rawLength1 / 2);
  expect(storedRow1.draft_json).not.toContain('"sourceKind"');
  expect(storedRow1.draft_json).toContain('"_sourceRefPool"');

  // Shared content across jobs is deduplicated in resume_source_refs.
  const refCount = (
    store.sql("SELECT COUNT(*) AS n FROM resume_source_refs").get() as {
      n: number;
    }
  ).n;
  expect(refCount).toBe(16);

  // Reading back rehydrates 100% identically (including exact ref ids, order, and length).
  const loaded1 = resumes.get(1)!;
  expect(loaded1.draft).toEqual(draft1);
  expect(resumes.get(2)?.draft).toEqual(draft2);

  // saveDraft + undoChange compact resume_changes.before_json and restore 100% losslessly.
  const editedDraft1: ResumeDraft = {
    ...draft1,
    sections: draft1.sections.map((section) =>
      section.id === "section_summary"
        ? { ...section, text: "Updated staff engineer summary." }
        : section,
    ),
  };
  const saved = resumes.saveDraft(1, editedDraft1, loaded1.updatedAt);
  expect(saved.draft).toEqual(editedDraft1);
  expect(saved.undoId).toBeTruthy();
  const changeRow = store
    .sql("SELECT before_json FROM resume_changes WHERE id = ?")
    .get(saved.undoId) as { before_json: string };
  expect(changeRow.before_json).not.toContain("sourceKind");
  const undoneEdit = resumes.undoChange(1, saved.undoId!);
  expect(undoneEdit.draft).toEqual(draft1);

  // setLevel + undoLevel compact resumes.previous_json and restore 100% losslessly.
  const leveled = resumes.setLevel(1, "aggressive");
  const prevRow = store
    .sql("SELECT previous_json FROM resumes WHERE job_id = 1")
    .get() as { previous_json: string };
  expect(prevRow.previous_json).not.toContain('"sourceKind"');
  const undoneLevel = resumes.undoLevel(1, leveled.levelChangeId!);
  expect(undoneLevel.draft).toEqual(draft1);

  // Existing SQL json_extract/json_set queries in profile-effects continue working intact.
  invalidateProfileResumes(store, "Profile changed", [1]);
  const stale = resumes.get(1)!;
  expect(stale.draft?.status).toBe("stale");
  expect(stale.draft?.staleReason).toBe("Profile changed");
  expect(stale.draft?.sections).toEqual(draft1.sections);
});

it("migrates legacy inline sourceRefs across resumes.draft_json, previous_json, and resume_changes.before_json idempotently with 100% lossless parity", () => {
  const dir = realpathSync(
    mkdtempSync(path.join(os.tmpdir(), "nestor-source-refs-migrate-")),
  );
  try {
    const dbPath = path.join(dir, "job-finder.sqlite");
    const draft = buildRepeatedSourceRefsDraft(1);
    const legacyDraftJson = JSON.stringify(draft);
    const legacyPrevious = {
      changeId: "lvl-legacy-1",
      level: "light",
      draft,
      approvedAt: null,
      pdfPath: null,
      afterStage: "shortlisted",
      afterStageAt: 100,
      afterMoveId: 0,
    };
    const legacyPreviousJson = JSON.stringify(legacyPrevious);
    const legacyBefore = {
      job_id: 1,
      level: "tailored",
      state: "ready",
      updated_at: 100,
      error: null,
      draft_json: legacyDraftJson,
      previous_json: legacyPreviousJson,
      approved_at: null,
      pdf_path: null,
      pdf_sha256: null,
    };
    const legacyBeforeJson = JSON.stringify(legacyBefore);

    const seed = openJobStore(dbPath);
    stores.push(seed);
    seed
      .sql(
        `INSERT INTO jobs(id,stage,stage_at,title,company,location,found_at,seen_at,source_label,url)
         VALUES(1,'shortlisted',100,'Engineer','Northfield','Remote',1,1,'Board','https://synthetic.test/jobs/1')`,
      )
      .run();
    seed
      .sql(
        `INSERT INTO resumes(job_id,level,state,updated_at,draft_json,previous_json)
         VALUES(1,'tailored','ready',200,?,?)`,
      )
      .run(legacyDraftJson, legacyPreviousJson);
    seed
      .sql(
        `INSERT INTO resume_changes(id,job_id,before_json,before_stage,before_stage_at,after_stage,after_stage_at,after_move_id,expected_updated_at)
         VALUES('chg-legacy-1',1,?,'shortlisted',100,'shortlisted',100,0,200)`,
      )
      .run(legacyBeforeJson);
    seed.close();
    stores.pop();

    // First reopen migrates all three columns.
    const migrated = openJobStore(dbPath);
    stores.push(migrated);
    const rawAfter = migrated
      .sql("SELECT draft_json, previous_json FROM resumes WHERE job_id = 1")
      .get() as { draft_json: string; previous_json: string };
    const changeAfter = migrated
      .sql("SELECT before_json FROM resume_changes WHERE id = 'chg-legacy-1'")
      .get() as { before_json: string };

    expect(rawAfter.draft_json).not.toContain('"sourceKind"');
    expect(rawAfter.previous_json).not.toContain('"sourceKind"');
    expect(changeAfter.before_json).not.toContain("sourceKind");
    expect(rawAfter.draft_json.length).toBeLessThan(legacyDraftJson.length / 2);

    const resumes = createResumeStore(migrated);
    expect(resumes.get(1)?.draft).toEqual(draft);
    expect(
      hydrateStoredPreviousJson(migrated.sql, rawAfter.previous_json),
    ).toEqual(legacyPrevious);
    const hydratedBefore = hydrateStoredResumeChangeBeforeJson(
      migrated.sql,
      changeAfter.before_json,
    );
    expect(JSON.parse(String(hydratedBefore.draft_json))).toEqual(draft);
    expect(JSON.parse(String(hydratedBefore.previous_json))).toEqual(
      legacyPrevious,
    );
    migrated.close();
    stores.pop();

    // Second reopen is a clean no-op with identical stored payloads and parity.
    const reopenedAgain = openJobStore(dbPath);
    stores.push(reopenedAgain);
    const rawSecond = reopenedAgain
      .sql("SELECT draft_json, previous_json FROM resumes WHERE job_id = 1")
      .get() as { draft_json: string; previous_json: string };
    expect(rawSecond).toEqual(rawAfter);
    expect(createResumeStore(reopenedAgain).get(1)?.draft).toEqual(draft);
  } finally {
    for (const store of stores.splice(0)) store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("sourceRefs codec preserves duplicate citation IDs, lone UTF-16 surrogates, and omitted optional fields losslessly", () => {
  const store = openJobStore(":memory:");
  stores.push(store);
  const rawDraft = {
    id: "draft-edge",
    jobId: "1",
    sections: [
      {
        id: "summary",
        kind: "summary",
        sourceRefs: [
          {
            id: "ref-a",
            sourceKind: "resume",
            sourceId: "src-1",
            snippet: "lone surrogate \uD800 kept intact",
          },
          {
            id: "ref-b",
            sourceKind: "resume",
            sourceId: "src-1",
            snippet: "lone surrogate \uD800 kept intact",
          },
          {
            id: "ref-omitted",
            sourceKind: "profile",
          },
        ],
      },
    ],
  };

  const rawJson = JSON.stringify(rawDraft);
  const compacted = compactStoredResumeDraftJson(store.sql, rawJson);
  expect(compacted).not.toContain('"sourceKind"');
  const hydrated = hydrateStoredResumeDraftObject(
    store.sql,
    JSON.parse(compacted),
  );
  expect(hydrated).toEqual(rawDraft);
});

it("sourceRefs migration propagates SQLite write errors for rollback and retries pending reclaim after busy/failure", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const { migrateResumeSourceRefs, reclaimMigratedResumeSpace } =
    await import("../documents/migrate-source-refs");

  // 1. SQLite write error inside compaction must throw and roll back cleanly.
  const dir = realpathSync(
    mkdtempSync(path.join(os.tmpdir(), "nestor-source-refs-err-")),
  );
  try {
    const dbPath = path.join(dir, "job-finder.sqlite");
    const seed = openJobStore(dbPath);
    stores.push(seed);
    seed
      .sql(
        `INSERT INTO jobs(id,stage,stage_at,title,company,location,found_at,seen_at,source_label,url)
         VALUES(1,'shortlisted',100,'Engineer','Northfield','Remote',1,1,'Board','https://synthetic.test/jobs/1')`,
      )
      .run();
    const draft = buildRepeatedSourceRefsDraft(1);
    seed
      .sql(
        `INSERT INTO resumes(job_id,level,state,updated_at,draft_json)
         VALUES(1,'tailored','ready',200,?)`,
      )
      .run(JSON.stringify(draft));
    seed
      .sql("UPDATE resume_source_refs_meta SET migrated = 0 WHERE id = 1")
      .run();
    seed.close();
    stores.pop();

    const rawDb = new DatabaseSync(dbPath);
    try {
      rawDb.exec(`
        CREATE TRIGGER fail_second_ref
        BEFORE INSERT ON resume_source_refs
        WHEN (SELECT count(*) FROM resume_source_refs) >= 1
        BEGIN
          SELECT RAISE(ABORT, 'simulated sqlite write failure');
        END;
      `);
      rawDb.exec("BEGIN IMMEDIATE");
      expect(() => migrateResumeSourceRefs(rawDb)).toThrow(
        /simulated sqlite write failure/u,
      );
      rawDb.exec("ROLLBACK");
      const countAfterRollback = rawDb
        .prepare("SELECT count(*) AS n FROM resume_source_refs")
        .get() as { n: number };
      expect(countAfterRollback.n).toBe(0);

      // 2. Drop trigger, run migration, mark reclaim_pending = 1, and verify reclaim clears it cleanly.
      rawDb.exec("DROP TRIGGER fail_second_ref");
      rawDb.exec("BEGIN IMMEDIATE");
      migrateResumeSourceRefs(rawDb);
      rawDb
        .prepare(
          "UPDATE resume_source_refs_meta SET reclaim_pending = 1 WHERE id = 1",
        )
        .run();
      rawDb.exec("COMMIT");

      // Steady-state skipIfMigrated still surfaces reclaimPending = true without scanning tables.
      const pendingReport = migrateResumeSourceRefs(rawDb, {
        skipIfMigrated: true,
      });
      expect(pendingReport.reclaimPending).toBe(true);
      expect(pendingReport.migratedResumes).toBe(0);

      // Reclaim succeeds and clears reclaim_pending.
      expect(reclaimMigratedResumeSpace(rawDb, pendingReport)).toBe(true);
      const clearedReport = migrateResumeSourceRefs(rawDb, {
        skipIfMigrated: true,
      });
      expect(clearedReport.reclaimPending).toBe(false);
    } finally {
      rawDb.close();
    }
  } finally {
    for (const store of stores.splice(0)) store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("guards finishWriting and requeue with write leases, emits notify on requeue, and preserves active in-process leases on bulk requeue", () => {
  const store = openJobStore(":memory:");
  stores.push(store);
  const resumes = createResumeStore(store);
  for (const id of [1, 2]) {
    store
      .sql(
        `INSERT INTO jobs(id,stage,stage_at,title,company,location,found_at,seen_at,source_label,url)
         VALUES(?,'shortlisted',1,'Engineer','Northfield','Remote',1,1,'Board',?)`,
      )
      .run(id, `https://synthetic.test/jobs/${id}`);
  }

  const events: Array<{ cause: string; ids: number[] | null }> = [];
  store.onChange((change) => {
    events.push({ cause: change.cause, ids: change.ids });
  });

  // Start an in-process lease on job 1 and an orphaned (crash-simulated) writing row on job 2.
  const lease1 = resumes.startWritingLease(1, "aggressive")!;
  expect(lease1).toMatchObject({ level: "aggressive" });
  resumes.startWriting(2, "tailored");

  // Bulk requeue() recovers orphaned job 2 without clobbering active in-process lease on job 1.
  events.length = 0;
  resumes.requeue();
  expect(resumes.get(1)?.state).toBe("writing");
  expect(resumes.get(2)?.state).toBe("queued");
  expect(events).toEqual([{ cause: "resume", ids: [2] }]);

  // User switches job 1 to "light" while lease1 ("aggressive") was still in flight.
  resumes.setLevel(1, "light");
  const lease2 = resumes.startWritingLease(1, "light")!;
  expect(lease2.level).toBe("light");

  // Stale lease1 cannot finish or requeue job 1's newer "light" write.
  expect(resumes.finishWriting(1, null, lease1)).toBe(false);
  expect(resumes.get(1)).toMatchObject({ level: "light", state: "writing" });
  events.length = 0;
  resumes.requeue(1, lease1);
  expect(resumes.get(1)).toMatchObject({ level: "light", state: "writing" });
  expect(events).toEqual([]);

  // Requeuing with the current lease2 transitions to 'queued' and notifies listeners.
  resumes.requeue(1, lease2);
  expect(resumes.get(1)).toMatchObject({ level: "light", state: "queued" });
  expect(events).toEqual([{ cause: "resume", ids: [1] }]);

  // Releasing an active lease allows bulk requeue() to recover it on restart.
  const lease3 = resumes.startWritingLease(1, "light")!;
  resumes.releaseWriteLease(1, lease3);
  events.length = 0;
  resumes.requeue();
  expect(resumes.get(1)).toMatchObject({ level: "light", state: "queued" });
  expect(events).toEqual([{ cause: "resume", ids: [1] }]);
});

it("reports an uncertain send as unconfirmed, not as applying", () => {
  const store = openJobStore(":memory:");
  stores.push(store);
  const resumes = createResumeStore(store);
  for (const id of [1, 2])
    store
      .sql(
        `INSERT INTO jobs(id,stage,stage_at,title,company,location,found_at,seen_at,source_label,url) VALUES(?,'shortlisted',1,'Analyst','Synthetic Employer','Berlin',1,1,'Board',?)`,
      )
      .run(id, `https://synthetic.test/jobs/${id}`);
  store
    .sql(
      `INSERT INTO applications(id,job_id,mode,state,attempt,queued_at,updated_at)
       VALUES(10,1,'autonomous_submit','running',1,100,100),
             (11,2,'autonomous_submit','running',1,100,100)`,
    )
    .run();
  store
    .sql(
      `UPDATE applications SET state='uncertain', updated_at=200 WHERE id=11`,
    )
    .run();

  const open = resumes.shortlistApplications([1, 2]);

  expect(open.get(1)).toEqual({
    application: { id: 10, lane: "working", reason: "filling" },
    endedApplication: null,
  });
  expect(open.get(2)).toEqual({
    application: { id: 11, lane: "unconfirmed", reason: "check_send" },
    endedApplication: null,
  });
});

it("caches pdfPathsInUse cleanly across repeated reads and invalidates when any referenced resume or artifact path changes", () => {
  const store = openJobStore(":memory:");
  stores.push(store);
  const resumes = createResumeStore(store);
  store
    .sql(
      `INSERT INTO jobs(id,stage,stage_at,title,company,location,found_at,seen_at,source_label,url)
       VALUES(1,'shortlisted',1,'Engineer','CachePdfCo','Remote',1,1,'Board','https://synthetic.test/jobs/1')`,
    )
    .run();
  resumes.startWriting(1, "tailored");
  resumes.finishWriting(1, null);

  const initial = resumes.pdfPathsInUse();
  expect(initial).toEqual([]);
  initial.push("/tmp/mutated.pdf");
  expect(resumes.pdfPathsInUse()).toEqual([]);

  const pdfA = "/tmp/cache-pdf-a.pdf";
  const shaA = "aa".repeat(32);
  resumes.approve(1, pdfA, shaA);
  expect(resumes.pdfPathsInUse()).toContain(pdfA);

  // Adding an application_details artifact (PDF + DOCX) immediately invalidates.
  const appPdf = "/tmp/cache-app-artifact.pdf";
  const appDocx = "/tmp/cache-app-artifact.docx";
  store
    .sql(
      `INSERT INTO applications(id,job_id,mode,state,attempt,queued_at,updated_at)
       VALUES(10,1,'autonomous_submit','running',1,100,100)`,
    )
    .run();
  store
    .sql(
      `INSERT INTO application_details(application_id,attempt,resume_artifact_json,profile_digest)
       VALUES(10,1,?,'digest')`,
    )
    .run(
      JSON.stringify({
        filePath: appPdf,
        sha256: "bb".repeat(32),
        docx: { filePath: appDocx, sha256: "cc".repeat(32) },
      }),
    );
  const afterApp = resumes.pdfPathsInUse();
  expect(afterApp).toContain(pdfA);
  expect(afterApp).toContain(appPdf);
  expect(afterApp).toContain(appDocx);

  // Archiving a prior attempt artifact also invalidates immediately.
  const archivedPdf = "/tmp/cache-archived-artifact.pdf";
  store
    .sql(
      `INSERT INTO application_resume_archive(application_id,attempt,resume_artifact_json)
       VALUES(10,0,?)`,
    )
    .run(JSON.stringify({ filePath: archivedPdf, sha256: "dd".repeat(32) }));
  expect(resumes.pdfPathsInUse()).toContain(archivedPdf);
});
