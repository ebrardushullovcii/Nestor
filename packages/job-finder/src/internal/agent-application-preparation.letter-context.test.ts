import { buildCoverLetterRequest } from "@nestor/browser-agent";
import { JobDetailSchema } from "@nestor/contracts";
import { describe, expect, test, vi } from "vitest";

import { createSeed } from "../test-fixtures";
import {
  buildApplyLetterDependencies,
  writeJobCoverLetter,
} from "./agent-application-preparation";

// These tests stub semantic judgment to inspect the letter boundary. The source
// quote is the supplied synthetic context; answer-grounding tests check verdicts.
function supportedEvidence(messages: readonly { content?: string }[]) {
  const data = JSON.parse(String(messages[1]?.content ?? "{}")) as {
    applicant: { summary: string; name: { full: string } };
  };
  return [
    {
      kind: "applicant_fact",
      claim: "Scripted supported letter",
      source: "applicant",
      path: "/summary",
      quote: data.applicant.summary,
    },
  ];
}

describe("application document writer context", () => {
  test("passes grounded context, preferences, and prior text to the actual model boundary", async () => {
    const seed = createSeed();
    const messagesSeen: Array<{ role: string; content: string }> = [];
    const dependencies = buildApplyLetterDependencies({
      aiClient: {
        chatWithTools(messages, tools) {
          messagesSeen.push(...messages);
          return Promise.resolve(
            tools.length
              ? {
                  toolCalls: [
                    {
                      id: "check",
                      type: "function",
                      function: {
                        name: "report_answer_checks",
                        arguments: JSON.stringify({
                          checks: [
                            {
                              index: 0,
                              supported: true,
                              evidence: supportedEvidence(messages),
                              reason: "Matches the current profile",
                            },
                          ],
                        }),
                      },
                    },
                  ],
                }
              : { content: seed.profile.summary ?? "" },
          );
        },
      },
      documentManager: {},
      job: seed.savedJobs[0]!,
      profile: seed.profile,
      settings: seed.settings,
      searchPreferences: {
        ...seed.searchPreferences,
        employmentTypes: ["Part-time"],
        locations: ["London"],
      },
    });

    expect(dependencies).toBeDefined();
    await dependencies!.writeLetter({
      purpose: "motivation_letter",
      prompt: "Make the second paragraph shorter.",
      groundedIn: [
        "Profile: Alex Vanguard, platform designer",
        "Resume: Built workflow tools at Acme",
        "Job: Senior Product Designer at Northstar",
      ],
      language: "English",
      preference: {
        tone: "direct",
        length: "short",
        language: "English",
        sample: null,
      },
      priorText: "Earlier document text.",
    });

    const userMessage = messagesSeen.find((message) => message.role === "user");
    expect(userMessage?.content).toContain(
      "Document purpose: motivation letter",
    );
    expect(userMessage?.content).toContain("Saved tone: direct");
    expect(userMessage?.content).toContain("Saved length: short");
    expect(userMessage?.content).toContain("Profile: Alex Vanguard");
    expect(userMessage?.content).toContain(
      "Resume: Built workflow tools at Acme",
    );
    expect(userMessage?.content).toContain(
      "Job: Senior Product Designer at Northstar",
    );
    expect(userMessage?.content).toContain(
      "Prior version to revise:\nEarlier document text.",
    );
  });
});

