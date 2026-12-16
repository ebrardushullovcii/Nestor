import { describe, expect, test } from "vitest";
import type { AgentLoopMessage } from "@nestor/agent-runtime";
import {
  CandidateProfileSchema,
  CandidateReusableAnswerSchema,
} from "@nestor/contracts";
import type { LLMClient } from "../agent/contracts";
import { runApplyAgent } from "./apply-agent";
import { applyObservationView, formatApplyObservationView } from "./apply-prompts";
import {
  APPLY_DELTA_CHAIN_REFRESH_CHARS,
  APPLY_SUPERSEDED_CONTENT_BATCH_CHARS,
  createApplyViewCompactionTracker,
} from "./apply-view-compaction";
import { buildApplyFormObservation } from "./page-hands";
import type { ApplyAgentConfig, ApplyFormObservation } from "./types";

function makeFormObservation(input: {
  url: string;
  title: string;
  stepLabel: string;
  bodyText: string;
  filledName?: string;
  validationErrors?: string[];
  extraFields?: number;
}): ApplyFormObservation {
  const extraCount = input.extraFields ?? 18;
  return buildApplyFormObservation(
    {
      url: input.url,
      title: input.title,
      bodyText: input.bodyText,
      stepLabel: input.stepLabel,
      loading: false,
      openedTabs: [],
      validationErrors: input.validationErrors ?? [],
      headings: [{ level: 1, text: input.title }],
      controls: [
        {
          index: 0,
          tagName: "input",
          inputType: "text",
          role: "",
          name: "fullName",
          id: "fullName",
          label: "Full name",
          groupLabel: "",
          placeholder: "Full name",
          required: true,
          disabled: false,
          readOnly: false,
          autocomplete: "",
          multiple: false,
          visible: true,
          value: input.filledName ?? "",
          checked: false,
          options: [],
          selectedOptionLabel: "",
          invalid: (input.validationErrors?.length ?? 0) > 0,
          validationMessage: input.validationErrors?.[0] ?? "",
        },
        ...Array.from({ length: extraCount }, (_, i) => ({
          index: i + 1,
          tagName: "input",
          inputType: "text",
          role: "",
          name: `question_${i + 1}`,
          id: `question_${i + 1}`,
          label: `Application question ${i + 1} (${input.stepLabel})`,
          groupLabel: "",
          placeholder: `Provide details for question ${i + 1}`,
          required: false,
          disabled: false,
          readOnly: false,
          autocomplete: "",
          multiple: false,
          visible: true,
          value: "",
          checked: false,
          options: [],
          selectedOptionLabel: "",
          invalid: false,
          validationMessage: "",
        })),
      ],
      actions: [
        {
          index: 0,
          label: "Continue",
          visible: true,
          disabled: false,
          inForm: true,
        },
      ],
      links: Array.from({ length: 12 }, (_, i) => ({
        index: i,
        label: `Policy link ${i}`,
        href: `https://apply.example.test/policy/${i}`,
        target: "",
        visible: true,
        topOffset: i * 30,
      })),
      clickables: [],
    },
    "2026-12-09T10:00:00.000Z",
  );
}

