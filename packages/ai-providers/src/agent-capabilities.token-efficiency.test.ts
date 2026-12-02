import { expect, test, vi } from "vitest";
import { agentToolResultText, readAgentTaskState } from "@nestor/agent-runtime";

import {
  buildWriterProfileOutline,
  runResumeGenerationAgentTask,
} from "./agent-capabilities";
import { createDeterministicJobFinderAiClient } from "./deterministic";
import { buildModelRequestBody } from "./openai-compatible-transport";
import { buildResumeGenerationEvidenceCatalog } from "./resume-generation-grounding";
import type {
  AgentCapableJobFinderAiClient,
  CreateResumeDraftInput,
} from "./shared";
import { ResumeProposalValidationError } from "./shared";
import {
  createJobPosting,
  createPreferences,
  createProfile,
  createSettings,
} from "./test-fixtures";

type VisibleContext = Record<string, unknown> & {
  candidateProfile: {
    baseResume: {
      textContent?: string | null;
      textContentEvidenceRef?: string;
    };
  };
  groundingEvidence: {
    items: Array<{
      id: string;
      text: string;
      scope: string;
      profileRecordId: string | null;
    }>;
  };
};

async function captureGeneration(request: CreateResumeDraftInput) {
  const payloads: VisibleContext[] = [];
  const toolValues = new Map<string, Record<string, unknown>>();
  let turn = 0;
  const client: AgentCapableJobFinderAiClient = {
    ...createDeterministicJobFinderAiClient(),
    chatWithTools(messages) {
      payloads.push(readAgentTaskState(messages) as VisibleContext);
      for (const message of messages.filter((entry) => entry.role === "tool")) {
        const result = JSON.parse(agentToolResultText(message.content)) as {
          inlineItems?: Array<Record<string, unknown>>;
        };
        if (result.inlineItems?.[0])
          toolValues.set(message.toolCallId, result.inlineItems[0]);
      }
      return Promise.resolve({
        toolCalls: [
          {
            id: `compose_${++turn}`,
            type: "function" as const,
            function: {
              name: "compose_resume_proposal",
              arguments: JSON.stringify({
                proposal: {
                  summary: {
                    text: "Maintained a synthetic migration ledger.",
                    evidenceRefs: ["baseResume:text"],
                  },
                },
              }),
            },
          },
        ],
      });
    },
  };
  const draft = await runResumeGenerationAgentTask({
    client,
    request,
    substantivePrompt: "Write a resume grounded in the supplied evidence IDs.",
  });
  return { payloads, toolValues, draft };
}

function requestWithResume(profileText: string, selectedText = profileText) {
  const profile = createProfile();
  profile.baseResume.textContent = profileText;
  return {
    profile,
    job: createJobPosting(),
    settings: createSettings(),
    searchPreferences: createPreferences(),
    resumeText: selectedText,
    evidence: {
      summary: ["Unique imported summary absent from the saved profile."],
      candidateSummary: ["Unique imported background detail."],
      experience: ["Unique imported role evidence."],
      skills: ["Unique imported skill"],
      keywords: ["Unique imported keyword"],
    },
  } satisfies CreateResumeDraftInput;
}

