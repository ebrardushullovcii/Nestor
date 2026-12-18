import { describe, expect, test, vi } from "vitest";
import {
  AgentTaskNonRetryableProviderError,
  readAgentTaskState,
} from "@nestor/agent-runtime";
import {
  ResumeDraftSchema,
  ResumeImportFieldCandidateDraftSchema,
  CandidateExperienceSchema,
  CandidateProofBankEntrySchema,
  SourceIntelligenceArtifactSchema,
  type ResumeDraftPatch,
} from "@nestor/contracts";

import {
  buildWriterProfileOutline,
  mergeImportCandidateSets,
  runProfileCopilotAgentTask,
  runResumeEditAgentTask,
  runResumeGenerationAgentTask,
  runResumeImportStageAgentTask,
} from "./agent-capabilities";
import type {
  AgentCapableJobFinderAiClient,
  CreateResumeDraftInput,
} from "./shared";
import { ResumeProposalValidationError } from "./shared";
import {
  buildGroundedResumeRewriteModelPayload,
  buildResumeGenerationEvidenceCatalog,
} from "./resume-generation-grounding";
import { compactOpenAiCompatibleUserPayload } from "./openai-compatible-request-compaction";
import {
  createJobPosting,
  createPreferences,
  createProfile,
  createSettings,
} from "./test-fixtures";
import { createDeterministicJobFinderAiClient } from "./deterministic";
import { buildResumeRewriteProposalPrompt } from "./openai-compatible";

function createToolClient(
  replies: Array<{
    content?: string;
    toolCalls?: Array<{
      id: string;
      type: "function";
      function: { name: string; arguments: string };
    }>;
  }>,
  stop?: AbortController,
): AgentCapableJobFinderAiClient {
  const deterministic = createDeterministicJobFinderAiClient();
  let index = 0;
  return {
    ...deterministic,
    chatWithTools() {
      const reply = replies[index++];
      if (!reply) {
        if (!stop)
          throw new AgentTaskNonRetryableProviderError(
            "Scripted model has no reply left",
          );
        stop.abort();
      }
      return Promise.resolve(reply ?? { toolCalls: [] });
    },
  };
}

