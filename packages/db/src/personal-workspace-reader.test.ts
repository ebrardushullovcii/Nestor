import { ResumeImportRunSchema } from "@nestor/contracts";
import { expect, it } from "vitest";

import { createProfileStore } from "./job-store/profile/profile-store";
import { createJobFinderRepository } from "./job-store/repository";
import { readPersonalWorkspaceState } from "./personal-workspace-reader";
import { openJobStore } from "./job-store/open-job-store";

it("reads the saved profile and starts empty", () => {
  const store = openJobStore(":memory:");
  try {
    expect(readPersonalWorkspaceState(store)).toMatchObject({
      profile: { headline: null, email: null },
      settings: { appearanceTheme: "system" },
      latestResumeImportRun: null,
    });
    createProfileStore(store).patch({ fields: { currentLocation: "Lisbon" } });
    const personal = readPersonalWorkspaceState(store);
    expect(personal.profile.currentLocation).toBe("Lisbon");
    expect(personal).not.toHaveProperty("savedJobs");
  } finally {
    store.close();
  }
});

it("reports the newest import, even when it read a different file than the saved resume", async () => {
  const store = openJobStore(":memory:");
  try {
    const repository = createJobFinderRepository(store);
    const profile = await repository.getProfile();
    const run = (id: string, sourceResumeId: string, startedAt: string) =>
      ResumeImportRunSchema.parse({
        id,
        sourceResumeId,
        sourceResumeFileName: `${id}.pdf`,
        status: id === "new_failed" ? "failed" : "review_ready",
        startedAt,
      });
    await repository.upsertResumeImportRun(
      run("old_done", profile.baseResume.id, "2026-10-01T09:00:00.000Z"),
    );
    // A new file failed to import, so the saved resume is still the old one.
    await repository.upsertResumeImportRun(
      run("new_failed", "resume_new_file", "2026-10-02T09:00:00.000Z"),
    );
    expect(
      readPersonalWorkspaceState(store).latestResumeImportRun,
    ).toMatchObject({ id: "new_failed", status: "failed" });
  } finally {
    store.close();
  }
});

it("keeps the working resume's import current when a newer file was rejected as not a resume", async () => {
  const store = openJobStore(":memory:");
  try {
    const repository = createJobFinderRepository(store);
    const run = (
      id: string,
      sourceResumeId: string,
      startedAt: string,
      failed = false,
    ) =>
      ResumeImportRunSchema.parse({
        id,
        sourceResumeId,
        sourceResumeFileName: `${id}.pdf`,
        status: failed ? "failed" : "review_ready",
        failureKind: failed ? "invalid_document" : null,
        startedAt,
      });
    const fresh = await repository.getProfile();
    await repository.upsertResumeImportRun(
      run("rejected_first", "resume_grocery", "2026-10-01T09:00:00.000Z", true),
    );
    // A first file the model rejected is still the import setup reports.
    expect(
      readPersonalWorkspaceState(store).latestResumeImportRun,
    ).toMatchObject({ id: "rejected_first", failureKind: "invalid_document" });

    await repository.saveProfile({
      ...fresh,
      baseResume: {
        ...fresh.baseResume,
        id: "resume_working",
        fileName: "working.pdf",
        storagePath: "/tmp/working.pdf",
        textContent: "Alex Example",
        extractionStatus: "ready",
      },
    });
    await repository.upsertResumeImportRun(
      run("working_done", "resume_working", "2026-10-02T09:00:00.000Z"),
    );
    await repository.upsertResumeImportRun(
      run("rejected_new", "resume_grocery_2", "2026-10-03T09:00:00.000Z", true),
    );
    // A rejected replacement never became the resume; its import stays current.
    expect(
      readPersonalWorkspaceState(store).latestResumeImportRun,
    ).toMatchObject({ id: "working_done", status: "review_ready" });
  } finally {
    store.close();
  }
});