test("writer requests share exact wire breakpoints and keep each job and field", async () => {
  const resume = "Maintained a synthetic migration ledger for café orders.";
  const request = requestWithResume(resume);
  const referenceA = { id: "saved_a", text: resume };
  const referenceB = { id: "saved_b", text: resume };
  const stableLiterals = [
    { id: "section_experience:label", text: "Experience" },
    { id: "saved_person:title", text: "Software Engineer" },
    { id: "project_1:title", text: "Café migration" },
  ];
  type Reply = Awaited<
    ReturnType<AgentCapableJobFinderAiClient["chatWithTools"]>
  >;
  const reply = (id: string): Reply => ({
    toolCalls: [
      {
        id,
        type: "function",
        function: {
          name: "compose_resume_proposal",
          arguments: JSON.stringify({
            proposal: {
              summary: { text: resume, evidenceRefs: ["baseResume:text"] },
            },
          }),
        },
      },
    ],
  });
  const chatWithTools = vi
    .fn<AgentCapableJobFinderAiClient["chatWithTools"]>()
    .mockResolvedValueOnce(reply("first"))
    .mockResolvedValueOnce(reply("second"));
  const client = { ...createDeterministicJobFinderAiClient(), chatWithTools };
  const write = (
    title: string,
    languageFields: Array<{ id: string; text: string }>,
  ) =>
    runResumeGenerationAgentTask({
      client,
      request: {
        ...request,
        job: { ...request.job, title },
        languageFields,
        profileLanguageFields: [referenceA, referenceB, ...stableLiterals],
      },
      substantivePrompt: "Write the synthetic resume.",
    });
  await Promise.all([
    write("First role", [
      { id: "headline", text: "First role" },
      referenceB,
      ...stableLiterals,
      referenceA,
    ]),
    write("Second role", [
      { id: "headline", text: "Second role" },
      referenceA,
      ...stableLiterals.toReversed(),
      referenceB,
    ]),
  ]);
  expect(chatWithTools).toHaveBeenCalledTimes(2);

  const openings = chatWithTools.mock.calls.map(
    ([messages, tools, options]) =>
      buildModelRequestBody({
        apiMode: "responses",
        model: "gpt-6.2-sol",
        promptCacheKey: options?.conversationKey,
        stableLead: options?.stableLead,
        stableLeadEnd: options?.stableLeadEnd,
        messages,
        tools,
      }).input as Array<{
        content:
          | string
          | Array<{ text: string; prompt_cache_breakpoint?: unknown }>;
      }>,
  );
  const blocks = openings.map(
    (opening) =>
      opening[1]!.content as Array<{
        text: string;
        prompt_cache_breakpoint?: unknown;
      }>,
  );
  const prefix = (index: number) =>
    Buffer.from(
      JSON.stringify([
        openings[index]![0],
        ...blocks[index]!.filter((block) => block.prompt_cache_breakpoint),
      ]),
    );
  expect(
    blocks[0]?.filter((block) => block.prompt_cache_breakpoint),
  ).toHaveLength(2);
  expect(prefix(0)).toEqual(prefix(1));
  const stableFields = [
    { id: "saved_a", evidenceRef: "baseResume:text" },
    { id: "saved_b", evidenceRef: "baseResume:text" },
    stableLiterals[2]!,
    stableLiterals[1]!,
    stableLiterals[0]!,
  ];
  const languagePrefix = `,"languageFields":${JSON.stringify(stableFields)}`;
  expect(blocks[0]?.[1]?.text.endsWith(languagePrefix)).toBe(true);
  expect(blocks[1]?.[1]?.text.endsWith(languagePrefix)).toBe(true);
  const previousLanguagePrefix = `,"languageFields":${JSON.stringify(stableFields.slice(0, 2)).slice(0, -1)}`;
  console.info(
    "Additional synthetic cache prefix bytes",
    Buffer.byteLength(languagePrefix) -
      Buffer.byteLength(previousLanguagePrefix),
  );
  for (const [index, title] of ["First role", "Second role"].entries()) {
    const payload = JSON.parse(
      blocks[index]!.map((block) => block.text).join(""),
    ) as unknown;
    expect(payload).toMatchObject({
      targetJob: { title },
      languageFields: stableFields,
      jobLanguageFieldChanges: { upsert: [{ id: "headline", text: title }] },
    });
  }
});

