import {
  completeTailoredResumeDraft,
  createDeterministicJobFinderAiClient,
} from "@nestor/ai-providers";
import {
  JobDetailSchema,
  ResumeDraftSchema,
  ResumeTemplateDefinitionSchema,
} from "@nestor/contracts";
import { describe, expect, it, vi } from "vitest";

import { buildResumeRenderDocument } from "../internal/resume-workspace-helpers";
import { createSeed } from "../test-fixtures";
import { editResumeDraft } from "./edit-resume";
import { writeResume, type ResumeWriterDeps } from "./write-resume";

function makeAggressiveJob(seed: ReturnType<typeof createSeed>) {
  const posting = seed.savedJobs[0]!;
  return JobDetailSchema.parse({
    ...posting,
    id: 91,
    title: "Full-Stack TypeScript Engineer",
    company: "Harbor Synthetic Labs",
    description:
      "We need two years with Next.js, Express, NestJS, and GraphQL for customer dashboards and APIs.",
    url: posting.canonicalUrl,
    applyUrl: null,
    workModes: posting.workMode,
    stage: "shortlisted",
    stageChangedAt: posting.discoveredAt,
    stageNote: null,
    fitScore: 84,
    fitSummary: null,
    searchId: null,
    sourceLabel: "Employer",
    sourceCount: 1,
    seenAt: posting.discoveredAt,
    foundAt: posting.discoveredAt,
    seniority: null,
    employmentType: null,
    salary: null,
    facts: {
      keySkills: ["TypeScript", "Next.js", "Express", "NestJS", "GraphQL"],
      responsibilities: [
        "Build customer dashboards in Next.js and maintain NestJS/Express APIs.",
      ],
      minimumQualifications: [
        "2+ years with TypeScript, Next.js, Express, and NestJS.",
      ],
      preferredQualifications: ["Experience with GraphQL APIs."],
    },
    fit: null,
    sightings: [],
  });
}