describe("tool-using AI capabilities", () => {
  const composeCall = (
    id: string,
    args: Record<string, unknown> = {
      proposal: { summary: "Builds reliable automation." },
    },
  ) => ({
    id,
    type: "function" as const,
    function: {
      name: "compose_resume_proposal",
      arguments: JSON.stringify(args),
    },
  });
  const cleanPreview = (templateId = "classic_ats") =>
    Promise.resolve({
      templateId,
      pageCount: 1,
      warnings: [],
      fileName: `preview-${templateId}.pdf`,
      requiredModelRepairs: [],
    });
  const flaggedSummaryRepair = {
    id: "issue_claim_grounding_summary",
    severity: "error" as const,
    category: "unsupported_claim" as const,
    sectionId: "summary",
    entryId: null,
    bulletId: null,
    message: "Saved evidence does not back this wording.",
    flaggedText: "Unsupported summary wording.",
  };
  const flaggedPreview = (personConfirmationCount = 0) =>
    Promise.resolve({
      templateId: "classic_ats",
      pageCount: 1,
      warnings: [],
      fileName: "preview.pdf",
      requiredModelRepairs: [flaggedSummaryRepair],
      personConfirmationCount,
    });
  const baseRequest = () => ({
    profile: createProfile(),
    searchPreferences: createPreferences(),
    settings: createSettings(),
    job: createJobPosting(),
    resumeText: "Saved base resume text",
  });

  test.each(["conservative", "balanced", "aggressive"] as const)(
    "%s repairs an empty proposal before rendering any file",
    async (tailoringMode) => {
      const renderPreview = vi.fn(() => cleanPreview());
      const client = createToolClient([
        { toolCalls: [composeCall("empty", { proposal: {} })] },
        { toolCalls: [composeCall("written")] },
      ]);
      const result = await runResumeGenerationAgentTask({
        client,
        substantivePrompt: "Write the resume.",
        request: {
          ...baseRequest(),
          searchPreferences: { ...createPreferences(), tailoringMode },
          renderPreview,
        },
      });
      expect(renderPreview).toHaveBeenCalledOnce();
      expect(result.summary).toBe("Builds reliable automation.");
    },
  );

  test.each(["conservative", "balanced", "aggressive"] as const)(
    "%s renders a project chosen from the full saved record",
    async (tailoringMode) => {
      const request = baseRequest();
      const project = {
        role: null,
        outcome: null,
        projectType: null,
        projectUrl: null,
        repositoryUrl: null,
        caseStudyUrl: null,
      };
      request.profile.projects = [
        {
          ...project,
          id: "admin-console",
          name: "Admin Console",
          summary: "Built a TypeScript dashboard.",
          skills: ["TypeScript"],
        },
        {
          ...project,
          id: "report-viewer",
          name: "Report Viewer",
          summary: "Built a TypeScript report viewer.",
          skills: ["TypeScript"],
        },
        {
          ...project,
          id: "field-notes",
          name: "Field Notes",
          summary: "Built an offline mobile notebook in Flutter.",
          skills: ["Flutter"],
        },
      ];
      request.job = {
        ...request.job,
        title: "Software Engineer",
        description: "Build offline mobile experiences with Flutter.",
        keySkills: ["TypeScript"],
        responsibilities: [],
        minimumQualifications: [],
      };
      const renderPreview = vi.fn<
        NonNullable<CreateResumeDraftInput["renderPreview"]>
      >(() => cleanPreview());
      const client = createToolClient([
        {
          toolCalls: [
            composeCall("projects", {
              proposal: {
                projectEntries: [
                  { profileRecordId: "admin-console", hidden: true },
                  {
                    profileRecordId: "field-notes",
                    hidden: false,
                    bullets: [
                      {
                        text: "Built an offline mobile notebook in Flutter.",
                        evidenceRefs: ["project:field-notes:summary"],
                      },
                    ],
                  },
                ],
              },
            }),
          ],
        },
      ]);
      const result = await runResumeGenerationAgentTask({
        client,
        substantivePrompt: "Write the resume.",
        request: {
          ...request,
          searchPreferences: { ...request.searchPreferences, tailoringMode },
          renderPreview,
        },
      });
      expect(renderPreview).toHaveBeenCalledOnce();
      expect(result.projectEntries).toEqual([
        expect.objectContaining({ profileRecordId: "report-viewer" }),
        expect.objectContaining({
          profileRecordId: "field-notes",
          name: "Field Notes",
          bullets: ["Built an offline mobile notebook in Flutter."],
        }),
      ]);
      expect(result.projectEntries).toEqual(
        renderPreview.mock.calls[0]?.[0].draft.projectEntries,
      );
    },
  );

  test("empty writer output followed by a provider failure produces no fallback file", async () => {
    const renderPreview = vi.fn(() => cleanPreview());
    await expect(
      runResumeGenerationAgentTask({
        client: createToolClient([
          { toolCalls: [composeCall("empty", { proposal: {} })] },
        ]),
        substantivePrompt: "Write the resume.",
        request: { ...baseRequest(), renderPreview },
      }),
    ).rejects.toThrow();
    expect(renderPreview).not.toHaveBeenCalled();
  });

  test("usable structured prose stays model-written with long text or incomplete reference metadata", async () => {
    const summary = "Complete model-written accomplishment context. ".repeat(
      30,
    );
    const client = createToolClient([
      {
        toolCalls: [
          composeCall("long_prose", {
            proposal: {
              summary: { text: summary, evidenceRefs: [], inferred: true },
            },
          }),
        ],
      },
    ]);
    const renderPreview = vi.fn(() => cleanPreview());
    const result = await runResumeGenerationAgentTask({
      client,
      substantivePrompt: "Write the resume.",
      request: { ...baseRequest(), renderPreview },
    });
    expect(renderPreview).toHaveBeenCalledOnce();
    expect(result.summary).toBe(summary.trim());
  });

  test("resume writing can repair more than three proposals without sharing a deadline with claim checks", async () => {
    let calls = 0;
    const renderPreview = vi.fn(
      (
        input: NonNullable<CreateResumeDraftInput["renderPreview"]> extends (
          input: infer T,
        ) => unknown
          ? T
          : never,
      ) => {
        expect(input).not.toHaveProperty("getRemainingBudgetMs");
        if (++calls < 6)
          throw new ResumeProposalValidationError("Repair the proposal", [
            { code: "repair", message: "Try the next correction", path: [] },
          ]);
        return cleanPreview();
      },
    );
    const client = createToolClient(
      Array.from({ length: 6 }, (_, index) => ({
        toolCalls: [composeCall(`repair_${index}`)],
      })),
    );
    const result = await runResumeGenerationAgentTask({
      client,
      substantivePrompt: "Write a resume",
      request: { ...baseRequest(), renderPreview },
    });
    expect(renderPreview).toHaveBeenCalledTimes(6);
    expect(result).toBeDefined();
  });

  test("a clean proposal is written, rendered and checked in one model call", async () => {
    let calls = 0;
    let offeredTools: string[] = [];
    let reasoningTask: string | undefined;
    const renderPreview = vi.fn(() => cleanPreview());
    const client: AgentCapableJobFinderAiClient = {
      ...createDeterministicJobFinderAiClient(),
      chatWithTools(_messages, tools, options) {
        calls += 1;
        offeredTools = tools.map((tool) => tool.function.name);
        reasoningTask = options?.reasoningTask;
        return Promise.resolve({
          toolCalls: [
            composeCall("compose", {
              proposal: {
                summary: {
                  text: "Builds reliable automation.",
                  evidenceRefs: ["profile:summary"],
                },
              },
            }),
          ],
        });
      },
    };

    const result = await runResumeGenerationAgentTask({
      client,
      substantivePrompt: "Balanced mode substantive resume instructions.",
      request: { ...baseRequest(), renderPreview },
    });

    expect(calls).toBe(1);
    // Writing has its own effort, separate from the rest of the agent loop.
    expect(reasoningTask).toBe("resume_writer");
    expect(renderPreview).toHaveBeenCalledTimes(1);
    expect(offeredTools).not.toContain("read_resume_generation_context");
    expect(offeredTools).not.toContain("inspect_completed_resume");
    expect(result.summary).toContain("Builds reliable automation");
    expect(result.fullText).toContain("Builds reliable automation");
  });

  test.each([0, 1, 2])(
    "a JSON-encoded proposal with %s extra closing braces is decoded and checked without another writer call",
    async (extraBraces) => {
      const proposal = {
        summary: {
          text: "Builds reliable automation.",
          evidenceRefs: ["profile:summary"],
        },
      };
      const chatWithTools = vi.fn(() =>
        Promise.resolve({
          toolCalls: [
            composeCall("encoded_proposal", {
              proposal: JSON.stringify(proposal) + "}".repeat(extraBraces),
            }),
          ],
        }),
      );
      const renderPreview = vi.fn<
        NonNullable<CreateResumeDraftInput["renderPreview"]>
      >(() => cleanPreview());
      const result = await runResumeGenerationAgentTask({
        client: { ...createDeterministicJobFinderAiClient(), chatWithTools },
        substantivePrompt: "Write a grounded resume.",
        request: { ...baseRequest(), renderPreview },
      });
      expect(chatWithTools).toHaveBeenCalledOnce();
      expect(renderPreview).toHaveBeenCalledOnce();
      expect(renderPreview.mock.calls[0]?.[0]).toMatchObject({
        draft: { summary: proposal.summary.text },
      });
      expect(result.summary).toBe(proposal.summary.text);
    },
  );

  test.each(["not JSON", "[]", "null", "42"])(
    "an encoded proposal must still be a JSON object (%s)",
    async (proposal) => {
      const stop = new AbortController();
      const renderPreview = vi.fn(() => cleanPreview());
      const client: AgentCapableJobFinderAiClient = {
        ...createDeterministicJobFinderAiClient(),
        chatWithTools: () => {
          stop.abort(new Error("Stopped"));
          return Promise.resolve({
            toolCalls: [composeCall("invalid_encoded_proposal", { proposal })],
          });
        },
      };
      await expect(
        runResumeGenerationAgentTask({
          client,
          substantivePrompt: "Write a grounded resume.",
          request: { ...baseRequest(), renderPreview, signal: stop.signal },
        }),
      ).rejects.toThrow();
      expect(renderPreview).not.toHaveBeenCalled();
    },
  );

  test("forwards same-route reasoning continuation through the resume model adapter", async () => {
    const continuation = {
      kind: "reasoning_content" as const,
      route: "test-model",
      text: "private synthetic reasoning",
    };
    let turns = 0;
    let renders = 0;
    const client: AgentCapableJobFinderAiClient = {
      ...createDeterministicJobFinderAiClient(),
      chatWithTools(messages) {
        if (++turns === 2)
          expect(
            messages.find((message) => message.role === "assistant"),
          ).toMatchObject({ continuation });
        return Promise.resolve({
          ...(turns === 1 ? { continuation } : {}),
          toolCalls: [composeCall(`compose_${turns}`)],
        });
      },
    };
    await runResumeGenerationAgentTask({
      client,
      substantivePrompt: "Write a grounded resume.",
      request: {
        ...baseRequest(),
        // A refused proposal is the one case the writer is asked again.
        renderPreview: () => {
          if (++renders === 1)
            throw new ResumeProposalValidationError(
              "The synthetic render refused this proposal.",
              [],
            );
          return cleanPreview();
        },
      },
    });
    expect(turns).toBe(2);
  });

  test("invalid translation output returns current field IDs for repair", async () => {
    const oldFields = [{ id: "old_summary", text: "Saved summary" }];
    const freshFields = [
      { id: "current_summary", text: "Current assembled summary" },
    ];
    const renderedTranslations: unknown[] = [];
    let turn = 0;
    let repairFeedbackSeen = false;
    const client: AgentCapableJobFinderAiClient = {
      ...createDeterministicJobFinderAiClient(),
      chatWithTools(messages) {
        turn += 1;
        if (turn === 2) {
          const payload = readAgentTaskState(messages) as {
            languageFieldChanges: unknown;
            lastCheck: {
              renderedCleanly: boolean;
              validationIssues: Array<{ code: string }>;
            };
          };
          expect(payload.languageFieldChanges).toEqual({
            upsert: freshFields,
            removedIds: [oldFields[0]!.id],
          });
          expect(payload.lastCheck.renderedCleanly).toBe(false);
          expect(payload.lastCheck.validationIssues).toEqual(
            expect.arrayContaining([
              expect.objectContaining({
                code: "resume_translation_unknown_field",
              }),
            ]),
          );
          repairFeedbackSeen = true;
        }
        return Promise.resolve({
          toolCalls: [
            composeCall(`compose_${turn}`, {
              proposal: {
                summary: "Builds reliable automation.",
                languagePresentation: {
                  language: "English",
                  translations: [
                    {
                      id: turn === 1 ? "stale_field" : "current_summary",
                      text: "Supported final summary",
                    },
                  ],
                },
              },
            }),
          ],
        });
      },
    };
    const result = await runResumeGenerationAgentTask({
      client,
      substantivePrompt: "Write a grounded resume in the requested language.",
      request: {
        ...baseRequest(),
        resumeText: "Selected base resume",
        language: "English",
        languageFields: oldFields,
        renderPreview({ draft }) {
          const translations = draft.languagePresentation!.translations;
          renderedTranslations.push(translations);
          if (translations[0]?.id === "stale_field") {
            throw new ResumeProposalValidationError(
              "The resume writer returned an unknown or repeated field.",
              [
                {
                  code: "resume_translation_unknown_field",
                  message:
                    "Unknown translation field 'stale_field'. Use current_summary once.",
                  path: ["languagePresentation", "translations", 0, "id"],
                },
              ],
              freshFields,
            );
          }
          return Promise.resolve({
            templateId: "classic_ats",
            pageCount: 1,
            warnings: [],
            fileName: "synthetic.pdf",
            requiredModelRepairs: [],
            languageFields: freshFields,
          });
        },
      },
    });
    expect(turn).toBe(2);
    expect(repairFeedbackSeen).toBe(true);
    expect(renderedTranslations).toHaveLength(2);
    expect(result.languagePresentation?.translations).toEqual([
      { id: "current_summary", text: "Supported final summary" },
    ]);
  });

  test("a proposal without display edits renders in one call when language metadata is omitted", async () => {
    const client = createToolClient([
      { toolCalls: [composeCall("summary_only")] },
    ]);
    const renderPreview = vi.fn(() => cleanPreview());
    const result = await runResumeGenerationAgentTask({
      client,
      substantivePrompt: "Write a grounded English resume.",
      request: {
        ...baseRequest(),
        resumeText: "Selected base resume",
        language: "English",
        renderPreview,
      },
    });
    expect(renderPreview).toHaveBeenCalledTimes(1);
    expect(result.summary).toBe("Builds reliable automation.");
    expect(result.languagePresentation).toBeUndefined();
  });

  test("malformed language metadata is repaired with a precise proposal path", async () => {
    let turn = 0;
    let repairPath: unknown;
    const client: AgentCapableJobFinderAiClient = {
      ...createDeterministicJobFinderAiClient(),
      chatWithTools(messages) {
        turn += 1;
        if (turn === 2) {
          const payload = readAgentTaskState(messages) as {
            lastCheck: { validationIssues: Array<{ path: unknown }> };
          };
          repairPath = payload.lastCheck.validationIssues[0]?.path;
        }
        return Promise.resolve({
          toolCalls: [
            composeCall(`compose_${turn}`, {
              proposal: {
                summary: "Builds reliable automation.",
                languagePresentation:
                  turn === 1
                    ? { language: "English" }
                    : { language: "English", translations: [] },
              },
            }),
          ],
        });
      },
    };
    const result = await runResumeGenerationAgentTask({
      client,
      substantivePrompt: "Write a grounded English resume.",
      request: {
        ...baseRequest(),
        resumeText: "Selected base resume",
        language: "English",
      },
    });
    expect(turn).toBe(2);
    expect(repairPath).toEqual([
      "proposal",
      "languagePresentation",
      "translations",
    ]);
    expect(result.languagePresentation).toEqual({
      language: "English",
      translations: [],
    });
  });

  test("a local renderer failure remains terminal rather than being treated as repairable writing", async () => {
    const client = createToolClient([
      { content: '{"summary":"Builds reliable automation."}' },
    ]);
    await expect(
      runResumeGenerationAgentTask({
        client,
        substantivePrompt: "Write a grounded resume.",
        request: {
          ...baseRequest(),
          resumeText: "Selected base resume",
          renderPreview() {
            throw new Error("Local PDF renderer unavailable.");
          },
        },
      }),
    ).rejects.toThrow("permanent_failure");
  });

  test("resume context keeps all candidate facts and listing details without search diagnostics", async () => {
    const profile = createProfile();
    profile.narrative.nextChapterSummary = "Saved next chapter context.";
    profile.narrative.motivationThemes = Array.from(
      { length: 40 },
      (_, index) => `Saved motivation ${index}.`,
    );
    profile.experiences = Array.from({ length: 10 }, (_, index) =>
      CandidateExperienceSchema.parse({
        id: `experience_${index}`,
        companyName: `Synthetic company ${index}`,
        title: "Software engineer",
        workMode: ["remote"],
        summary: `Saved role summary ${index}`,
        achievements: Array.from(
          { length: 24 },
          (_, bullet) => `Saved achievement ${index}:${bullet}`,
        ),
      }),
    );
    profile.proofBank = Array.from({ length: 12 }, (_, index) =>
      CandidateProofBankEntrySchema.parse({
        id: `proof_${index}`,
        title: `Evidence ${index}`,
        claim: `Candidate proof ${index}`,
        heroMetric: `${index + 1} supported improvements`,
      }),
    );
    const preferences = createPreferences();
    const request: CreateResumeDraftInput = {
      profile,
      searchPreferences: preferences,
      settings: createSettings(),
      resumeText: "Complete selected base resume",
      language: "English",
      languageFields: [{ id: "header", text: "Current language field" }],
      researchContext: {
        companyNotes: ["Company product context"],
        domainVocabulary: ["Workflow automation"],
        priorityThemes: ["Accessibility"],
      },
      job: {
        ...createJobPosting(),
        description:
          "Full listing introduction.\n\n" +
          "Build accessible product workflows. ".repeat(400) +
          "\n\nMiddle requirement: Dutch C1.\n\n" +
          "Operate TypeScript services. ".repeat(400),
        minimumQualifications: Array.from(
          { length: 25 },
          (_, index) => `Full qualification ${index}`,
        ),
        benefits: ["Flexible work schedule"],
        sourceIntelligence: SourceIntelligenceArtifactSchema.parse({
          reliability: {
            failureFingerprints: ["DISCOVERY_DIAGNOSTIC_ONLY".repeat(1_000)],
          },
        }),
      },
    };
    const payloads: Record<string, unknown>[] = [];
    const client: AgentCapableJobFinderAiClient = {
      ...createDeterministicJobFinderAiClient(),
      chatWithTools(messages) {
        payloads.push(readAgentTaskState(messages));
        return Promise.resolve({
          toolCalls: [
            composeCall("compose", {
              proposal: {
                summary: "Builds reliable automation.",
                languagePresentation: {
                  language: "English",
                  translations: request.languageFields,
                },
              },
            }),
          ],
        });
      },
    };
    await runResumeGenerationAgentTask({
      client,
      request,
      substantivePrompt: "Write an evidence-grounded resume.",
    });

    expect(payloads).toHaveLength(1);
    const payload = payloads[0]!;
    // Records by id beside the evidence; their wording is evidence.
    expect(payload.candidateProfile).toEqual(
      // The selected base resume differs from the profile's, so both stay.
      buildWriterProfileOutline(profile, {
        textContent: profile.baseResume.textContent,
      }),
    );
    const outline = buildWriterProfileOutline(profile, { textContent: null });
    const catalog = buildResumeGenerationEvidenceCatalog(request);
    for (const [index, role] of outline.experiences.entries()) {
      expect(role.achievementCount).toBe(24);
      expect(
        catalog.find((item) => item.id === role.summaryEvidenceRef)?.text,
      ).toBe(`Saved role summary ${index}`);
    }
    const evidenceTexts = new Set(catalog.map((item) => item.text));
    expect(evidenceTexts).toContain("Saved next chapter context.");
    expect(evidenceTexts).toContain("Saved motivation 39.");
    for (const experience of profile.experiences) {
      expect(evidenceTexts).toContain(experience.summary);
      for (const achievement of experience.achievements)
        expect(evidenceTexts).toContain(achievement);
    }
    for (const proof of profile.proofBank)
      expect(evidenceTexts).toContain(proof.claim);
    expect(payload.targetJob).toMatchObject({
      description: request.job.description,
      minimumQualifications: request.job.minimumQualifications,
      screeningHints: request.job.screeningHints,
      benefits: request.job.benefits,
    });
    expect(payload.groundingEvidence).toEqual({
      version: 1,
      items: buildResumeGenerationEvidenceCatalog(request),
    });
    expect(payload.baseResumeEvidenceRef).toBe("baseResume:text");
    expect(payload).not.toHaveProperty("baseResumeText");
    expect(payload.targetLanguage).toBe("English");
    expect(payload.languageFields).toEqual(request.languageFields);
    expect(payload.researchContext).toEqual(request.researchContext);
    expect(JSON.stringify(payload)).not.toMatch(
      /DISCOVERY_ONLY|DISCOVERY_DIAGNOSTIC_ONLY/,
    );
    expect(payload).not.toHaveProperty("fullTargetJob");
    expect(payload).not.toHaveProperty("selectedBaseResumeText");
    expect(payload).not.toHaveProperty("workingProposal");
    const grounded = buildGroundedResumeRewriteModelPayload(request);
    const previousPayload = compactOpenAiCompatibleUserPayload({
      operation: "createResumeDraft",
      modelContextWindowTokens: 196_000,
      systemPrompt: "Write an evidence-grounded resume.",
      userPayload: {
        ...grounded,
        fullTargetJob: request.job,
        candidateProfile: request.profile,
        selectedBaseResumeText: request.resumeText,
        searchPreferences: request.searchPreferences,
        generationStrategy: null,
        settings: request.settings,
        workingProposal: {},
      },
    });
    // The old loop sent this payload and then a context read carrying the
    // whole request again; one call now carries it once.
    const previousPayloadAndReadChars =
      JSON.stringify(previousPayload).length +
      JSON.stringify({ ...request, ...grounded }).length;
    expect(JSON.stringify(payload).length).toBeLessThan(
      previousPayloadAndReadChars,
    );
  });

  test.each([
    { previewMs: 100_000, expectedCalls: 2 },
    { previewMs: 500_000, expectedCalls: 2 },
  ])(
    "resume generation lets useful repairs finish after $previewMs ms of preview work",
    async ({ previewMs, expectedCalls }) => {
      let syntheticNow = 0;
      const clock = vi
        .spyOn(Date, "now")
        .mockImplementation(() => syntheticNow);
      let calls = 0;
      let renders = 0;
      try {
        const client: AgentCapableJobFinderAiClient = {
          ...createDeterministicJobFinderAiClient(),
          chatWithTools() {
            calls += 1;
            if (calls > 2)
              throw new Error("Scripted repair responses exhausted");
            syntheticNow += 200_000;
            return Promise.resolve({
              toolCalls: [composeCall(`compose_${calls}`)],
            });
          },
        };
        const run = runResumeGenerationAgentTask({
          client,
          substantivePrompt: "Write an evidence-grounded resume.",
          request: {
            ...baseRequest(),
            resumeText: "Selected base resume",
            renderPreview() {
              syntheticNow += 700_000;
              syntheticNow += previewMs;
              // The first proposal is refused; slow successful work does not
              // spend an aggregate deadline that prevents its repair.
              if (++renders === 1)
                throw new ResumeProposalValidationError(
                  "The synthetic render refused this proposal.",
                  [],
                );
              return cleanPreview();
            },
          },
        });
        await expect(run).resolves.toBeTruthy();
        expect(calls).toBe(expectedCalls);
      } finally {
        clock.mockRestore();
      }
    },
  );

  test("resume generation exposes exact grounding ids and listing-requested skills to the model", async () => {
    const deterministic = createDeterministicJobFinderAiClient();
    let visiblePayload: Record<string, unknown> | null = null;
    const client: AgentCapableJobFinderAiClient = {
      ...deterministic,
      chatWithTools(messages) {
        const userMessage = messages.find((message) => message.role === "user");
        visiblePayload = JSON.parse(userMessage?.content ?? "{}") as Record<
          string,
          unknown
        >;
        const evidence = visiblePayload.groundingEvidence as {
          items: Array<{ id: string; text: string }>;
        };
        const summaryEvidence =
          evidence.items.find((item) =>
            item.id.startsWith("profile:summary"),
          ) ?? evidence.items[0]!;
        return Promise.resolve({
          toolCalls: [
            composeCall("compose", {
              proposal: {
                summary: {
                  text: summaryEvidence.text,
                  evidenceRefs: [summaryEvidence.id],
                },
              },
            }),
          ],
        });
      },
    };
    const job = {
      ...createJobPosting(),
      minimumQualifications: ["Hands-on Kubernetes experience"],
    };
    const result = await runResumeGenerationAgentTask({
      client,
      substantivePrompt: "Aggressive mode substantive resume instructions.",
      request: {
        ...baseRequest(),
        searchPreferences: {
          ...createPreferences(),
          tailoringMode: "aggressive",
        },
        job,
      },
    });

    const capturedPayload = visiblePayload as unknown as {
      groundingEvidence: { items: unknown[] };
      targetJob: { listingRequestedSkills: string[] };
    };
    expect(capturedPayload.groundingEvidence.items.length).toBeGreaterThan(0);
    expect(capturedPayload.targetJob.listingRequestedSkills).toContain(
      "Kubernetes",
    );
    expect(result.summary).toContain("Builds reliable automation");
  });

  test("resume generation renders legacy JSON content before finishing", async () => {
    const client = createToolClient([
      {
        content: JSON.stringify({
          summary: {
            text: "Builds reliable automation.",
            evidenceRefs: ["profile:summary"],
          },
        }),
      },
    ]);

    const result = await runResumeGenerationAgentTask({
      client,
      substantivePrompt: "Balanced mode substantive resume instructions.",
      request: baseRequest(),
    });

    expect(result.summary).toContain("Builds reliable automation");
    expect(result.fullText).toContain("Builds reliable automation");
  });

  test("explicitly returning saved wording records an unchanged AI review", async () => {
    const client = createToolClient([
      { content: JSON.stringify({ summary: createProfile().summary }) },
    ]);

    const result = await runResumeGenerationAgentTask({
      client,
      substantivePrompt: "Balanced mode substantive resume instructions.",
      request: baseRequest(),
    });

    expect(result.generationQuality).toEqual(
      expect.objectContaining({
        proposedRewriteCount: 0,
        acceptedRewriteCount: 0,
      }),
    );
    expect(result.generationProvenance).toEqual({
      method: "ai",
      reason: null,
      detail:
        "AI completed the review without proposing wording changes, so your wording stayed unchanged.",
    });
    expect(result.notes).not.toContain(
      "Used the built-in deterministic resume tailorer.",
    );
  });

  test("legacy preview findings do not change the writer's proposal or request confirmation", async () => {
    let turn = 0;
    const renderPreview = vi.fn(() => flaggedPreview(2));
    const client: AgentCapableJobFinderAiClient = {
      ...createDeterministicJobFinderAiClient(),
      chatWithTools() {
        turn += 1;
        return Promise.resolve({
          toolCalls: [
            composeCall(`compose_${turn}`, {
              proposal: {
                summary: {
                  text: `Builds reliable automation ${turn}.`,
                  evidenceRefs: ["profile:summary"],
                },
              },
            }),
          ],
        });
      },
    };

    const result = await runResumeGenerationAgentTask({
      client,
      substantivePrompt: "Aggressive mode substantive resume instructions.",
      request: { ...baseRequest(), renderPreview },
    });

    expect(turn).toBe(1);
    expect(renderPreview).toHaveBeenCalledTimes(1);
    expect(result.summary).toContain("Builds reliable automation 1.");
    expect(result.notes.join(" ")).not.toContain("review");
  });

  test("overflow feedback describes page grouping and escalates after repeated retries", async () => {
    const achievements = [
      "Led the synthetic billing migration for four teams.",
      "Cut synthetic report time from two days to one hour.",
      "Wrote the synthetic onboarding guide for new analysts.",
      "Organised the synthetic team offsite agenda.",
    ];
    const request = baseRequest();
    request.profile.experiences = [
      CandidateExperienceSchema.parse({
        id: "role_1",
        title: "Analyst",
        companyName: "Synthetic Co",
        workMode: ["remote"],
        achievements,
      }),
    ];
    let turn = 0;
    const payloads: Array<Record<string, unknown>> = [];
    const toolResults: string[] = [];
    const client: AgentCapableJobFinderAiClient = {
      ...createDeterministicJobFinderAiClient(),
      chatWithTools(messages) {
        turn += 1;
        payloads.push(readAgentTaskState(messages));
        toolResults.push(
          ...messages
            .filter((message) => message.role === "tool")
            .map((message) => String(message.content)),
        );
        // The writer tightens its own text after hearing the page count.
        const shown = turn < 4 ? achievements : achievements.slice(0, 2);
        return Promise.resolve({
          toolCalls: [
            composeCall(`compose_${turn}`, {
              proposal: {
                experienceEntries: [
                  {
                    profileRecordId: "role_1",
                    bullets: shown.map((text, index) => ({
                      text,
                      evidenceRefs: [`experience:role_1:achievement:${index}`],
                      sourceAchievementIds: [
                        `experience:role_1:achievement:${index}`,
                      ],
                    })),
                  },
                ],
              },
            }),
          ],
        });
      },
    };
    const renderedBullets: number[] = [];
    const result = await runResumeGenerationAgentTask({
      client,
      substantivePrompt: "Balanced mode substantive resume instructions.",
      request: {
        ...request,
        targetPageCount: 2,
        renderPreview: ({ draft }) => {
          const bullets = draft.experienceEntries[0]?.bullets.length ?? 0;
          renderedBullets.push(bullets);
          return Promise.resolve({
            templateId: "classic_ats",
            pageCount: bullets > 2 ? 3 : 2,
            lastPageFillRatio: bullets > 2 ? 0.08 : 0.9,
            lastPageLineCount: bullets > 2 ? 4 : 40,
            targetPageCount: 2,
            warnings: [],
            fileName: "preview.pdf",
            requiredModelRepairs: [],
          });
        },
      },
    });
    expect(payloads[0]?.lengthBudget).toEqual({
      targetPageCount: 2,
      approximateWords: 320,
      approximateBullets: 15,
      approximateLinesPerPage: 44,
      approximateTotalLines: 88,
      firstDraftTargetLines: 68,
      targetSummaryWords: { min: 38, max: 62, maxRenderedLines: 4 },
      targetBulletWords: { min: 14, max: 20, maxRenderedLines: 2 },
      approximateMaxSkills: 16,
      approximateBulletsPerRole:
        "2-3 for the 2 most relevant recent roles, 1-2 for earlier roles, 0-1 per project (hide or tighten lower-priority projects that would push past 2 pages)",
    });
    // Nothing is cut by our code: each render is the writer's own proposal.
    expect(renderedBullets).toEqual([4, 4, 4, 2]);
    expect(turn).toBe(4);
    expect(toolResults.join(" ")).toContain(
      "It rendered to 3 pages; the target is 2. It runs about 8% of a page over: page 3 is 8% full and holds 4 lines of text.",
    );
    expect(toolResults[0]).toContain(
      "Page-break grouping can move a whole bottom block",
    );
    expect(toolResults[0]).toContain(
      "one decisive cut that frees comfortably more space",
    );
    expect(toolResults[0]).not.toContain("length retries");
    expect(toolResults.join(" ")).toContain(
      "still overflows after 2 length retries",
    );
    expect(
      (payloads[1]?.lastCheck as { pageCount?: number } | undefined)?.pageCount,
    ).toBe(3);
    expect(result.experienceEntries[0]?.bullets).toEqual(
      achievements.slice(0, 2),
    );
  });

  test("the writer may keep a longer render with finish_task", async () => {
    const request = baseRequest();
    let turn = 0;
    const client: AgentCapableJobFinderAiClient = {
      ...createDeterministicJobFinderAiClient(),
      chatWithTools() {
        turn += 1;
        return Promise.resolve({
          toolCalls: [
            turn === 1
              ? composeCall("compose_1")
              : {
                  id: "finish_1",
                  type: "function" as const,
                  function: { name: "finish_task", arguments: "{}" },
                },
          ],
        });
      },
    };
    const renderPreview = vi.fn(() =>
      Promise.resolve({
        templateId: "classic_ats",
        pageCount: 3,
        targetPageCount: 2,
        warnings: [],
        fileName: "preview.pdf",
        requiredModelRepairs: [],
      }),
    );
    const result = await runResumeGenerationAgentTask({
      client,
      substantivePrompt: "Balanced mode substantive resume instructions.",
      request: { ...request, targetPageCount: 2, renderPreview },
    });
    expect(turn).toBe(2);
    expect(renderPreview).toHaveBeenCalledTimes(1);
    expect(result.summary).toContain("Builds reliable automation.");
  });

  const templateRequest = (
    renderPreview: (input: {
      templateId: string;
    }) => ReturnType<typeof cleanPreview>,
    locked = false,
  ) => ({
    ...baseRequest(),
    selectedTemplateId: "classic_ats",
    templateSelectionLocked: locked,
    availableTemplates: [
      {
        id: "classic_ats" as const,
        label: "Chronology Classic",
        description: "General apply-safe layout.",
        bestFor: ["General applications"],
        density: "balanced" as const,
        applyEligible: true,
      },
      {
        id: "compact_exec" as const,
        label: "Senior Brief",
        description: "Compact apply-safe layout.",
        bestFor: ["Experienced candidates"],
        density: "compact" as const,
        applyEligible: true,
      },
    ],
    renderPreview,
  });

  test("resume generation can choose an unlocked template and renders with it", async () => {
    const renderPreview = vi.fn(({ templateId }: { templateId: string }) =>
      cleanPreview(templateId),
    );
    const client = createToolClient([
      {
        toolCalls: [
          {
            id: "select",
            type: "function",
            function: {
              name: "select_resume_template",
              arguments: JSON.stringify({ templateId: "compact_exec" }),
            },
          },
          composeCall("compose"),
        ],
      },
    ]);

    const result = await runResumeGenerationAgentTask({
      client,
      substantivePrompt: "Balanced mode substantive resume instructions.",
      request: templateRequest(renderPreview),
    });

    expect(result.recommendedTemplateId).toBe("compact_exec");
    expect(renderPreview).toHaveBeenCalledTimes(1);
    expect(renderPreview).toHaveBeenCalledWith(
      expect.objectContaining({ templateId: "compact_exec" }),
    );
  });

  test("the writer is told the person's chosen template is an instruction", async () => {
    let systemText = "";
    let toolText = "";
    let templateSelection: unknown;
    const render = vi.fn(({ templateId }: { templateId: string }) =>
      cleanPreview(templateId),
    );
    const result = await runResumeGenerationAgentTask({
      client: {
        ...createDeterministicJobFinderAiClient(),
        chatWithTools(messages, tools) {
          toolText = JSON.stringify(tools);
          systemText = messages
            .filter((message) => message.role === "system")
            .map((message) => String(message.content))
            .join(" ");
          templateSelection = (
            readAgentTaskState(messages) as { templateSelection: unknown }
          ).templateSelection;
          return Promise.resolve({ toolCalls: [composeCall("compose")] });
        },
      },
      substantivePrompt: "Aggressive mode substantive resume instructions.",
      request: templateRequest(render),
    });
    expect(templateSelection).toMatchObject({
      personTemplateId: "classic_ats",
      selectedTemplateId: "classic_ats",
      selectionLocked: false,
    });
    expect(systemText).toContain(
      "templateSelection.personTemplateId is the resume template the person chose in Settings › Resumes. Treat it as their instruction",
    );
    expect(systemText).toContain(
      "only when the person asks for another template",
    );
    expect(toolText).not.toContain("Choose the best eligible template");
    expect(toolText).toContain(
      "Omit it to keep templateSelection.personTemplateId, the person's chosen template.",
    );
    expect(result.recommendedTemplateId).toBe("classic_ats");
    expect(render).toHaveBeenCalledWith(
      expect.objectContaining({ templateId: "classic_ats" }),
    );
  });

  test("the proposal call can pick the template itself, unless the person locked one", async () => {
    let offeredTemplates: unknown;
    const unlockedRender = vi.fn(({ templateId }: { templateId: string }) =>
      cleanPreview(templateId),
    );
    const unlocked = await runResumeGenerationAgentTask({
      client: {
        ...createDeterministicJobFinderAiClient(),
        chatWithTools(messages) {
          offeredTemplates = (
            readAgentTaskState(messages) as {
              templateSelection: { availableTemplates: unknown };
            }
          ).templateSelection.availableTemplates;
          return Promise.resolve({
            toolCalls: [
              composeCall("compose", {
                proposal: { summary: "Builds reliable automation." },
                templateId: "compact_exec",
              }),
            ],
          });
        },
      },
      substantivePrompt: "Balanced mode substantive resume instructions.",
      request: templateRequest(unlockedRender),
    });
    expect(offeredTemplates).toEqual([
      { id: "classic_ats", label: "Chronology Classic" },
      { id: "compact_exec", label: "Senior Brief" },
    ]);
    expect(unlocked.recommendedTemplateId).toBe("compact_exec");
    expect(unlockedRender).toHaveBeenCalledWith(
      expect.objectContaining({ templateId: "compact_exec" }),
    );

    const lockedRender = vi.fn(({ templateId }: { templateId: string }) =>
      cleanPreview(templateId),
    );
    const locked = await runResumeGenerationAgentTask({
      client: createToolClient([
        {
          toolCalls: [
            composeCall("compose", {
              proposal: { summary: "Builds reliable automation." },
              templateId: "compact_exec",
            }),
          ],
        },
      ]),
      substantivePrompt: "Balanced mode substantive resume instructions.",
      request: templateRequest(lockedRender, true),
    });
    expect(locked.recommendedTemplateId).toBe("classic_ats");
    expect(lockedRender).toHaveBeenCalledWith(
      expect.objectContaining({ templateId: "classic_ats" }),
    );
  });

  test.each(["identity_summary", "experience", "background"] as const)(
    "resume import exposes layout inspection and typed %s candidates",
    async (stage) => {
      const deterministic = createDeterministicJobFinderAiClient();
      let calls = 0;
      let toolNames: string[] = [];
      let sectionValues: string[] = [];
      let instructions = "";
      const client: AgentCapableJobFinderAiClient = {
        ...deterministic,
        chatWithTools(messages, tools) {
          instructions = JSON.stringify(messages);
          toolNames = tools.map((tool) => tool.function.name);
          const record = tools.find(
            (tool) => tool.function.name === "record_import_candidates",
          );
          const parameters = record?.function.parameters as unknown as {
            properties?: {
              candidates?: {
                items?: {
                  properties?: {
                    target?: { properties?: { section?: { enum?: string[] } } };
                  };
                };
              };
            };
          };
          sectionValues =
            parameters.properties?.candidates?.items?.properties?.target
              ?.properties?.section?.enum ?? [];
          calls += 1;
          return Promise.resolve({
            toolCalls: [
              {
                id: `import_${calls}`,
                type: "function" as const,
                function: {
                  name: calls === 1 ? "inspect_document_layout" : "finish_task",
                  arguments: "{}",
                },
              },
            ],
          });
        },
      };

      const result = await runResumeImportStageAgentTask({
        client,
        request: {
          stage,
          existingProfile: createProfile(),
          existingSearchPreferences: createPreferences(),
          documentBundle: {
            id: "bundle_1",
            runId: "run_1",
            sourceResumeId: "resume_1",
            sourceFileKind: "pdf",
            primaryParserKind: "pdfjs_text",
            parserKinds: ["pdfjs_text"],
            createdAt: "2026-09-14T10:00:00.000Z",
            languageHints: ["en"],
            warnings: [],
            pages: [],
            blocks: [],
            fullText: "Robin Ashford\nPlatform engineer",
          },
        },
      });

      expect(toolNames).toContain("inspect_document_layout");
      expect(sectionValues).toContain(
        stage === "identity_summary"
          ? "identity"
          : stage === "background"
            ? "education"
            : "experience",
      );
      if (stage === "identity_summary") {
        expect(sectionValues).toEqual(
          expect.arrayContaining([
            "contact",
            "location",
            "search_preferences",
            "work_eligibility",
          ]),
        );
        expect(instructions).toContain("contact.email");
        expect(instructions).toContain("contact.phone");
      }
      if (stage === "experience") {
        expect(instructions).toContain("achievements (array of strings)");
        expect(instructions).toContain(
          "one achievements item per source accomplishment, preserving the complete action, result and explanation",
        );
        expect(instructions).toContain("read_resume_document");
        expect(instructions).toContain("read_existing_profile");
      }
      if (stage === "background") {
        expect(instructions).toContain("complete skills array");
        expect(instructions).toContain("schoolName, degree, fieldOfStudy");
      }
      expect(result).toMatchObject({
        stage,
        candidates: [],
      });
    },
  );

  test("a partial candidate save keeps the fields recorded earlier", () => {
    const candidate = (section: string, key: string, value: string) =>
      ResumeImportFieldCandidateDraftSchema.parse({
        target: { section, key, recordId: null },
        label: key,
        value,
        sourceBlockIds: ["block_1"],
        confidence: 0.9,
      });
    const first = {
      candidates: [
        candidate("identity", "fullName", "Robin Ashford"),
        candidate("contact", "email", "robin@example.test"),
        candidate("location", "region", "Greater Manchester"),
      ],
      notes: ["header read"],
    };
    // The model corrects only the region on its next turn.
    const merged = mergeImportCandidateSets(first, {
      candidates: [candidate("location", "region", "Manchester")],
      notes: ["header read", "region corrected"],
    });

    expect(
      merged.candidates.map((entry) => [entry.target.key, entry.value]),
    ).toEqual([
      ["fullName", "Robin Ashford"],
      ["email", "robin@example.test"],
      ["region", "Manchester"],
    ]);
    expect(merged.notes).toEqual(["header read", "region corrected"]);
  });

  test("Profile Copilot repairs an invalid patch group before finishing", async () => {
    const client = createToolClient([
      {
        toolCalls: [
          {
            id: "invalid",
            type: "function",
            function: {
              name: "propose_profile_operations",
              arguments: JSON.stringify({
                summary: "Update headline",
                operations: [{ operation: "replace_identity_fields" }],
              }),
            },
          },
        ],
      },
      {
        toolCalls: [
          {
            id: "content",
            type: "function",
            function: {
              name: "set_response_content",
              arguments: JSON.stringify({
                content: "I prepared a grounded headline update for review.",
              }),
            },
          },
          {
            id: "patch",
            type: "function",
            function: {
              name: "propose_profile_operations",
              arguments: JSON.stringify({
                summary: "Update headline",
                operations: [
                  {
                    operation: "replace_identity_fields",
                    value: { headline: "Product-focused software engineer" },
                  },
                ],
              }),
            },
          },
          {
            id: "finish",
            type: "function",
            function: { name: "finish_task", arguments: "{}" },
          },
        ],
      },
    ]);

    const reply = await runProfileCopilotAgentTask({
      client,
      request: {
        profile: createProfile(),
        searchPreferences: createPreferences(),
        context: { surface: "profile", section: "basics" },
        relevantReviewItems: [],
        request: "Make my headline clearer",
      },
    });

    expect(reply.patchGroups).toHaveLength(1);
    expect(reply.patchGroups[0]?.operations).toEqual([
      {
        operation: "replace_identity_fields",
        value: { headline: "Product-focused software engineer" },
      },
    ]);
    expect(reply.executionReceipt?.stopReason).toBe("completed");
    expect(reply.executionReceipt?.repairAttempts).toBe(1);
  });

  test("Profile Copilot strips model-supplied proposal metadata on the set_* path so id, apply mode, and timestamp stay runtime-owned", async () => {
    const client = createToolClient([
      {
        toolCalls: [
          {
            id: "content",
            type: "function",
            function: {
              name: "set_response_content",
              arguments: JSON.stringify({
                content: "I prepared the requested headline for review.",
              }),
            },
          },
          {
            id: "headline",
            type: "function",
            function: {
              name: "set_identity_fields",
              arguments: JSON.stringify({
                summary: "Update headline",
                id: "model_group_id",
                applyMode: "applied",
                createdAt: "1999-01-01T00:00:00.000Z",
                fields: {
                  headline: "Product-minded Frontend Engineer",
                  id: "model_field_id",
                  applyMode: "rejected",
                  createdAt: "1999-01-01T00:00:00.000Z",
                },
              }),
            },
          },
          {
            id: "finish",
            type: "function",
            function: { name: "finish_task", arguments: "{}" },
          },
        ],
      },
    ]);

    const reply = await runProfileCopilotAgentTask({
      client,
      request: {
        profile: createProfile(),
        searchPreferences: createPreferences(),
        context: { surface: "profile", section: "basics" },
        relevantReviewItems: [],
        request: "Set my headline to Product-minded Frontend Engineer.",
      },
    });

    expect(reply.executionReceipt?.stopReason).toBe("completed");
    expect(reply.patchGroups).toHaveLength(1);
    const group = reply.patchGroups[0];
    expect(group?.id).toMatch(/^profile_proposal_/);
    expect(group?.applyMode).toBe("needs_review");
    expect(group?.createdAt).not.toBe("1999-01-01T00:00:00.000Z");
    expect(Number.isNaN(Date.parse(group?.createdAt ?? ""))).toBe(false);
    expect(group?.operations).toEqual([
      {
        operation: "replace_identity_fields",
        value: { headline: "Product-minded Frontend Engineer" },
      },
    ]);
  });

  test("Profile Copilot lets the model set simple fields without manufacturing contract metadata", async () => {
    const client = createToolClient([
      {
        toolCalls: [
          {
            id: "content",
            type: "function",
            function: {
              name: "set_response_content",
              arguments: JSON.stringify({
                content: "I prepared the requested headline for review.",
              }),
            },
          },
          {
            id: "headline",
            type: "function",
            function: {
              name: "set_identity_fields",
              arguments: JSON.stringify({
                summary: "Update headline",
                fields: { headline: "Product-minded Frontend Engineer" },
              }),
            },
          },
          {
            id: "finish",
            type: "function",
            function: { name: "finish_task", arguments: "{}" },
          },
        ],
      },
    ]);

    const reply = await runProfileCopilotAgentTask({
      client,
      request: {
        profile: createProfile(),
        searchPreferences: createPreferences(),
        context: { surface: "profile", section: "basics" },
        relevantReviewItems: [],
        request: "Set my headline to Product-minded Frontend Engineer.",
      },
    });

    expect(reply.patchGroups[0]).toEqual(
      expect.objectContaining({
        summary: "Update headline",
        applyMode: "needs_review",
        operations: [
          {
            operation: "replace_identity_fields",
            value: { headline: "Product-minded Frontend Engineer" },
          },
        ],
      }),
    );
    expect(reply.patchGroups[0]?.id).toMatch(/^profile_proposal_/);
    expect(reply.executionReceipt?.stopReason).toBe("completed");
  });

  test("Guided Edits creates a validated temporary proposal", async () => {
    const client = createToolClient([
      {
        toolCalls: [
          {
            id: "content",
            type: "function",
            function: {
              name: "set_response_content",
              arguments: JSON.stringify({
                content:
                  "The current draft is already grounded, so I recommend no edit.",
              }),
            },
          },
          {
            id: "finish",
            type: "function",
            function: { name: "finish_task", arguments: "{}" },
          },
        ],
      },
    ]);
    const draft = ResumeDraftSchema.parse({
      id: "draft_1",
      jobId: "job_1",
      templateId: "classic_ats",
      status: "draft",
      identity: null,
      sections: [],
      targetPageCount: 2,
      generationMethod: null,
      createdAt: "2026-08-12T12:00:00.000Z",
      updatedAt: "2026-08-12T12:00:00.000Z",
      approvedAt: null,
      approvedExportId: null,
      staleReason: null,
    });

    const reply = await runResumeEditAgentTask({
      client,
      request: {
        draft,
        job: createJobPosting(),
        request: "Improve the summary without adding facts",
      },
    });

    expect(reply.patches).toEqual([]);
    expect(reply.executionReceipt?.stopReason).toBe("completed");
  });

  test("Guided Edits can finish useful work after the former three-minute clock", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    try {
      const scripted = createToolClient([
        {
          toolCalls: [
            {
              id: "read",
              type: "function",
              function: { name: "read_resume_context", arguments: "{}" },
            },
          ],
        },
        {
          toolCalls: [
            {
              id: "reply",
              type: "function",
              function: {
                name: "set_response_content",
                arguments: JSON.stringify({
                  content: "The saved wording is supported; no edit is needed.",
                }),
              },
            },
            {
              id: "finish",
              type: "function",
              function: { name: "finish_task", arguments: "{}" },
            },
          ],
        },
      ]);
      const client: AgentCapableJobFinderAiClient = {
        ...scripted,
        chatWithTools: (...args) => {
          vi.setSystemTime(Date.now() + 200_000);
          return scripted.chatWithTools(...args);
        },
      };
      const draft = ResumeDraftSchema.parse({
        id: "slow_edit",
        jobId: "job",
        templateId: "classic_ats",
        status: "draft",
        sections: [],
        createdAt: "2026-11-06T00:00:00.000Z",
        updatedAt: "2026-11-06T00:00:00.000Z",
      });
      const reply = await runResumeEditAgentTask({
        client,
        request: {
          draft,
          job: createJobPosting(),
          request: "Check this wording",
        },
      });
      expect(reply.executionReceipt?.stopReason).toBe("completed");
      expect(reply.executionReceipt?.providerCalls).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  test("Guided Edits lets the model replace section text without manufacturing patch metadata", async () => {
    const client = createToolClient([
      {
        toolCalls: [
          {
            id: "content",
            type: "function",
            function: {
              name: "set_response_content",
              arguments: JSON.stringify({
                content:
                  "I tightened the summary using only its saved evidence.",
              }),
            },
          },
          {
            id: "summary",
            type: "function",
            function: {
              name: "replace_resume_section_text",
              arguments: JSON.stringify({
                sectionId: "summary",
                newText:
                  "Builds accessible React workflows for internal teams.",
              }),
            },
          },
          {
            id: "finish",
            type: "function",
            function: { name: "finish_task", arguments: "{}" },
          },
        ],
      },
    ]);
    const draft = ResumeDraftSchema.parse({
      id: "draft_1",
      jobId: "job_1",
      templateId: "classic_ats",
      status: "draft",
      identity: null,
      sections: [
        {
          id: "summary",
          kind: "summary",
          label: "Summary",
          text: "Built accessible React workflows for internal teams.",
          origin: "user_edited",
          locked: false,
          included: true,
          sortOrder: 0,
          updatedAt: "2026-08-12T12:00:00.000Z",
        },
      ],
      targetPageCount: 2,
      generationMethod: null,
      createdAt: "2026-08-12T12:00:00.000Z",
      updatedAt: "2026-08-12T12:00:00.000Z",
      approvedAt: null,
      approvedExportId: null,
      staleReason: null,
    });

    const reply = await runResumeEditAgentTask({
      client,
      request: {
        draft,
        job: createJobPosting(),
        request: "Make the summary sharper without new facts.",
      },
    });

    expect(reply.patches[0]).toEqual(
      expect.objectContaining({
        draftId: "draft_1",
        operation: "replace_section_text",
        targetSectionId: "summary",
        newText: "Builds accessible React workflows for internal teams.",
        origin: "assistant",
      }),
    );
    expect(reply.executionReceipt?.stopReason).toBe("completed");
  });

  test("Guided Edits can show an existing hidden skill without creating a new fact", async () => {
    const client = createToolClient([
      {
        toolCalls: [
          {
            id: "content",
            type: "function",
            function: {
              name: "set_response_content",
              arguments: JSON.stringify({
                content: "I restored the existing saved Design Systems skill.",
              }),
            },
          },
          {
            id: "show-skill",
            type: "function",
            function: {
              name: "set_resume_bullet_included",
              arguments: JSON.stringify({
                sectionId: "skills",
                bulletId: "design-systems",
                included: true,
              }),
            },
          },
          {
            id: "finish",
            type: "function",
            function: { name: "finish_task", arguments: "{}" },
          },
        ],
      },
    ]);
    const draft = ResumeDraftSchema.parse({
      id: "draft_1",
      jobId: "job_1",
      templateId: "classic_ats",
      status: "draft",
      identity: null,
      sections: [
        {
          id: "skills",
          kind: "skills",
          label: "Core Skills",
          bullets: [
            {
              id: "design-systems",
              text: "Design Systems",
              origin: "user_edited",
              locked: false,
              included: false,
              updatedAt: "2026-08-12T12:00:00.000Z",
            },
          ],
          origin: "user_edited",
          locked: false,
          included: true,
          sortOrder: 0,
          updatedAt: "2026-08-12T12:00:00.000Z",
        },
      ],
      targetPageCount: 2,
      generationMethod: null,
      createdAt: "2026-08-12T12:00:00.000Z",
      updatedAt: "2026-08-12T12:00:00.000Z",
      approvedAt: null,
      approvedExportId: null,
      staleReason: null,
    });

    const reply = await runResumeEditAgentTask({
      client,
      request: {
        draft,
        job: createJobPosting(),
        request: "Add Design Systems to the skills line.",
      },
    });

    expect(reply.patches[0]).toEqual(
      expect.objectContaining({
        draftId: "draft_1",
        operation: "toggle_include",
        targetSectionId: "skills",
        targetBulletId: "design-systems",
        newIncluded: true,
        origin: "assistant",
      }),
    );
    expect(reply.executionReceipt?.stopReason).toBe("completed");
  });

  test("Guided Edits refuses locked and unknown top-level bullet targets", async () => {
    const client = createToolClient([
      {
        toolCalls: [
          {
            id: "locked-skill",
            type: "function",
            function: {
              name: "set_resume_bullet_included",
              arguments: JSON.stringify({
                sectionId: "skills",
                bulletId: "locked-skill",
                included: true,
              }),
            },
          },
          {
            id: "unknown-keyword",
            type: "function",
            function: {
              name: "set_resume_bullet_included",
              arguments: JSON.stringify({
                sectionId: "keywords",
                bulletId: "missing-keyword",
                included: true,
              }),
            },
          },
        ],
      },
      {
        toolCalls: [
          {
            id: "content",
            type: "function",
            function: {
              name: "set_response_content",
              arguments: JSON.stringify({
                content: "I could not change the locked or missing items.",
              }),
            },
          },
          {
            id: "finish",
            type: "function",
            function: { name: "finish_task", arguments: "{}" },
          },
        ],
      },
    ]);
    const draft = ResumeDraftSchema.parse({
      id: "draft_1",
      jobId: "job_1",
      templateId: "classic_ats",
      status: "draft",
      identity: null,
      sections: [
        {
          id: "skills",
          kind: "skills",
          label: "Core Skills",
          bullets: [
            {
              id: "locked-skill",
              text: "Design Systems",
              origin: "user_edited",
              locked: true,
              included: false,
              updatedAt: "2026-08-12T12:00:00.000Z",
            },
          ],
          origin: "user_edited",
          locked: false,
          included: true,
          sortOrder: 0,
          updatedAt: "2026-08-12T12:00:00.000Z",
        },
        {
          id: "keywords",
          kind: "keywords",
          label: "Keywords",
          bullets: [],
          origin: "user_edited",
          locked: false,
          included: true,
          sortOrder: 1,
          updatedAt: "2026-08-12T12:00:00.000Z",
        },
      ],
      targetPageCount: 2,
      generationMethod: null,
      createdAt: "2026-08-12T12:00:00.000Z",
      updatedAt: "2026-08-12T12:00:00.000Z",
      approvedAt: null,
      approvedExportId: null,
      staleReason: null,
    });

    const reply = await runResumeEditAgentTask({
      client,
      request: {
        draft,
        job: createJobPosting(),
        request: "Show both items.",
      },
    });

    // A locked or unknown target is refused without a patch, and the run
    // continues so the model can say so instead of ending with nothing.
    expect(reply.patches).toEqual([]);
    expect(reply.content).toBe(
      "I could not change the locked or missing items.",
    );
    expect(reply.executionReceipt?.stopReason).toBe("completed");
    expect(
      reply.executionReceipt?.toolReceipts
        .filter((receipt) => receipt.toolName === "set_resume_bullet_included")
        .map((receipt) => receipt.failureKind),
    ).toEqual(["validation", "validation"]);
  });

  function createSummaryDraft() {
    return ResumeDraftSchema.parse({
      id: "draft_1",
      jobId: "job_1",
      templateId: "classic_ats",
      status: "draft",
      identity: null,
      sections: [
        {
          id: "summary",
          kind: "summary",
          label: "Summary",
          text: "Frontend engineer building React design systems.",
          origin: "user_edited",
          locked: false,
          included: true,
          sortOrder: 0,
          updatedAt: "2026-08-12T12:00:00.000Z",
        },
      ],
      targetPageCount: 1,
      generationMethod: null,
      createdAt: "2026-08-12T12:00:00.000Z",
      updatedAt: "2026-08-12T12:00:00.000Z",
      approvedAt: null,
      approvedExportId: null,
      staleReason: null,
    });
  }

  function toolCall(id: string, name: string, args: unknown = {}) {
    return {
      id,
      type: "function" as const,
      function: { name, arguments: JSON.stringify(args) },
    };
  }

  test("Guided Edits finishes the model's proposal without a compulsory check or confirmation turn", async () => {
    const checkProposal = vi.fn(flagSixtyPercent);
    const client = createToolClient([
      {
        toolCalls: [
          toolCall("summary", "replace_resume_section_text", {
            sectionId: "summary",
            newText: "Frontend engineer who cut costs by 60% with AWS.",
          }),
          toolCall("finish", "finish_task"),
        ],
      },
    ]);
    const reply = await runResumeEditAgentTask({
      client,
      request: {
        draft: createSummaryDraft(),
        job: createJobPosting(),
        request: "I cut costs by 60% with AWS. Add that to my summary.",
        tailoringStrength: "conservative",
        checkProposal,
      },
    });
    expect(checkProposal).not.toHaveBeenCalled();
    expect(reply.patches[0]?.newText).toBe(
      "Frontend engineer who cut costs by 60% with AWS.",
    );
    expect(reply.executionReceipt?.providerCalls).toBe(1);
    expect(reply.executionReceipt?.stopReason).toBe("completed");
  });

  function flagSixtyPercent(patches: readonly ResumeDraftPatch[]) {
    const flagged = patches.find((patch) => patch.newText?.includes("60%"));
    return {
      applyError: null,
      findings: flagged
        ? [
            {
              patchId: flagged.id,
              sectionId: "summary",
              entryId: null,
              bulletId: null,
              flaggedText: flagged.newText,
              message: "Your saved evidence does not back this claim.",
              kind: "unsupported" as const,
            },
          ]
        : [],
    };
  }

  test("Guided Edits returns repeated findings without ordering the model to discard changes", async () => {
    const rewordTurns = [1, 2, 3, 4].map((turn) => ({
      toolCalls: [
        toolCall(`summary_${turn}`, "replace_resume_section_text", {
          sectionId: "summary",
          newText: `Frontend engineer who cut costs by 60% with AWS (${turn}).`,
        }),
        toolCall(`check_${turn}`, "validate_resume_draft"),
      ],
    }));
    const client = createToolClient([
      ...rewordTurns,
      {
        toolCalls: [
          toolCall("content", "set_response_content", {
            content: "Your saved evidence has no AWS cost saving.",
          }),
          toolCall("finish", "finish_task"),
        ],
      },
    ]);

    const reply = await runResumeEditAgentTask({
      client,
      request: {
        draft: createSummaryDraft(),
        job: createJobPosting(),
        request: "Say I cut costs by 60% with AWS.",
        tailoringStrength: "balanced",
        checkProposal: flagSixtyPercent,
      },
    });

    const checks =
      reply.executionReceipt?.toolReceipts.filter(
        (receipt) => receipt.toolName === "validate_resume_draft",
      ) ?? [];
    const warned = checks.map((receipt) =>
      receipt.validationIssues.some((issue) => issue.code === "stop_rewording"),
    );
    expect(warned).toEqual([false, false, false, false]);
    expect(reply.patches[0]?.newText).toContain("AWS (4)");
  });

  test("Guided Edits does not report an empty check as a clean verdict on existing lines", async () => {
    let turn = 0;
    const toolResults: string[] = [];
    const deterministic = createDeterministicJobFinderAiClient();
    const client: AgentCapableJobFinderAiClient = {
      ...deterministic,
      chatWithTools(messages) {
        turn += 1;
        for (const message of messages) {
          if (message.role === "tool") toolResults.push(message.content);
        }
        return Promise.resolve({
          toolCalls:
            turn === 1
              ? [toolCall("check", "validate_resume_draft")]
              : [
                  toolCall("content", "set_response_content", {
                    content: "All four changes were already accepted.",
                  }),
                  toolCall("finish", "finish_task"),
                ],
        });
      },
    };

    await runResumeEditAgentTask({
      client,
      request: {
        draft: createSummaryDraft(),
        job: createJobPosting(),
        request: "the second one",
        tailoringStrength: "aggressive",
        checkProposal: () => ({ applyError: null, findings: [] }),
      },
    });

    expect(
      toolResults.some((content) =>
        content.includes("No proposed changes, so nothing was checked."),
      ),
    ).toBe(true);
    expect(
      toolResults.some((content) =>
        content.includes("passes the approval check"),
      ),
    ).toBe(false);
  });

  test("Guided Edits preserves the latest draft and reports the interruption without substituting an earlier revision", async () => {
    const stop = new AbortController();
    const client = createToolClient(
      [
        {
          toolCalls: [
            toolCall("clean", "replace_resume_section_text", {
              sectionId: "summary",
              newText: "Frontend engineer who builds React design systems.",
            }),
            toolCall("check_clean", "validate_resume_draft"),
          ],
        },
        {
          toolCalls: [
            toolCall("flagged", "replace_resume_section_text", {
              sectionId: "summary",
              newText: "Frontend engineer who cut costs by 60% with AWS.",
            }),
            toolCall("check_flagged", "validate_resume_draft"),
          ],
        },
        ...Array.from({ length: 8 }, (_, index) => ({
          toolCalls: [toolCall(`read_${index}`, "read_resume_context")],
        })),
      ],
      stop,
    );

    const reply = await runResumeEditAgentTask({
      client,
      request: {
        signal: stop.signal,
        draft: createSummaryDraft(),
        job: createJobPosting(),
        request: "Make the summary fit this job better.",
        tailoringStrength: "balanced",
        checkProposal: flagSixtyPercent,
      },
    });

    expect(reply.executionReceipt?.stopReason).not.toBe("completed");
    expect(reply.patches.map((patch) => patch.newText)).toEqual([
      "Frontend engineer who cut costs by 60% with AWS.",
    ]);
    expect(reply.content).not.toContain("approval check");
  });

  test("Guided Edits keeps a flagged change the model finishes on after seeing the verdict", async () => {
    const client = createToolClient([
      {
        toolCalls: [
          toolCall("summary", "replace_resume_section_text", {
            sectionId: "summary",
            newText:
              "Frontend engineer building React design systems with an accessibility focus.",
          }),
          toolCall("check", "validate_resume_draft"),
        ],
      },
      {
        toolCalls: [
          toolCall("content", "set_response_content", {
            content:
              "You said accessibility is your focus, so I included it in your summary.",
          }),
          toolCall("finish", "finish_task"),
        ],
      },
    ]);

    const reply = await runResumeEditAgentTask({
      client,
      request: {
        draft: createSummaryDraft(),
        job: createJobPosting(),
        request: "End the summary with my accessibility focus.",
        tailoringStrength: "conservative",
        checkProposal: (patches) => ({
          applyError: null,
          findings: patches.map((patch) => ({
            patchId: patch.id,
            sectionId: "summary",
            entryId: null,
            bulletId: null,
            flaggedText: patch.newText,
            message: "Your saved evidence does not back this claim.",
            kind: "unsupported" as const,
          })),
        }),
      },
    });

    expect(reply.patches).toHaveLength(1);
    expect(reply.executionReceipt?.stopReason).toBe("completed");
    expect(
      reply.executionReceipt?.toolReceipts.find(
        (receipt) => receipt.toolName === "finish_task",
      )?.validationIssues,
    ).toEqual([]);
  });

  test("Guided Edits on Aggressive keeps a permitted stretch without another turn", async () => {
    const client = createToolClient([
      {
        toolCalls: [
          toolCall("summary", "replace_resume_section_text", {
            sectionId: "summary",
            newText: "Frontend engineer building React and GraphQL systems.",
          }),
          toolCall("finish", "finish_task"),
        ],
      },
    ]);

    const reply = await runResumeEditAgentTask({
      client,
      request: {
        draft: createSummaryDraft(),
        job: createJobPosting(),
        request: "Mention GraphQL from the posting.",
        tailoringStrength: "aggressive",
        checkProposal: (patches) => ({
          applyError: null,
          findings: patches.map((patch) => ({
            patchId: patch.id,
            sectionId: "summary",
            entryId: null,
            bulletId: null,
            flaggedText: patch.newText,
            message: "This wording stretches past your saved evidence.",
            kind: "needs_confirmation" as const,
          })),
        }),
      },
    });

    expect(reply.patches).toHaveLength(1);
    expect(reply.executionReceipt?.stopReason).toBe("completed");
    expect(reply.executionReceipt?.providerCalls).toBe(1);
  });

  test("Guided Edits shows the model the recent conversation with each proposal's status", async () => {
    const deterministic = createDeterministicJobFinderAiClient();
    const captured: { payload: Record<string, unknown> | null } = {
      payload: null,
    };
    const client: AgentCapableJobFinderAiClient = {
      ...deterministic,
      chatWithTools(messages) {
        captured.payload = JSON.parse(
          messages.find((message) => message.role === "user")?.content ?? "{}",
        ) as Record<string, unknown>;
        return Promise.resolve({
          toolCalls: [
            toolCall("content", "set_response_content", {
              content: "Nothing to change.",
            }),
            toolCall("finish", "finish_task"),
          ],
        });
      },
    };
    const recentConversation = [
      {
        role: "user" as const,
        content: "What would you change to fit this job better?",
        proposal: null,
      },
      {
        role: "assistant" as const,
        content: "I would lead with TypeScript and hide Design Systems.",
        proposal: {
          status: "waiting_for_review" as const,
          changes: [
            {
              patchId: "resume_patch_1",
              operation: "replace_section_text",
              sectionId: "summary",
              entryId: null,
              bulletId: null,
              newText: "TypeScript frontend engineer.",
              applied: null,
            },
          ],
        },
      },
    ];

    await runResumeEditAgentTask({
      client,
      request: {
        draft: createSummaryDraft(),
        job: createJobPosting(),
        request: "the second one",
        recentConversation,
        currentPageCount: 1,
        availableTemplates: [
          {
            id: "classic_ats",
            label: "Chronology Classic",
            density: "balanced",
          },
        ],
        linesToConfirm: [
          { text: "SQL", sectionId: "skills", entryId: null, bulletId: "b1" },
        ],
      },
    });

    expect(captured.payload?.recentConversation).toEqual(recentConversation);
    expect(captured.payload?.request).toBe("the second one");
    expect(captured.payload?.currentPageCount).toBe(1);
    expect(captured.payload?.resumeLevel).toBeNull();
    expect(captured.payload?.currentTemplateLabel).toBe("Chronology Classic");
    expect(captured.payload?.linesToConfirm).toEqual([
      { text: "SQL", sectionId: "skills", entryId: null, bulletId: "b1" },
    ]);
  });

  test("applies calibrated 1-pass 2-page sizing guidance and layout geometry identically across all tailoring modes (ADR 0018) while keeping the overflow safety net", async () => {
    const modes = ["conservative", "balanced", "aggressive"] as const;
    const capturedByMode: Record<
      string,
      { systemSuffix: string; lengthBudget: unknown; templateLayout: unknown }
    > = {};

    for (const mode of modes) {
      let systemPrompt = "";
      let firstPayload: Record<string, unknown> = {};
      const request = {
        ...baseRequest(),
        searchPreferences: {
          ...baseRequest().searchPreferences,
          tailoringMode: mode,
        },
        targetPageCount: 2,
        selectedTemplateId: "classic_ats",
        availableTemplates: [
          {
            id: "classic_ats" as const,
            label: "Chronology Classic",
            description: "General apply-safe layout.",
            bestFor: ["General applications"],
            density: "balanced" as const,
            applyEligible: true,
          },
        ],
        layoutSource: {
          headline: "Software Engineer",
          location: "Berlin, Germany",
          contactItems: ["robin@example.test", "github.com/robin"],
          sections: [
            {
              id: "section_skills",
              label: "Skills",
              kind: "skills" as const,
              text: null,
              bullets: [
                { id: "s1", text: "TypeScript" },
                { id: "s2", text: "Node.js" },
              ],
              entries: [],
            },
            {
              id: "section_experience",
              label: "Experience",
              kind: "experience" as const,
              text: null,
              bullets: [],
              entries: [
                {
                  id: "e1",
                  heading: "Senior Engineer — Northwind",
                  summary: "Platform delivery",
                  bullets: [
                    { id: "b1", text: "Reduced latency by 30%." },
                    { id: "b2", text: "Shipped event pipeline." },
                  ],
                },
              ],
            },
          ],
        } as unknown as NonNullable<CreateResumeDraftInput["layoutSource"]>,
        renderPreview: () => Promise.resolve(cleanPreview("classic_ats")),
      };
      const marker = `MODE_SUBSTANTIVE_MARKER_${mode}`;
      await runResumeGenerationAgentTask({
        client: {
          ...createDeterministicJobFinderAiClient(),
          chatWithTools(messages) {
            systemPrompt =
              messages.find((m) => m.role === "system")?.content ?? "";
            const userText =
              messages.find((m) => m.role === "user")?.content ?? "";
            const jsonStart = userText.indexOf("{");
            if (jsonStart >= 0) {
              firstPayload = JSON.parse(userText.slice(jsonStart)) as Record<
                string,
                unknown
              >;
            }
            return Promise.resolve({
              toolCalls: [composeCall(`compose_${mode}`)],
            });
          },
        },
        substantivePrompt: marker,
        request,
      });

      const sharedSuffix = systemPrompt.replace(marker, "").trim();
      capturedByMode[mode] = {
        systemSuffix: sharedSuffix,
        lengthBudget: firstPayload.lengthBudget,
        templateLayout: firstPayload.templateLayout,
      };
    }

    // ADR 0018: Universal pass-1 sizing instructions, lengthBudget, and templateLayout
    // must be byte-identical across conservative, balanced, and aggressive modes!
    expect(capturedByMode.aggressive!.systemSuffix).toBe(
      capturedByMode.balanced!.systemSuffix,
    );
    expect(capturedByMode.conservative!.systemSuffix).toBe(
      capturedByMode.balanced!.systemSuffix,
    );
    expect(capturedByMode.aggressive!.lengthBudget).toEqual(
      capturedByMode.balanced!.lengthBudget,
    );
    expect(capturedByMode.conservative!.lengthBudget).toEqual(
      capturedByMode.balanced!.lengthBudget,
    );
    expect(capturedByMode.aggressive!.templateLayout).toEqual(
      capturedByMode.balanced!.templateLayout,
    );
    expect(capturedByMode.conservative!.templateLayout).toEqual(
      capturedByMode.balanced!.templateLayout,
    );

    expect(capturedByMode.balanced!.systemSuffix).toContain("78–82%");
    expect(capturedByMode.balanced!.systemSuffix).toContain(
      "templateLayout.estimatedFixedChromeLines",
    );
    expect(capturedByMode.balanced!.systemSuffix).toContain(
      "lengthBudget.targetBulletWords",
    );
    const balancedLayout = capturedByMode.balanced!.templateLayout as Record<
      string,
      unknown
    >;
    expect(balancedLayout.approximateCharsPerBodyLine).toBeTypeOf("number");
    expect(Number(balancedLayout.approximateCharsPerBodyLine)).toBeGreaterThan(
      50,
    );
    expect(balancedLayout.approximateWordsPerBodyLine).toBeTypeOf("number");
    expect(Number(balancedLayout.approximateWordsPerBodyLine)).toBeGreaterThan(
      8,
    );
    expect(balancedLayout.estimatedFixedChromeLines).toBeTypeOf("number");
    expect(Number(balancedLayout.estimatedFixedChromeLines)).toBeGreaterThan(0);
  });

  test("delivers asOfDate and draftTimeline in resume edit revisions and shares timeline, coherence, and review guidance across all modes", async () => {
    const today = new Date().toISOString().slice(0, 10);
    for (const mode of ["conservative", "balanced", "aggressive"] as const) {
      const prompt = buildResumeRewriteProposalPrompt(mode);
      expect(prompt).toContain("careerTimeline.datedNonOverlappingSpan");
      expect(prompt).toContain("Never attach a whole-career year count directly");
      expect(prompt).toContain("Keep methods technically coherent");
      expect(prompt).toContain(
        "Keep every real metric, scale figure, and outcome attached to the recorded action",
      );
      expect(prompt).toContain("In private review notes (assumption), state BOTH");
      expect(prompt).toContain(
        "bind each language explicitly to its own level",
      );
      expect(prompt).toContain(
        "account for that target title or domain framing",
      );
      expect(prompt).toContain("careerTimeline.datedSkillSpans");
      expect(prompt).toContain("must use past tense throughout");
      expect(prompt).toContain("2–3 sentence career overview tailored to this role");
      expect(prompt).toContain("Never write verbless telegraphic noun fragments");
      expect(prompt).toContain(
        "Even when the saved Profile summary contains a third-person verb like 'ships'",
      );
      expect(prompt).toContain("systems originally helped build");
      expect(prompt).toContain("applying recorded AWS...");
    }

    const draft = ResumeDraftSchema.parse({
      id: "draft_timeline_test",
      jobId: "job_1",
      templateId: "classic_ats",
      status: "needs_review",
      generationMethod: "ai",
      targetPageCount: 1,
      createdAt: "2026-12-14T00:00:00.000Z",
      updatedAt: "2026-12-14T00:00:00.000Z",
      sections: [
        {
          id: "section_experience",
          kind: "experience",
          label: "Experience",
          sortOrder: 0,
          included: true,
          origin: "ai_generated",
          updatedAt: "2026-12-14T00:00:00.000Z",
          entries: [
            {
              id: "exp_1",
              entryType: "experience",
              title: "Accounts payable specialist",
              subtitle: "Alder Stone Supply",
              dateRange: "Sep 2022 – Present",
              startDate: "2022-09",
              endDate: null,
              isCurrent: true,
              sortOrder: 0,
              included: true,
              origin: "ai_generated",
              updatedAt: "2026-12-14T00:00:00.000Z",
              bullets: [],
            },
          ],
          bullets: [],
        },
      ],
    });

    let readContextPayload: Record<string, unknown> | null = null;
    let editSystemPrompt = "";
    const baseClient = createDeterministicJobFinderAiClient();
    const client: AgentCapableJobFinderAiClient = {
      ...baseClient,
      chatWithTools(messages) {
        editSystemPrompt =
          messages.find((m) => m.role === "system")?.content ?? "";
        readContextPayload = JSON.parse(
          messages.find((m) => m.role === "user")?.content ?? "{}",
        ) as Record<string, unknown>;
        return Promise.resolve({
          toolCalls: [
            {
              id: "call_reply",
              type: "function",
              function: {
                name: "set_response_content",
                arguments: JSON.stringify({ content: "Checked timeline." }),
              },
            },
            {
              id: "call_finish",
              type: "function",
              function: { name: "finish_task", arguments: "{}" },
            },
          ],
        });
      },
    };

    await runResumeEditAgentTask({
      client,
      request: {
        draft,
        job: createJobPosting(),
        request: "Check my AP tenure.",
        tailoringStrength: "balanced",
      },
    });

    expect(editSystemPrompt).toContain("Use asOfDate and draftTimeline");
    expect(readContextPayload).not.toBeNull();
    expect(readContextPayload!.asOfDate).toBe(today);
    const draftTimeline = readContextPayload!.draftTimeline as {
      asOfDate: string;
      roleSpans: Array<{ entryId: string; duration: string | null }>;
    };
    expect(draftTimeline.asOfDate).toBe(today);
    expect(draftTimeline.roleSpans[0]?.entryId).toBe("exp_1");
    expect(draftTimeline.roleSpans[0]?.duration).toContain(`as of ${today}`);
  });
});
