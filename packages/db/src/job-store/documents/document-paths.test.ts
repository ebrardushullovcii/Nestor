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

import { readPersonalWorkspaceState } from "../../personal-workspace-reader";
import { createApplicationStore } from "../applications/application-store";
import { rebaseStoredDocumentPaths } from "./document-paths";
import { createProfileStore, createResumeStore } from "../job-store";
import { createProfileWorkspace } from "../profile-workspace/profile-workspace";
import { readProfileSetupState } from "../profile-workspace/profile-setup";
import type { JobStore } from "../shared/store";
import { openJobStore } from "../open-job-store";
import { isForeignOsAbsolutePath } from "./path-text";
import { createRebasePathBatchContext } from "./file-checks";
import { rebaseProfileDocumentPath, rebaseResumePdfPath } from "./rebase-path";
import { rebaseProfileResumeSourcePath } from "./rebase-resume-source";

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

    // When a valid 64-hex sha256 is supplied and no candidate matches, NEVER fall back
    // to an arbitrary mismatched same-basename file — return storedPath unchanged.
    const wrongHash = sha256("%PDF-1.4 completely-different-resume\n");
    expect(
      rebaseProfileResumeSourcePath("/tmp/Ebrar_CV.pdf", profileDir, {
        sourceId: "resume_1758621600000",
        fileName: "Ebrar_CV.pdf",
        sha256: wrongHash,
      }),
    ).toBe("/tmp/Ebrar_CV.pdf");
  });

  it("honors optional sha256 on fallback resolution in rebaseResumePdfPath and rebaseProfileDocumentPath", () => {
    const profileDir = createTempProfileDir("nestor-doc-pdf-sha-");
    const wrongBytes = "%PDF-1.4 wrong-job-resume\n";
    const rightBytes = "%PDF-1.4 right-job-resume\n";
    const rightHash = sha256(rightBytes);
    const missingHash = sha256("%PDF-1.4 missing-resume\n");

    // Put a mismatched file with the same basename in the first fallback subdir,
    // and the matching bytes in a later fallback subdir.
    writeProfileFile(
      profileDir,
      "documents/resumes/generated/resume.pdf",
      wrongBytes,
    );
    const matchingExport = writeProfileFile(
      profileDir,
      "exports/resume.pdf",
      rightBytes,
    );

    // With matching sha256, skips the wrong-bytes file in generated/ and picks exports/resume.pdf.
    expect(
      rebaseResumePdfPath("/tmp/nestor-run/resume.pdf", profileDir, {
        sha256: rightHash,
      }),
    ).toBe(matchingExport);

    // Renamed file is also discovered by sha256 scan in fallback subdirs.
    expect(
      rebaseResumePdfPath("/tmp/nestor-run/other-name.pdf", profileDir, {
        sha256: rightHash,
      }),
    ).toBe(matchingExport);

    // When sha256 matches nothing, refuses to cross-wire to the mismatched same-basename file.
    expect(
      rebaseResumePdfPath("/tmp/nestor-run/resume.pdf", profileDir, {
        sha256: missingHash,
      }),
    ).toBe("/tmp/nestor-run/resume.pdf");

    // Direct rebaseProfileDocumentPath respects sha256 in the exact same way.
    expect(
      rebaseProfileDocumentPath("/tmp/nestor-run/resume.pdf", profileDir, {
        fallbackSubdirs: ["documents/resumes/generated", "exports"],
        sha256: rightHash,
      }),
    ).toBe(matchingExport);
    expect(
      rebaseProfileDocumentPath("/tmp/nestor-run/resume.pdf", profileDir, {
        fallbackSubdirs: ["documents/resumes/generated", "exports"],
        sha256: missingHash,
      }),
    ).toBe("/tmp/nestor-run/resume.pdf");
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
    const sha1 = sha256("%PDF-1.4 tailored-1\n");
    const sha2 = sha256("%PDF-1.4 export-2\n");
    const sha3 = sha256("%PDF-1.4 archive-3\n");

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

  it("threads stored sha256 across DB table rebasing and resume store helpers without cross-wiring mismatched files", () => {
    const profileDir = createTempProfileDir("nestor-sha-db-rebase-");
    const dbPath = path.join(profileDir, "job-finder.sqlite");

    const job1Bytes = "%PDF-1.4 job-1-real\n";
    const job1Sha = sha256(job1Bytes);
    const job2Bytes = "%PDF-1.4 job-2-different\n";
    const job2Sha = sha256(job2Bytes);
    const missingSha = sha256("%PDF-1.4 never-copied\n");

    const generatedShared = writeProfileFile(
      profileDir,
      "documents/resumes/generated/shared-name.pdf",
      job1Bytes,
    );
    const exportedJob2 = writeProfileFile(
      profileDir,
      "exports/shared-name.pdf",
      job2Bytes,
    );

    const deadJob1 = "/tmp/nestor-mac-run-1/shared-name.pdf";
    const deadJob2 = "/tmp/nestor-mac-run-2/shared-name.pdf";
    const deadMissing = "/tmp/nestor-mac-run-3/shared-name.pdf";

    const seed = openJobStore(dbPath);
    stores.push(seed);
    createProfileStore(seed);
    seed
      .sql(
        `INSERT INTO jobs(id,stage,stage_at,title,company,location,found_at,seen_at,source_label,url)
         VALUES
           (1,'resume',100,'Role 1','Acme','Remote',1,1,'Board','https://synthetic.test/jobs/1'),
           (2,'resume',100,'Role 2','Acme','Remote',1,1,'Board','https://synthetic.test/jobs/2'),
           (3,'resume',100,'Role 3','Acme','Remote',1,1,'Board','https://synthetic.test/jobs/3')`,
      )
      .run();
    seed
      .sql(
        `INSERT INTO resumes(job_id,level,state,updated_at,approved_at,pdf_path)
         VALUES
           (1,'tailored','ready',200,200,?),
           (2,'tailored','ready',200,200,?),
           (3,'tailored','ready',200,200,?)`,
      )
      .run(deadJob1, deadJob2, deadMissing);
    seed
      .sql(
        `INSERT INTO resume_pdf_assets(job_id,path,approved_at,sha256)
         VALUES (1,?,200,?),(2,?,200,?),(3,?,200,?)`,
      )
      .run(deadJob1, job1Sha, deadJob2, job2Sha, deadMissing, missingSha);

    seed
      .sql(
        `INSERT INTO applications(id,job_id,mode,state,attempt,queued_at,updated_at)
         VALUES (10,1,'autonomous_submit','submitted',2,100,200),
                (20,3,'autonomous_submit','submitted',1,100,200)`,
      )
      .run();
    seed
      .sql(
        `INSERT INTO application_details(application_id,attempt,resume_artifact_json,profile_digest)
         VALUES (10,2,?,'digest'),(20,1,?,'digest')`,
      )
      .run(
        JSON.stringify({
          id: "art-job2-match",
          jobId: "1",
          source: "tailored_export",
          exportArtifactId: "exp-match",
          fileName: "shared-name.pdf",
          filePath: deadJob2,
          sha256: job2Sha,
          approvedAt: null,
        }),
        JSON.stringify({
          id: "art-missing",
          jobId: "3",
          source: "tailored_export",
          exportArtifactId: "exp-missing",
          fileName: "shared-name.pdf",
          filePath: deadMissing,
          sha256: missingSha,
          approvedAt: null,
        }),
      );
    seed
      .sql(
        `INSERT INTO application_resume_archive(application_id,attempt,resume_artifact_json)
         VALUES (10,1,?)`,
      )
      .run(
        JSON.stringify({
          id: "art-archive-mismatch",
          jobId: "1",
          source: "tailored_export",
          fileName: "shared-name.pdf",
          filePath: deadMissing,
          sha256: missingSha,
          approvedAt: null,
        }),
      );
    seed.close();
    stores.pop();

    const reopened = openJobStore(dbPath);
    stores.push(reopened);
    const resumes = createResumeStore(reopened);
    const applications = createApplicationStore(reopened);

    // Job 1 matches generated/shared-name.pdf; Job 2 skips generated/ and matches exports/shared-name.pdf;
    // Job 3 has a non-matching sha256 so it MUST NOT cross-wire to either file.
    expect(resumes.get(1)?.pdfPath).toBe(generatedShared);
    expect(resumes.get(2)?.pdfPath).toBe(exportedJob2);
    expect(resumes.get(3)?.pdfPath).toBe(deadMissing);

    // application_details & applicationResumeFile honor sha256.
    expect(applications.getResumeArtifact(10, 2)?.filePath).toBe(exportedJob2);
    expect(resumes.applicationResumeFile("exp-match")?.path).toBe(exportedJob2);
    expect(applications.getResumeArtifact(20, 1)?.filePath).toBe(deadMissing);
    expect(resumes.applicationResumeFile("exp-missing")?.path).toBe(
      deadMissing,
    );
    // application_resume_archive with mismatched sha256 stays untouched.
    expect(applications.getResumeArtifact(10, 1)?.filePath).toBe(deadMissing);

    // approve and rememberPdfHash also honor sha256 on fallback paths.
    reopened
      .sql(
        `INSERT INTO jobs(id,stage,stage_at,title,company,location,found_at,seen_at,source_label,url)
         VALUES (4,'shortlisted',100,'Role 4','Acme','Remote',1,1,'Board','https://synthetic.test/jobs/4'),
                (5,'resume',100,'Role 5','Acme','Remote',1,1,'Board','https://synthetic.test/jobs/5')`,
      )
      .run();
    reopened
      .sql(
        `INSERT INTO resumes(job_id,level,state,updated_at,approved_at,pdf_path)
         VALUES (4,'tailored','ready',200,NULL,NULL),
                (5,'tailored','ready',200,200,?)`,
      )
      .run(deadJob2);

    const approvedMismatch = resumes.approve(4, deadMissing, missingSha);
    expect(approvedMismatch.pdfPath).toBe(deadMissing);

    resumes.rememberPdfHash(5, job2Sha);
    expect(resumes.get(5)?.pdfPath).toBe(exportedJob2);
  });

  it("enforces sha256 on relative and structured profile paths and fails closed on malformed digests", () => {
    const profileDir = createTempProfileDir("nestor-sha-structured-");
    const wrongBytes = "%PDF-1.4 wrong-structured-file\n";
    const rightBytes = "%PDF-1.4 right-structured-file\n";
    const rightSha = sha256(rightBytes);

    const structuredRel = "documents/resumes/generated/job-1.pdf";
    const structuredAbs = writeProfileFile(
      profileDir,
      structuredRel,
      wrongBytes,
    );
    const foreignStructured =
      "/Users/old/profile/documents/resumes/generated/job-1.pdf";
    const deadUnstructured = "/tmp/old-run/job-1.pdf";

    // Relative path with mismatched sha256 must NOT return the wrong file.
    expect(
      rebaseProfileDocumentPath(structuredRel, profileDir, {
        sha256: rightSha,
      }),
    ).toBe(structuredRel);

    // Relocated absolute path with /documents/ marker and mismatched sha256 must NOT return the wrong file.
    expect(
      rebaseResumePdfPath(foreignStructured, profileDir, {
        platform: "win32",
        sha256: rightSha,
      }),
    ).toBe(foreignStructured);

    // rebaseProfileResumeSourcePath also honors sha256 on structured & relative paths.
    expect(
      rebaseProfileResumeSourcePath(foreignStructured, profileDir, {
        platform: "win32",
        sha256: rightSha,
      }),
    ).toBe(foreignStructured);
    expect(
      rebaseProfileResumeSourcePath(structuredRel, profileDir, {
        sha256: rightSha,
      }),
    ).toBe(structuredRel);

    // Malformed non-empty digest fails closed instead of enabling same-name fallback.
    expect(
      rebaseResumePdfPath(deadUnstructured, profileDir, {
        platform: "win32",
        sha256: "corrupt",
      }),
    ).toBe(deadUnstructured);
    expect(
      rebaseProfileResumeSourcePath(deadUnstructured, profileDir, {
        platform: "win32",
        fileName: "job-1.pdf",
        sha256: "corrupt",
      }),
    ).toBe(deadUnstructured);
    expect(
      rebaseProfileDocumentPath(structuredRel, profileDir, {
        sha256: "corrupt",
      }),
    ).toBe(structuredRel);

    // Matching digest (including uppercase hex) still resolves cleanly.
    const wrongShaUpper = sha256(wrongBytes).toUpperCase();
    expect(
      rebaseResumePdfPath(foreignStructured, profileDir, {
        platform: "win32",
        sha256: wrongShaUpper,
      }),
    ).toBe(structuredAbs);
    expect(
      rebaseProfileResumeSourcePath(foreignStructured, profileDir, {
        platform: "win32",
        sha256: wrongShaUpper,
      }),
    ).toBe(structuredAbs);
  });

  it("honors asset sha256 for nested previous_json inside resume_changes across undoChange and undoLevel", () => {
    const profileDir = createTempProfileDir("nestor-sha-nested-undo-");
    const dbPath = path.join(profileDir, "job-finder.sqlite");
    const wrongBytes = "%PDF-1.4 wrong-same-name\n";
    const rightBytes = "%PDF-1.4 original-approved\n";
    const rightSha = sha256(rightBytes);

    // Same-name wrong PDF in documents/resumes/generated; right PDF not present.
    writeProfileFile(
      profileDir,
      "documents/resumes/generated/approved-prev.pdf",
      wrongBytes,
    );
    const deadOriginal = "/tmp/old-host/approved-prev.pdf";

    const seed = openJobStore(dbPath);
    stores.push(seed);
    seed
      .sql(
        `INSERT INTO jobs(id,stage,stage_at,title,company,location,found_at,seen_at,source_label,url)
         VALUES(1,'shortlisted',100,'Role','Acme','Remote',1,1,'Board','https://synthetic.test/jobs/1')`,
      )
      .run();
    const previousPayload = JSON.stringify({
      changeId: "lvl-1",
      level: "tailored",
      draft: null,
      approvedAt: 150,
      pdfPath: deadOriginal,
      afterStage: "shortlisted",
      afterStageAt: 100,
      afterMoveId: 0,
    });
    const beforePayload = JSON.stringify({
      job_id: 1,
      level: "aggressive",
      state: "ready",
      updated_at: 200,
      error: null,
      draft_json: null,
      previous_json: previousPayload,
      approved_at: null,
      pdf_path: null,
      pdf_sha256: null,
    });
    seed
      .sql(
        `INSERT INTO resumes(job_id,level,state,updated_at,draft_json,previous_json,approved_at,pdf_path)
         VALUES(1,'aggressive','ready',250,NULL,NULL,NULL,NULL)`,
      )
      .run();
    seed
      .sql(
        `INSERT INTO resume_pdf_assets(job_id,path,approved_at,sha256)
         VALUES(1,?,150,?)`,
      )
      .run(deadOriginal, rightSha);
    seed
      .sql(
        `INSERT INTO resume_changes(id,job_id,before_json,before_stage,before_stage_at,after_stage,after_stage_at,after_move_id,expected_updated_at)
         VALUES('chg-nested-1',1,?,'shortlisted',100,'shortlisted',100,0,250)`,
      )
      .run(beforePayload);
    seed.close();
    stores.pop();

    const reopened = openJobStore(dbPath);
    stores.push(reopened);
    const resumes = createResumeStore(reopened);

    // Startup rebase MUST NOT rewrite deadOriginal to the wrong same-name PDF.
    const undoneEdit = resumes.undoChange(1, "chg-nested-1");
    expect(undoneEdit.levelChangeId).toBe("lvl-1");

    const undoneLevel = resumes.undoLevel(1, "lvl-1");
    expect(undoneLevel.pdfPath).toBe(deadOriginal);
    expect(undoneLevel.pdfSha256).toBe(rightSha);
  });

  it("rebases companion docx.filePath in application_details and application_resume_archive and includes them in pdfPathsInUse and resumePathsByHash", () => {
    const profileDir = createTempProfileDir();
    const activePdfContent = "%PDF-1.4 active-pdf\n";
    const activeDocxContent = "PK\x03\x04active-docx";
    const archivedPdfContent = "%PDF-1.4 archived-pdf\n";
    const archivedDocxContent = "PK\x03\x04archived-docx";
    const activePdf = writeProfileFile(
      profileDir,
      "documents/resumes/applications/2001_u1/jamie-resume.pdf",
      activePdfContent,
    );
    const activeDocx = writeProfileFile(
      profileDir,
      "documents/resumes/applications/2001_u2/jamie-resume.docx",
      activeDocxContent,
    );
    const archivedPdf = writeProfileFile(
      profileDir,
      "documents/resumes/applications/2000_u1/jamie-v1.pdf",
      archivedPdfContent,
    );
    const archivedDocx = writeProfileFile(
      profileDir,
      "documents/resumes/applications/2000_u2/jamie-v1.docx",
      archivedDocxContent,
    );
    const activePdfSha = sha256(activePdfContent);
    const activeDocxSha = sha256(activeDocxContent);
    const archivedPdfSha = sha256(archivedPdfContent);
    const archivedDocxSha = sha256(archivedDocxContent);

    const dbPath = path.join(profileDir, "job-finder.sqlite");
    const seed = openJobStore(dbPath);
    stores.push(seed);
    const [jobId] = seed.saveFoundJobs({
      searchId: null,
      jobs: [
        {
          title: "Engineer",
          company: "Acme",
          location: "Remote",
          workModes: ["remote"],
          url: "https://jobs.example.test/1",
          applyUrl: null,
          sourceId: "board",
          sourceLabel: "Board",
          sourceJobId: "1",
          postedAt: null,
          salaryText: null,
          salaryMin: null,
          salaryMax: null,
          salaryCurrency: null,
          seniority: null,
          employmentType: null,
          summary: null,
          description: "Build systems.",
        },
      ],
    }).ids;
    seed
      .sql(
        `INSERT INTO applications(id,job_id,mode,state,attempt,queued_at,updated_at)
         VALUES(10,?,'autonomous_submit','submitted',2,1,2)`,
      )
      .run(jobId!);
    seed
      .sql(
        `INSERT INTO application_details(application_id,attempt,resume_artifact_json,profile_digest)
         VALUES(10,2,?,'digest')`,
      )
      .run(
        JSON.stringify({
          id: "resume_1_active",
          jobId: String(jobId!),
          source: "tailored_export",
          fileName: "jamie-resume.pdf",
          filePath:
            "C:\\Users\\jamie\\NestorLive\\documents\\resumes\\applications\\2001_u1\\jamie-resume.pdf",
          sha256: activePdfSha,
          docx: {
            fileName: "jamie-resume.docx",
            filePath:
              "C:\\Users\\jamie\\NestorLive\\documents\\resumes\\applications\\2001_u2\\jamie-resume.docx",
            sha256: activeDocxSha,
          },
          approvedAt: "2026-12-13T10:00:00.000Z",
        }),
      );
    seed
      .sql(
        `INSERT INTO application_resume_archive(application_id,attempt,resume_artifact_json)
         VALUES(10,1,?)`,
      )
      .run(
        JSON.stringify({
          id: "resume_1_archived",
          jobId: String(jobId!),
          source: "tailored_export",
          fileName: "jamie-v1.pdf",
          filePath:
            "/Users/old-mac/NestorLive/documents/resumes/applications/2000_u1/jamie-v1.pdf",
          sha256: archivedPdfSha,
          docx: {
            fileName: "jamie-v1.docx",
            filePath:
              "/Users/old-mac/NestorLive/documents/resumes/applications/2000_u2/jamie-v1.docx",
            sha256: archivedDocxSha,
          },
          approvedAt: "2026-12-13T09:00:00.000Z",
        }),
      );
    seed.close();
    stores.pop();

    const reopened = openJobStore(dbPath);
    stores.push(reopened);
    const applications = createApplicationStore(reopened);
    const resumes = createResumeStore(reopened);

    expect(applications.getResumeArtifact(10, 2)).toMatchObject({
      filePath: activePdf,
      docx: {
        fileName: "jamie-resume.docx",
        filePath: activeDocx,
        sha256: activeDocxSha,
      },
    });
    expect(applications.getResumeArtifact(10, 1)).toMatchObject({
      filePath: archivedPdf,
      docx: {
        fileName: "jamie-v1.docx",
        filePath: archivedDocx,
        sha256: archivedDocxSha,
      },
    });

    const pathsInUse = resumes.pdfPathsInUse();
    expect(pathsInUse).toContain(activePdf);
    expect(pathsInUse).toContain(activeDocx);
    expect(pathsInUse).toContain(archivedPdf);
    expect(pathsInUse).toContain(archivedDocx);

    expect(applications.resumePathsByHash(jobId!, activeDocxSha)).toEqual([
      activeDocx,
    ]);
    expect(applications.resumePathsByHash(jobId!, archivedDocxSha)).toEqual([
      archivedDocx,
    ]);
  });

  it.skipIf(process.platform === "win32")(
    "uses a verified copy of an unreadable original and protects both paths during cleanup",
    () => {
      const dir = createTempProfileDir();
      const loop = path.join(dir, "old-account");
      symlinkSync(loop, loop);
      const original = path.join(loop, "resume.pdf");
      const copy = writeProfileFile(
        dir,
        "documents/resumes/resume.pdf",
        "copy",
      );
      const batch = createRebasePathBatchContext(dir);
      const verified = { batch, sha256: sha256("copy") };
      expect(rebaseResumePdfPath(original, dir, verified)).toBe(copy);
      expect(rebaseProfileResumeSourcePath(original, dir, verified)).toBe(copy);
      expect(
        rebaseResumePdfPath(original, dir, { batch, sha256: sha256("other") }),
      ).toBe(original);
      expect(batch.incomplete).toBe(false);
      expect(rebaseResumePdfPath(original, dir, { batch })).toBe(original);
      expect(batch.incomplete).toBe(true);

      const store = openJobStore(path.join(dir, "job-finder.sqlite"));
      stores.push(store);
      const resumes = createResumeStore(store);
      store
        .sql(
          `INSERT INTO jobs(id,stage,stage_at,title,company,location,found_at,seen_at,source_label,url)
        VALUES(1,'resume',100,'Role','Acme','Remote',1,1,'Board','https://example.test/job')`,
        )
        .run();
      store
        .sql(
          `INSERT INTO resumes(job_id,level,state,updated_at,approved_at,pdf_path)
        VALUES(1,'tailored','ready',200,200,?)`,
        )
        .run(original);
      expect(new Set(resumes.pdfPathsInUse())).toEqual(
        new Set([original, copy]),
      );
      store
        .sql(
          "INSERT INTO resume_pdf_assets(job_id,path,approved_at,sha256) VALUES(1,?,200,?)",
        )
        .run(original, verified.sha256);
      expect(new Set(resumes.pdfPathsInUse())).toEqual(
        new Set([original, copy]),
      );
      store.sql("UPDATE resume_pdf_assets SET sha256='broken'").run();
      expect(new Set(resumes.pdfPathsInUse())).toEqual(
        new Set([original, copy]),
      );
    },
  );

  it("rechecks a no-SHA fallback after deletion or symlink replacement", () => {
    const dir = createTempProfileDir();
    const original = path.join(dir, "old", "resume.pdf");
    const file = writeProfileFile(dir, "documents/resumes/resume.pdf", "copy");
    const batch = createRebasePathBatchContext(dir);
    expect(rebaseResumePdfPath(original, dir, { batch })).toBe(file);
    rmSync(file);
    expect(rebaseResumePdfPath(original, dir, { batch })).toBe(original);
    expect(batch.incomplete).toBe(true);
    if (process.platform === "win32") return;

    const sourceBatch = createRebasePathBatchContext(dir);
    const resolveSource = () =>
      rebaseProfileResumeSourcePath(original, dir, { batch: sourceBatch });
    writeFileSync(file, "copy");
    expect(resolveSource()).toBe(file);
    rmSync(file);
    symlinkSync(writeProfileFile(dir, "private/other.pdf", "other"), file);
    expect(resolveSource()).toBe(original);
    expect(sourceBatch.incomplete).toBe(true);
  });

  it("rechecks a batch SHA match after an edit, deletion or symlink replacement", () => {
    const dir = createTempProfileDir();
    const file = writeProfileFile(
      dir,
      "documents/resumes/copy.pdf",
      "original",
    );
    const original = "/tmp/old-profile/unrelated.pdf";
    const batch = createRebasePathBatchContext(dir);
    const resolve = () =>
      rebaseResumePdfPath(original, dir, {
        batch,
        sha256: sha256("original"),
      });
    expect(resolve()).toBe(file);
    writeFileSync(file, "modified-content");
    expect(resolve()).toBe(original);
    writeFileSync(file, "original");
    expect(resolve()).toBe(file);
    rmSync(file);
    expect(resolve()).toBe(original);
    if (process.platform === "win32") return;
    writeFileSync(file, "original");
    expect(resolve()).toBe(file);
    rmSync(file);
    const target = writeProfileFile(dir, "private/inside.pdf", "original");
    symlinkSync(target, file);
    expect(resolve()).toBe(original);
  });

  it.skipIf(process.platform === "win32")(
    "retries an unreadable fallback directory before stamping relocation complete",
    () => {
      const dir = createTempProfileDir();
      const store = openJobStore(path.join(dir, "job-finder.sqlite"));
      stores.push(store);
      createProfileWorkspace(store).profile.read();
      const original = "/tmp/old-profile/unrelated.pdf";
      store
        .sql(
          "UPDATE profile_resume_source SET storage_path=?, sha256=? WHERE id=1",
        )
        .run(original, sha256("original"));
      const stamp = () =>
        store
          .sql(
            "SELECT value FROM job_store_maintenance_meta WHERE key='rebased_data_dir'",
          )
          .get()?.value;
      const stored = () =>
        store
          .sql("SELECT storage_path FROM profile_resume_source WHERE id=1")
          .get()?.storage_path;
      // A symlink loop gives a real ELOOP even when tests run as root.
      const folder = path.join(dir, "documents");
      symlinkSync(folder, folder);
      rebaseStoredDocumentPaths(store);
      expect(stored()).toBe(original);
      expect(stamp()).toBeUndefined();
      rmSync(folder);
      const copy = writeProfileFile(
        dir,
        "documents/resumes/copy.pdf",
        "original",
      );
      rebaseStoredDocumentPaths(store);
      expect(stored()).toBe(copy);
      expect(stamp()).toBe(dir);
    },
  );

  it("rebases relocated and missing resume paths in O(N + M) without re-hashing fallback subdirs per row", () => {
    const profileDir = createTempProfileDir("nestor-profile-batch-rebase-");
    const dbPath = path.join(profileDir, "job-finder.sqlite");
    const pdfShas: string[] = [];
    const expectedPaths: string[] = [];
    for (let i = 0; i < 80; i += 1) {
      const content = `%PDF-1.4 batch-resume-${i}\n${String(i % 10).repeat(16 * 1024)}`;
      pdfShas.push(sha256(content));
      expectedPaths.push(
        writeProfileFile(
          profileDir,
          `documents/resumes/generated/gen-${String(i).padStart(3, "0")}.pdf`,
          content,
        ),
      );
    }

    const seed = openJobStore(dbPath);
    stores.push(seed);
    seed.transaction(() => {
      const insJob = seed.sql(
        `INSERT INTO jobs(id,stage,stage_at,title,company,location,found_at,seen_at,source_label,url)
         VALUES(?,'resume',100,?,'Acme','Remote',1,1,'Board',?)`,
      );
      const insRes = seed.sql(
        `INSERT INTO resumes(job_id,level,state,updated_at,approved_at,pdf_path)
         VALUES(?,'tailored','ready',200,200,?)`,
      );
      const insAsset = seed.sql(
        `INSERT INTO resume_pdf_assets(job_id,path,approved_at,sha256)
         VALUES(?,?,200,?)`,
      );
      for (let i = 0; i < 120; i += 1) {
        const jobId = i + 1;
        const deadPath = `/tmp/old-profile/unstructured-${i}.pdf`;
        const digest =
          i < 80
            ? pdfShas[i]!
            : sha256(Buffer.from(`missing-resume-${i}`, "utf8"));
        insJob.run(
          jobId,
          `Role ${jobId}`,
          `https://synthetic.test/jobs/${jobId}`,
        );
        insRes.run(jobId, deadPath);
        insAsset.run(jobId, deadPath, digest);
      }
    });
    seed.close();
    stores.pop();

    const reopened = openJobStore(dbPath);
    stores.push(reopened);
    const resumes = createResumeStore(reopened);
    const pathsInUse = new Set(resumes.pdfPathsInUse());

    for (let i = 0; i < 80; i += 1) {
      expect(resumes.get(i + 1)?.pdfPath).toBe(expectedPaths[i]);
      expect(pathsInUse.has(expectedPaths[i]!)).toBe(true);
    }
    for (let i = 80; i < 120; i += 1) {
      const deadPath = `/tmp/old-profile/unstructured-${i}.pdf`;
      expect(resumes.get(i + 1)?.pdfPath).toBe(deadPath);
      expect(pathsInUse.has(deadPath)).toBe(true);
    }
  });
});
