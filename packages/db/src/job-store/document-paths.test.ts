import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { readPersonalWorkspaceState } from "../personal-workspace-reader";
import { createApplicationStore } from "./applications";
import {
  isForeignOsAbsolutePath,
  rebaseProfileDocumentPath,
  rebaseProfileResumeSourcePath,
  rebaseResumePdfPath,
} from "./document-paths";
import {
  createProfileStore,
  createResumeStore,
  openJobStore,
  type JobStore,
} from "./job-store";
import {
  createProfileWorkspace,
  readProfileSetupState,
} from "./profile-workspace";

const stores: JobStore[] = [];
const tempDirs: string[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function createTempProfileDir(prefix = "nestor-doc-paths-"): string {
  const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
}

function sha256(content: string | Buffer): string {
  return createHash("sha256").update(content).digest("hex");
}

function writeProfileFile(
  profileDir: string,
  relativePosixPath: string,
  content: string,
): string {
  const target = path.join(profileDir, ...relativePosixPath.split("/"));
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, content);
  return target;
}

describe("cross-OS document path resolution helpers", () => {
  it("identifies foreign-OS absolute paths accurately on win32 and POSIX", () => {
    expect(
      isForeignOsAbsolutePath("/Users/ebrar/Nestor/doc.pdf", "win32"),
    ).toBe(true);
    expect(isForeignOsAbsolutePath("/tmp/resume.pdf", "win32")).toBe(true);
    expect(isForeignOsAbsolutePath("//server/share/doc.pdf", "win32")).toBe(
      false,
    );
    expect(isForeignOsAbsolutePath("C:\\Users\\ebrar\\doc.pdf", "win32")).toBe(
      false,
    );
    expect(isForeignOsAbsolutePath("C:\\Users\\ebrar\\doc.pdf", "darwin")).toBe(
      true,
    );
    expect(isForeignOsAbsolutePath("D:/Nestor/exports/a.pdf", "linux")).toBe(
      true,
    );
    expect(
      isForeignOsAbsolutePath("\\\\server\\share\\doc.pdf", "darwin"),
    ).toBe(true);
    expect(
      isForeignOsAbsolutePath("/Users/ebrar/Nestor/doc.pdf", "darwin"),
    ).toBe(false);
  });

  it("resolves macOS absolute paths under documents/ and exports/ into the active profile", () => {
    const profileDir = createTempProfileDir();
    const generatedPdf = writeProfileFile(
      profileDir,
      "documents/resumes/generated/1760000_uuid1/ebrar-resume.pdf",
      "%PDF-1.4 generated\n",
    );
    const appPdf = writeProfileFile(
      profileDir,
      "documents/resumes/applications/1760001_uuid2/ebrar-resume.pdf",
      "%PDF-1.4 app\n",
    );
    const exportedPdf = writeProfileFile(
      profileDir,
      "exports/Resume - Engineer - Acme.pdf",
      "%PDF-1.4 export\n",
    );
    const sourcePdf = writeProfileFile(
      profileDir,
      "documents/resumes/1758621600000_Ebrar_CV.pdf",
      "%PDF-1.4 source\n",
    );

    expect(
      rebaseResumePdfPath(
        "/Users/ebrardushullovci/NestorLive/profile/documents/resumes/generated/1760000_uuid1/ebrar-resume.pdf",
        profileDir,
        { platform: "win32" },
      ),
    ).toBe(generatedPdf);

    expect(
      rebaseResumePdfPath(
        "/Users/ebrardushullovci/NestorLive/profile/documents/resumes/applications/1760001_uuid2/ebrar-resume.pdf",
        profileDir,
        { platform: "win32" },
      ),
    ).toBe(appPdf);

    expect(
      rebaseResumePdfPath(
        "/Users/ebrardushullovci/NestorLive/profile/exports/Resume - Engineer - Acme.pdf",
        profileDir,
        { platform: "win32" },
      ),
    ).toBe(exportedPdf);

    // Rightmost profile marker wins when an outer macOS ~/Documents folder is also in the path.
    expect(
      rebaseResumePdfPath(
        "/Users/ebrardushullovci/Documents/NestorLive/profile/exports/Resume - Engineer - Acme.pdf",
        profileDir,
        { platform: "win32" },
      ),
    ).toBe(exportedPdf);

    expect(
      rebaseProfileResumeSourcePath(
        "/Users/ebrardushullovci/NestorLive/profile/documents/resumes/1758621600000_Ebrar_CV.pdf",
        profileDir,
        { platform: "win32" },
      ),
    ).toBe(sourcePdf);
  });

  it("resolves Windows backslash paths and POSIX-to-POSIX relocated paths", () => {
    const profileDir = createTempProfileDir();
    const generatedPdf = writeProfileFile(
      profileDir,
      "documents/resumes/generated/resume-win.pdf",
      "%PDF-1.4 win\n",
    );
    const exportedPdf = writeProfileFile(
      profileDir,
      "exports/tailored-win.pdf",
      "%PDF-1.4 export\n",
    );

    // Windows -> POSIX
    expect(
      rebaseResumePdfPath(
        "C:\\Users\\ebrar\\AppData\\Roaming\\Nestor\\documents\\resumes\\generated\\resume-win.pdf",
        profileDir,
        { platform: "darwin" },
      ),
    ).toBe(generatedPdf);
    expect(
      rebaseResumePdfPath(
        "D:\\NestorLive\\profile\\exports\\tailored-win.pdf",
        profileDir,
        { platform: "linux" },
      ),
    ).toBe(exportedPdf);

    // POSIX -> POSIX across moved profile directories
    expect(
      rebaseResumePdfPath(
        "/Users/old-home/Library/Application Support/Nestor/documents/resumes/generated/resume-win.pdf",
        profileDir,
        { platform: "darwin" },
      ),
    ).toBe(generatedPdf);

    // Relative paths with POSIX or Windows separators
    expect(
      rebaseResumePdfPath(
        "documents\\resumes\\generated\\resume-win.pdf",
        profileDir,
      ),
    ).toBe(generatedPdf);
    expect(rebaseResumePdfPath("./exports/tailored-win.pdf", profileDir)).toBe(
      exportedPdf,
    );
    expect(rebaseResumePdfPath("exports\\tailored-win.pdf", profileDir)).toBe(
      exportedPdf,
    );
  });

  it("resolves dead /tmp/... paths without cross-wiring missing structured UUID-scoped files", () => {
    const profileDir = createTempProfileDir();
    const generatedPdf = writeProfileFile(
      profileDir,
      "documents/resumes/generated/resume-1.pdf",
      "%PDF-1.4\n",
    );
    const exportedPdf = writeProfileFile(
      profileDir,
      "exports/exported-only.pdf",
      "%PDF-1.4\n",
    );

    // Generic /tmp, /private/tmp, /var/folders, and Windows Temp paths fall back by basename.
    expect(rebaseResumePdfPath("/tmp/resume-1.pdf", profileDir)).toBe(
      generatedPdf,
    );
    expect(
      rebaseResumePdfPath("/private/tmp/some-run/resume-1.pdf", profileDir),
    ).toBe(generatedPdf);
    expect(
      rebaseResumePdfPath(
        "/var/folders/ab/cd/T/nestor-run/exported-only.pdf",
        profileDir,
      ),
    ).toBe(exportedPdf);
    expect(
      rebaseResumePdfPath(
        "C:\\Users\\ebrar\\AppData\\Local\\Temp\\nestor\\exported-only.pdf",
        profileDir,
        { platform: "darwin" },
      ),
    ).toBe(exportedPdf);

    // A missing structured profile path must NOT cross-wire to another file of the same basename.
    const missingScopedPdf =
      "/Users/ebrar/NestorLive/profile/documents/resumes/generated/9999999_other/resume-1.pdf";
    expect(rebaseResumePdfPath(missingScopedPdf, profileDir)).toBe(
      missingScopedPdf,
    );

    // Non-absolute placeholder tokens remain untouched.
    expect(rebaseResumePdfPath("resume-1.pdf", profileDir)).toBe(
      "resume-1.pdf",
    );
    expect(rebaseProfileResumeSourcePath("synthetic", profileDir)).toBe(
      "synthetic",
    );
  });

  it("resolves profile_resume_source /tmp/... paths by working copy, basename, or SHA-256", () => {
    const profileDir = createTempProfileDir();
    const realContent = "%PDF-1.4 real-ebrar-cv\n";
    const realHash = sha256(realContent);
    const staleContent = "%PDF-1.4 stale-other-cv\n";

    // Wrong bytes at plain basename; real bytes at timestamped working copy.
    writeProfileFile(
      profileDir,
      "documents/resumes/Ebrar_CV.pdf",
      staleContent,
    );
    const workingCopy = writeProfileFile(
      profileDir,
      "documents/resumes/1758621600000_Ebrar_CV.pdf",
      realContent,
    );

    // Working copy + SHA-256 match wins over stale basename file.
    expect(
      rebaseProfileResumeSourcePath("/tmp/Ebrar_CV.pdf", profileDir, {
        sourceId: "resume_1758621600000",
        fileName: "Ebrar_CV.pdf",
        sha256: realHash,
      }),
    ).toBe(workingCopy);

    // Even when sourceId timestamp does not match, SHA-256 scan locates the exact file in documents/resumes/.
    expect(
      rebaseProfileResumeSourcePath("/tmp/old-upload-name.pdf", profileDir, {
        sourceId: "resume_9999999999999",
        fileName: "renamed.pdf",
        sha256: realHash,
      }),
    ).toBe(workingCopy);

    // Without SHA-256, working copy still resolves cleanly.
    expect(
      rebaseProfileResumeSourcePath("/tmp/Ebrar_CV.pdf", profileDir, {
        sourceId: "resume_1758621600000",
        fileName: "Ebrar_CV.pdf",
        sha256: null,
      }),
    ).toBe(workingCopy);

    // Fallback into exports/ when only an exports copy exists.
    const exportOnlyDir = createTempProfileDir("nestor-doc-exports-");
    const exportSource = writeProfileFile(
      exportOnlyDir,
      "exports/Original_CV.pdf",
      realContent,
    );
    expect(
      rebaseProfileResumeSourcePath("/tmp/Original_CV.pdf", exportOnlyDir, {
        fileName: "Original_CV.pdf",
        sha256: realHash,
      }),
    ).toBe(exportSource);
  });

  it("rejects path traversal, null bytes, embedded drive prefixes, empty subpaths, and escaping symlinks", () => {
    const profileDir = createTempProfileDir();
    const outsideDir = createTempProfileDir("nestor-outside-");
    const outsideSecret = path.join(outsideDir, "secret.pdf");
    writeFileSync(outsideSecret, "%PDF-1.4 secret\n");

    const invalidPaths = [
      "documents/resumes/../../secret.pdf",
      "documents\\resumes\\..\\..\\secret.pdf",
      "exports/../job-finder.sqlite",
      "../documents/resumes/secret.pdf",
      "/Users/ebrar/profile/documents/../../../etc/passwd",
      "/Users/ebrar/profile/exports/../../secret.pdf",
      "/tmp/nestor-verify-1/../../secret.pdf",
      "documents/resumes/evil\0.pdf",
      "documents/C:/Windows/System32/cmd.exe",
      "exports/D:\\secret.pdf",
      "documents/",
      "exports/",
      "documents/resumes/.",
    ];

    for (const candidate of invalidPaths) {
      expect(rebaseProfileDocumentPath(candidate, profileDir)).toBe(candidate);
      expect(rebaseResumePdfPath(candidate, profileDir)).toBe(candidate);
      expect(rebaseProfileResumeSourcePath(candidate, profileDir)).toBe(
        candidate,
      );
    }

    // Symlink inside documents/resumes/ pointing outside profileDir must be rejected.
    const resumesDir = path.join(profileDir, "documents", "resumes");
    mkdirSync(resumesDir, { recursive: true });
    const symlinkPath = path.join(resumesDir, "escape.pdf");
    let symlinkCreated = false;
    try {
      symlinkSync(outsideSecret, symlinkPath, "file");
      symlinkCreated = true;
    } catch {
      // Windows without Developer Mode / symlink privileges cannot create file symlinks.
    }
    if (symlinkCreated) {
      expect(
        rebaseResumePdfPath(
          "/Users/ebrar/profile/documents/resumes/escape.pdf",
          profileDir,
        ),
      ).toBe("/Users/ebrar/profile/documents/resumes/escape.pdf");
      expect(
        rebaseResumePdfPath("documents/resumes/escape.pdf", profileDir),
      ).toBe("documents/resumes/escape.pdf");
      expect(rebaseProfileResumeSourcePath("/tmp/escape.pdf", profileDir)).toBe(
        "/tmp/escape.pdf",
      );
    }
  });
});