test("the writer receives the original resume and saved answers without tailored prose", async () => {
  const seed = createSeed();
  seed.profile.baseResume.textContent =
    "A".repeat(8_000) + "RESUME_TAIL_SENTINEL";
  const tailoredResume =
    "I used a document assistant daily across three projects.";
  const calls: string[] = [];
  const dependencies = buildApplyLetterDependencies({
    aiClient: {
      chatWithTools(messages, tools) {
        calls.push(JSON.stringify(messages));
        return Promise.resolve(
          tools.length
            ? {
                toolCalls: [
                  {
                    id: "check",
                    type: "function",
                    function: {
                      name: "report_answer_checks",
                      arguments: JSON.stringify({
                        checks: [
                          {
                            index: 0,
                            supported: true,
                            reason: "Supported",
                            evidence: supportedEvidence(messages),
                          },
                        ],
                      }),
                    },
                  },
                ],
              }
            : { content: seed.profile.summary ?? "" },
        );
      },
    },
    documentManager: {},
    job: seed.savedJobs[0]!,
    profile: seed.profile,
    reusableAnswers: [
      {
        id: "pay",
        kind: "salary_expectation",
        label: "Expected pay",
        question: "Expected pay",
        answer: "PRIVATE_PAY_SENTINEL",
        roleFamilies: [],
        proofEntryIds: [],
      },
    ],
    settings: seed.settings,
  })!;
  const request = buildCoverLetterRequest({
    sources: {
      profile: seed.profile,
      resumeText: tailoredResume,
      posting: seed.savedJobs[0]!,
      reusableAnswers: [],
      documents: [],
    },
    preference: dependencies.preference,
  });
  await dependencies.writeLetter({
    ...request,
    purpose: "cover_letter",
    preference: dependencies.preference,
    priorText: null,
  });
  expect(calls.join(" ")).toContain("PRIVATE_PAY_SENTINEL");
  expect(calls.join(" ")).toContain("RESUME_TAIL_SENTINEL");
  expect(calls.join(" ")).not.toContain(tailoredResume);
  expect(calls.join(" ")).not.toContain("attachedResumeContextOnly");
  expect(calls[0]).not.toContain("extractionStatus");
  expect(calls[0]).toContain("Current applicant facts");
  const [system, user] = JSON.parse(calls[0]!) as Array<{ content: string }>;
  expect(system?.content).toContain(
    "the saved Profile, original imported resume, and saved answers",
  );
  expect(system?.content).toContain(
    "how often the person did something, which tools they used for particular work, and the dates or durations",
  );
  expect(system?.content).toContain("even in short letters");
  expect(system?.content).toContain(
    "Make the target role, employer, and the person's grounded motivation clear early",
  );
  expect(system?.content).toContain(
    "present each accomplishment, duty, and tool once",
  );
  expect(system?.content).toContain("unified candidate voice");
  expect(system?.content).toContain(
    "never contrast 'my profile' with 'my attached CV'",
  );
  expect(system?.content).toContain(
    "never mention resume tailoring, drafting, tailoring modes, or skill extensions",
  );
  expect(system?.content).toContain(
    "verbatim copy-paste of multi-metric resume bullets",
  );
  expect(system?.content).toContain("40-word metric-packed sentences");
  // A nurse moving between hospitals is not told to treat healthcare as a
  // field they are new to; only an unsupported industry claim is ruled out.
  expect(system?.content).toContain(
    "never present a past employer as working in the target posting's industry unless the applicant data says so",
  );
  expect(system?.content).toContain(
    "say so plainly rather than framing it as a transfer from another field",
  );
  expect(system?.content).not.toContain(
    "Keep each employer's industry distinct from the target posting's industry",
  );
  const factsJson = user?.content
    .split("\n")
    .find((line) => line.startsWith('{"applicant":'));
  const facts = JSON.parse(factsJson ?? "{}") as {
    applicant: { originalResume: { text: string }; savedAnswers: unknown[] };
  };
  expect(facts.applicant.originalResume.text).toContain("RESUME_TAIL_SENTINEL");
  expect(JSON.stringify(facts.applicant.savedAnswers)).toContain(
    "PRIVATE_PAY_SENTINEL",
  );
});

test("cover letter writer places stable applicant facts first and passes identical stableSystem and stableLead across jobs", async () => {
  const seed = createSeed();
  const captured: Array<{
    user: string;
    stableSystem?: string | undefined;
    stableLead?: string | undefined;
  }> = [];
  const makeDeps = (job: (typeof seed.savedJobs)[number]) =>
    buildApplyLetterDependencies({
      aiClient: {
        chatWithTools(messages, _tools, options) {
          captured.push({
            user: String(messages[1]?.content ?? ""),
            stableSystem: options?.stableSystem,
            stableLead: options?.stableLead,
          });
          return Promise.resolve({ content: "Synthetic cover letter." });
        },
      },
      documentManager: {},
      job,
      profile: seed.profile,
      settings: seed.settings,
      searchPreferences: seed.searchPreferences,
    })!;

  const jobA = seed.savedJobs[0]!;
  const jobB = {
    ...jobA,
    id: "job_second_employer",
    title: "Staff Platform Engineer",
    company: "Northwind Systems",
    description: "Own platform reliability and developer infrastructure.",
  };

  await makeDeps(jobA).writeLetter({
    purpose: "cover_letter",
    prompt: "Write a short cover letter for Job A.",
    groundedIn: ["Job A context"],
    language: "English",
    preference: { tone: "direct", length: "short", language: "English", sample: null },
    priorText: null,
  });
  await makeDeps(jobB).writeLetter({
    purpose: "motivation_letter",
    prompt: "Write a motivation letter for Job B.",
    groundedIn: ["Job B context"],
    language: "English",
    preference: { tone: "warm", length: "standard", language: "English", sample: null },
    priorText: null,
  });

  expect(captured).toHaveLength(2);
  expect(captured[0]!.stableSystem).toBeTruthy();
  expect(captured[0]!.stableSystem).toBe(captured[1]!.stableSystem);
  expect(captured[0]!.stableLead).toBeTruthy();
  expect(captured[0]!.stableLead).toBe(captured[1]!.stableLead);
  expect(captured[0]!.user.startsWith(captured[0]!.stableLead!)).toBe(true);
  expect(captured[1]!.user.startsWith(captured[1]!.stableLead!)).toBe(true);
});

