import {
  AgentProviderStatusSchema,
  CandidateProfileSchema,
  ResumeDocumentBundleSchema,
  formatProofBankForModel,
} from "@nestor/contracts";
import { describe, expect, it } from "vitest";
import {
  buildWriterProfileOutline,
  runProfileCopilotAgentTask,
} from "./agent-capabilities";
import { buildDeterministicStructuredResumeDraft } from "./deterministic/tailoring";
import { buildResumeRewriteProposalPrompt } from "./openai-compatible";
import {
  buildFitVerdictContext,
  buildFullFitPerson,
  buildJobFitJudgingPayload,
} from "./openai-compatible-fit";
import { compactOpenAiCompatibleUserPayload } from "./openai-compatible-request-compaction";
import {
  adjudicateOpenAiCompatibleResumeImportCandidates,
  extractOpenAiCompatibleResumeImportStage,
} from "./openai-compatible-resume-import";
import { buildResumeGenerationEvidenceCatalog } from "./resume-generation-grounding";
import {
  createJobPosting,
  createPreferences,
  createProfile,
  createSettings,
} from "./test-fixtures";

function buildMultiEmployerProfile() {
  return CandidateProfileSchema.parse({
    ...createProfile(),
    experiences: [
      {
        id: "exp_northwind",
        companyName: "Northwind Commerce",
        title: "Senior Full-Stack Engineer",
        startDate: "2024-01",
        isCurrent: true,
        summary: "Builds e-commerce APIs and customer storefront experiences.",
        achievements: [
          "Cut checkout page latency by 35% through edge caching.",
          "Standardized storefront API reliability checks across deployment pipelines.",
        ],
        skills: ["TypeScript", "React", "SQL"],
      },
      {
        id: "exp_harbor",
        companyName: "Harbor Data L.L.C",
        title: "Database Consultant",
        startDate: "2021-06",
        endDate: "2023-12",
        summary: "Optimized relational databases and reporting queries.",
        achievements: [
          "Optimized SQL Server stored procedures and composite indexes, cutting critical billing query times by up to 55%.",
        ],
        skills: ["SQL Server", "C#"],
      },
    ],
    projects: [
      {
        id: "proj_ledger",
        name: "LedgerBench",
        role: "Creator",
        summary: "SQLite WAL benchmarking suite.",
        outcome: "Used by 1,200 developers.",
        skills: ["SQLite", "TypeScript"],
      },
    ],
    proofBank: [
      {
        id: "proof_harbor_sql",
        title: "Database Consultant",
        claim:
          "Optimized SQL Server stored procedures and composite indexes, cutting critical billing query times by up to 55%.",
        heroMetric: "55%",
        supportingContext:
          "Optimized relational databases and reporting queries.",
      },
      {
        id: "proof_project_bench",
        title: "WAL benchmark adoption",
        claim: "Reached 1,200 developers with LedgerBench.",
        projectIds: ["proj_ledger"],
      },
      {
        id: "proof_unattributed",
        title: "Storefront API reliability mentoring",
        claim:
          "Coached engineers on storefront API reliability checks and incident drills.",
        supportingContext:
          "Unlinked workshop notes that must never be attached to an employer role.",
      },
    ],
  });
}

