import { expect, test, vi } from "vitest";
import {
  createJobFinderAiClientFromEnvironment,
  buildResumeRewriteProposalPrompt,
} from "./openai-compatible";
import { completeTailoredResumeDraft } from "./openai-compatible-shared";
import {
  createEnvironment,
  createJobPosting,
  createPreferences,
  createProfile,
  createSettings,
} from "./test-fixtures";

test("Aggressive Muse writing and claim checks use Responses at their task efforts", async () => {
  const requests: Array<{
    url: string;
    body: {
      model: string;
      reasoning?: { effort: string };
      input?: unknown[];
      messages?: unknown;
      tools?: Array<{ name?: string }>;
    };
  }> = [];
  let writerTurns = 0;
  const fetchMock = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation((url, init) => {
      const body = JSON.parse(
        typeof init?.body === "string" ? init.body : "{}",
      ) as (typeof requests)[number]["body"];
      const requestUrl =
        typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
      requests.push({ url: requestUrl, body });
      const names = body.tools?.length
        ? (++writerTurns, ["compose_resume_proposal"])
        : [];
      const output = names.length
        ? names.map((name) => ({
            type: "function_call",
            call_id: `call_${writerTurns}_${name}`,
            name,
            arguments:
              name === "compose_resume_proposal"
                ? JSON.stringify({
                    proposal: {
                      summary: {
                        text: "Maintained a synthetic migration ledger.",
                        evidenceRefs: ["baseResume:text"],
                      },
                    },
                  })
                : "{}",
          }))
        : [
            {
              type: "message",
              role: "assistant",
              content: [
                {
                  type: "output_text",
                  text: JSON.stringify({
                    checks: [
                      {
                        id: "line_1",
                        verdict: "supported",
                        reason: "Matches the synthetic evidence",
                        evidenceIds: ["1"],
                      },
                    ],
                  }),
                },
              ],
            },
          ];
      return Promise.resolve(
        new Response(
          JSON.stringify({
            id: "synthetic_response",
            status: "completed",
            output,
          }),
          { headers: { "content-type": "application/json" } },
        ),
      );
    });
  try {
    const client = createJobFinderAiClientFromEnvironment(
      createEnvironment({
        NESTOR_AI_MODEL: "separate-primary",
        NESTOR_AI_API_MODE: "chat_completions",
        NESTOR_AI_AGGRESSIVE_MODEL: "muse-spark-1.3-contributor",
        NESTOR_AI_AGGRESSIVE_API_MODE: "responses",
        NESTOR_AI_AGGRESSIVE_REASONING_EFFORT: "xhigh",
      }),
    );
    const profile = createProfile();
    const resumeText = "Maintained a synthetic migration ledger.";
    profile.baseResume.textContent = resumeText;
    const draft = await client.createResumeDraft({
      profile,
      job: createJobPosting(),
      settings: createSettings(),
      searchPreferences: {
        ...createPreferences(),
        tailoringMode: "aggressive",
      },
      resumeText,
    });
    expect(draft.summary).toBe(resumeText);
    expect(draft.generationProvenance?.method).toBe("ai");
    expect(writerTurns).toBe(1);
    const checks = await client.checkResumeClaims?.({
      tailoringStrength: "aggressive",
      job: {
        title: "Synthetic engineer",
        company: "Synthetic employer",
        description: "Maintains a synthetic migration ledger.",
      },
      evidence: [{ id: "baseResume:text", text: resumeText }],
      resumeText,
      claims: [{ id: "line_1", section: "Summary", text: resumeText }],
    });
    expect(checks?.[0]?.verdict).toBe("supported");
    expect(checks?.[0]?.evidenceIds).toEqual(["baseResume:text"]);
    expect(requests).toHaveLength(2);
    for (const request of requests) {
      expect(request.url).toBe("https://example.com/v1/responses");
      expect(request.body.model).toBe("muse-spark-1.3-contributor");
      expect(request.body.input).toBeDefined();
      expect(request.body.messages).toBeUndefined();
    }
    expect(requests.map((request) => request.body.reasoning?.effort)).toEqual([
      "xhigh",
      "xhigh",
    ]);
  } finally {
    fetchMock.mockRestore();
  }
});