describe("Aggressive structured skill review linkage and revision preservation", () => {
  it("links skills-only novel additions to exact skill bullet IDs, populates sources, and keeps recorded skills distinct", async () => {
    const seed = createSeed();
    seed.profile.headline = "TypeScript Software Engineer";
    seed.profile.summary =
      "TypeScript software engineer with 2 years building React applications and REST API integrations.";
    seed.profile.skills = ["TypeScript", "React", "REST APIs"];
    seed.profile.skillGroups.coreSkills = ["TypeScript", "React", "REST APIs"];
    const exp = seed.profile.experiences[0]!;
    exp.achievements = [
      "Built a customer dashboard in React and TypeScript.",
      "Integrated REST APIs and typed shared request schemas in TypeScript.",
    ];
    const job = makeAggressiveJob(seed);
    const template = ResumeTemplateDefinitionSchema.parse({
      id: seed.settings.resumeTemplateId,
      label: "Classic",
      description: "Classic layout",
      density: "balanced",
      applyEligible: true,
    });

    const deps: ResumeWriterDeps = {
      documentManager: {
        listResumeTemplates: () => [template],
        renderResumeArtifact: vi.fn(),
      },
      aiClient: {
        ...createDeterministicJobFinderAiClient(),
        createResumeDraft: (request) =>
          Promise.resolve(
            completeTailoredResumeDraft(
              {
                summary: {
                  text: "Full-Stack TypeScript Engineer with two years of TypeScript, Next.js, Express, and NestJS experience building customer dashboards.",
                  evidenceRefs: ["profile:summary"],
                  jobRef: "minimumQualifications:0",
                  inferred: true,
                  assumption:
                    "Proposed two years with Next.js, Express, and NestJS from your recorded two years of TypeScript work.",
                },
                experienceEntries: [
                  {
                    profileRecordId: exp.id,
                    bullets: [
                      {
                        text: "Built customer dashboards in TypeScript and Next.js backed by Express and NestJS endpoints.",
                        evidenceRefs: [`experience:${exp.id}:achievement:0`],
                        jobRef: "responsibilities:0",
                        inferred: true,
                        assumption:
                          "Proposed Next.js, Express, and NestJS delivery from your recorded React dashboard work.",
                        sourceAchievementIds: [
                          `experience:${exp.id}:achievement:0`,
                        ],
                      },
                      {
                        text: "Integrated REST APIs and typed shared request schemas in TypeScript.",
                        evidenceRefs: [`experience:${exp.id}:achievement:1`],
                        jobRef: "description",
                        inferred: false,
                        sourceAchievementIds: [
                          `experience:${exp.id}:achievement:1`,
                        ],
                      },
                    ],
                  },
                ],
                coreSkills: [
                  {
                    text: "Next.js",
                    evidenceRefs: ["profile:skills"],
                    jobRef: "keySkills:1",
                    inferred: true,
                    assumption:
                      "Proposed Next.js and NestJS from your recorded TypeScript and React work.",
                  },
                  {
                    text: "NestJS",
                    evidenceRefs: ["profile:skills"],
                    jobRef: "keySkills:3",
                    inferred: true,
                    assumption:
                      "Proposed Next.js and NestJS from your recorded TypeScript and React work.",
                  },
                  {
                    text: "GraphQL",
                    evidenceRefs: [`experience:${exp.id}:achievement:1`],
                    jobRef: "preferredQualifications:0",
                    inferred: true,
                    assumption:
                      "Proposed GraphQL from your recorded REST API and typed schema work.",
                  },
                  "TypeScript",
                  "React",
                ],
                additionalSkills: [
                  {
                    text: "Express",
                    evidenceRefs: ["profile:skills"],
                    jobRef: "keySkills:2",
                    inferred: true,
                    assumption:
                      "Proposed Express from your recorded TypeScript API work.",
                  },
                  "REST APIs",
                ],
              },
              request,
            ),
          ),
      },
    };

    const draft = ResumeDraftSchema.parse(
      await writeResume(deps, {
        ...seed,
        job,
        level: "aggressive",
      }),
    );

    const skillsSection = draft.sections.find(
      (section) => section.id === "section_skills",
    )!;
    const additionalSection = draft.sections.find(
      (section) => section.id === "section_additional_skills",
    )!;
    const graphqlBullet = skillsSection.bullets.find(
      (bullet) => bullet.text === "GraphQL",
    )!;
    const tsBullet = skillsSection.bullets.find(
      (bullet) => bullet.text === "TypeScript",
    )!;
    const expressBullet = additionalSection.bullets.find(
      (bullet) => bullet.text === "Express",
    )!;

    // Novel skills-only addition (GraphQL) and additional skill (Express) get exact bullet-ID linkage.
    expect(draft.writerReview?.lines).toContainEqual({
      fieldId: graphqlBullet.id,
      writtenText: "GraphQL",
      inferred: true,
      assumption:
        "Proposed GraphQL from your recorded REST API and typed schema work.",
      evidenceRefs: [`experience:${exp.id}:achievement:1`],
      jobRefs: ["preferredQualifications:0"],
    });
    expect(draft.writerReview?.lines).toContainEqual({
      fieldId: expressBullet.id,
      writtenText: "Express",
      inferred: true,
      assumption: "Proposed Express from your recorded TypeScript API work.",
      evidenceRefs: ["profile:skills"],
      jobRefs: ["keySkills:2"],
    });

    // Explicitly recorded plain skill (TypeScript) is not marked as an inferred proposal.
    expect(
      draft.writerReview?.lines.some((line) => line.fieldId === tsBullet.id),
    ).toBe(false);

    // Sources include both the Profile evidence and the Listing qualification for GraphQL.
    expect(draft.writerReview?.sources).toContainEqual(
      expect.objectContaining({
        id: "job:preferredQualifications:0",
        text: "Experience with GraphQL APIs.",
      }),
    );
    expect(draft.writerReview?.sources).toContainEqual(
      expect.objectContaining({
        id: `experience:${exp.id}:achievement:1`,
        text: "Integrated REST APIs and typed shared request schemas in TypeScript.",
      }),
    );

    // Review metadata never leaks into rendered resume output.
    const rendered = JSON.stringify(
      buildResumeRenderDocument(seed.profile, draft),
    );
    expect(rendered).not.toContain("Proposed GraphQL");
    expect(rendered).not.toContain("writerReview");

    // Manual draft edits preserve skill & prose writerReview intact.
    const manuallyEdited = editResumeDraft(draft, {
      jobId: job.id,
      expectedUpdatedAt: draft.updatedAt,
      sections: [
        {
          id: skillsSection.id,
          bullets: [{ id: graphqlBullet.id, fields: { included: false } }],
        },
      ],
    });
    expect(manuallyEdited.writerReview).toEqual(draft.writerReview);
  });

  it("preserves skill and prose inference notes through targeted revisions and honors explicit inferred:false removal", async () => {
    const seed = createSeed();
    seed.profile.summary =
      "TypeScript software engineer with 2 years building React applications.";
    seed.profile.skills = ["TypeScript", "React"];
    seed.profile.skillGroups.coreSkills = ["TypeScript", "React"];
    const job = makeAggressiveJob(seed);
    const template = ResumeTemplateDefinitionSchema.parse({
      id: seed.settings.resumeTemplateId,
      label: "Classic",
      description: "Classic layout",
      density: "balanced",
      applyEligible: true,
    });

    let call = 0;
    const deps: ResumeWriterDeps = {
      documentManager: {
        listResumeTemplates: () => [template],
        renderResumeArtifact: vi.fn(),
      },
      aiClient: {
        ...createDeterministicJobFinderAiClient(),
        createResumeDraft: (request) => {
          call += 1;
          if (call === 1) {
            return Promise.resolve(
              completeTailoredResumeDraft(
                {
                  summary: {
                    text: "Full-Stack TypeScript Engineer with two years of Next.js and Express experience.",
                    evidenceRefs: ["profile:summary"],
                    jobRef: "minimumQualifications:0",
                    inferred: true,
                    assumption:
                      "Proposed two years with Next.js and Express from your recorded two years of TypeScript work.",
                  },
                  coreSkills: [
                    {
                      text: "GraphQL",
                      evidenceRefs: ["profile:skills"],
                      jobRef: "keySkills:4",
                      inferred: true,
                      assumption:
                        "Proposed GraphQL from your recorded TypeScript API work.",
                    },
                    "TypeScript",
                  ],
                },
                request,
              ),
            );
          }
          if (call === 2) {
            // Partial citation revision: updates wording & evidenceRefs without
            // explicitly repeating inferred/assumption -> must preserve them.
            return Promise.resolve(
              completeTailoredResumeDraft(
                {
                  edits: [
                    {
                      fieldId: "section_summary:text",
                      text: "Full-Stack TypeScript Engineer with two years building Next.js and Express web apps.",
                      evidenceRefs: ["profile:summary"],
                    },
                  ],
                },
                request,
              ),
            );
          }
          // Explicit removal of proposed assumption: inferred:false clears assumption.
          return Promise.resolve(
            completeTailoredResumeDraft(
              {
                edits: [
                  {
                    fieldId: "section_summary:text",
                    text: "TypeScript software engineer with 2 years building React applications.",
                    evidenceRefs: ["profile:summary"],
                    inferred: false,
                  },
                ],
              },
              request,
            ),
          );
        },
      },
    };

    const initial = ResumeDraftSchema.parse(
      await writeResume(deps, { ...seed, job, level: "aggressive" }),
    );
    const graphqlId = initial.sections
      .find((s) => s.id === "section_skills")!
      .bullets.find((b) => b.text === "GraphQL")!.id;

    // Revision 1 (partial metadata): summary keeps inferred:true, assumption, and jobRefs; GraphQL skill note survives untouched.
    const revised = ResumeDraftSchema.parse(
      await writeResume(deps, {
        ...seed,
        job,
        level: "aggressive",
        currentDraft: initial,
        rewriteNote: "Tighten the summary slightly.",
      }),
    );
    expect(
      revised.writerReview?.lines.find(
        (line) => line.fieldId === "section_summary:text",
      ),
    ).toEqual({
      fieldId: "section_summary:text",
      writtenText:
        "Full-Stack TypeScript Engineer with two years building Next.js and Express web apps.",
      inferred: true,
      assumption:
        "Proposed two years with Next.js and Express from your recorded two years of TypeScript work.",
      evidenceRefs: ["profile:summary"],
      jobRefs: ["minimumQualifications:0"],
    });
    expect(
      revised.writerReview?.lines.find((line) => line.fieldId === graphqlId),
    ).toMatchObject({
      fieldId: graphqlId,
      writtenText: "GraphQL",
      inferred: true,
      assumption: "Proposed GraphQL from your recorded TypeScript API work.",
    });
    expect(revised.writerReview?.sources).toContainEqual(
      expect.objectContaining({
        id: "job:minimumQualifications:0",
      }),
    );

    // Revision 2 (explicit inferred:false): summary clears inferred & assumption; GraphQL skill proposal still preserved.
    const deEscalated = ResumeDraftSchema.parse(
      await writeResume(deps, {
        ...seed,
        job,
        level: "aggressive",
        currentDraft: revised,
        rewriteNote: "Remove Next.js and Express from the summary.",
      }),
    );
    expect(
      deEscalated.writerReview?.lines.find(
        (line) => line.fieldId === "section_summary:text",
      ),
    ).toEqual({
      fieldId: "section_summary:text",
      writtenText:
        "TypeScript software engineer with 2 years building React applications.",
      inferred: false,
      evidenceRefs: ["profile:summary"],
      jobRefs: ["minimumQualifications:0"],
    });
    expect(
      deEscalated.writerReview?.lines.find(
        (line) => line.fieldId === graphqlId,
      ),
    ).toMatchObject({
      fieldId: graphqlId,
      inferred: true,
      assumption: "Proposed GraphQL from your recorded TypeScript API work.",
    });
  });

  it("clears stale headline assumptions when revising back to the recorded Profile headline and refreshes them when revising to a different proposed headline", async () => {
    const seed = createSeed();
    seed.profile.headline = "Senior Software Engineer";
    const job = makeAggressiveJob(seed);
    const template = ResumeTemplateDefinitionSchema.parse({
      id: seed.settings.resumeTemplateId,
      label: "Classic",
      description: "Classic layout",
      density: "balanced",
      applyEligible: true,
    });

    let call = 0;
    const deps: ResumeWriterDeps = {
      documentManager: {
        listResumeTemplates: () => [template],
        renderResumeArtifact: vi.fn(),
      },
      aiClient: {
        ...createDeterministicJobFinderAiClient(),
        createResumeDraft: (request) => {
          call += 1;
          if (call === 1) {
            return Promise.resolve(
              completeTailoredResumeDraft(
                {
                  headline: {
                    text: "Full-Stack TypeScript Engineer",
                    evidenceRefs: ["profile:headline"],
                    jobRef: "description",
                    inferred: true,
                    assumption:
                      "Proposed Full-Stack TypeScript Engineer from the listing (recorded Profile headline: Senior Software Engineer).",
                  },
                  summary: {
                    text: "Full-Stack TypeScript Engineer with 2 years building web applications.",
                    evidenceRefs: ["profile:summary"],
                  },
                },
                request,
              ),
            );
          }
          if (call === 2) {
            return Promise.resolve(
              completeTailoredResumeDraft(
                {
                  edits: [
                    {
                      fieldId: "headline",
                      text: "Principal Frontend Engineer",
                      evidenceRefs: ["profile:headline"],
                    },
                  ],
                },
                request,
              ),
            );
          }
          return Promise.resolve(
            completeTailoredResumeDraft(
              {
                edits: [
                  {
                    fieldId: "headline",
                    text: "Senior Software Engineer",
                    evidenceRefs: ["profile:headline"],
                  },
                ],
              },
              request,
            ),
          );
        },
      },
    };

    const initial = ResumeDraftSchema.parse(
      await writeResume(deps, { ...seed, job, level: "aggressive" }),
    );
    const initialHeadline = initial.writerReview?.lines.find(
      (l) => l.fieldId === "headline",
    );
    expect(initialHeadline).toMatchObject({
      writtenText: "Full-Stack TypeScript Engineer",
      inferred: true,
    });
    expect(initialHeadline?.assumption).toContain(
      "Full-Stack TypeScript Engineer",
    );

    const revisedDifferent = ResumeDraftSchema.parse(
      await writeResume(deps, {
        ...seed,
        job,
        level: "aggressive",
        currentDraft: initial,
        rewriteNote: "Use Principal Frontend Engineer as the headline.",
      }),
    );
    const revisedHeadlineLine = revisedDifferent.writerReview?.lines.find(
      (l) => l.fieldId === "headline",
    );
    expect(revisedHeadlineLine).toMatchObject({
      writtenText: "Principal Frontend Engineer",
      inferred: true,
    });
    expect(revisedHeadlineLine?.assumption).toContain(
      "Principal Frontend Engineer",
    );
    expect(revisedHeadlineLine?.assumption).not.toContain(
      "Full-Stack TypeScript Engineer",
    );

    const revertedToProfile = ResumeDraftSchema.parse(
      await writeResume(deps, {
        ...seed,
        job,
        level: "aggressive",
        currentDraft: revisedDifferent,
        rewriteNote: "Revert headline to Senior Software Engineer.",
      }),
    );
    expect(
      revertedToProfile.writerReview?.lines.find(
        (l) => l.fieldId === "headline",
      ),
    ).toEqual({
      fieldId: "headline",
      writtenText: "Senior Software Engineer",
      inferred: false,
      evidenceRefs: ["profile:headline"],
      jobRefs: ["description"],
    });
  });

  it.each([true, false])("links a recorded current title to the actual job (writer supplied reference: %s)", async (linked) => {
    const seed = createSeed();
    seed.profile.headline = "Senior Software Engineer";
    seed.profile.experiences[0]!.title = "Principal Frontend Engineer";
    seed.profile.experiences[0]!.isCurrent = true;
    const job = makeAggressiveJob(seed);
    const template = ResumeTemplateDefinitionSchema.parse({
      id: seed.settings.resumeTemplateId,
      label: "Classic",
      description: "Classic layout",
      density: "balanced",
      applyEligible: true,
    });

    const deps: ResumeWriterDeps = {
      documentManager: {
        listResumeTemplates: () => [template],
        renderResumeArtifact: vi.fn(),
      },
      aiClient: {
        ...createDeterministicJobFinderAiClient(),
        createResumeDraft: (request) =>
          Promise.resolve(
            completeTailoredResumeDraft(
              {
                headline: {
                  text: "Principal Frontend Engineer",
                  evidenceRefs: linked ? [`experience:${seed.profile.experiences[0]!.id}:role`] : [],
                  inferred: false,
                },
                summary: {
                  text: "Principal Frontend Engineer leading React architecture.",
                  evidenceRefs: ["profile:summary"],
                  inferred: false,
                },
              },
              request,
            ),
          ),
      },
    };

    const tailored = ResumeDraftSchema.parse(
      await writeResume(deps, { ...seed, job, level: "tailored" }),
    );
    expect(
      tailored.writerReview?.lines.find((l) => l.fieldId === "headline"),
    ).toEqual({
      fieldId: "headline",
      writtenText: "Principal Frontend Engineer",
      inferred: false,
      evidenceRefs: [`experience:${seed.profile.experiences[0]!.id}:role`],
      jobRefs: [],
    });
  });
});
