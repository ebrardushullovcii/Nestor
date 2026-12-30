import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

/**
 * Verifies the desktop Resume Editor end-to-end in an isolated Electron session:
 *   1. Seeds an isolated synthetic profile, shortlisted job, and ready Light
 *      resume draft (including an added skill "GraphQL" mentioned in text).
 *   2. Exercises add/delete entry and add/delete bullets (entry & section).
 *   3. Exercises section reorder, section add/delete (when mounted), and
 *      Undo / Redo buttons.
 *   4. Exercises skill-mention removal from the Changes panel + dialog.
 *   5. Exercises real PDF export (checking %PDF- magic bytes on disk).
 *   6. Approves the edited resume, restarts Electron completely (`qa.restart`),
 *      and verifies all edits and approval persisted in SQLite and UI.
 *
 * Run with:
 *   pnpm --filter @nestor/desktop qa --script apps/desktop/scripts/agent-qa/verify-resume-editor.mjs
 */

async function pollUntil(fn, { timeoutMs = 15_000, intervalMs = 200, label = "condition" } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (true) {
    const result = await fn();
    if (result !== null && result !== undefined && result !== false) {
      return result;
    }
    if (Date.now() >= deadline) {
      throw new Error(`Timed out after ${timeoutMs}ms waiting for ${label}`);
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

async function waitForAutosave(page) {
  await pollUntil(
    async () => {
      const status = await page
        .locator("[data-resume-save-status]")
        .first()
        .textContent()
        .catch(() => "");
      return (status ?? "").trim() === "" ? true : null;
    },
    { timeoutMs: 12_000, intervalMs: 250, label: "resume autosave to settle" },
  );
}

async function readResume(page, jobId) {
  return page.evaluate(
    (id) => window.nestor.resumes.run("get_resume", { jobId: id }),
    jobId,
  );
}

async function seedIsolatedResumeWorkspace(qa) {
  const now = new Date().toISOString();
  const siteUrl = qa.sites?.url ?? "http://127.0.0.1:4173/";

  // Seed synthetic profile, goals, completed setup, and manual resume writing via typed preload bridges.
  await qa.page.evaluate(async (sourceUrl) => {
    await window.nestor.jobs.run("patch_profile", {
      fields: {
        firstName: "Sam",
        lastName: "Rivera",
        fullName: "Sam Rivera",
        email: "sam.rivera@example.test",
        phone: "+1 555 010 2026",
        headline: "Senior Product Engineer",
        summary: "Builds accessible web applications and resilient APIs.",
        currentLocation: "Portland, OR",
        currentCity: "Portland",
        currentCountry: "United States",
        timeZone: "America/Los_Angeles",
        yearsExperience: 7,
        "workEligibility.requiresVisaSponsorship": false,
        "workEligibility.remoteEligible": true,
      },
      lists: {
        skills: ["TypeScript", "Node.js", "PostgreSQL"],
        "workEligibility.authorizedWorkCountries": ["United States"],
      },
    });
    await window.nestor.jobs.run("upsert_profile_record", {
      collection: "experiences",
      record: {
        id: "exp-northfield",
        companyName: "Northfield Systems",
        title: "Senior Engineer",
        employmentType: "Full-time",
        location: "Remote",
        workMode: ["remote"],
        startDate: "2022-01",
        endDate: null,
        isCurrent: true,
        isDraft: false,
        summary: "Led web platform engineering.",
        achievements: [
          "Shipped TypeScript and PostgreSQL services with automated checks.",
        ],
        skills: ["TypeScript", "Node.js", "PostgreSQL"],
      },
    });
    await window.nestor.jobs.run("patch_profile_goals", {
      lists: {
        targetRoles: ["Senior Product Engineer"],
        locations: ["Remote"],
        workModes: ["remote"],
      },
    });
    await window.nestor.jobs.run("add_sites", { text: sourceUrl });
    const setup = await window.nestor.profileWorkflow.run({ type: "read" });
    await window.nestor.profileWorkflow.run({
      type: "save_setup_state",
      state: {
        ...setup.state.profileSetupState,
        status: "completed",
        currentStep: "targeting",
        completedAt: new Date().toISOString(),
        reviewItems: [],
      },
    });
    await window.nestor.jobs.run("patch_settings", {
      fields: {
        writeResumesOnShortlist: false,
        collapseSideMenuWithAssistant: false,
      },
    });
  }, siteUrl);

  // Seed one isolated synthetic job + ready Light ResumeDraft directly in the isolated SQLite jobStore.
  const jobId = await qa.app.evaluate(
    async ({ app: electronApp }, input) => {
      const actual = electronApp.getPath("userData").replaceAll("\\", "/");
      const expected = input.userDataDir.replaceAll("\\", "/");
      if (actual !== expected || !/nestor-agent-qa-/u.test(actual)) {
        throw new Error(
          `Refusing resume smoke seed outside isolated userData: ${actual}`,
        );
      }
      const req = process
        .getBuiltinModule("node:module")
        .createRequire(process.execPath);
      const exportsList = Object.values(req.cache).flatMap((entry) =>
        Object.values(entry?.exports ?? {}),
      );
      const getJobStore = exportsList.find(
        (value) => typeof value === "function" && value.name === "getJobStore",
      );
      if (!getJobStore) throw new Error("Missing main boundary getJobStore");
      const store = getJobStore();
      const added = store.saveFoundJobs({
        searchId: "resume-editor-smoke",
        jobs: [
          {
            title: "Staff Product Engineer",
            company: "Northfield Labs",
            location: "Remote",
            workModes: ["remote"],
            url: `${input.siteUrl}board/jobs/1`,
            applyUrl: `${input.siteUrl}employer-a/apply/1`,
            sourceId: "resume-editor-smoke",
            sourceLabel: "Synthetic smoke fixture",
            sourceJobId: "1",
            postedAt: null,
            salaryText: null,
            salaryMin: null,
            salaryMax: null,
            salaryCurrency: null,
            seniority: null,
            employmentType: "Full-time",
            summary: "TypeScript platform engineering role.",
            description:
              "Build reliable TypeScript applications, APIs, and accessible interfaces.",
          },
        ],
      });
      const id = added.added[0];
      if (!id) throw new Error("Failed to seed synthetic shortlisted job");
      store.moveJobs({ selection: { ids: [id] }, to: "shortlisted" });
      const draft = {
        id: `draft-smoke-${id}`,
        jobId: String(id),
        status: "draft",
        templateId: "classic_ats",
        identity: {
          fullName: "Sam Rivera",
          headline: "Senior Product Engineer",
          location: "Portland, OR",
          email: "sam.rivera@example.test",
          phone: "+1 555 010 2026",
          portfolioUrl: null,
          linkedinUrl: null,
          githubUrl: null,
          personalWebsiteUrl: null,
          additionalLinks: [],
        },
        sections: [
          {
            id: "summary",
            kind: "summary",
            label: "Summary",
            text: "Builds accessible TypeScript applications and GraphQL APIs.",
            bullets: [],
            entries: [],
            origin: "ai_generated",
            locked: false,
            included: true,
            sortOrder: 0,
            entryOrderMode: "chronology",
            profileRecordId: null,
            sourceRefs: [],
            updatedAt: input.now,
          },
          {
            id: "skills",
            kind: "skills",
            label: "Skills",
            text: null,
            bullets: [
              {
                id: "skill_1",
                text: "TypeScript",
                origin: "imported",
                locked: false,
                included: true,
                sourceRefs: [],
                lastGeneratedContentHash: null,
                updatedAt: input.now,
              },
              {
                id: "skill_2",
                text: "Node.js",
                origin: "imported",
                locked: false,
                included: true,
                sourceRefs: [],
                lastGeneratedContentHash: null,
                updatedAt: input.now,
              },
              {
                id: "skill_3",
                text: "PostgreSQL",
                origin: "imported",
                locked: false,
                included: true,
                sourceRefs: [],
                lastGeneratedContentHash: null,
                updatedAt: input.now,
              },
              {
                id: "skill_4",
                text: "GraphQL",
                origin: "ai_generated",
                locked: false,
                included: true,
                sourceRefs: [],
                lastGeneratedContentHash: null,
                updatedAt: input.now,
              },
            ],
            entries: [],
            origin: "ai_generated",
            locked: false,
            included: true,
            sortOrder: 1,
            entryOrderMode: "chronology",
            profileRecordId: null,
            sourceRefs: [],
            updatedAt: input.now,
          },
          {
            id: "experience",
            kind: "experience",
            label: "Experience",
            text: null,
            bullets: [],
            entries: [
              {
                id: "entry_exp_1",
                entryType: "experience",
                title: "Senior Engineer",
                subtitle: "Northfield Systems",
                location: "Remote",
                dateRange: "2022 – Present",
                startDate: "2022-01",
                endDate: null,
                isCurrent: true,
                summary: null,
                bullets: [
                  {
                    id: "exp_bullet_1",
                    text: "Delivered TypeScript services and GraphQL gateways.",
                    origin: "ai_generated",
                    locked: false,
                    included: true,
                    sourceRefs: [],
                    lastGeneratedContentHash: null,
                    updatedAt: input.now,
                  },
                ],
                origin: "imported",
                locked: false,
                included: true,
                sortOrder: 0,
                profileRecordId: "exp-northfield",
                sourceRefs: [],
                updatedAt: input.now,
              },
            ],
            origin: "imported",
            locked: false,
            included: true,
            sortOrder: 2,
            entryOrderMode: "chronology",
            profileRecordId: null,
            sourceRefs: [],
            updatedAt: input.now,
          },
          {
            id: "projects",
            kind: "projects",
            label: "Projects",
            text: null,
            bullets: [],
            entries: [],
            origin: "imported",
            locked: false,
            included: true,
            sortOrder: 3,
            entryOrderMode: "chronology",
            profileRecordId: null,
            sourceRefs: [],
            updatedAt: input.now,
          },
        ],
        targetPageCount: 1,
        generationMethod: "deterministic",
        approvedAt: null,
        approvedExportId: null,
        staleReason: null,
        workHistoryReviewAcknowledgments: [],
        issueApprovals: [],
        createdAt: input.now,
        updatedAt: input.now,
      };
      store
        .sql(
          "INSERT OR REPLACE INTO resumes (job_id, level, state, updated_at, error, recoverable_read, posting_result_json, draft_json, previous_json, approved_at, pdf_path) VALUES (?, 'light', 'ready', ?, NULL, 0, NULL, ?, NULL, NULL, NULL)",
        )
        .run(id, Date.now(), JSON.stringify(draft));
      return id;
    },
    { userDataDir: qa.userDataDir, siteUrl, now },
  );

  return jobId;
}

export default async function verifyResumeEditor(qa) {
  const jobId = await seedIsolatedResumeWorkspace(qa);

  // Reload so the shell exits Guided setup cleanly.
  await qa.page.reload();
  await qa.page.locator("[data-job-finder-shell]").waitFor({ timeout: 20_000 });

  // Open Shortlisted and select the seeded job.
  await qa.page.getByRole("button", { name: /^Shortlisted/u }).first().click();
  await qa.page
    .locator("main:visible")
    .getByRole("heading", { name: "Shortlisted", exact: true })
    .first()
    .waitFor({ timeout: 15_000 });

  const row = qa.page.locator(`main:visible [data-list-row-id="${jobId}"]`).first();
  await row.waitFor({ state: "visible", timeout: 15_000 });
  await row.click();

  // Switch to Edit mode if the edit pane is not already visible side by side.
  const editPane = qa.page.locator('main:visible [data-resume-pane="edit"]');
  if (!(await editPane.isVisible().catch(() => false))) {
    const modeGroup = qa.page.getByRole("group", {
      name: "Read or edit the resume",
    });
    await modeGroup.getByRole("button", { name: "Edit", exact: true }).click();
  }
  await editPane.waitFor({ state: "visible", timeout: 15_000 });
  await qa.capture("01-resume-editor-open");

  // 1. Add/delete entry and add/delete entry & section bullets in Projects.
  const projectsToggle = editPane.locator('[data-resume-section-toggle="projects"]');
  await projectsToggle.waitFor({ state: "visible", timeout: 10_000 });
  if ((await projectsToggle.getAttribute("aria-expanded")) !== "true") {
    await projectsToggle.click();
  }

  const projectsSection = editPane.locator('[data-resume-editor-section="projects"]');
  await projectsSection.getByRole("button", { name: "Add entry" }).click();
  await projectsSection.getByLabel("Title", { exact: true }).fill("Release Tracker");
  await projectsSection.getByRole("button", { name: "Add entry bullet" }).click();
  await projectsSection
    .getByLabel("Entry bullet 1", { exact: true })
    .fill("Published an offline CLI for schema checks.");

  await waitForAutosave(qa.page);
  const afterEntryAdd = await readResume(qa.page, jobId);
  const savedProjects = afterEntryAdd.resume.draft.sections.find(
    (section) => section.id === "projects",
  );
  assert.equal(savedProjects?.entries.length, 1);
  assert.equal(savedProjects?.entries[0]?.title, "Release Tracker");
  assert.equal(
    savedProjects?.entries[0]?.bullets[0]?.text,
    "Published an offline CLI for schema checks.",
  );

  // Delete entry bullet, then delete entry.
  await projectsSection
    .getByRole("button", { name: "Delete entry bullet 1" })
    .click();
  await projectsSection
    .getByRole("button", { name: "Delete entry Release Tracker" })
    .click();

  // Add and delete a section-level bullet.
  await projectsSection
    .getByRole("button", { name: "Add section bullet" })
    .click();
  await projectsSection
    .getByLabel("Section bullet 1", { exact: true })
    .fill("Open-source portfolio available on request.");
  await waitForAutosave(qa.page);
  const afterSectionBullet = await readResume(qa.page, jobId);
  assert.equal(
    afterSectionBullet.resume.draft.sections.find((s) => s.id === "projects")
      ?.bullets[0]?.text,
    "Open-source portfolio available on request.",
  );
  await projectsSection.getByRole("button", { name: "Delete bullet 1" }).click();
  await waitForAutosave(qa.page);
  const afterBulletDelete = await readResume(qa.page, jobId);
  assert.deepEqual(
    afterBulletDelete.resume.draft.sections.find((s) => s.id === "projects")
      ?.entries,
    [],
  );
  assert.deepEqual(
    afterBulletDelete.resume.draft.sections.find((s) => s.id === "projects")
      ?.bullets,
    [],
  );
  await qa.capture("02-entry-and-bullet-verified");

  // 2. Section reorder + Undo/Redo.
  const undoButton = qa.page.getByRole("button", { name: "Undo resume edit" });
  const redoButton = qa.page.getByRole("button", { name: "Redo resume edit" });
  await editPane
    .getByRole("button", { name: "Move Projects section up" })
    .click();
  await waitForAutosave(qa.page);
  const afterReorder = await readResume(qa.page, jobId);
  assert.equal(afterReorder.resume.draft.sectionOrder, "manual");
  assert.deepEqual(
    afterReorder.resume.draft.sections.map((section) => section.id),
    ["summary", "skills", "projects", "experience"],
  );

  // Undo moves Projects back to the end; Redo puts it back before Experience.
  await undoButton.click();
  await waitForAutosave(qa.page);
  const afterUndoReorder = await readResume(qa.page, jobId);
  assert.deepEqual(
    afterUndoReorder.resume.draft.sections.map((section) => section.id),
    ["summary", "skills", "experience", "projects"],
  );

  await redoButton.click();
  await waitForAutosave(qa.page);
  const afterRedoReorder = await readResume(qa.page, jobId);
  assert.deepEqual(
    afterRedoReorder.resume.draft.sections.map((section) => section.id),
    ["summary", "skills", "projects", "experience"],
  );

  // 3. Section add / delete + Undo / Redo (verifies ResumeAddSectionControl + Delete section).
  const addSectionButton = editPane.getByRole("button", {
    name: "Add section",
    exact: true,
  });
  await addSectionButton.waitFor({ state: "visible", timeout: 10_000 });
  await addSectionButton.click();
  await editPane
    .getByLabel("Custom section title", { exact: true })
    .fill("Publications");
  await editPane
    .getByRole("button", { name: "Add custom section", exact: true })
    .click();
  await waitForAutosave(qa.page);
  const afterAddSection = await readResume(qa.page, jobId);
  assert.ok(
    afterAddSection.resume.draft.sections.some(
      (section) => section.label === "Publications",
    ),
    "Expected newly added custom section 'Publications' in saved draft",
  );

  await editPane
    .getByRole("button", { name: "Delete Publications section" })
    .click();
  await waitForAutosave(qa.page);
  const afterDeleteSection = await readResume(qa.page, jobId);
  assert.ok(
    !afterDeleteSection.resume.draft.sections.some(
      (section) => section.label === "Publications",
    ),
    "Expected deleted section 'Publications' to be removed from saved draft",
  );

  // Undo delete restores Publications; Redo removes it cleanly.
  await undoButton.click();
  await waitForAutosave(qa.page);
  const afterUndoDelete = await readResume(qa.page, jobId);
  assert.ok(
    afterUndoDelete.resume.draft.sections.some(
      (section) => section.label === "Publications",
    ),
    "Expected Undo to restore deleted section 'Publications'",
  );
  await redoButton.click();
  await waitForAutosave(qa.page);
  await qa.capture("03-section-reorder-add-delete-undo-redo");

  // 4. Skill-mention removal via Changes panel + SkillRemovalDialog.
  const viewModeGroup = qa.page.getByRole("group", {
    name: "Read or edit the resume",
  });
  await viewModeGroup.getByRole("button", { name: /^Changes/u }).click();
  const removeGraphqlChip = qa.page
    .locator("main:visible")
    .getByRole("button", { name: /^Remove (?:proposed )?skill GraphQL$/u })
    .first();
  await removeGraphqlChip.waitFor({ state: "visible", timeout: 10_000 });
  await removeGraphqlChip.click();

  const dialog = qa.page.getByRole("dialog", { name: "Remove GraphQL?" });
  await dialog.waitFor({ state: "visible", timeout: 10_000 });
  await dialog
    .getByRole("button", { name: "Remove mentions from editable text" })
    .click();
  await dialog.getByRole("button", { name: "Save changes" }).click();
  await dialog.waitFor({ state: "hidden", timeout: 10_000 });
  await waitForAutosave(qa.page);

  const afterSkillRemoval = await readResume(qa.page, jobId);
  const includedTextAfterRemoval = afterSkillRemoval.resume.draft.sections
    .filter((section) => section.included)
    .flatMap((section) => [
      section.text ?? "",
      ...section.bullets
        .filter((bullet) => bullet.included)
        .map((bullet) => bullet.text),
      ...section.entries
        .filter((entry) => entry.included)
        .flatMap((entry) => [
          entry.title,
          entry.subtitle ?? "",
          entry.summary ?? "",
          ...entry.bullets
            .filter((bullet) => bullet.included)
            .map((bullet) => bullet.text),
        ]),
    ])
    .join("\n");
  assert.ok(
    !/graphql/iu.test(includedTextAfterRemoval),
    `Expected GraphQL removed from included skills and mentions, found in: ${includedTextAfterRemoval}`,
  );
  await qa.capture("04-skill-mention-removed");

  // 5. PDF export (NESTOR_ENABLE_TEST_API=1 writes directly into <userData>/exports/).
  const exportsDir = path.join(qa.userDataDir, "exports");
  const beforeExports = new Set(await readdir(exportsDir).catch(() => []));
  await qa.page
    .locator("main:visible")
    .locator("[data-resume-export-menu]:visible")
    .click();
  await qa.page.getByRole("menuitem", { name: "Export PDF", exact: true }).click();

  const exportedPdfPath = await pollUntil(
    async () => {
      const files = await readdir(exportsDir).catch(() => []);
      const addedPdf = files.find(
        (name) =>
          name.toLowerCase().endsWith(".pdf") && !beforeExports.has(name),
      );
      return addedPdf ? path.join(exportsDir, addedPdf) : null;
    },
    { timeoutMs: 25_000, intervalMs: 300, label: "exported resume PDF file" },
  );
  const pdfBytes = await readFile(exportedPdfPath);
  assert.ok(
    pdfBytes.length > 500 &&
      pdfBytes.subarray(0, 5).toString("latin1") === "%PDF-",
    `Expected valid non-empty PDF at ${exportedPdfPath}, got ${pdfBytes.length} bytes`,
  );
  await qa.capture("05-pdf-exported");

  // 6. Approve the edited Light resume.
  const approvalMenu = qa.page.locator("[data-resume-approval-menu]:visible");
  if (await approvalMenu.isVisible()) {
    await approvalMenu.click();
    await qa.page.getByRole("menuitem", { name: /^Approve only/u }).click();
  } else {
    await qa.page.getByRole("button", { name: /^Approve Light$/u }).click();
  }
  const approvedBeforeRestart = await pollUntil(
    async () => {
      const view = await readResume(qa.page, jobId);
      return view?.resume?.approvedAt && view?.job?.stage === "resume"
        ? view
        : null;
    },
    { timeoutMs: 15_000, intervalMs: 300, label: "resume approval" },
  );
  assert.ok(approvedBeforeRestart.resume.approvedAt);
  await qa.capture("06-approved");

  // 7. Full Electron restart & persistence verification.
  await qa.restart();
  const afterRestart = await readResume(qa.page, jobId);
  assert.equal(afterRestart.job.stage, "resume");
  assert.ok(
    afterRestart.resume.approvedAt,
    "Expected resume approval to survive restart",
  );
  assert.equal(afterRestart.resume.draft.sectionOrder, "manual");
  assert.deepEqual(
    afterRestart.resume.draft.sections.map((section) => section.id),
    ["summary", "skills", "projects", "experience"],
  );
  const includedTextAfterRestart = afterRestart.resume.draft.sections
    .filter((section) => section.included)
    .flatMap((section) => [
      section.text ?? "",
      ...section.bullets
        .filter((bullet) => bullet.included)
        .map((bullet) => bullet.text),
      ...section.entries
        .filter((entry) => entry.included)
        .flatMap((entry) => [
          entry.title,
          entry.subtitle ?? "",
          entry.summary ?? "",
          ...entry.bullets
            .filter((bullet) => bullet.included)
            .map((bullet) => bullet.text),
        ]),
    ])
    .join("\n");
  assert.ok(
    !/graphql/iu.test(includedTextAfterRestart),
    "Expected removed skill and text mentions to stay removed after restart",
  );

  // Confirm Approved UI renders cleanly after restart.
  await qa.page.getByRole("button", { name: /^Shortlisted/u }).first().click();
  const approvedTab = qa.page
    .locator("main:visible")
    .getByRole("group", { name: "Which shortlisted jobs", exact: true })
    .getByRole("button", { name: /^Approved\b/u });
  await approvedTab.waitFor({ state: "visible", timeout: 15_000 });
  await approvedTab.click();
  await qa.page
    .locator(`main:visible [data-list-row-id="${jobId}"]`)
    .first()
    .waitFor({ state: "visible", timeout: 15_000 });
  await qa.capture("07-after-restart");

  console.log(
    `Resume Editor isolated Electron verification passed (jobId=${jobId}, exportedPdf=${exportedPdfPath}). Artifacts: ${qa.runDir}`,
  );
}