test("overflow keeps the full assistant call and sends render facts and only changed language IDs", async () => {
  const stableFields = Array.from({ length: 120 }, (_, index) => ({
    id: `saved_${index}`,
    text: `Source wording ${index}. ${"Complete synthetic source wording. ".repeat(4)}`,
  }));
  const removedField = {
    id: "old_project",
    text: "A project removed from the render.",
  };
  const changedField = { id: "summary", text: "The revised résumé summary." };
  const previousSummary = { id: "summary", text: "Original source summary." };
  const addedField = {
    id: "new_bullet",
    text: "A new line visible in the rendered proposal.",
  };
  const openingFields = [...stableFields, removedField, previousSummary];
  const renderedFields = [
    ...stableFields.toReversed(),
    changedField,
    addedField,
  ];
  const proposal = {
    summary: "Maintained a synthetic migration ledger.",
    evidenceLinkedNotes: Array.from(
      { length: 80 },
      (_, index) =>
        `Synthetic proposal detail ${index}. ${"Evidence-linked technical description. ".repeat(4)}`,
    ),
  };
  const firstArguments = JSON.stringify({ proposal }, null, 2);
  const compose = (id: string, args: string) => ({
    toolCalls: [
      {
        id,
        type: "function" as const,
        function: { name: "compose_resume_proposal", arguments: args },
      },
    ],
  });
  const chatWithTools = vi
    .fn<AgentCapableJobFinderAiClient["chatWithTools"]>()
    .mockResolvedValueOnce(compose("initial_proposal", firstArguments))
    .mockResolvedValueOnce(
      compose(
        "revised_proposal",
        JSON.stringify({
          proposal: { summary: "Maintained a synthetic migration ledger." },
        }),
      ),
    );
  let renderCount = 0;
  const request: CreateResumeDraftInput = {
    ...requestWithResume(proposal.summary),
    targetPageCount: 2,
    languageFields: openingFields,
    renderPreview() {
      return Promise.resolve({
        templateId: "classic_ats",
        targetPageCount: 2,
        pageCount: ++renderCount === 1 ? 3 : 2,
        lastPageFillRatio: 0.1,
        lastPageLineCount: 4,
        warnings: [],
        fileName: null,
        languageFields: renderedFields,
      });
    },
  };
  await runResumeGenerationAgentTask({
    client: { ...createDeterministicJobFinderAiClient(), chatWithTools },
    request,
    substantivePrompt: "Write the synthetic resume.",
  });
  expect(chatWithTools).toHaveBeenCalledTimes(2);
  const [firstMessages] = chatWithTools.mock.calls[0]!;
  const [revision, , options] = chatWithTools.mock.calls[1]!;
  expect(options?.reasoningTask).toBe("resume_writer");
  expect(revision.slice(0, 2)).toEqual(firstMessages);
  expect(
    revision.find((message) => message.role === "assistant")?.toolCalls,
  ).toEqual(compose("initial_proposal", firstArguments).toolCalls);
  const state = readAgentTaskState(revision);
  expect(state).toMatchObject({
    workingProposalRef: "initial_proposal",
    lastCheck: { pageCount: 3, lastPageFillRatio: 0.1, lastPageLineCount: 4 },
    languageFieldChanges: {
      upsert: [addedField, changedField],
      removedIds: [removedField.id],
    },
  });
  expect(state).not.toHaveProperty("workingProposal");
  expect(state).not.toHaveProperty("workingProposalChanges");
  const followUp = revision.at(-1)!.content;
  const originalUpdate = JSON.stringify({
    taskStateUpdate: {
      languageFields: renderedFields,
      workingProposal: proposal,
      lastCheck: state.lastCheck,
    },
  });
  const update = followUp.slice(agentToolResultText(followUp).length);
  const bytesSaved =
    Buffer.byteLength(originalUpdate) -
    Buffer.byteLength(
      update
        .trim()
        .replace(
          "Current task state, replacing the same keys in the first message: ",
          "",
        ),
    );
  console.info("Synthetic overflow task state update bytes saved", bytesSaved);
  expect(bytesSaved).toBeGreaterThan(30_000);
  expect(followUp).not.toContain(stableFields[0]!.text);
  expect(followUp).not.toContain(proposal.evidenceLinkedNotes[0]);
});

test("writer facts omit retired review fields that contradict the actual application setting", async () => {
  const request = requestWithResume("Maintained a synthetic migration ledger.");
  request.settings.humanReviewRequired = true;
  request.searchPreferences.approvalMode = "review_before_submit";
  const { payloads } = await captureGeneration(request);
  expect(JSON.stringify(payloads)).not.toContain("humanReviewRequired");
  expect(JSON.stringify(payloads)).not.toContain("approvalMode");
});

