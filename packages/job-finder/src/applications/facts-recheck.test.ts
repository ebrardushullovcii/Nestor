import type { JobFinderAiClient } from "@nestor/ai-providers";
import { describe, expect, it, vi } from "vitest";
import {
  decideFactsRecheck,
  FACTS_RECHECK_INSTRUCTION,
  type FactsRecheckReview,
} from "./facts-recheck";

describe("facts-recheck", () => {
  it("instructs partial reopens and full currentFacts inspection without an all-questions gate", () => {
    expect(FACTS_RECHECK_INSTRUCTION).toContain("at least one open question");
    expect(FACTS_RECHECK_INSTRUCTION).toContain("currentFacts");
    expect(FACTS_RECHECK_INSTRUCTION).toContain(
      "permissions.workHistoryComplete",
    );
    expect(FACTS_RECHECK_INSTRUCTION).toContain(
      "Distinguish drafting tasks from questions only the person can answer",
    );
    expect(FACTS_RECHECK_INSTRUCTION).not.toContain(
      "settle EVERY remaining open question",
    );
    expect(FACTS_RECHECK_INSTRUCTION).not.toContain(
      "leave the entire application waiting",
    );
  });

  it("always sends full currentFacts alongside diff changes and filters decisions to waiting applications", async () => {
    const review: FactsRecheckReview = {
      revision: 7,
      considered: [101, 102],
      changes: {
        since_6: [{ fact: "permissions.workHistoryComplete", after: true }],
      },
      currentFacts: {
        profile: {
          baseResume: {
            textContent:
              "Avery Example. Senior Engineer at Northwind Traders (2020-2026).",
          },
        },
        savedAnswers: [
          {
            question: "What is your notice period?",
            answer: "4 weeks",
            usedOn: "every site",
          },
        ],
        permissions: {
          representMe: false,
          workHistoryComplete: true,
          preApprovedDeclarations: [],
          salaryDisclosure: "answer_from_profile",
        },
      },
      applications: [
        {
          applicationId: 101,
          employer: "River Analytics",
          role: "Backend Engineer",
          location: "Remote",
          changesSince: "since_6",
          openQuestions: [
            {
              questionId: 11,
              question: "Have you previously worked at River Analytics?",
              input: "boolean",
              choices: ["Yes", "No"],
              site: "https://river.example.test",
            },
            {
              questionId: 12,
              question: "Upload your portfolio PDF",
              input: "file",
              choices: [],
              site: "https://river.example.test",
            },
          ],
        },
      ],
    };

    const chatWithTools = vi.fn<NonNullable<JobFinderAiClient["chatWithTools"]>>(
      () =>
        Promise.resolve({
          content: [
            "```json",
            JSON.stringify({
              reopen: [
                {
                  applicationId: 101,
                  questionIds: [11],
                  why: "workHistoryComplete is on and River Analytics is absent from the resume.",
                },
                {
                  applicationId: 999,
                  questionIds: [99],
                  why: "Unknown application ID should be filtered out.",
                },
              ],
            }),
            "```",
          ].join("\n"),
        }),
    );

    const decision = await decideFactsRecheck({
      aiClient: { chatWithTools },
      review,
    });

    expect(chatWithTools).toHaveBeenCalledOnce();
    const [messages, tools, options] = chatWithTools.mock.calls[0]!;
    expect(tools).toEqual([]);
    expect(options).toMatchObject({
      jsonOutput: true,
      reasoningTask: "apply",
      conversationKey: "facts-recheck:7",
    });
    expect(messages[0]).toEqual({
      role: "system",
      content: FACTS_RECHECK_INSTRUCTION,
    });
    const userPayload = JSON.parse(String(messages[1]!.content)) as {
      changes: unknown;
      currentFacts: unknown;
      waitingApplications: unknown;
    };
    expect(userPayload).toEqual({
      changes: review.changes,
      currentFacts: review.currentFacts,
      waitingApplications: review.applications,
    });
    expect(decision).toEqual([
      {
        applicationId: 101,
        questionIds: [11],
        why: "workHistoryComplete is on and River Analytics is absent from the resume.",
      },
    ]);
  });
});