describe("resume generation proof-bank employer provenance", () => {
  it("attaches employer, project, and unattributed provenance to every proof item in groundingEvidence and writer outline", () => {
    const profile = buildMultiEmployerProfile();
    const input = {
      profile,
      job: createJobPosting(),
      searchPreferences: createPreferences(),
      settings: createSettings(),
      resumeText: profile.baseResume.textContent,
    };

    const catalog = buildResumeGenerationEvidenceCatalog(input);
    const sqlClaim = catalog.find(
      (item) => item.id === "proof:proof_harbor_sql:claim",
    );
    const sqlMetric = catalog.find(
      (item) => item.id === "proof:proof_harbor_sql:heroMetric",
    );
    expect(sqlClaim?.provenance).toMatchObject({
      attribution: "experience",
      experienceId: "exp_harbor",
      employerName: "Harbor Data L.L.C",
      roleTitle: "Database Consultant",
      label: "Harbor Data L.L.C — Database Consultant",
    });
    expect(sqlMetric?.provenance).toEqual(sqlClaim?.provenance);

    const projectClaim = catalog.find(
      (item) => item.id === "proof:proof_project_bench:claim",
    );
    expect(projectClaim?.provenance).toMatchObject({
      attribution: "project",
      employerName: null,
      label: "Project: LedgerBench",
      projects: [{ id: "proj_ledger", name: "LedgerBench", role: "Creator" }],
    });

    const unattributedClaim = catalog.find(
      (item) => item.id === "proof:proof_unattributed:claim",
    );
    expect(unattributedClaim?.provenance).toMatchObject({
      attribution: "unattributed",
      employerName: null,
      experienceId: null,
      label: "Unattributed (no employer or project linked)",
    });
    expect(unattributedClaim?.provenance?.note).toContain("Do not attribute");

    const outline = buildWriterProfileOutline(profile, {
      textContent: profile.baseResume.textContent,
    });
    expect(outline.proofBank).toMatchObject([
      {
        id: "proof_harbor_sql",
        provenance: {
          experienceId: "exp_harbor",
          employerName: "Harbor Data L.L.C",
        },
      },
      {
        id: "proof_project_bench",
        provenance: {
          attribution: "project",
          employerName: null,
        },
      },
      {
        id: "proof_unattributed",
        provenance: {
          attribution: "unattributed",
          employerName: null,
        },
      },
    ]);
  });

  it("keeps summary and revision guidance consistent with full drafts at every level", () => {
    for (const mode of ["conservative", "balanced", "aggressive"] as const) {
      for (const revising of [false, true]) {
        const prompt = buildResumeRewriteProposalPrompt(mode, revising);
        expect(prompt).toContain("what this employer needs the person to own");
        expect(prompt).toContain("keep the official title alongside it");
        expect(prompt).toContain(
          "strongest relevant result, scale of work or distinctive qualification",
        );
        expect(prompt).toContain("They can draw on the same work");
        expect(prompt).not.toContain("reserve the strongest results");
        expect(prompt).not.toContain("Use a different example");
        expect(prompt).toContain("the person's actual proficiency");
        expect(prompt).toContain(
          "profile:yearsExperience and careerTimeline.datedNonOverlappingSpan describe the whole career across roles",
        );
        expect(prompt).toContain("careerTimeline.datedSkillSpans");
        expect(prompt).toContain("keeping a method with the step it served");
        expect(prompt).toContain(
          "In private review notes (assumption), state BOTH",
        );
        expect(prompt).toContain(
          "cite the specific role timeline IDs (experience:<id>:role)",
        );
        expect(prompt).toContain("must use past tense throughout");
        expect(prompt).toContain("measure the roles that mention a skill");
        expect(prompt).toContain("Keep references to records, evidence, proposals and source material in the private review notes");
        expect(prompt).toContain("Explain the added part in assumption");
        expect(prompt).toContain("each employer's business, customers and data");
        expect(prompt).toContain("the entire label of each skill");
        expect(prompt).toContain("give the skill its own structured entry with evidenceRefs");
        expect(prompt).toContain("the exact changed or added claim");
        expect(prompt).toContain("explain the exact timeline basis and arithmetic");
        expect(prompt).toContain("keep the bullets intact");
        expect(prompt).toContain(
          "consistent resume voice in the summary, bullets and targeted edits",
        );
        expect(prompt).toContain(
          "‘build’ for ongoing work and past tense (‘Built’, ‘Shipped’, ‘Reduced’, ‘Cut’) for every completed build, project, or deliverable with achieved metrics",
        );
      }
    }
  });

  it("applies employer-scoped proof provenance guidance uniformly across all tailoring modes (ADR 0018)", () => {
    for (const mode of ["conservative", "balanced", "aggressive"] as const) {
      const prompt = buildResumeRewriteProposalPrompt(mode);
      expect(prompt).toContain(
        "may cite a proof:* item only when its provenance links it to that exact experience or project",
      );
      expect(prompt).toContain(
        "Never transfer a metric or achievement across employers or projects",
      );
    }
  });

  it("prevents deterministic tailoring from attaching another employer's or unattributed proof context to a role", () => {
    const profile = buildMultiEmployerProfile();
    // Explicitly link a proof with storefront vocabulary to Harbor so overlap alone cannot cross employers.
    profile.proofBank.push(
      CandidateProfileSchema.parse({
        ...profile,
        proofBank: [
          {
            id: "proof_cross_employer_trap",
            title: "Storefront API reliability",
            claim:
              "Standardized storefront API reliability checks across deployment pipelines.",
            supportingContext:
              "HARBOR_ONLY_SUPPORTING_CONTEXT that must never leak onto Northwind Commerce.",
            experienceId: "exp_harbor",
          },
        ],
      }).proofBank[0]!,
    );

    const draft = buildDeterministicStructuredResumeDraft({
      profile,
      job: createJobPosting(),
      searchPreferences: createPreferences(),
      settings: createSettings(),
      resumeText: profile.baseResume.textContent,
    });

    const northwindEntry = draft.experienceEntries.find(
      (entry) => entry.profileRecordId === "exp_northwind",
    );
    expect(northwindEntry).toBeDefined();
    expect(northwindEntry!.bullets.join(" ")).not.toContain(
      "HARBOR_ONLY_SUPPORTING_CONTEXT",
    );
    expect(northwindEntry!.bullets.join(" ")).not.toContain(
      "Unlinked workshop notes",
    );
  });

  it("never leaks employer-only ambiguous Orchid proof across Orchid LLC and Orchid Ltd in deterministic tailoring", () => {
    const profile = CandidateProfileSchema.parse({
      ...createProfile(),
      experiences: [
        {
          id: "exp_orchid_llc",
          companyName: "Orchid LLC",
          title: "Backend Engineer",
          startDate: "2023-01",
          isCurrent: true,
          achievements: [
            "Built billing reporting endpoints for finance teams.",
          ],
          skills: ["SQL", "TypeScript"],
        },
        {
          id: "exp_orchid_ltd",
          companyName: "Orchid Ltd",
          title: "Platform Engineer",
          startDate: "2021-01",
          endDate: "2022-12",
          achievements: ["Built billing reporting endpoints for analytics."],
          skills: ["SQL", "Go"],
        },
      ],
      proofBank: [
        {
          id: "proof_orchid_ambiguous",
          title: "Billing reporting speedup",
          claim:
            "Built billing reporting endpoints with 55% faster throughput.",
          heroMetric: "55%",
          supportingContext:
            "AMBIGUOUS_ORCHID_55_PERCENT_CONTEXT that must not attach to either entity.",
          employerName: "Orchid",
          roleTitle: "Database Lead",
        },
      ],
    });

    const draft = buildDeterministicStructuredResumeDraft({
      profile,
      job: createJobPosting(),
      searchPreferences: createPreferences(),
      settings: createSettings(),
      resumeText: profile.baseResume.textContent,
    });

    const allBullets = draft.experienceEntries
      .flatMap((entry) => entry.bullets)
      .join(" ");
    expect(allBullets).not.toContain("AMBIGUOUS_ORCHID_55_PERCENT_CONTEXT");
    expect(allBullets).not.toContain("55%");
  });

  it("never emits an unverified supportingContext dollar figure under an employer in any tailoring mode", () => {
    const profile = CandidateProfileSchema.parse({
      ...createProfile(),
      experiences: [
        {
          id: "exp_alpha",
          companyName: "Alpha Cloud",
          title: "Backend Engineer",
          startDate: "2023-01",
          isCurrent: true,
          achievements: [
            "Reduced payment settlement latency by 30% across European rails.",
          ],
          skills: ["SQL", "TypeScript"],
        },
      ],
      proofBank: [
        {
          id: "proof_unverified_dollar",
          title: "Settlement latency win",
          claim:
            "Reduced payment settlement latency by 30% across European rails.",
          heroMetric: "30%",
          supportingContext:
            "Saved $2 million on global cloud spend through custom contracts.",
        },
      ],
    });

    for (const tailoringMode of [
      "conservative",
      "balanced",
      "aggressive",
    ] as const) {
      const draft = buildDeterministicStructuredResumeDraft({
        profile,
        job: createJobPosting(),
        searchPreferences: { ...createPreferences(), tailoringMode },
        settings: createSettings(),
        resumeText: profile.baseResume.textContent,
      });
      const allBullets = draft.experienceEntries
        .flatMap((entry) => entry.bullets)
        .join(" ");
      expect(allBullets).not.toContain("$2 million");
    }
  });

  it("shares resolved provenance across compact batch fit and full fit, invalidating verdicts on project-link edits while keeping empty-proofBank keys stable", () => {
    const emptyProfile = CandidateProfileSchema.parse({
      ...createProfile(),
      proofBank: [],
    });
    expect(buildFullFitPerson(emptyProfile).proofBank).toEqual([]);

    const profile = buildMultiEmployerProfile();
    const preferences = createPreferences();
    const batchPayload = buildJobFitJudgingPayload({
      assessmentDate: "2026-12-08",
      profile,
      searchPreferences: preferences,
      jobs: [{ jobId: "job_1", posting: createJobPosting() }],
    });

    expect(batchPayload.person.proofBank[0]).toMatchObject({
      heroMetric: "55%",
      provenance: {
        attribution: "experience",
        source: "inferred",
        experienceId: "exp_harbor",
        employerName: "Harbor Data L.L.C",
        roleTitle: "Database Consultant",
      },
    });

    const fullBefore = buildFitVerdictContext(profile, preferences);
    expect(fullBefore.person.proofBank[1]).toMatchObject({
      id: "proof_project_bench",
      projectIds: ["proj_ledger"],
      provenance: {
        attribution: "project",
        source: "saved",
        label: "Project: LedgerBench",
      },
    });

    const editedProjectLink = CandidateProfileSchema.parse({
      ...profile,
      proofBank: profile.proofBank.map((entry) =>
        entry.id === "proof_project_bench"
          ? { ...entry, projectIds: [] }
          : entry,
      ),
    });
    const fullAfter = buildFitVerdictContext(editedProjectLink, preferences);
    expect(JSON.stringify(fullAfter)).not.toBe(JSON.stringify(fullBefore));
  });

  it("sends resolved proof-bank provenance over the wire in resume import stages (with stable prompt-cache prefix), adjudication, profile copilot, and compaction", async () => {
    const profile = buildMultiEmployerProfile();
    const preferences = createPreferences();
    const documentBundle = ResumeDocumentBundleSchema.parse({
      id: "bundle_1",
      runId: "run_1",
      sourceResumeId: profile.baseResume.id,
      sourceFileKind: "pdf",
      primaryParserKind: "pdfjs_text",
      parserKinds: ["pdfjs_text"],
      createdAt: "2026-12-08T00:00:00.000Z",
      warnings: [],
      fullText: "Jordan Rivera — Experience at Harbor Data L.L.C.",
      blocks: [
        {
          id: "block_1",
          pageNumber: 1,
          readingOrder: 1,
          sectionHint: "experience",
          kind: "paragraph",
          text: "Harbor Data L.L.C — Database Consultant: Cut billing query times by 55%.",
        },
      ],
    });
    const providerStatus = AgentProviderStatusSchema.parse({
      kind: "openai_compatible",
      role: "chat",
      ready: true,
      label: "Synthetic OpenAI",
      model: "synthetic-model",
      baseUrl: "https://api.synthetic.test",
      modelContextWindowTokens: 128_000,
      detail: "Ready",
    });

    // 1. Resume import extraction stages: resolved provenance + byte-identical stableLead across stages.
    const capturedImportPayloads: Array<{
      payload: unknown;
      stableLead?: string;
    }> = [];
    for (const stage of ["experience", "shared_memory"] as const) {
      await extractOpenAiCompatibleResumeImportStage({
        stageInput: {
          stage,
          existingProfile: profile,
          existingSearchPreferences: preferences,
          documentBundle,
        },
        status: providerStatus,
        timeoutMs: 10_000,
        fetchModelJson: (_op, _prompt, payload, options) => {
          capturedImportPayloads.push({
            payload,
            ...(options?.promptCache?.stableLead
              ? { stableLead: options.promptCache.stableLead }
              : {}),
          });
          return Promise.resolve({ candidates: [], notes: [] });
        },
      });
    }

    expect(capturedImportPayloads).toHaveLength(2);
    expect(capturedImportPayloads[0]?.stableLead).toBeDefined();
    expect(capturedImportPayloads[0]?.stableLead).toBe(
      capturedImportPayloads[1]?.stableLead,
    );
    const importProofBank = (
      capturedImportPayloads[0]?.payload as {
        existingProfile: {
          proofBank: Array<{ id: string; provenance?: unknown }>;
        };
      }
    ).existingProfile.proofBank;
    expect(importProofBank[0]?.provenance).toMatchObject({
      attribution: "experience",
      source: "inferred",
      experienceId: "exp_harbor",
      employerName: "Harbor Data L.L.C",
    });

    // 2. Resume import adjudication: resolved provenance in existingProfile.
    let capturedAdjudicationPayload: unknown = null;
    await adjudicateOpenAiCompatibleResumeImportCandidates({
      adjudicationInput: {
        existingProfile: profile,
        existingSearchPreferences: preferences,
        documentBundle,
        candidates: [],
      },
      status: providerStatus,
      timeoutMs: 10_000,
      fetchModelJson: (_op, _prompt, payload) => {
        capturedAdjudicationPayload = payload;
        return Promise.resolve({ candidates: [], notes: [], warnings: [] });
      },
    });
    const adjProofBank = (
      capturedAdjudicationPayload as {
        existingProfile: {
          proofBank: Array<{ id: string; provenance?: unknown }>;
        };
      }
    ).existingProfile.proofBank;
    expect(adjProofBank[0]?.provenance).toMatchObject({
      attribution: "experience",
      source: "inferred",
      experienceId: "exp_harbor",
      employerName: "Harbor Data L.L.C",
    });

    // 3. Profile Copilot agent task: both buildContext and read_profile_context carry provenance.
    let capturedCopilotUserMessages: string[] = [];
    let copilotTurn = 0;
    await runProfileCopilotAgentTask({
      client: {
        getStatus: () => providerStatus,
        chatWithTools: (
          messages: ReadonlyArray<{ content?: string | null }>,
        ) => {
          copilotTurn += 1;
          capturedCopilotUserMessages = messages.map((m) => m.content ?? "");
          if (copilotTurn === 1) {
            return Promise.resolve({
              content: "",
              toolCalls: [
                {
                  id: "call_1",
                  type: "function",
                  function: {
                    name: "read_profile_context",
                    arguments: "{}",
                  },
                },
              ],
            });
          }
          if (copilotTurn === 2) {
            return Promise.resolve({
              content: "",
              toolCalls: [
                {
                  id: "call_2",
                  type: "function",
                  function: {
                    name: "set_response_content",
                    arguments: JSON.stringify({
                      content: "Checked proof bank.",
                    }),
                  },
                },
              ],
            });
          }
          return Promise.resolve({
            content: "",
            toolCalls: [
              {
                id: "call_3",
                type: "function",
                function: {
                  name: "finish_task",
                  arguments: "{}",
                },
              },
            ],
          });
        },
      } as never,
      request: {
        profile,
        searchPreferences: preferences,
        request: "Which employer does the 55% SQL metric belong to?",
        context: { surface: "profile", section: "background" },
        relevantReviewItems: [],
      },
    });
    const copilotWireText = capturedCopilotUserMessages.join("\n");
    expect(copilotWireText).toContain('"employerName":"Harbor Data L.L.C"');
    expect(copilotWireText).toContain('"source":"inferred"');

    // 4. Request compaction preserves provenance objects on kept proofBank entries.
    const compacted = compactOpenAiCompatibleUserPayload({
      operation: "reviseCandidateProfile",
      modelContextWindowTokens: 16_000,
      systemPrompt: "Compact test",
      userPayload: {
        profile: {
          ...profile,
          summary: "Long synthetic summary ".repeat(1600),
          proofBank: Array.from({ length: 12 }, (_, idx) => ({
            ...formatProofBankForModel(profile)[0]!,
            id: `proof_compacted_${idx}`,
            supportingContext: "Detailed context ".repeat(120),
          })),
        },
      },
    }) as {
      profile: {
        proofBank: Array<{ id: string; provenance?: Record<string, unknown> }>;
      };
    };
    expect(compacted.profile.proofBank.length).toBeGreaterThan(0);
    expect(compacted.profile.proofBank.length).toBeLessThanOrEqual(8);
    for (const kept of compacted.profile.proofBank) {
      expect(kept.provenance).toMatchObject({
        attribution: "experience",
        source: "inferred",
        experienceId: "exp_harbor",
        employerName: "Harbor Data L.L.C",
      });
    }
  });

  it("shares employer-ready voice, anti-meta-prose, recorded role headline, and clean skill capitalization across all tailoring modes", () => {
    for (const mode of ["conservative", "balanced", "aggressive"] as const) {
      const prompt = buildResumeRewriteProposalPrompt(mode);
      expect(prompt).toContain("Proposed delivery adds FastAPI services");
      expect(prompt).toContain("never use explicit first-person pronouns");
      expect(prompt).toContain("third-person singular '-s' verbs");
      expect(prompt).toContain("Omit a role summary when the bullets already carry the role's substance");
      expect(prompt).toContain("own recorded current role title from experience:<id>:role");
      expect(prompt).toContain("clean resume capitalization");
    }
  });
});