test("the selected raw resume appears once per writer request with resolvable evidence references", async () => {
  const marker = "SYNTHETIC_SELECTED_RESUME_SOURCE";
  const resumeText =
    `${marker}\nMaintained a synthetic migration ledger.\n` +
    "Complete unabridged synthetic career detail. ".repeat(300);
  const request = requestWithResume(resumeText);
  const canonicalEvidence = buildResumeGenerationEvidenceCatalog(request);
  const canonicalRequest = structuredClone(request);
  const { payloads, draft } = await captureGeneration(request);
  for (const payload of payloads) {
    expect(payload.baseResumeEvidenceRef).toBe("baseResume:text");
    expect(payload).not.toHaveProperty("baseResumeText");
    expect(payload.candidateProfile.baseResume).not.toHaveProperty(
      "textContent",
    );
    expect(payload.candidateProfile.baseResume.textContentEvidenceRef).toBe(
      "baseResume:text",
    );
    const source = payload.groundingEvidence.items.find(
      (item) => item.id === "baseResume:text",
    )!;
    expect(source.text).toBe(resumeText);
    expect(payload.groundingEvidence.items.map((item) => item.id)).toEqual(
      canonicalEvidence.map((item) => item.id),
    );
    expect(
      payload.groundingEvidence.items.filter((item) => item.id !== source.id),
    ).toEqual(canonicalEvidence.filter((item) => item.id !== source.id));
    expect(JSON.stringify(payload).split(marker)).toHaveLength(2);
  }
  const payload = payloads[0]!;
  const withoutReference = { ...payload };
  delete withoutReference.baseResumeEvidenceRef;
  const before = JSON.stringify({
    ...withoutReference,
    baseResumeText: resumeText,
    candidateProfile: request.profile,
    groundingEvidence: { version: 1, items: canonicalEvidence },
  });
  const after = JSON.stringify(payload);
  console.info(
    "Synthetic resume current-task payload characters:",
    JSON.stringify({
      before: before.length,
      after: after.length,
      removed: before.length - after.length,
    }),
  );
  expect(before.split(marker)).toHaveLength(4);
  expect(before.length - after.length).toBeGreaterThan(
    2 * resumeText.length - 200,
  );
  expect(request).toEqual(canonicalRequest);
  expect(draft.summary).toBe("Maintained a synthetic migration ledger.");
});

test("a strategy-selected resume retains its own evidence while a distinct profile resume stays complete", async () => {
  const selectedText =
    "SELECTED_STRATEGY_SOURCE\nMaintained a synthetic migration ledger.";
  const profileText =
    "ORIGINAL_PROFILE_SOURCE\nDistinct saved career evidence.";
  const request = requestWithResume(profileText, selectedText);
  const { payloads } = await captureGeneration(request);
  for (const payload of payloads) {
    expect(payload.candidateProfile).toEqual(
      buildWriterProfileOutline(request.profile, {
        textContent: profileText,
      }),
    );
    expect(payload.groundingEvidence.items).toEqual(
      buildResumeGenerationEvidenceCatalog(request),
    );
    expect(payload.baseResumeEvidenceRef).toBe("baseResume:text");
    expect(
      JSON.stringify(payload).split("SELECTED_STRATEGY_SOURCE"),
    ).toHaveLength(2);
    expect(
      JSON.stringify(payload).split("ORIGINAL_PROFILE_SOURCE"),
    ).toHaveLength(2);
  }
});

test("a rendered check ends the writer; a refused proposal's result names the issues, never the resume body", async () => {
  let renders = 0;
  const request: CreateResumeDraftInput = {
    ...requestWithResume("Maintained a synthetic migration ledger."),
    renderPreview: () => {
      if (++renders === 1)
        throw new ResumeProposalValidationError(
          "The synthetic render refused this proposal.",
          [
            {
              code: "synthetic_refusal",
              message: "Synthetic refusal.",
              path: ["proposal", "summary"],
            },
          ],
        );
      return Promise.resolve({
        templateId: "classic_ats",
        pageCount: 2,
        warnings: ["Synthetic renderer warning"],
        fileName: "synthetic-preview.pdf",
        requiredModelRepairs: [
          {
            id: "issue_claim_grounding_summary",
            severity: "error" as const,
            category: "unsupported_claim" as const,
            sectionId: "summary",
            entryId: null,
            bulletId: null,
            message: "Saved evidence does not back this wording.",
          },
        ],
        personConfirmationCount: 2,
      });
    },
  };
  const { payloads, toolValues, draft } = await captureGeneration(request);
  // The refusal costs one more call; the flagged render after it does not.
  expect(payloads).toHaveLength(2);
  const check = toolValues.get("compose_1")!;
  expect(check).toMatchObject({
    validationIssues: [expect.objectContaining({ code: "synthetic_refusal" })],
  });
  for (const field of [
    "fullText",
    "summary",
    "experienceEntries",
    "projectEntries",
    "educationEntries",
    "certificationEntries",
    "coreSkills",
    "targetedKeywords",
    "resume",
  ])
    expect(check).not.toHaveProperty(field);
  expect(JSON.stringify(check)).not.toContain(draft.fullText);
});