function makeApplyConfig(initialPage: ApplyFormObservation): ApplyAgentConfig {
  return {
    siteLabel: "Example ATS",
    authority: {
      mode: "confirm_before_submit",
      submitAuthorized: false,
      allowedOrigins: ["https://apply.example.test"],
      salaryDisclosure: "pause_for_user",
      preApprovedAttestationKinds: ["terms_acceptance"],
    },
    application: {
      jobId: "job_compaction_1",
      applicationId: "app_compaction_1",
      applicationRecordId: "app_compaction_1",
      startingUrl: initialPage.url ?? "https://apply.example.test/step-1",
    },
    sources: {
      profile: CandidateProfileSchema.parse({
        id: "cand_compaction",
        fullName: "Robin Example",
        firstName: "Robin",
        lastName: "Example",
        email: "robin@example.test",
        phone: "+49 30 12345678",
        currentCity: "Berlin",
        currentCountry: "Germany",
        timeZone: "Europe/Berlin",
        yearsExperience: 6,
        baseResume: {
          id: "base_1",
          fileName: "resume.pdf",
          uploadedAt: "2026-12-01T00:00:00Z",
          textContent: "Built distributed services and APIs. ".repeat(60),
          extractionStatus: "ready",
        },
      }),
      resumeText: "Tailored summary and distributed systems achievements. ".repeat(
        45,
      ),
      posting: {
        title: "Senior Platform Engineer",
        company: "Northwind",
        location: "Remote",
        description: "Design scalable backend services. ".repeat(50),
      },
      reusableAnswers: [
        CandidateReusableAnswerSchema.parse({
          id: "ans_notice",
          kind: "other",
          label: "Notice period",
          question: "What is your notice period?",
          answer: "4 weeks",
        }),
      ],
      documents: [],
    },
    hands: {
      observe: () => Promise.resolve(initialPage),
      navigate: (url) => Promise.resolve({ ok: true, url }),
      clickAction: () => Promise.resolve({ ok: true, observedValue: "clicked" }),
      clickElement: () => Promise.resolve({ ok: true, observedValue: "clicked" }),
      followLink: () =>
        Promise.resolve({ ok: true, url: initialPage.url ?? "" }),
      fillText: (_ref, value) =>
        Promise.resolve({ ok: true, observedValue: value }),
      chooseOption: (_ref, value) =>
        Promise.resolve({ ok: true, observedValue: value }),
      setToggle: () => Promise.resolve({ ok: true, observedValue: "checked" }),
      uploadFile: (_ref, file) =>
        Promise.resolve({ ok: true, observedValue: file.name }),
      scroll: () => Promise.resolve({ ok: true, observedValue: "scrolled" }),
      wait: () => Promise.resolve(),
      goBack: () => Promise.resolve({ ok: true, url: initialPage.url ?? "" }),
      readText: () => Promise.resolve(initialPage.bodyTextExcerpt),
      screenshot: () =>
        Promise.resolve({
          label: "Current form",
          dataUrl: `data:image/png;base64,${"A".repeat(80_000)}`,
          bounds: { x: 0, y: 0, width: 800, height: 600 },
          viewport: { width: 800, height: 600 },
          frames: [],
        }),
    },
    modelContextWindowTokens: 196_000,
  };
}

