import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ApplicationQuestionRecordSchema,
  ApplicationRecordSchema,
} from "@nestor/contracts";
import { createDocumentTestSeed } from "../../adapters/document-test-seed.test-support";
import { CandidateAssetLibrary } from "./candidate-asset-library";
import { ApplicationDocumentLibrary } from "./application-document-library";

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