test.each(["conservative", "balanced", "aggressive"] as const)(
  "%s writer gets the same prose and relevant-project instructions",
  (mode) => {
    const prompt = buildResumeRewriteProposalPrompt(mode);
    expect(prompt).toContain(
      "Give each clause the subject it needs and cut needless repetition.",
    );
    expect(prompt).toContain(
      "Use separate clauses or sentences for distinct results, giving each its own verb.",
    );
    expect(prompt).toContain(
      "Keep each number, time span, and qualifier with the fact it describes.",
    );
    expect(prompt).toContain(
      "Turn standalone feature lists into sentences that say what the product does.",
    );
    expect(prompt).toContain(
      "The opening verb can leave the candidate implied; recast a dependent clause if it needs its own subject.",
    );
    expect(prompt).toContain(
      "Join setup, action and result when they describe the same accomplishment.",
    );
    // R12: three resumes turned "the systems I originally helped build" into
    // "the systems originally helped build" by deleting the pronoun.
    expect(prompt).toContain(
      "A resume line leaves the candidate implied only at its opening verb.",
    );
    expect(prompt).toContain(
      "Keep the scope of credit intact and keep each position in its own period",
    );
    expect(prompt).toContain("Omit the backstory from the current role.");
    expect(prompt).not.toContain("tools helped build");
    expect(prompt).toContain("check that every verb has its subject");
    expect(prompt).toContain(
      "supply a clean summary in the corresponding experienceEntries or projectEntries proposal",
    );
    expect(prompt).toContain(
      'refine it to a clean, authentic candidate role title by returning {"id":"headline","text":"..."}',
    );
    expect(prompt).not.toContain(
      "Do not substitute the posting title for the supplied headline.",
    );
    expect(prompt).toContain(
      "a Staff posting does not make a Senior candidate Staff",
    );
    expect(prompt).toContain("without manufacturing a generic duty bullet");
    expect(prompt).toContain("without cover-letter promises");
    expect(prompt).toContain(
      "compare them with the achievements and evidence for every saved role and project, including records outside the selected base resume",
    );
    expect(prompt).toContain(
      "When a project is the clearest proof of a core requirement, show what the candidate did in that project",
    );
    expect(prompt).toContain(
      'mark any project you decide to leave out with {"profileRecordId":"...","hidden":true}',
    );
    expect(prompt).toContain(
      "Translate each past job title into a natural title a recruiter would use for the person in that role. Preserve the role's function, scope and seniority.",
    );
    expect(prompt).toContain(
      "'Especialista en calidad' names the person holding the role",
    );
    expect(prompt).toContain(
      "Put a project's launch or availability status in its outcome field",
    );
    expect(prompt).not.toContain("what you would do for this team");
    if (mode === "aggressive") {
      expect(prompt).toContain("Adjacent skills, frameworks, libraries and tools");
      expect(prompt).toContain("Inferred durations and experience figures");
      expect(prompt).toContain("inferred:true");
      expect(prompt).toContain("skills-only additions");
      expect(prompt).toContain("welcome guests via Zendesk");
      expect(prompt).toContain("from first message to resolution");
      expect(prompt).toContain("two years using Zendesk ticket queues");
      expect(prompt).toContain("multi-team platform scope");
      expect(prompt).toContain("clinical or professional licenses");
      expect(prompt).toContain("clearly distinguishes what is proposed from what is recorded");
    } else {
      expect(prompt).not.toContain("Adjacent skills, frameworks, libraries and tools");
      expect(prompt).not.toContain("Inferred durations and experience figures");
      expect(prompt).toContain("Outside aggressive mode, use only claims, numbers, technologies, scope, and outcomes stated in the cited evidence.");
    }
  },
);

test("completeTailoredResumeDraft parses structured skill proposals alongside plain recorded skills", () => {
  const profile = createProfile();
  profile.skills = ["TypeScript", "React", "REST APIs"];
  const job = {
    ...createJobPosting(),
    title: "Full-Stack TypeScript Engineer",
    description:
      "Need two years with Next.js, Express, NestJS, and GraphQL for customer dashboards.",
    keySkills: ["TypeScript", "Next.js", "Express", "NestJS", "GraphQL"],
  };
  const result = completeTailoredResumeDraft(
    {
      summary: {
        text: "Full-Stack TypeScript Engineer with two years of TypeScript, Next.js, Express, and NestJS delivery.",
        evidenceRefs: ["profile:summary"],
        jobRef: "description",
        inferred: true,
        assumption:
          "Proposed two years with Next.js, Express, and NestJS from your recorded two years of TypeScript work.",
      },
      coreSkills: [
        {
          text: "Next.js",
          evidenceRefs: ["profile:skills"],
          jobRef: "keySkills:1",
          inferred: true,
          assumption:
            "Proposed Next.js, Express, and NestJS from your recorded TypeScript and React work.",
        },
        {
          text: "GraphQL",
          evidenceRefs: ["profile:skills"],
          jobRef: "keySkills:4",
          inferred: true,
          assumption:
            "Proposed GraphQL from your recorded REST API integration work.",
        },
        "TypeScript",
        "React",
      ],
      additionalSkills: [
        {
          text: "Express",
          evidenceRefs: ["profile:skills"],
          jobRef: "keySkills:2",
          assumption:
            "Proposed Next.js, Express, and NestJS from your recorded TypeScript and React work.",
        },
        "REST APIs",
      ],
    },
    {
      profile,
      job,
      settings: createSettings(),
      searchPreferences: {
        ...createPreferences(),
        tailoringMode: "aggressive",
      },
      resumeText: profile.baseResume.textContent,
    },
  );

  expect(result.coreSkills).toEqual(["Next.js", "GraphQL", "TypeScript", "React"]);
  expect(result.coreSkillSources).toEqual([
    {
      text: "Next.js",
      evidenceRefs: ["profile:skills"],
      jobRef: "keySkills:1",
      inferred: true,
      assumption:
        "Proposed Next.js, Express, and NestJS from your recorded TypeScript and React work.",
    },
    {
      text: "GraphQL",
      evidenceRefs: ["profile:skills"],
      jobRef: "keySkills:4",
      inferred: true,
      assumption:
        "Proposed GraphQL from your recorded REST API integration work.",
    },
  ]);
  expect(result.additionalSkills).toEqual(["Express", "REST APIs"]);
  expect(result.additionalSkillSources).toEqual([
    {
      text: "Express",
      evidenceRefs: ["profile:skills"],
      jobRef: "keySkills:2",
      inferred: true,
      assumption:
        "Proposed Next.js, Express, and NestJS from your recorded TypeScript and React work.",
    },
  ]);
});