describe("SQLite startup and read-time rebasing across all stored document columns", () => {
  it("rebases resumes, resume_pdf_assets, resume_changes, application_details, application_resume_archive, profile_resume_source, and profile_history on open", async () => {
    const profileDir = createTempProfileDir("nestor-mac-to-win-");
    const dbPath = path.join(profileDir, "job-finder.sqlite");

    const sourceBytes = "%PDF-1.4 original-cv\n";
    const sourceSha = sha256(sourceBytes);
    const activeSourcePdf = writeProfileFile(
      profileDir,
      "documents/resumes/1758621600000_Ebrar_CV.pdf",
      sourceBytes,
    );
    const activeGeneratedPdf = writeProfileFile(
      profileDir,
      "documents/resumes/generated/1760000_uuid1/ebrar-resume.pdf",
      "%PDF-1.4 tailored-1\n",
    );
    const activeExportPdf = writeProfileFile(
      profileDir,
      "exports/Resume - Staff Engineer - Northfield.pdf",
      "%PDF-1.4 export-2\n",
    );
    const activeArchivePdf = writeProfileFile(
      profileDir,
      "documents/resumes/applications/1760002_uuid3/ebrar-resume.pdf",
      "%PDF-1.4 archive-3\n",
    );
    const activePrevPdf = writeProfileFile(
      profileDir,
      "documents/resumes/generated/1759999_uuid0/ebrar-resume.pdf",
      "%PDF-1.4 prev-0\n",
    );

    const macSourceTmp = "/tmp/nestor-mac-import/Ebrar_CV.pdf";
    const macGeneratedPdf =
      "/Users/ebrardushullovci/NestorLive/profile/documents/resumes/generated/1760000_uuid1/ebrar-resume.pdf";
    const macExportPdf =
      "/Users/ebrardushullovci/NestorLive/profile/exports/Resume - Staff Engineer - Northfield.pdf";
    const macArchivePdf =
      "/Users/ebrardushullovci/NestorLive/profile/documents/resumes/applications/1760002_uuid3/ebrar-resume.pdf";
    const macPrevPdf =
      "/Users/ebrardushullovci/NestorLive/profile/documents/resumes/generated/1759999_uuid0/ebrar-resume.pdf";
    const sha1 = "1".repeat(64);
    const sha2 = "2".repeat(64);
    const sha3 = "3".repeat(64);

    // Seed a database simulating a Mac SQLite DB copied into the Windows profile folder.
    const seedStore = openJobStore(dbPath);
    stores.push(seedStore);
    const seedWorkspace = createProfileWorkspace(seedStore);
    const baseProfile = seedWorkspace.profile.read();
    const basePreferences = seedWorkspace.preferences.goals.read();
    const baseSetupState = readProfileSetupState(seedStore);

    seedStore
      .sql(
        `UPDATE profile_resume_source
         SET source_id = ?, file_name = ?, uploaded_at = ?, storage_path = ?, sha256 = ?
         WHERE id = 1`,
      )
      .run(
        "resume_1758621600000",
        "Ebrar_CV.pdf",
        "2026-10-01T10:00:00.000Z",
        macSourceTmp,
        sourceSha,
      );

    const snapshotProfile = {
      ...baseProfile,
      baseResume: {
        ...baseProfile.baseResume,
        id: "resume_1758621600000",
        fileName: "Ebrar_CV.pdf",
        uploadedAt: "2026-10-01T10:00:00.000Z",
        storagePath: macSourceTmp,
        sha256: sourceSha,
      },
    };
    seedStore
      .sql(
        `INSERT INTO profile_history(id, created_at, sequence, trigger, value)
         VALUES('rev_1', '2026-10-01T10:00:00.000Z', 1, 'assistant_patch', ?)`,
      )
      .run(
        JSON.stringify({
          id: "rev_1",
          sequence: 1,
          createdAt: "2026-10-01T10:00:00.000Z",
          reason: "Imported CV",
          trigger: "assistant_patch",
          messageId: null,
          patchGroupId: null,
          restoredFromRevisionId: null,
          snapshotProfile,
          snapshotSearchPreferences: basePreferences,
          snapshotProfileSetupState: baseSetupState,
          snapshotProfileAfter: snapshotProfile,
          snapshotSearchPreferencesAfter: basePreferences,
          snapshotProfileSetupStateAfter: baseSetupState,
        }),
      );

    seedStore
      .sql(
        `INSERT INTO jobs(id,stage,stage_at,title,company,location,found_at,seen_at,source_label,url)
         VALUES
           (1,'resume',100,'Engineer','Northfield','Remote',1,1,'Board','https://synthetic.test/jobs/1'),
           (2,'resume',100,'Staff Engineer','Northfield','Remote',1,1,'Board','https://synthetic.test/jobs/2')`,
      )
      .run();

    seedStore
      .sql(
        `INSERT INTO resumes(job_id,level,state,updated_at,approved_at,pdf_path,previous_json)
         VALUES
           (1,'tailored','ready',200,200,?,?),
           (2,'tailored','ready',200,200,?,NULL)`,
      )
      .run(
        macGeneratedPdf,
        JSON.stringify({
          changeId: "lvl-1",
          level: "light",
          draft: null,
          approvedAt: 150,
          pdfPath: macPrevPdf,
          afterStage: "resume",
          afterStageAt: 100,
          afterMoveId: 0,
        }),
        macExportPdf,
      );

    seedStore
      .sql(
        `INSERT INTO resume_pdf_assets(job_id,path,approved_at,sha256)
         VALUES (1,?,200,?),(2,?,200,?)`,
      )
      .run(macGeneratedPdf, sha1, macExportPdf, sha2);

    seedStore
      .sql(
        `INSERT INTO resume_changes(id,job_id,before_json,before_stage,before_stage_at,after_stage,after_stage_at,after_move_id,expected_updated_at)
         VALUES('chg-1',1,?,'resume',100,'resume',100,0,200)`,
      )
      .run(
        JSON.stringify({
          job_id: 1,
          level: "light",
          state: "ready",
          updated_at: 150,
          error: null,
          draft_json: null,
          previous_json: null,
          approved_at: 150,
          pdf_path: macPrevPdf,
          pdf_sha256: null,
        }),
      );

    seedStore
      .sql(
        `INSERT INTO applications(id,job_id,mode,state,attempt,queued_at,updated_at)
         VALUES(10,1,'autonomous_submit','submitted',2,100,200)`,
      )
      .run();
    seedStore
      .sql(
        `INSERT INTO application_details(application_id,attempt,resume_artifact_json,profile_digest)
         VALUES(10,2,?,'digest')`,
      )
      .run(
        JSON.stringify({
          id: "art-current",
          jobId: "1",
          source: "tailored_export",
          exportArtifactId: "job_resume_draft:1:" + sha1,
          fileName: "ebrar-resume.pdf",
          filePath: macGeneratedPdf,
          sha256: sha1,
          approvedAt: null,
        }),
      );
    seedStore
      .sql(
        `INSERT INTO application_resume_archive(application_id,attempt,resume_artifact_json)
         VALUES(10,1,?)`,
      )
      .run(
        JSON.stringify({
          id: "art-archive",
          jobId: "1",
          source: "tailored_export",
          fileName: "ebrar-resume.pdf",
          filePath: macArchivePdf,
          sha256: sha3,
          approvedAt: null,
        }),
      );

    seedStore.close();
    stores.pop();

    // Opening the migrated DB must immediately rebase EVERY stored document path in SQLite.
    const reopened = openJobStore(dbPath);
    stores.push(reopened);

    // 1. profile_resume_source rebased in SQLite & on read without invalidating approved resumes.
    expect(
      reopened
        .sql("SELECT storage_path FROM profile_resume_source WHERE id = 1")
        .get(),
    ).toEqual({ storage_path: activeSourcePdf });
    const profileStore = createProfileStore(reopened);
    expect(profileStore.read().baseResume.storagePath).toBe(activeSourcePdf);
    expect(
      readPersonalWorkspaceState(reopened).profile.baseResume.storagePath,
    ).toBe(activeSourcePdf);

    // 2. resumes.pdf_path, resumes.previous_json, resume_pdf_assets.path, resume_changes.before_json
    const resumes = createResumeStore(reopened);
    expect(resumes.get(1)?.pdfPath).toBe(activeGeneratedPdf);
    expect(resumes.get(1)?.pdfSha256).toBe(sha1);
    expect(resumes.get(1)?.approvedAt).not.toBeNull();
    expect(resumes.get(2)?.pdfPath).toBe(activeExportPdf);
    expect(resumes.get(2)?.pdfSha256).toBe(sha2);
    expect(resumes.get(2)?.approvedAt).not.toBeNull();
    expect(resumes.pdfPathsInUse()).toEqual(
      expect.arrayContaining([
        activeGeneratedPdf,
        activeExportPdf,
        activeArchivePdf,
        activePrevPdf,
      ]),
    );
    expect(
      JSON.parse(
        String(
          (
            reopened
              .sql("SELECT previous_json FROM resumes WHERE job_id = 1")
              .get() as { previous_json: string }
          ).previous_json,
        ),
      ),
    ).toMatchObject({ pdfPath: activePrevPdf });
    expect(
      JSON.parse(
        String(
          (
            reopened
              .sql("SELECT before_json FROM resume_changes WHERE id = 'chg-1'")
              .get() as { before_json: string }
          ).before_json,
        ),
      ),
    ).toMatchObject({ pdf_path: activePrevPdf });

    // 3. application_details and application_resume_archive
    const applications = createApplicationStore(reopened);
    expect(applications.getResumeArtifact(10, 2)?.filePath).toBe(
      activeGeneratedPdf,
    );
    expect(applications.getResumeArtifact(10, 1)?.filePath).toBe(
      activeArchivePdf,
    );
    expect(applications.resumePathsByHash(1, sha3)).toEqual([activeArchivePdf]);
    expect(
      JSON.parse(
        String(
          (
            reopened
              .sql(
                "SELECT resume_artifact_json FROM application_resume_archive WHERE application_id = 10 AND attempt = 1",
              )
              .get() as { resume_artifact_json: string }
          ).resume_artifact_json,
        ),
      ),
    ).toMatchObject({ filePath: activeArchivePdf });

    // 4. profile_history snapshots
    const workspace = createProfileWorkspace(reopened);
    const revisions = await workspace.methods.listProfileRevisions();
    expect(revisions[0]?.snapshotProfile.baseResume.storagePath).toBe(
      activeSourcePdf,
    );
    expect(revisions[0]?.snapshotProfileAfter?.baseResume.storagePath).toBe(
      activeSourcePdf,
    );

    // 5. undoLevel restores the rebased active-profile path.
    const undone = resumes.undoLevel(1, "lvl-1");
    expect(undone.pdfPath).toBe(activePrevPdf);
  });

  it("rebases profile_resume_source at read time even when inserted after open", () => {
    const profileDir = createTempProfileDir("nestor-profile-read-");
    const dbPath = path.join(profileDir, "job-finder.sqlite");
    const activeSourcePdf = writeProfileFile(
      profileDir,
      "documents/resumes/1758621600000_Resume.pdf",
      "%PDF-1.4 read-time\n",
    );

    const store = openJobStore(dbPath);
    stores.push(store);
    const profileStore = createProfileStore(store);
    store
      .sql(
        `UPDATE profile_resume_source
         SET source_id = 'resume_1758621600000',
             file_name = 'Resume.pdf',
             storage_path = '/tmp/Resume.pdf'
         WHERE id = 1`,
      )
      .run();

    expect(profileStore.read().baseResume.storagePath).toBe(activeSourcePdf);
  });
});