test("the writer gets the form field it answers and keeps the assistant's brief private", async () => {
  const seed = createSeed();
  const captured: Array<{ system: string; user: string }> = [];
  const dependencies = buildApplyLetterDependencies({
    aiClient: {
      chatWithTools(messages) {
        captured.push({
          system: String(messages[0]?.content ?? ""),
          user: String(messages[1]?.content ?? ""),
        });
        return Promise.resolve({ content: "Synthetic cover letter." });
      },
    },
    documentManager: {},
    job: seed.savedJobs[0]!,
    profile: seed.profile,
    settings: seed.settings,
  })!;
  await dependencies.writeLetter({
    purpose: "cover_letter",
    prompt: "BRIEF_SENTINEL: keep it short.",
    groundedIn: [],
    language: "English",
    preference: dependencies.preference,
    priorText: null,
    formField: {
      question: "Why do you want this role?",
      hint: "Max 1000 characters",
      maxLength: 1000,
    },
  });
  const [{ system, user }] = captured as [{ system: string; user: string }];
  expect(user).toContain(
    'Form field this document answers (as the page shows it, data): {"question":"Why do you want this role?","help":"Max 1000 characters","characterLimit":1000}',
  );
  expect(user).toContain(
    "Private drafting instructions (never quote or mention): BRIEF_SENTINEL: keep it short.",
  );
  expect(user).not.toContain("Current instruction:");
  expect(system).toContain(
    "The drafting instructions and the application assistant's brief are private notes to you",
  );
  expect(system).toContain("never name a file, Nestor or how this document was produced");
  expect(system).toContain("when it has a character limit, keep the whole document within it");

  // Without a field, nothing about one is invented.
  captured.length = 0;
  await dependencies.writeLetter({
    purpose: "cover_letter",
    prompt: "Write it.",
    groundedIn: [],
    language: null,
    preference: dependencies.preference,
    priorText: null,
  });
  expect(captured[0]!.user).not.toContain("Form field this document answers");
});

describe("the job's own letter, written in Shortlisted before Apply", () => {
  const seed = createSeed();
  const posting = seed.savedJobs[0]!;
  const job = JobDetailSchema.parse({
    ...posting,
    id: 42,
    url: posting.canonicalUrl,
    applyUrl: null,
    workModes: posting.workMode,
    stage: "shortlisted",
    stageChangedAt: posting.discoveredAt,
    stageNote: null,
    fitScore: null,
    fitSummary: null,
    searchId: null,
    sourceLabel: "Employer",
    sourceCount: 1,
    seenAt: posting.discoveredAt,
    foundAt: posting.discoveredAt,
    seniority: null,
    employmentType: null,
    salary: null,
    facts: {},
    fit: null,
    sightings: [],
  });

  test("uses Apply's writer and letter request, with saved answers and no tailored prose", async () => {
    const calls: Array<{ role: string; content: string }[]> = [];
    const result = await writeJobCoverLetter({
      aiClient: {
        chatWithTools(messages) {
          calls.push(messages as Array<{ role: string; content: string }>);
          return Promise.resolve({ content: "  Dear hiring team,\n\nA letter.\n\nAlex  " });
        },
      },
      job,
      profile: seed.profile,
      settings: seed.settings,
      searchPreferences: seed.searchPreferences,
      reusableAnswers: [
        {
          id: "why",
          kind: "career_transition",
          label: "Why this field",
          question: "Why this field",
          answer: "SAVED_ANSWER_SENTINEL",
          roleFamilies: [],
          proofEntryIds: [],
        },
      ],
    });

    expect(result).toEqual({
      ok: true,
      text: "Dear hiring team,\n\nA letter.\n\nAlex",
    });
    expect(calls).toHaveLength(1);
    const [system, user] = calls[0]!;
    expect(system?.content).toContain(
      "the saved Profile, original imported resume, and saved answers",
    );
    // The same request Apply builds for a form's letter field.
    expect(user?.content).toContain(
      `Write a cover letter for ${posting.title} at ${posting.company}.`,
    );
    expect(user?.content).toContain("Document purpose: cover letter");
    expect(JSON.stringify(calls)).toContain("SAVED_ANSWER_SENTINEL");
  });

  test("says why when no letter came back", async () => {
    const base = {
      job,
      profile: seed.profile,
      settings: seed.settings,
    };
    await expect(
      writeJobCoverLetter({ ...base, aiClient: {} }),
    ).resolves.toEqual({
      ok: false,
      reason:
        "Job Finder’s writing assistant isn’t available right now. Try again shortly.",
    });
    await expect(
      writeJobCoverLetter({
        ...base,
        aiClient: {
          chatWithTools: vi.fn(() => Promise.reject(new Error("socket hang up"))),
        },
      }),
    ).resolves.toEqual({
      ok: false,
      reason: "Job Finder couldn’t write the letter right now. Try again.",
    });
    await expect(
      writeJobCoverLetter({
        ...base,
        aiClient: { chatWithTools: () => Promise.resolve({ content: "  " }) },
      }),
    ).resolves.toEqual({
      ok: false,
      reason: "Job Finder’s writing assistant returned no letter. Try again.",
    });
  });
});