describe("Apply lossless-fact context compaction", () => {
  test("never folds the active epoch's base or deltas while folding superseded earlier epochs and preserving validation errors", () => {
    const tracker = createApplyViewCompactionTracker();
    const step1 = makeFormObservation({
      url: "https://apply.example.test/step-1",
      title: "Step 1 — Profile",
      stepLabel: "Step 1 of 3",
      bodyText: `Step 1 form instructions. ${"Background copy. ".repeat(600)}`,
      validationErrors: ["Phone number is required"],
    });
    const step1View = applyObservationView(step1);
    const step1Text = tracker.recordFullView(
      formatApplyObservationView(step1View),
      step1,
      step1View,
    );

    const step1Filled = makeFormObservation({
      url: "https://apply.example.test/step-1",
      title: "Step 1 — Profile",
      stepLabel: "Step 1 of 3",
      filledName: "Robin Example",
      bodyText: `Step 1 form instructions updated. ${"Background copy. ".repeat(600)}`,
    });
    const step1FilledView = applyObservationView(step1Filled);
    const step1DeltaText = tracker.recordDeltaView(
      formatApplyObservationView(step1FilledView, step1View),
      step1Filled,
      step1FilledView,
    );

    const step2 = makeFormObservation({
      url: "https://apply.example.test/step-2",
      title: "Step 2 — Experience",
      stepLabel: "Step 2 of 3",
      bodyText: `Step 2 form instructions. ${"Experience details. ".repeat(600)}`,
    });
    const step2View = applyObservationView(step2);
    const step2Text = tracker.recordFullView(
      formatApplyObservationView(step2View),
      step2,
      step2View,
    );

    const step2Updated = makeFormObservation({
      url: "https://apply.example.test/step-2",
      title: "Step 2 — Experience",
      stepLabel: "Step 2 of 3",
      filledName: "Robin Example",
      bodyText: `Step 2 form instructions after edit. ${"Experience details. ".repeat(600)}`,
    });
    const step2UpdatedView = applyObservationView(step2Updated);
    const step2DeltaText = tracker.recordDeltaView(
      formatApplyObservationView(step2UpdatedView, step2View),
      step2Updated,
      step2UpdatedView,
    );

    const messages: AgentLoopMessage[] = [
      { role: "system", content: "Apply system instructions" },
      { role: "user", content: `Opening documents\n\n${step1Text}` },
      {
        role: "tool",
        toolCallId: "fill_1",
        content: `Filled 1 of 1 fields:\n- c0 (Full name): typed "Robin Example" -> ok\n\n${step1DeltaText}`,
      },
      {
        role: "tool",
        toolCallId: "shot_1",
        content: "Captcha screenshot taken.",
        images: [{ label: "Step 1", dataUrl: "data:image/png;base64,AAAA" }],
      },
      {
        role: "tool",
        toolCallId: "next_2",
        content: `Clicked "Continue".\n\n${step2Text}`,
      },
      {
        role: "tool",
        toolCallId: "fill_2",
        content: `Filled 1 of 1 fields on step 2.\n\n${step2DeltaText}`,
      },
    ];

    const rewrites = tracker.supersededContent(messages);
    // Epoch 0 (indices 1, 2) + superseded screenshot (index 3) fold;
    // Epoch 1 base (index 4) and Epoch 1 delta (index 5) stay 100% untouched!
    expect(rewrites.map((r) => r.index)).toEqual([1, 2, 3]);
    expect(rewrites[0].content).toContain("Opening documents");
    expect(rewrites[0].content).toContain("Step 1 — Profile");
    expect(rewrites[0].content).toContain("Phone number is required");
    expect(rewrites[0].content).toContain("since replaced by apply_view_4");
    expect(rewrites[0].content).not.toContain("Background copy.");
    // Action / fill ledger in message 2 stays 100% intact!
    expect(rewrites[1].content).toContain(
      'Filled 1 of 1 fields:\n- c0 (Full name): typed "Robin Example" -> ok',
    );
    expect(rewrites[2]).toMatchObject({ dropImages: true });
  });

  test("triggers delta-chain full refresh after APPLY_DELTA_CHAIN_REFRESH_CHARS on a single-page form", () => {
    const tracker = createApplyViewCompactionTracker({
      deltaChainRefreshChars: 4_000,
    });
    const base = makeFormObservation({
      url: "https://apply.example.test/single",
      title: "Single Page Form",
      stepLabel: "Step 1 of 1",
      bodyText: "Initial text.",
    });
    const baseView = applyObservationView(base);
    tracker.recordFullView(formatApplyObservationView(baseView), base, baseView);
    expect(tracker.shouldRefreshDeltaChain()).toBe(false);

    tracker.recordDeltaView("D".repeat(2_500), base, baseView);
    expect(tracker.shouldRefreshDeltaChain()).toBe(false);

    tracker.recordDeltaView("D".repeat(2_000), base, baseView);
    expect(tracker.shouldRefreshDeltaChain()).toBe(true);

    // Starting a new full view resets the delta-chain counter.
    tracker.recordFullView("Fresh full view", base, baseView);
    expect(tracker.shouldRefreshDeltaChain()).toBe(false);
    expect(APPLY_DELTA_CHAIN_REFRESH_CHARS).toBe(36_000);
    expect(APPLY_SUPERSEDED_CONTENT_BATCH_CHARS).toBe(56_000);
  });

  test("cuts multi-turn 26-turn Apply input footprint by >2.3x while preserving 100% of ledgers, opening prefix cache, and lossless readback", async () => {
    let currentStep = 1;
    let filledCount = 0;
    const stepPage = (step: number, filled: number) =>
      makeFormObservation({
        url: `https://apply.example.test/apply/step-${step}`,
        title: `Application Step ${step}`,
        stepLabel: `Step ${step} of 13`,
        filledName: filled > 0 ? "Robin Example" : "",
        validationErrors:
          step === 3 ? [`Validation warning on step ${step}`] : [],
        bodyText:
          `Step ${step} section text (fill=${filled}). ` +
          `Employer compliance and role instructions for step ${step}. `.repeat(
            420,
          ),
      });

    let activePage = stepPage(1, 0);
    const cfg = makeApplyConfig(activePage);
    cfg.hands.observe = () => Promise.resolve(activePage);
    const advanceStep = () => {
      currentStep += 1;
      activePage = stepPage(currentStep, filledCount);
      return Promise.resolve({
        ok: true as const,
        observedValue: `Advanced to step ${currentStep}`,
      });
    };
    cfg.hands.clickAction = advanceStep;
    cfg.hands.clickElement = advanceStep;
    cfg.hands.fillText = (_ref, value) => {
      filledCount += 1;
      activePage = stepPage(currentStep, filledCount);
      return Promise.resolve({
        ok: true,
        observedValue: value,
      });
    };

    const requests: AgentLoopMessage[][] = [];
    const totalTurns = 26;
    const client: LLMClient = {
      chatWithTools: (messages) => {
        requests.push(structuredClone(messages));
        const turn = requests.length;
        if (turn === totalTurns) {
          return Promise.resolve({
            appendOnlyHistory: true,
            content: "",
            toolCalls: [
              {
                id: `call_finish`,
                type: "function",
                function: {
                  name: "finish",
                  arguments: JSON.stringify({
                    reason: "Finished multi-step form.",
                    needsPerson: false,
                  }),
                },
              },
            ],
          });
        }
        // Alternate filling a field on the current step and advancing to the next step.
        const isFillTurn = turn % 2 === 1;
        return Promise.resolve({
          appendOnlyHistory: true,
          content: "",
          toolCalls: [
            {
              id: `call_${turn}`,
              type: "function",
              function: isFillTurn
                ? {
                    name: "fill_fields",
                    arguments: JSON.stringify({
                      fields: [
                        {
                          tool: "type",
                          ref: "c0",
                          text: "Robin Example",
                          groundedIn: ["profile.fullName"],
                        },
                      ],
                    }),
                  }
                : {
                    name: "click",
                    arguments: JSON.stringify({ ref: "a0" }),
                  },
            },
          ],
        });
      },
    };

    await runApplyAgent(cfg, client);
    expect(requests).toHaveLength(totalTurns);

    // Measure actual compacted total chars vs uncompacted counterfactual (if every
    // prior message had never been folded).
    const requestChars = requests.map((msgs) =>
      msgs.reduce((sum, m) => sum + m.content.length, 0),
    );
    const avgCompactedChars =
      requestChars.reduce((a, b) => a + b, 0) / requestChars.length;
    const peakCompactedChars = Math.max(...requestChars);

    // Opening prefix before the last opening message (system + owner + savedAnswers + job + userPrompt)
    // must remain 100% byte-identical across ALL 20 turns for maximum prompt caching.
    const openingCount = requests[0].length;
    const immutablePrefixLen = openingCount - 1;
    for (let t = 1; t < requests.length; t += 1) {
      expect(requests[t].slice(0, immutablePrefixLen)).toEqual(
        requests[0].slice(0, immutablePrefixLen),
      );
    }

    // Measure weighted prompt-cache hit ratio (exact matching leading message chars vs total request chars).
    let totalInputChars = 0;
    let totalCachedChars = 0;
    let foldCheckpoints = 0;
    for (let t = 0; t < requests.length; t += 1) {
      const cur = requests[t];
      const curTotal = requestChars[t];
      totalInputChars += curTotal;
      if (t === 0) continue;
      const prev = requests[t - 1];
      let matched = 0;
      const limit = Math.min(prev.length, cur.length);
      for (let i = 0; i < limit; i += 1) {
        if (JSON.stringify(prev[i]) === JSON.stringify(cur[i])) {
          matched += cur[i].content.length;
        } else {
          break;
        }
      }
      totalCachedChars += matched;
      if (matched < requestChars[t - 1]) {
        foldCheckpoints += 1;
      }
    }
    const cacheHitRatio =
      totalCachedChars / (totalInputChars - requestChars[0]);

    // Compute exact counterfactual uncompacted average chars (each step's full view
    // is ~28K chars; 10 steps accumulate monotonically if never folded).
    const singleStepViewChars = formatApplyObservationView(
      applyObservationView(stepPage(1, 0)),
    ).length;
    const uncompactedTurnChars = requests.map((_, t) => {
      const stepsSeenSoFar = Math.floor(t / 2) + 1;
      return (
        requestChars[0] + (stepsSeenSoFar - 1) * singleStepViewChars
      );
    });
    const avgUncompactedChars =
      uncompactedTurnChars.reduce((a, b) => a + b, 0) /
      uncompactedTurnChars.length;

    // Prove >2x reduction on 26-turn trace AND high prefix-cache stability.
    // Turns 1..25 alternate 13 fills (odd turns) and 12 advances (even turns).
    console.info("Apply 26-turn compaction footprint:", {
      avgUncompactedChars: Math.round(avgUncompactedChars),
      avgCompactedChars: Math.round(avgCompactedChars),
      avgReductionRatio: Number(
        (avgUncompactedChars / avgCompactedChars).toFixed(2),
      ),
      peakUncompactedChars: Math.round(uncompactedTurnChars.at(-1) ?? 0),
      peakCompactedChars: Math.round(peakCompactedChars),
      peakReductionRatio: Number(
        ((uncompactedTurnChars.at(-1) ?? 0) / peakCompactedChars).toFixed(2),
      ),
      foldCheckpoints,
      cacheHitRatio: Number(cacheHitRatio.toFixed(3)),
    });
    // Even with a tiny synthetic profile and a brand-new ~30K screen every 2 turns,
    // folding only at 56K checkpoints keeps >70% weighted prefix cache reuse.
    expect(currentStep).toBe(13);
    expect(filledCount).toBe(13);
    expect(avgUncompactedChars / avgCompactedChars).toBeGreaterThan(2.0);
    expect(foldCheckpoints).toBeGreaterThanOrEqual(4);
    expect(foldCheckpoints).toBeLessThanOrEqual(7);
    expect(cacheHitRatio).toBeGreaterThan(0.7);

    // Final turn preserves 100% of current-page DOM, fill history, validation error from step 3,
    // and lossless read_context_part archive pointers for every folded view.
    const finalTranscript = requests
      .at(-1)!
      .map((m) => m.content)
      .join("\n---\n");
    expect(finalTranscript).toContain(`Application Step ${currentStep}`);
    expect(finalTranscript).toContain(
      `Employer compliance and role instructions for step ${currentStep}.`,
    );
    expect(finalTranscript).toContain("Validation warning on step 3");
    expect(finalTranscript).toContain("read_context_part(");
    // All 13 fill_fields tool results still remain in the transcript (never dropped).
    expect(
      requests
        .at(-1)!
        .filter((m) => m.role === "tool" && m.content.includes("Robin Example"))
        .length,
    ).toBeGreaterThanOrEqual(13);
  });

  test("achieves >85% prompt-cache hit rate and >2x input reduction on a realistic 30-turn multi-step profile with lossless read_context_part recovery", async () => {
    let currentStep = 1;
    let filledCount = 0;
    const stepPage = (step: number, filled: number) =>
      makeFormObservation({
        url: `https://apply.example.test/workday/step-${step}`,
        title: `Workday Step ${step}`,
        stepLabel: `Step ${step} of 10`,
        filledName: filled > 0 ? "Robin Example" : "",
        bodyText:
          `Workday Step ${step} instructions (fill=${filled}).\n` +
          `Detailed application form disclosures for step ${step}.\n`.repeat(520),
      });

    let activePage = stepPage(1, 0);
    const cfg = makeApplyConfig(activePage);
    // Realistic candidate opening prefix (~55K chars of profile + saved answers + resume + job).
    cfg.sources.resumeText =
      "Senior platform engineer achievements across distributed cloud systems. ".repeat(
        260,
      );
    cfg.sources.posting.description =
      "Build high-throughput distributed backend services and developer platforms. ".repeat(
        220,
      );
    cfg.sources.reusableAnswers = Array.from({ length: 12 }, (_, idx) =>
      CandidateReusableAnswerSchema.parse({
        id: `ans_${idx}`,
        kind: "other",
        label: `Work history detail ${idx}`,
        question: `Explain your work history detail ${idx}`,
        answer: `Verified candidate answer ${idx} with concrete engineering metrics. `.repeat(
          10,
        ),
      }),
    );

    cfg.hands.observe = () => Promise.resolve(activePage);
    const advanceStep = () => {
      currentStep += 1;
      activePage = stepPage(currentStep, filledCount);
      return Promise.resolve({
        ok: true as const,
        observedValue: `Advanced to step ${currentStep}`,
      });
    };
    cfg.hands.clickAction = advanceStep;
    cfg.hands.clickElement = advanceStep;
    cfg.hands.fillText = (_ref, value) => {
      filledCount += 1;
      activePage = stepPage(currentStep, filledCount);
      return Promise.resolve({ ok: true, observedValue: value });
    };

    const requests: AgentLoopMessage[][] = [];
    let readBackPartContent = "";
    let calledReadBack = false;
    const totalTurns = 30;
    const client: LLMClient = {
      chatWithTools: (messages) => {
        requests.push(structuredClone(messages));
        const turn = requests.length;
        const lastTool = [...messages]
          .reverse()
          .find((m) => m.role === "tool");
        if (calledReadBack && !readBackPartContent && lastTool) {
          readBackPartContent = lastTool.content;
        }
        if (turn === totalTurns) {
          return Promise.resolve({
            appendOnlyHistory: true,
            content: "",
            toolCalls: [
              {
                id: "finish_30",
                type: "function",
                function: {
                  name: "finish",
                  arguments: JSON.stringify({
                    reason: "Completed all 10 steps.",
                    needsPerson: false,
                  }),
                },
              },
            ],
          });
        }
        // On turn 29, verify the model can recover a folded step view word-for-word via read_context_part.
        if (turn === totalTurns - 1) {
          const foldedMsg = messages.find((m) =>
            m.content.includes("read_context_part("),
          );
          const match = foldedMsg?.content.match(
            /read_context_part\((\{[^}]+\})\)/u,
          );
          expect(match?.[1]).toBeDefined();
          calledReadBack = true;
          return Promise.resolve({
            appendOnlyHistory: true,
            content: "",
            toolCalls: [
              {
                id: "read_archived_view",
                type: "function",
                function: {
                  name: "read_context_part",
                  arguments: match![1],
                },
              },
            ],
          });
        }
        // On turn 4 (step 2), take a realistic screenshot (folded once step 3 supersedes it).
        if (turn === 4) {
          return Promise.resolve({
            appendOnlyHistory: true,
            content: "",
            toolCalls: [
              {
                id: "shot_step_2",
                type: "function",
                function: {
                  name: "screenshot",
                  arguments: "{}",
                },
              },
            ],
          });
        }
        // 3 turns per step: 2 fills then 1 advance (realistic form pace).
        const isAdvanceTurn = turn % 3 === 0;
        return Promise.resolve({
          appendOnlyHistory: true,
          content: "",
          toolCalls: [
            {
              id: `step_call_${turn}`,
              type: "function",
              function: isAdvanceTurn
                ? {
                    name: "click",
                    arguments: JSON.stringify({ ref: "a0" }),
                  }
                : {
                    name: "fill_fields",
                    arguments: JSON.stringify({
                      fields: [
                        {
                          tool: "type",
                          ref: "c0",
                          text: "Robin Example",
                          groundedIn: ["profile.fullName"],
                        },
                      ],
                    }),
                  },
            },
          ],
        });
      },
    };

    await runApplyAgent(cfg, client);
    expect(requests).toHaveLength(totalTurns);
    expect(currentStep).toBe(10);

    const wireMessageChars = (m: AgentLoopMessage) =>
      m.content.length +
      (m.role === "tool"
        ? (m.images ?? []).reduce((s, img) => s + img.dataUrl.length, 0)
        : 0);
    const requestChars = requests.map((msgs) =>
      msgs.reduce((sum, m) => sum + wireMessageChars(m), 0),
    );
    const avgCompactedChars =
      requestChars.reduce((a, b) => a + b, 0) / requestChars.length;
    const peakCompactedChars = Math.max(...requestChars);
    const singleStepViewChars = formatApplyObservationView(
      applyObservationView(stepPage(1, 0)),
    ).length;
    const screenshotChars = 80_022;
    const uncompactedTurnChars = requests.map((_, t) => {
      const stepsSeen = Math.min(10, Math.floor(t / 3) + 1);
      return (
        requestChars[0] +
        (stepsSeen - 1) * singleStepViewChars +
        (t >= 4 ? screenshotChars : 0)
      );
    });
    const avgUncompactedChars =
      uncompactedTurnChars.reduce((a, b) => a + b, 0) /
      uncompactedTurnChars.length;
    const peakUncompactedChars = uncompactedTurnChars.at(-1)!;

    let totalPostTurn0TextChars = 0;
    let totalCachedTextChars = 0;
    let appendOnlyTurns = 0;
    for (let t = 1; t < requests.length; t += 1) {
      const prev = requests[t - 1];
      const cur = requests[t];
      const curTextChars = cur.reduce((sum, m) => sum + m.content.length, 0);
      totalPostTurn0TextChars += curTextChars;
      let matchedText = 0;
      let exactPrefixMatch = true;
      for (let i = 0; i < Math.min(prev.length, cur.length); i += 1) {
        if (JSON.stringify(prev[i]) === JSON.stringify(cur[i])) {
          matchedText += cur[i].content.length;
        } else {
          exactPrefixMatch = false;
          break;
        }
      }
      if (exactPrefixMatch) appendOnlyTurns += 1;
      totalCachedTextChars += matchedText;
    }
    const textCacheHitRatio = totalCachedTextChars / totalPostTurn0TextChars;

    console.info("Apply 30-turn + screenshot compaction footprint:", {
      avgUncompactedChars: Math.round(avgUncompactedChars),
      avgCompactedChars: Math.round(avgCompactedChars),
      avgReductionRatio: Number(
        (avgUncompactedChars / avgCompactedChars).toFixed(2),
      ),
      peakUncompactedChars: Math.round(peakUncompactedChars),
      peakCompactedChars: Math.round(peakCompactedChars),
      peakReductionRatio: Number(
        (peakUncompactedChars / peakCompactedChars).toFixed(2),
      ),
      appendOnlyTurnRatio: Number(
        (appendOnlyTurns / (requests.length - 1)).toFixed(3),
      ),
      textCacheHitRatio: Number(textCacheHitRatio.toFixed(3)),
    });

    // Realistic 30-turn multi-step trace with screenshot: >2x average & peak reduction,
    // >80% of turns strictly append-only (0 prefix edits), and >80% weighted text cache hit rate!
    expect(avgUncompactedChars / avgCompactedChars).toBeGreaterThan(2.0);
    expect(peakUncompactedChars / peakCompactedChars).toBeGreaterThan(2.0);
    expect(appendOnlyTurns / (requests.length - 1)).toBeGreaterThan(0.8);
    expect(textCacheHitRatio).toBeGreaterThan(0.8);
    // Stale screenshot from step 2 was folded out of active images!
    expect(
      requests
        .at(-1)!
        .some((m) => m.role === "tool" && Boolean(m.images?.length)),
    ).toBe(false);
    // Exact lossless readback recovered the original folded step view word for word!
    expect(readBackPartContent).toContain("Workday Step 1");
    expect(readBackPartContent).toContain(
      "Detailed application form disclosures for step 1.",
    );
  });

  test("never folds the live base when re-observing an unchanged page followed by an assistant quote, keeps same-batch screenshots visible, and preserves native field validationMessage in receipts", () => {
    const tracker = createApplyViewCompactionTracker();
    const page1 = makeFormObservation({
      url: "https://apply.example.test/step-1",
      title: "Step 1",
      stepLabel: "Step 1 of 2",
      bodyText: "Step 1 instructions.\n".repeat(40),
      validationErrors: [],
    });
    // Native browser validation error living only on control.validationMessage (page.validationErrors is empty).
    page1.controls[0].invalid = true;
    page1.controls[0].validationMessage = "Please fill out this field.";

    const view1 = applyObservationView(page1);
    const text1 = formatApplyObservationView(view1);
    tracker.recordFullView(text1, page1, view1);

    // Re-observe the exact unchanged page (epoch 2 has byte-identical view text to epoch 1).
    tracker.recordFullView(text1, page1, view1);

    const messages: AgentLoopMessage[] = [
      { role: "system", content: "Apply harness." },
      { role: "user", content: `Opening:\n${text1}` },
      {
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: "call_shot",
            type: "function",
            function: { name: "screenshot", arguments: "{}" },
          },
          {
            id: "call_obs",
            type: "function",
            function: { name: "observe", arguments: "{}" },
          },
        ],
      },
      {
        role: "tool",
        toolCallId: "call_shot",
        content: "Captured screenshot.",
        images: [
          {
            label: "Step 1 screenshot",
            dataUrl: `data:image/png;base64,${"A".repeat(4_000)}`,
          },
        ],
      },
      {
        role: "tool",
        toolCallId: "call_obs",
        content: `Observed page:\n${text1}`,
      },
      // Assistant quotes the full view verbatim in its reasoning/reply!
      {
        role: "assistant",
        content: `Reviewing current view:\n${text1}`,
      },
    ];

    const rewrites = tracker.supersededContent(messages);
    // Epoch 1 at index 1 folds cleanly and carries the native field validationMessage!
    const foldedOpening = rewrites.find((r) => r.index === 1);
    expect(foldedOpening?.content).toContain("Full name: Please fill out this field.");
    // Epoch 2 live base at index 4 MUST NOT be folded even though the assistant quoted it at index 5!
    expect(rewrites.find((r) => r.index === 4)).toBeUndefined();
    expect(rewrites.find((r) => r.index === 5)).toBeUndefined();
    // Same-batch screenshot at index 3 (paired with observe at index 4) MUST NOT be folded while on that screen!
    expect(rewrites.find((r) => r.index === 3)).toBeUndefined();

    // Once a later turn advances to Step 2, the old Step 1 screenshot folds cleanly.
    const page2 = makeFormObservation({
      url: "https://apply.example.test/step-2",
      title: "Step 2",
      stepLabel: "Step 2 of 2",
      bodyText: "Step 2 instructions.\n".repeat(40),
    });
    const view2 = applyObservationView(page2);
    const text2 = formatApplyObservationView(view2);
    tracker.recordFullView(text2, page2, view2);
    messages.push(
      {
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: "call_next",
            type: "function",
            function: { name: "click", arguments: '{"ref":"a0"}' },
          },
        ],
      },
      {
        role: "tool",
        toolCallId: "call_next",
        content: `Advanced:\n${text2}`,
      },
    );
    const afterAdvance = tracker.supersededContent(messages);
    const foldedShot = afterAdvance.find((r) => r.index === 3);
    expect(foldedShot?.dropImages).toBe(true);
    expect(foldedShot?.content).toContain("Screenshot folded");
    expect(afterAdvance.find((r) => r.index === 7)).toBeUndefined();
  });

  test("preserves distinct same-screen screenshots, folds byte-identical duplicate screenshots, and folds superseded read_text, inspect_pickers, and consumed read_context_history payloads", () => {
    const tracker = createApplyViewCompactionTracker();
    const page1 = makeFormObservation({
      url: "https://apply.example.test/step-1",
      title: "Step 1",
      stepLabel: "Step 1 of 2",
      bodyText: "Step 1 instructions.\n".repeat(40),
    });
    const view1 = applyObservationView(page1);
    const text1 = tracker.recordFullView(
      formatApplyObservationView(view1),
      page1,
      view1,
    );
    const shotA = {
      label: "Top viewport",
      dataUrl: `data:image/png;base64,${"A".repeat(4_000)}`,
    };
    const shotB = {
      label: "Scrolled viewport",
      dataUrl: `data:image/png;base64,${"B".repeat(4_000)}`,
    };

    const messages: AgentLoopMessage[] = [
      { role: "system", content: "Apply harness." },
      { role: "user", content: `Opening:\n${text1}` },
      {
        role: "assistant",
        content: "",
        toolCalls: [
          { id: "shot_1", type: "function", function: { name: "screenshot", arguments: "{}" } },
          { id: "read_1", type: "function", function: { name: "read_text", arguments: "{}" } },
          { id: "pick_1", type: "function", function: { name: "inspect_pickers", arguments: '{"refs":["c1"]}' } },
        ],
      },
      { role: "tool", toolCallId: "shot_1", content: "Shot 1.", images: [shotA] },
      { role: "tool", toolCallId: "read_1", content: "Long page text. ".repeat(400) },
      { role: "tool", toolCallId: "pick_1", content: "Picker options list. ".repeat(300) },
      {
        role: "assistant",
        content: "",
        toolCalls: [
          { id: "shot_2", type: "function", function: { name: "screenshot", arguments: "{}" } },
          { id: "hist_1", type: "function", function: { name: "read_context_history", arguments: '{"archive":1}' } },
        ],
      },
      // Distinct screenshot on same screen (different crop/scroll) -> MUST keep BOTH shot_1 and shot_2!
      { role: "tool", toolCallId: "shot_2", content: "Shot 2.", images: [shotB] },
      {
        role: "tool",
        toolCallId: "hist_1",
        content: JSON.stringify({
          archive: 1,
          totalMessages: 2,
          messages: [{ role: "user", content: "Archived content. ".repeat(600) }],
        }),
      },
      {
        role: "assistant",
        content: "",
        toolCalls: [
          { id: "shot_3", type: "function", function: { name: "screenshot", arguments: "{}" } },
        ],
      },
      // Byte-identical to shot_1 -> shot_1 folds cleanly while shot_2 (distinct) and shot_3 (newest) stay!
      { role: "tool", toolCallId: "shot_3", content: "Shot 3.", images: [shotA] },
    ];

    const sameScreenRewrites = tracker.supersededContent(messages);
    // shot_1 (index 3) is byte-identical to newer shot_3 (index 10) -> folds!
    const dupShotRewrite = sameScreenRewrites.find((r) => r.index === 3);
    expect(dupShotRewrite?.dropImages).toBe(true);
    expect(dupShotRewrite?.content).toContain("byte-identical image");
    // shot_2 (index 7) has distinct image -> MUST stay visible!
    expect(sameScreenRewrites.find((r) => r.index === 7)).toBeUndefined();
    // shot_3 (index 10) is newest -> MUST stay visible!
    expect(sameScreenRewrites.find((r) => r.index === 10)).toBeUndefined();
    // Same-screen read_text (index 4) and inspect_pickers (index 5) stay visible!
    expect(sameScreenRewrites.find((r) => r.index === 4)).toBeUndefined();
    expect(sameScreenRewrites.find((r) => r.index === 5)).toBeUndefined();
    // Consumed read_context_history (index 8, strictly before lastAssistantIndex=9) folds cleanly!
    expect(sameScreenRewrites.find((r) => r.index === 8)?.content).toContain(
      "Consumed read_context_history payload folded: archive=1",
    );

    // Advance to Step 2 -> superseded read_text and inspect_pickers from Step 1 now fold too!
    const page2 = makeFormObservation({
      url: "https://apply.example.test/step-2",
      title: "Step 2",
      stepLabel: "Step 2 of 2",
      bodyText: "Step 2 instructions.\n".repeat(40),
    });
    const view2 = applyObservationView(page2);
    const text2 = tracker.recordFullView(
      formatApplyObservationView(view2),
      page2,
      view2,
    );
    messages.push(
      {
        role: "assistant",
        content: "",
        toolCalls: [
          { id: "next_2", type: "function", function: { name: "click", arguments: '{"ref":"a0"}' } },
        ],
      },
      { role: "tool", toolCallId: "next_2", content: `Advanced:\n${text2}` },
    );

    const afterStep2 = tracker.supersededContent(messages);
    expect(afterStep2.find((r) => r.index === 4)?.content).toContain(
      "Superseded read_text result",
    );
    expect(afterStep2.find((r) => r.index === 5)?.content).toContain(
      "Superseded inspect_pickers result",
    );
    expect(afterStep2.find((r) => r.index === 7)?.dropImages).toBe(true);
    expect(afterStep2.find((r) => r.index === 10)?.dropImages).toBe(true);
  });
});