test("concurrent resume writers warm the shared opening prefix before fanning out and pass stableSystem", async () => {
  const resume = "Maintained a synthetic migration ledger for café orders.";
  const request = requestWithResume(resume);
  let releaseFirst!: () => void;
  const firstInFlight = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  let inFlight = 0;
  let maxConcurrentDuringWarm = 0;
  const seenStableSystems: Array<string | undefined> = [];
  const seenStableLeads: Array<string | undefined> = [];
  const chatWithTools = vi.fn<AgentCapableJobFinderAiClient["chatWithTools"]>(
    async (_messages, _tools, options) => {
      seenStableSystems.push(options?.stableSystem);
      seenStableLeads.push(options?.stableLead);
      inFlight += 1;
      maxConcurrentDuringWarm = Math.max(maxConcurrentDuringWarm, inFlight);
      if (seenStableSystems.length === 1) {
        await firstInFlight;
      }
      inFlight -= 1;
      return {
        toolCalls: [
          {
            id: `compose_${seenStableSystems.length}`,
            type: "function" as const,
            function: {
              name: "compose_resume_proposal",
              arguments: JSON.stringify({
                proposal: {
                  summary: { text: resume, evidenceRefs: ["baseResume:text"] },
                },
              }),
            },
          },
        ],
      };
    },
  );
  const client = { ...createDeterministicJobFinderAiClient(), chatWithTools };
  const first = runResumeGenerationAgentTask({
    client,
    request: { ...request, job: { ...request.job, title: "Role A" } },
    substantivePrompt: "Write the synthetic resume.",
  });
  const second = runResumeGenerationAgentTask({
    client,
    request: { ...request, job: { ...request.job, title: "Role B" } },
    substantivePrompt: "Write the synthetic resume.",
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  // Sibling waits for the lead opening turn to warm the shared prefix cache.
  expect(chatWithTools).toHaveBeenCalledTimes(1);
  expect(maxConcurrentDuringWarm).toBe(1);
  releaseFirst();
  await Promise.all([first, second]);
  expect(chatWithTools).toHaveBeenCalledTimes(2);
  expect(seenStableSystems[0]).toBeTruthy();
  expect(seenStableSystems[0]).toBe(seenStableSystems[1]);
  expect(seenStableLeads[0]).toBeTruthy();
  expect(seenStableLeads[0]).toBe(seenStableLeads[1]);
});

test("explicit bypassPrefixWarm skips cache warming and slow leads never stall followers beyond the bounded wait", async () => {
  const resume = "Maintained a synthetic migration ledger for café orders.";
  const request = requestWithResume(resume);
  let releaseFirst!: () => void;
  const firstInFlight = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  let calls = 0;
  const chatWithTools = vi.fn<AgentCapableJobFinderAiClient["chatWithTools"]>(
    async () => {
      const current = ++calls;
      if (current === 1) {
        await firstInFlight;
      }
      return {
        toolCalls: [
          {
            id: `compose_${current}`,
            type: "function" as const,
            function: {
              name: "compose_resume_proposal",
              arguments: JSON.stringify({
                proposal: {
                  summary: { text: resume, evidenceRefs: ["baseResume:text"] },
                },
              }),
            },
          },
        ],
      };
    },
  );
  const client = { ...createDeterministicJobFinderAiClient(), chatWithTools };

  vi.useFakeTimers();
  try {
    const first = runResumeGenerationAgentTask({
      client,
      request: { ...request, job: { ...request.job, title: "Lead Role" } },
      substantivePrompt: "Write the synthetic resume.",
    });
    const manualExplicit = runResumeGenerationAgentTask({
      client,
      request: {
        ...request,
        bypassPrefixWarm: true,
        job: { ...request.job, title: "Manual Rewrite Role" },
      },
      substantivePrompt: "Write the synthetic resume.",
    });
    const queuedFollower = runResumeGenerationAgentTask({
      client,
      request: { ...request, job: { ...request.job, title: "Follower Role" } },
      substantivePrompt: "Write the synthetic resume.",
    });

    await vi.advanceTimersByTimeAsync(20);
    // Lead + explicit bypass started immediately; automatic follower waits.
    expect(chatWithTools).toHaveBeenCalledTimes(2);
    await expect(manualExplicit).resolves.toMatchObject({
      summary: resume,
    });

    // Once the bounded wait (10s) elapses, the follower proceeds even though
    // the lead is still in flight, without triggering an idle timeout error.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(chatWithTools).toHaveBeenCalledTimes(3);
    await expect(queuedFollower).resolves.toMatchObject({
      summary: resume,
    });

    releaseFirst();
    await expect(first).resolves.toMatchObject({
      summary: resume,
    });
  } finally {
    vi.useRealTimers();
  }
});
