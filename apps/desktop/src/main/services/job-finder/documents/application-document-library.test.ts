import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ApplicationQuestionRecordSchema,
  ApplicationRecordSchema,
  type JobCoverLetter,
} from "@nestor/contracts";
import { createDocumentTestSeed } from "../../../adapters/document-test-seed.test-support";
import { CandidateAssetLibrary } from "./candidate-asset-library";
import {
  ApplicationDocumentLibrary,
  JOB_COVER_LETTER_EDIT_KEPT,
} from "./application-document-library";

describe("ApplicationDocumentLibrary", () => {
  let temporaryDirectory: string;
  let library: ApplicationDocumentLibrary;

  beforeEach(async () => {
    temporaryDirectory = await mkdtemp(
      path.join(os.tmpdir(), "nestor-application-documents-"),
    );
    library = new ApplicationDocumentLibrary(
      path.join(temporaryDirectory, "documents"),
      new CandidateAssetLibrary(path.join(temporaryDirectory, "assets")),
      () => new Date("2026-08-10T10:00:00.000Z"),
    );
  });

  afterEach(async () => {
    await rm(temporaryDirectory, { recursive: true, force: true });
  });

  function createGrounding() {
    const state = createDocumentTestSeed();
    const job = state.savedJobs.find((entry) => entry.id === "job_ready");
    if (!job) throw new Error("Demo job is missing");
    const applicationRecord = ApplicationRecordSchema.parse({
      id: "application_1",
      jobId: job.id,
      title: job.title,
      company: job.company,
      status: "drafting",
      lastActionLabel: "Prepared application",
      nextActionLabel: "Review",
      lastUpdatedAt: "2026-08-10T09:00:00.000Z",
    });
    const question = ApplicationQuestionRecordSchema.parse({
      id: "question_cover_letter",
      runId: "run_1",
      jobId: job.id,
      resultId: "result_1",
      prompt: "Attach a cover letter",
      kind: "cover_letter",
      answerControlType: "file",
      detectedAt: "2026-08-10T09:00:00.000Z",
    });
    return { profile: state.profile, job, applicationRecord, question };
  }

  it("reads outside edits, rejects invalid data and recovers after deletion", async () => {
    const { job } = createGrounding();
    const root = path.join(temporaryDirectory, "documents");
    const file = path.join(root, "index.json");
    const read = () => library.getJobCoverLetter(job.id);
    expect(await read()).toBeNull();
    await expect(stat(root)).rejects.toMatchObject({ code: "ENOENT" });
    await library.saveJobCoverLetter({ job, text: "First version" });
    expect((await read())?.text).toBe("First version");
    const original = await readFile(file, "utf8");
    // Different byte lengths keep this independent of timestamp granularity.
    await writeFile(
      file,
      original.replace("First version", "Longer outside version"),
    );
    expect((await read())?.text).toBe("Longer outside version");
    await writeFile(file, "{");
    await expect(read()).rejects.toThrow("index is invalid");
    await writeFile(file, original);
    expect((await read())?.text).toBe("First version");
    await rm(file);
    expect(await read()).toBeNull();
    await library.saveJobCoverLetter({ job, text: "Recreated" });
    expect(await read()).toMatchObject({ text: "Recreated", revision: 1 });
  });

  it("keeps cached revisions private across reads, repeated approvals and writes", async () => {
    const grounding = createGrounding();
    const input = {
      kind: "cover_letter" as const,
      grounding,
      createDocumentId: "application_document_cached",
      writtenContent: "Exact wording",
    };
    const draft = await library.propose(input);
    (await library.propose(input)).job.title = "Outside edit";
    const approved = await library.approve(draft.id, 1);
    expect(approved.job.title).toBe(draft.job.title);
    const read = () => library.getApproved(draft.id, 1);
    (await read()).job.title = "Modified";
    (await library.approve(draft.id, 1)).content = "Modified";
    const latest = await library.getLatestApprovedCoverLetter(grounding.job.id);
    latest!.evidence.length = 0;
    const result = await library.list({
      jobId: grounding.job.id,
      applicationRecordId: grounding.applicationRecord.id,
    });
    result.documents[0]!.job.company = "Modified";
    expect(await read()).toEqual(approved);
    await library.recordExport(draft.id, 1);
    expect((await read()).status).toBe("exported");
  });

  it("selects the latest approved letter for this application, including after a new proposal", async () => {
    const grounding = createGrounding();
    const proposed = await library.propose({
      kind: "cover_letter",
      grounding,
      writtenContent: "The earlier letter.",
    });
    const edited = await library.edit(
      proposed.id,
      proposed.revision,
      "  My exact approved letter.\n",
    );
    const approved = await library.approve(edited.id, edited.revision);
    const newDraft = await library.propose({
      kind: "cover_letter",
      grounding,
      documentId: approved.id,
      expectedRevision: approved.revision,
      writtenContent: "Not approved.",
    });
    expect(
      await library.list({
        jobId: grounding.job.id,
        applicationRecordId: grounding.applicationRecord.id,
      }),
    ).toMatchObject({ documents: [newDraft], approvedRevisions: [approved] });
    expect(
      (
        await library.list({
          jobId: "another-job",
          applicationRecordId: grounding.applicationRecord.id,
        })
      ).approvedRevisions,
    ).toEqual([]);
    expect(
      (
        await library.list({
          jobId: grounding.job.id,
          applicationRecordId: "another-application",
        })
      ).approvedRevisions,
    ).toEqual([]);
    expect(
      await library.getLatestApprovedCoverLetter(
        grounding.job.id,
        grounding.applicationRecord.id,
      ),
    ).toMatchObject({ revision: 2, content: approved.content });
    expect(
      await library.getLatestApprovedCoverLetter(
        "another-job",
        grounding.applicationRecord.id,
      ),
    ).toBeNull();
  });

  it("saves the person's wording without requiring a profile or generating a draft", async () => {
    const { job, applicationRecord } = createGrounding();
    const original = await library.saveEditedCoverLetter({
      job,
      applicationRecord,
      text: "My first letter.",
    });
    expect(original).toMatchObject({
      authorship: "user_edited",
      status: "approved",
      revision: 1,
      evidence: [{ source: "user_edit" }],
      outputAsset: { kind: "cover_letter", sensitivity: "sensitive" },
    });
    const text = "Dear hiring team,\n\nMy revised letter.\n\nAlex";
    const updated = await library.saveEditedCoverLetter({
      job,
      applicationRecord,
      text: "  " + text + "\n",
    });
    expect(updated).toMatchObject({ id: original.id, revision: 2, content: text });
    expect(updated.evidenceDigest).not.toEqual(original.evidenceDigest);
    const reopened = new ApplicationDocumentLibrary(
      path.join(temporaryDirectory, "documents"),
      new CandidateAssetLibrary(path.join(temporaryDirectory, "assets")),
    );
    expect(await reopened.getLatestApprovedCoverLetter(job.id, applicationRecord.id)).toEqual(updated);
    expect(await reopened.list({ jobId: job.id, applicationRecordId: applicationRecord.id }))
      .toEqual({ documents: [updated], approvedRevisions: [] });
    await expect(
      reopened.saveEditedCoverLetter({
        job,
        applicationRecord: { id: applicationRecord.id, jobId: "another-job" },
        text: "Other job",
      }),
    ).rejects.toThrow(/does not belong/);
    expect(await reopened.getLatestApprovedCoverLetter(job.id, applicationRecord.id)).toEqual(updated);
  });

  it("makes the person's saved letter the one Apply reads next, over a letter the run wrote and approved earlier", async () => {
    const grounding = createGrounding();
    const proposed = await library.propose({
      kind: "cover_letter",
      grounding,
      writtenContent: "The letter the run wrote and put on the form.",
    });
    const runLetter = await library.approve(proposed.id, proposed.revision);
    expect(
      await library.getLatestApprovedCoverLetter(
        grounding.job.id,
        grounding.applicationRecord.id,
      ),
    ).toMatchObject({ content: runLetter.content });
    const text = "Dear team,\n\nThe letter I corrected after the fill.\n\nAlex";
    const edited = await library.saveEditedCoverLetter({
      job: grounding.job,
      applicationRecord: grounding.applicationRecord,
      text,
    });
    // Same document, a later revision: what the next Send or replay reads.
    expect(edited).toMatchObject({
      id: runLetter.id,
      revision: runLetter.revision + 1,
      content: text,
      authorship: "user_edited",
      status: "approved",
    });
    expect(
      await library.getLatestApprovedCoverLetter(
        grounding.job.id,
        grounding.applicationRecord.id,
      ),
    ).toEqual(edited);
    // Another job never sees this letter; a second application on the same job
    // keeps its own approved edit without overwriting the first application's.
    expect(
      await library.getLatestApprovedCoverLetter(
        "another-job",
        grounding.applicationRecord.id,
      ),
    ).toBeNull();
    const secondAppText = "Dear team,\n\nSecond attempt cover letter.\n\nAlex";
    const secondAppEdited = await library.saveEditedCoverLetter({
      job: grounding.job,
      applicationRecord: { id: "application_2", jobId: grounding.job.id },
      text: secondAppText,
    });
    expect(
      await library.getLatestApprovedCoverLetter(
        grounding.job.id,
        "application_2",
      ),
    ).toEqual(secondAppEdited);
    expect(
      await library.getLatestApprovedCoverLetter(
        grounding.job.id,
        grounding.applicationRecord.id,
      ),
    ).toEqual(edited);
  });

  describe("the job's own letter from Shortlisted, before any application exists", () => {
    const SHORTLISTED =
      "Dear Cedar team,\n\nThe letter I wrote in Shortlisted.\n\nAlex";

    it("is kept by job, read back as saved, and is the letter Apply reads for a new application", async () => {
      const { job } = createGrounding();
      expect(await library.getJobCoverLetter(job.id)).toBeNull();
      const saved = await library.saveJobCoverLetter({
        job,
        text: `  ${SHORTLISTED}\n`,
      });
      expect(saved).toEqual({
        text: SHORTLISTED,
        savedAt: "2026-08-10T10:00:00.000Z",
        authorship: "user_edited",
        revision: 1,
      });
      const reopened = new ApplicationDocumentLibrary(
        path.join(temporaryDirectory, "documents"),
        new CandidateAssetLibrary(path.join(temporaryDirectory, "assets")),
      );
      expect(await reopened.getJobCoverLetter(job.id)).toEqual(saved);
      // No application exists yet; Apply's first run reads this letter.
      expect(
        await reopened.getLatestApprovedCoverLetter(job.id, "application_1"),
      ).toMatchObject({
        content: SHORTLISTED,
        authorship: "user_edited",
        status: "approved",
        job: { jobId: job.id, applicationRecordId: null },
        evidence: [{ source: "user_edit", label: "Your edit in Shortlisted" }],
        outputAsset: { kind: "cover_letter", forJob: { jobId: job.id } },
      });
      expect(await reopened.getLatestApprovedCoverLetter(job.id)).toMatchObject(
        { content: SHORTLISTED },
      );
      expect(await reopened.getJobCoverLetter("another-job")).toBeNull();
      expect(
        await reopened.getLatestApprovedCoverLetter("another-job", "application_1"),
      ).toBeNull();
      // The job's letter never shows up as an application's own document.
      expect(
        await reopened.list({ jobId: job.id, applicationRecordId: "application_1" }),
      ).toEqual({ documents: [], approvedRevisions: [] });
    });

    it("yields to a later edit for this application, and still beats another application's letter", async () => {
      const { job, applicationRecord } = createGrounding();
      const otherApplication = await library.saveEditedCoverLetter({
        job,
        applicationRecord: { id: "application_2", jobId: job.id },
        text: "The letter edited for an earlier application.",
      });
      await library.saveJobCoverLetter({ job, text: SHORTLISTED });
      expect(
        await library.getLatestApprovedCoverLetter(job.id, applicationRecord.id),
      ).toMatchObject({ content: SHORTLISTED });
      const ownEdit = await library.saveEditedCoverLetter({
        job,
        applicationRecord,
        text: "The letter I corrected in Applications.",
      });
      expect(
        await library.getLatestApprovedCoverLetter(job.id, applicationRecord.id),
      ).toEqual(ownEdit);
      expect(
        await library.getLatestApprovedCoverLetter(job.id, "application_2"),
      ).toEqual(otherApplication);
      expect(
        await library.getLatestApprovedCoverLetter(job.id, "application_3"),
      ).toMatchObject({ content: SHORTLISTED });
      // The application's edit is its own document; the job's letter stays.
      expect(await library.getJobCoverLetter(job.id)).toMatchObject({
        text: SHORTLISTED,
        revision: 1,
      });
    });

    it("drafts with the writer it is given, keeps profile evidence, and the latest save or draft is the letter", async () => {
      const { job, profile } = createGrounding();
      const write = vi.fn(() =>
        Promise.resolve({ ok: true as const, text: "  Dear Cedar team, a draft.\n" }),
      );
      const drafted = await library.draftJobCoverLetter({ job, profile, write });
      expect(write).toHaveBeenCalledOnce();
      expect(drafted).toEqual({
        ok: true,
        letter: {
          text: "Dear Cedar team, a draft.",
          savedAt: "2026-08-10T10:00:00.000Z",
          authorship: "system_grounded",
          revision: 1,
        },
      });
      const stored = await library.getLatestApprovedCoverLetter(job.id, "application_1");
      expect(stored?.evidence.length).toBeGreaterThan(0);
      expect(stored?.evidence.every((entry) => entry.source !== "user_edit")).toBe(true);

      const edited = await library.saveJobCoverLetter({ job, text: SHORTLISTED });
      expect(edited).toMatchObject({ authorship: "user_edited", revision: 2 });
      expect(await library.getJobCoverLetter(job.id)).toEqual(edited);
      expect(
        await library.getLatestApprovedCoverLetter(job.id, "application_1"),
      ).toMatchObject({ id: stored?.id, content: SHORTLISTED });

      // Regenerate is the person's later decision: the new draft is the letter.
      const redrafted = await library.draftJobCoverLetter({
        job,
        profile,
        write: () => Promise.resolve({ ok: true, text: "A fresh draft." }),
      });
      expect(redrafted).toMatchObject({
        ok: true,
        letter: { text: "A fresh draft.", authorship: "system_grounded", revision: 3 },
      });
      expect(await library.getJobCoverLetter(job.id)).toMatchObject({
        text: "A fresh draft.",
      });
    });

    it("keeps the saved letter when the writer fails, and writes nothing from an empty profile", async () => {
      const { job, profile } = createGrounding();
      const saved = await library.saveJobCoverLetter({ job, text: SHORTLISTED });
      await expect(
        library.draftJobCoverLetter({
          job,
          profile,
          write: () =>
            Promise.resolve({ ok: false, reason: "The AI service is unavailable." }),
        }),
      ).resolves.toEqual({ ok: false, reason: "The AI service is unavailable." });
      expect(await library.getJobCoverLetter(job.id)).toEqual(saved);

      const write = vi.fn();
      await expect(
        library.draftJobCoverLetter({
          job,
          profile: {
            ...profile,
            summary: null,
            professionalSummary: {
              ...profile.professionalSummary,
              fullSummary: null,
              shortValueProposition: null,
            },
            proofBank: [],
            experiences: [],
            projects: [],
            skills: [],
          },
          write,
        }),
      ).rejects.toThrow(/Add an approved profile summary/);
      expect(write).not.toHaveBeenCalled();
      expect(await library.getJobCoverLetter(job.id)).toEqual(saved);
    });

    it("persists a Shortlisted draft when an experience exceeds 2,000 characters or has a long label", async () => {
      const { job, profile } = createGrounding();
      const longAchievements = Array.from(
        { length: 22 },
        (_, i) =>
          `Achievement ${i + 1}: Built and scaled distributed full-stack TypeScript and React systems across multi-region cloud infrastructure.`,
      );
      const longProfile = {
        ...profile,
        experiences: [
          {
            ...profile.experiences[0]!,
            id: "experience_long_career",
            title: "Senior Full-Stack Software Engineer ".repeat(6).trim(),
            companyName: "AutomatedPros Platform Engineering Group ".repeat(4).trim(),
            summary:
              "Led end-to-end architecture and delivery across core customer platforms.",
            achievements: longAchievements,
          },
        ],
      };

      const drafted = await library.draftJobCoverLetter({
        job,
        profile: longProfile,
        write: () =>
          Promise.resolve({ ok: true as const, text: "Drafted from long experience." }),
      });

      expect(drafted).toMatchObject({
        ok: true,
        letter: {
          text: "Drafted from long experience.",
          authorship: "system_grounded",
        },
      });
      const stored = await library.getJobCoverLetter(job.id);
      expect(stored?.text).toBe("Drafted from long experience.");
    });

    /** A library whose clock moves on with every reading, as real saves do. */
    function libraryWithClock() {
      let second = 0;
      return new ApplicationDocumentLibrary(
        path.join(temporaryDirectory, "documents"),
        new CandidateAssetLibrary(path.join(temporaryDirectory, "assets")),
        () => new Date(Date.UTC(2026, 7, 10, 10, 0, second++)),
      );
    }

    it("keeps the letter the person saves while a draft is still being written", async () => {
      const { job, profile } = createGrounding();
      let saved: JobCoverLetter | undefined;
      const drafted = await library.draftJobCoverLetter({
        job,
        profile,
        write: async () => {
          // The person saves their own words while the model still writes.
          saved = await library.saveJobCoverLetter({ job, text: SHORTLISTED });
          return { ok: true as const, text: "A draft that never saw the edit." };
        },
      });
      expect(drafted).toEqual({ ok: false, reason: JOB_COVER_LETTER_EDIT_KEPT });
      expect(saved).toMatchObject({ text: SHORTLISTED, authorship: "user_edited" });
      expect(await library.getJobCoverLetter(job.id)).toEqual(saved);
      expect(
        await library.getLatestApprovedCoverLetter(job.id, "application_1"),
      ).toMatchObject({ content: SHORTLISTED, authorship: "user_edited" });

      // A draft asked for after that save is the person's later choice.
      const redrafted = await library.draftJobCoverLetter({
        job,
        profile,
        write: () => Promise.resolve({ ok: true, text: "A fresh draft." }),
      });
      expect(redrafted).toMatchObject({
        ok: true,
        letter: { text: "A fresh draft.", authorship: "system_grounded", revision: 2 },
      });
    });

    it("still stores a draft when only another draft landed while it was written", async () => {
      const { job, profile } = createGrounding();
      const drafted = await library.draftJobCoverLetter({
        job,
        profile,
        write: async () => {
          await library.draftJobCoverLetter({
            job,
            profile,
            write: () => Promise.resolve({ ok: true, text: "An earlier draft." }),
          });
          return { ok: true as const, text: "The draft that finished last." };
        },
      });
      expect(drafted).toMatchObject({
        ok: true,
        letter: { text: "The draft that finished last.", revision: 2 },
      });
    });

    it("uses whichever letter the person saved last, in Shortlisted or for this application", async () => {
      const clocked = libraryWithClock();
      const { job, applicationRecord } = createGrounding();
      await clocked.saveEditedCoverLetter({
        job,
        applicationRecord,
        text: "The letter I corrected in Applications.",
      });
      // Shortlisted says its saved letter is used: a later save there wins
      // over the application's older edit.
      await clocked.saveJobCoverLetter({ job, text: SHORTLISTED });
      expect(
        await clocked.getLatestApprovedCoverLetter(job.id, applicationRecord.id),
      ).toMatchObject({
        content: SHORTLISTED,
        job: { applicationRecordId: null },
      });
      // And the other way round: a later edit for the application wins.
      const laterOwnEdit = await clocked.saveEditedCoverLetter({
        job,
        applicationRecord,
        text: "Corrected again for this application.",
      });
      expect(
        await clocked.getLatestApprovedCoverLetter(job.id, applicationRecord.id),
      ).toEqual(laterOwnEdit);
      // An application with no edit of its own reads the Shortlisted letter.
      expect(
        await clocked.getLatestApprovedCoverLetter(job.id, "application_2"),
      ).toMatchObject({ content: SHORTLISTED });
    });

    it("keeps the person's edit over a draft written later in the other place", async () => {
      const clocked = libraryWithClock();
      const grounding = createGrounding();
      const { job, applicationRecord, profile } = grounding;
      await clocked.saveJobCoverLetter({ job, text: SHORTLISTED });
      const proposed = await clocked.propose({
        kind: "cover_letter",
        grounding,
        writtenContent: "The letter the run wrote for this application.",
      });
      await clocked.approve(proposed.id, proposed.revision);
      expect(
        await clocked.getLatestApprovedCoverLetter(job.id, applicationRecord.id),
      ).toMatchObject({ content: SHORTLISTED });

      const ownEdit = await clocked.saveEditedCoverLetter({
        job,
        applicationRecord,
        text: "My letter for this application.",
      });
      await clocked.draftJobCoverLetter({
        job,
        profile,
        write: () => Promise.resolve({ ok: true, text: "A later Shortlisted draft." }),
      });
      expect(
        await clocked.getLatestApprovedCoverLetter(job.id, applicationRecord.id),
      ).toEqual(ownEdit);
      // With no edit anywhere for it, an application reads the job's draft.
      expect(
        await clocked.getLatestApprovedCoverLetter(job.id, "application_2"),
      ).toMatchObject({ content: "A later Shortlisted draft." });
    });
  });

  it("keeps a long application question with its document, clipped only past 20,000 characters", async () => {
    const base = createGrounding();
    const longPrompt =
      "Describe a cross-team project you led, what you owned, and the measurable result. "
        .repeat(60)
        .trim();
    expect(longPrompt.length).toBeGreaterThan(2_000);
    const proposed = await library.propose({
      kind: "short_response",
      grounding: { ...base, question: { ...base.question, prompt: longPrompt } },
      writtenContent: "My answer.",
    });
    expect(proposed.question?.prompt).toBe(longPrompt);

    const clipped = await library.propose({
      kind: "short_response",
      grounding: {
        ...base,
        question: { ...base.question, prompt: "x".repeat(25_000) },
      },
      writtenContent: "My answer.",
    });
    expect(clipped.question?.prompt).toHaveLength(20_000);
    expect(clipped.question?.prompt.endsWith("…")).toBe(true);
  });

  it("proposes only profile-backed text with exact job and question lineage", async () => {
    const base = createGrounding();
    const grounding = {
      ...base,
      job: {
        ...base.job,
        description: "Build reliable Kubernetes platform services.",
        keySkills: ["Kubernetes"],
      },
      profile: {
        ...base.profile,
        experiences: [
          {
            ...base.profile.experiences[0]!,
            id: "experience_relevant",
            summary: "Built reliable Kubernetes platform services.",
            achievements: [],
          },
          {
            ...base.profile.experiences[0]!,
            id: "experience_irrelevant",
            summary: "Organized regional catering events.",
            achievements: [],
          },
        ],
      },
    };
    const proposed = await library.propose({
      kind: "cover_letter",
      grounding,
    });

    expect(proposed.status).toBe("proposed");
    expect(proposed.question?.questionId).toBe("question_cover_letter");
    expect(proposed.job.jobId).toBe("job_ready");
    expect(proposed.evidence.length).toBeGreaterThan(0);
    expect(proposed.evidence).toHaveLength(3);
    expect(proposed.content).toContain(
      "I built reliable Kubernetes platform services.",
    );
    expect(proposed.content).not.toContain(
      "Organized regional catering events.",
    );
    expect(proposed.content.split(/\s+/).length).toBeLessThan(350);
    expect(new Set(proposed.evidence.map((entry) => entry.text)).size).toBe(
      proposed.evidence.length,
    );
    expect(proposed.content).not.toMatch(/submit|account creation/i);
  });

  it("composes concise first-person prose without repeating overlapping evidence", async () => {
    const base = createGrounding();
    const proposed = await library.propose({
      kind: "cover_letter",
      grounding: {
        ...base,
        profile: {
          ...base.profile,
          professionalSummary: {
            ...base.profile.professionalSummary,
            fullSummary:
              "Builds resilient workflows for design systems, workflow automation, and operations platforms.",
          },
          experiences: [
            {
              ...base.profile.experiences[0]!,
              summary: "Builds resilient workflow tools.",
              achievements: [
                "Led design-system rollout across core workflow surfaces.",
              ],
            },
          ],
          proofBank: [
            {
              ...base.profile.proofBank[0]!,
              claim:
                "Led a design-system rollout across core workflow surfaces used by design and operations teams.",
              heroMetric:
                "Adoption reached 80% of core product surfaces within two quarters.",
              supportingContext:
                "Worked across product, engineering, and operations to standardize interaction and content patterns.",
            },
          ],
        },
      },
    });

    expect(proposed.content).toContain(
      "I build resilient workflows for design systems, workflow automation, and operations platforms.",
    );
    expect(proposed.content).toContain(
      "I led a design-system rollout across core workflow surfaces used by design and operations teams.",
    );
    expect(proposed.content).not.toContain("Builds resilient workflow tools.");
    expect(proposed.content).not.toContain(
      "Led design-system rollout across core workflow surfaces.",
    );
    expect(proposed.content.match(/design-system rollout/gi)).toHaveLength(1);
    expect(proposed.evidence).toHaveLength(3);
    expect(proposed.requiresGroundingReview).toBe(false);
  });

  it("uses the same grounded first-person composition for short responses", async () => {
    const base = createGrounding();
    const proposed = await library.propose({
      kind: "short_response",
      grounding: {
        ...base,
        profile: {
          ...base.profile,
          professionalSummary: {
            ...base.profile.professionalSummary,
            fullSummary: "Builds reliable Kubernetes platform services.",
          },
          experiences: [
            {
              ...base.profile.experiences[0]!,
              summary: "Built reliable Kubernetes platform services.",
              achievements: [],
            },
          ],
        },
      },
    });

    expect(proposed.content).toMatch(
      /^I build reliable Kubernetes platform services\./,
    );
    expect(
      proposed.content.match(/Kubernetes platform services/gi),
    ).toHaveLength(1);
    expect(
      proposed.content.split(/[.!?]+/).filter(Boolean).length,
    ).toBeLessThanOrEqual(3);
    expect(proposed.content).not.toMatch(/Dear Hiring Team|Thank you/i);
    expect(proposed.evidence.length).toBeGreaterThan(0);
  });

  it("retains revision history and rejects stale approvals", async () => {
    const grounding = createGrounding();
    const first = await library.propose({ kind: "short_response", grounding });
    const second = await library.propose({
      kind: "short_response",
      documentId: first.id,
      expectedRevision: first.revision,
      grounding,
    });

    expect(second.revision).toBe(2);
    await expect(library.approve(first.id, first.revision)).rejects.toThrow(
      /changed after it was opened/i,
    );
    const listed = await library.list({
      jobId: grounding.job.id,
      applicationRecordId: grounding.applicationRecord.id,
    });
    expect(listed.documents).toEqual([second]);
  });

  it("stores a user edit as a new review-required CAS revision", async () => {
    const grounding = createGrounding();
    const proposed = await library.propose({ kind: "cover_letter", grounding });
    const edited = await library.edit(
      proposed.id,
      proposed.revision,
      "User-authored cover letter text.",
    );

    expect(edited).toMatchObject({
      revision: 2,
      content: "User-authored cover letter text.",
      authorship: "user_edited",
      requiresGroundingReview: true,
      status: "proposed",
    });
    expect(edited.evidence).toEqual(proposed.evidence);
    await expect(
      library.edit(proposed.id, proposed.revision, "Stale edit"),
    ).rejects.toThrow(/changed after it was opened/i);
  });

  it("approves an exact revision into the candidate asset library without retaining temp files", async () => {
    const grounding = createGrounding();
    const proposed = await library.propose({
      kind: "cover_letter",
      grounding,
    });
    const approved = await library.approve(proposed.id, proposed.revision);

    expect(approved.status).toBe("approved");
    expect(approved.outputAsset).toMatchObject({
      kind: "cover_letter",
      consentScope: "job_application_attachment",
      sensitivity: "sensitive",
    });
    const indexText = await readFile(
      path.join(temporaryDirectory, "documents", "index.json"),
      "utf8",
    );
    expect(indexText).not.toContain(temporaryDirectory);
  });

  it("classifies approved short responses as application responses", async () => {
    const grounding = createGrounding();
    const proposed = await library.propose({
      kind: "short_response",
      grounding,
    });
    const approved = await library.approve(proposed.id, proposed.revision);

    expect(approved.outputAsset?.kind).toBe("application_response");
  });

  it("preserves all role achievements and profile skills without 2-achievement or 12-skill caps (ADR 0079)", async () => {
    const base = createGrounding();
    const manyAchievements = [
      "Built onboarding portal for customers.",
      "Improved CI pipeline reliability.",
      "Migrated payment reconciliation jobs.",
      "Designed distributed GraphQL federation gateway for multi-region traffic.",
      "Reduced p99 search latency by 45% across production clusters.",
    ];
    const withManyAchievements = await library.propose({
      kind: "cover_letter",
      grounding: {
        ...base,
        job: {
          ...base.job,
          description:
            "Lead distributed GraphQL federation gateway architecture.",
          keySkills: ["GraphQL"],
        },
        profile: {
          ...base.profile,
          experiences: [
            {
              ...base.profile.experiences[0]!,
              id: "exp_full",
              summary: "Owned platform engineering.",
              achievements: manyAchievements,
            },
          ],
        },
      },
    });
    const expEvidence = withManyAchievements.evidence.find(
      (entry) => entry.id === "experience.exp_full",
    );
    expect(expEvidence?.text).toContain(manyAchievements[3]);
    expect(expEvidence?.text).toContain(manyAchievements[4]);

    const manySkills = Array.from(
      { length: 16 },
      (_, index) => `SkillItem${index + 1}`,
    );
    const skillsOnly = await library.propose({
      kind: "short_response",
      grounding: {
        ...base,
        profile: {
          ...base.profile,
          summary: null,
          professionalSummary: {
            ...base.profile.professionalSummary,
            fullSummary: null,
            shortValueProposition: null,
          },
          proofBank: [],
          experiences: [],
          projects: [],
          skills: manySkills,
        },
      },
    });
    const skillEvidence = skillsOnly.evidence.find(
      (entry) => entry.id === "profile.skills",
    );
    expect(skillEvidence?.text).toContain("SkillItem13");
    expect(skillEvidence?.text).toContain("SkillItem16");
  });

  it("labels proof-bank evidence with employer provenance or explicit unattributed status", async () => {
    const base = createGrounding();
    const attributed = await library.propose({
      kind: "short_response",
      grounding: {
        ...base,
        profile: {
          ...base.profile,
          experiences: [
            {
              ...base.profile.experiences[0]!,
              id: "exp_harbor",
              companyName: "Harbor Data L.L.C",
              title: "Database Consultant",
              achievements: [
                "Optimized SQL Server stored procedures, cutting query latency by 55%.",
              ],
            },
          ],
          proofBank: [
            {
              ...base.profile.proofBank[0]!,
              id: "proof_harbor",
              title: "Query optimization",
              claim:
                "Optimized SQL Server stored procedures, cutting query latency by 55%.",
              heroMetric: "55% faster queries",
              supportingContext: null,
              experienceId: "exp_harbor",
              employerName: "Harbor Data L.L.C",
              roleTitle: "Database Consultant",
            },
          ],
        },
      },
    });
    const proofEvidence = attributed.evidence.find(
      (entry) => entry.id === "proof.proof_harbor",
    );
    expect(proofEvidence?.label).toBe(
      "Query optimization (Harbor Data L.L.C — Database Consultant)",
    );

    const unattributed = await library.propose({
      kind: "short_response",
      grounding: {
        ...base,
        profile: {
          ...base.profile,
          experiences: [],
          projects: [],
          proofBank: [
            {
              ...base.profile.proofBank[0]!,
              id: "proof_unlinked",
              title: "Independent win",
              claim: "Published an open engineering guide for workflow teams.",
              heroMetric: null,
              supportingContext: null,
              experienceId: null,
              employerName: null,
              roleTitle: null,
              projectIds: [],
            },
          ],
        },
      },
    });
    const unlinkedEvidence = unattributed.evidence.find(
      (entry) => entry.id === "proof.proof_unlinked",
    );
    expect(unlinkedEvidence?.label).toBe(
      "Independent win (unattributed — no employer or project linked)",
    );
  });

  it("retains full evidence lineage on model-authored documents and emits zero self_limit_hit warnings (ADR 0079)", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const base = createGrounding();
      const richProfile = {
        ...base.profile,
        experiences: Array.from({ length: 6 }, (_, index) => ({
          ...base.profile.experiences[0]!,
          id: `exp_rich_${index}`,
          title: `Staff Engineer ${index}`,
          companyName: `Company ${index}`,
          summary: `Delivered platform workflow reliability milestone ${index}.`,
          achievements: [
            `Reduced latency by ${10 + index}% across service ${index}.`,
            `Launched automation pipeline ${index}.`,
          ],
        })),
      };

      const writtenProposal = await library.propose({
        kind: "cover_letter",
        writtenContent: "Custom model-authored cover letter grounded in profile.",
        grounding: {
          ...base,
          profile: richProfile,
        },
      });
      expect(writtenProposal.evidence.length).toBeGreaterThan(3);

      await library.propose({
        kind: "short_response",
        grounding: {
          ...base,
          profile: richProfile,
        },
      });

      const selfLimitLogs = warnSpy.mock.calls.filter(([line]) =>
        String(line).startsWith("[self_limit_hit]"),
      );
      expect(selfLimitLogs).toEqual([]);
    } finally {
      warnSpy.mockRestore();
    }
  });
});
