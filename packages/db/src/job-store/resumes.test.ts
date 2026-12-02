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
import { afterEach, expect, it } from "vitest";
import { openJobStore, type JobStore } from "./job-store";
import { createResumeStore, rebaseResumePdfPath } from "./resumes";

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
    path.join(__dirname, "stored-json", "resume-draft.full.json"),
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
    writeFileSync(activePdf, "%PDF-1.4\n");

    const deadTmpPdf =
      "/tmp/nestor-verify-jff-live-profile/documents/resumes/generated/resume-1.pdf";
    const missingPdf =
      "/tmp/nestor-verify-jff-live-profile/documents/resumes/generated/missing.pdf";
    const sha = "a".repeat(64);

    // Direct helper checks: rebased when missing at old path and present in active profile dir.
    expect(rebaseResumePdfPath(deadTmpPdf, profileDir)).toBe(activePdf);
    expect(rebaseResumePdfPath(missingPdf, profileDir)).toBe(missingPdf);
    expect(
      rebaseResumePdfPath("documents/resumes/generated/resume-1.pdf", profileDir),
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
