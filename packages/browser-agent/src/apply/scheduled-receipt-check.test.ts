import {
  CandidateProfileSchema,
  JobSearchPreferencesSchema,
  type RawApplyPage,
} from "@nestor/contracts";
import { describe, expect, it, vi } from "vitest";
import type { LLMClient } from "../agent/contracts";
import { runApplyAgent } from "./apply-agent";
import {
  createApplySystemPrompt,
  createApplyUserPrompt,
} from "./apply-prompts";
import { buildApplyFormObservation } from "./page-hands";
import type { ApplyAgentConfig, ApplyPageHands } from "./types";

function makePage(overrides: Partial<RawApplyPage> = {}): RawApplyPage {
  return {
    url: "https://replica.example.test/apply/1",
    title: "Apply",
    bodyText: "Application scheduled — will be sent at 12:21 PM (Undo)",
    controls: [],
    actions: [{ index: 0, label: "Send application", visible: true, disabled: false }],
    links: [],
    headings: [],
    clickables: [],
    openedTabs: [],
    loading: false,
    validationErrors: [],
    stepLabel: null,
    ...overrides,
  };
}

function makeHands(source: RawApplyPage): ApplyPageHands {
  return {
    observe: () =>
      Promise.resolve(
        buildApplyFormObservation(source, "2026-12-14T11:16:00.000Z"),
      ),
    navigate: () =>
      Promise.resolve({ ok: true, url: source.url }),
    clickElement: () => Promise.resolve({ ok: true, observedValue: "clicked" }),
    scroll: () => Promise.resolve({ ok: true, observedValue: "down" }),
    wait: () => Promise.resolve(),
    goBack: () => Promise.resolve({ ok: true, url: source.url }),
    readText: () => Promise.resolve(source.bodyText),
    fillText: () => Promise.resolve({ ok: true, observedValue: "" }),
    selectOption: () => Promise.resolve({ ok: true, observedValue: "" }),
    checkControl: () => Promise.resolve({ ok: true, observedValue: "" }),
    uploadFile: () => Promise.resolve({ ok: true, observedValue: "" }),
  };
}

function makeConfig(
  source: RawApplyPage,
  overrides: Partial<ApplyAgentConfig> = {},
): ApplyAgentConfig {
  const profile = CandidateProfileSchema.parse({
    id: "cand_1",
    firstName: "Robin",
    lastName: "Ashford",
    fullName: "Robin Ashford",
    email: "robin@example.test",
    phone: "+1 555 0100",
    currentLocation: "Berlin, Germany",
    yearsExperience: 6,
    baseResume: {
      id: "res_1",
      fileName: "resume.pdf",
      storagePath: "/tmp/resume.pdf",
      sha256: "a".repeat(64),
      uploadedAt: "2026-12-01T00:00:00.000Z",
    },
    workEligibility: {
      remoteEligible: true,
      requiresVisaSponsorship: false,
    },
  });
  return {
    siteLabel: "Replica Co",
    now: () => new Date("2026-12-14T11:16:18.000Z"),
    authority: {
      mode: "autonomous_submit",
      preApprovedAttestationKinds: [],
      salaryDisclosure: "pause_for_user",
      representMe: true,
    },
    sources: {
      profile,
      preferences: JobSearchPreferencesSchema.parse({
        minimumSalaryUsd: 60_000,
        approvalMode: "full_auto",
        tailoringMode: "balanced",
      }),
      posting: {
        id: "job_1",
        title: "Platform Engineer",
        company: "Replica Co",
        location: "Remote",
        url: source.url,
        description: "Synthetic role",
      },
      reusableAnswers: [],
      documents: [],
      resume: {
        id: "resume_1",
        jobId: "job_1",
        source: "original_upload",
        sourceDocumentId: "res_1",
        exportArtifactId: null,
        fileName: "resume.pdf",
        filePath: "/tmp/resume.pdf",
        sha256: "a".repeat(64),
        approvedAt: "2026-12-01T00:00:00.000Z",
        level: "original",
      },
    },
    application: {
      id: "app_1",
      startingUrl: source.url,
    },
    hands: makeHands(source),
    ...overrides,
  };
}

function scriptedModel(
  turns: Array<Array<{ name: string; args: Record<string, unknown> }>>,
): { client: LLMClient; toolResults: string[] } {
  let index = 0;
  const toolResults: string[] = [];
  const client: LLMClient = {
    chatWithTools: (messages) => {
      for (const msg of messages) {
        if (msg.role === "tool" && typeof msg.content === "string") {
          if (!toolResults.includes(msg.content)) toolResults.push(msg.content);
        }
      }
      const calls = turns[index++] ?? [
        { name: "finish", args: { reason: "Done", needsPerson: false } },
      ];
      return Promise.resolve({
        content: "",
        toolCalls: calls.map((call, i) => ({
          id: `call_${index}_${i}`,
          type: "function" as const,
          function: {
            name: call.name,
            arguments: JSON.stringify(call.args),
          },
        })),
      });
    },
  };
  return { client, toolResults };
}

describe("scheduled receipt checks in apply-agent", () => {
  it("provides exact local timestamp, timezone offset, and UTC time in user prompt and receiptCheck guidance in system prompt", () => {
    const config = makeConfig(makePage());
    const userPrompt = createApplyUserPrompt(config);
    expect(userPrompt).toContain("Current local date:");
    expect(userPrompt).toMatch(/Current local time: \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}/u);
    expect(userPrompt).toContain("UTC: 2026-12-14T11:16:18.000Z.");

    const receiptOnlyPrompt = createApplySystemPrompt({
      ...config,
      receiptOnly: true,
    });
    expect(receiptOnlyPrompt).toContain("receiptCheck");
  });

  it("forwards structured receiptCheck on record_send_outcome and rejects it on non-uncertain outcomes", async () => {
    const recordSendOutcome = vi.fn<
      NonNullable<ApplyAgentConfig["recordSendOutcome"]>
    >(() =>
      Promise.resolve({
        recorded: true,
        sendCallId: "send-sched-1",
        content: "Recorded uncertain with scheduled check.",
      }),
    );
    const submitApplication = vi.fn<
      NonNullable<ApplyAgentConfig["submitApplication"]>
    >(() =>
      Promise.resolve({
        sendCallId: "send-sched-1",
        outcome: "outcome_uncertain" as const,
        content: "Send ledger: sendCallId=send-sched-1, outcome_uncertain.",
      }),
    );
    const { client, toolResults } = scriptedModel([
      [{ name: "submit_application", args: { ref: "a0" } }],
      [
        {
          name: "record_send_outcome",
          args: {
            sendCallId: "send-sched-1",
            outcome: "confirmed",
            evidence: "Invalid attempt to pass receiptCheck with confirmed",
            receiptCheck: { checkAt: "2026-12-14T12:21:15+01:00" },
          },
        },
      ],
      [
        {
          name: "record_send_outcome",
          args: {
            sendCallId: "send-sched-1",
            outcome: "uncertain",
            evidence: "Site shows Application scheduled for 12:21 PM with Undo.",
            receiptCheck: {
              checkAt: "2026-12-14T12:21:15+01:00",
              reason: "Scheduled release at 12:21 PM (Undo window)",
            },
          },
        },
      ],
      [{ name: "finish", args: { reason: "Scheduled delivery recorded.", needsPerson: false } }],
    ]);

    await runApplyAgent(
      makeConfig(makePage(), { submitApplication, recordSendOutcome }),
      client,
    );

    expect(
      toolResults.some((text) =>
        text.includes("receiptCheck is only allowed when outcome is 'uncertain'"),
      ),
    ).toBe(true);
    expect(recordSendOutcome).toHaveBeenCalledTimes(1);
    expect(recordSendOutcome).toHaveBeenCalledWith(
      expect.objectContaining({
        sendCallId: "send-sched-1",
        outcome: "uncertain",
        receiptCheck: {
          checkAt: "2026-12-14T12:21:15+01:00",
          reason: "Scheduled release at 12:21 PM (Undo window)",
        },
      }),
    );
  });

  it("forwards structured receiptCheck through finish.sendOutcome", async () => {
    const recordSendOutcome = vi.fn<
      NonNullable<ApplyAgentConfig["recordSendOutcome"]>
    >(() =>
      Promise.resolve({
        recorded: true,
        sendCallId: "send-sched-2",
        content: "Recorded uncertain.",
      }),
    );
    const submitApplication = vi.fn<
      NonNullable<ApplyAgentConfig["submitApplication"]>
    >(() =>
      Promise.resolve({
        sendCallId: "send-sched-2",
        outcome: "outcome_uncertain" as const,
        content: "Send ledger: sendCallId=send-sched-2, outcome_uncertain.",
      }),
    );
    const { client } = scriptedModel([
      [{ name: "submit_application", args: { ref: "a0" } }],
      [
        {
          name: "finish",
          args: {
            reason: "Application scheduled for future release.",
            needsPerson: false,
            sendOutcome: {
              sendCallId: "send-sched-2",
              outcome: "uncertain",
              evidence: "Site shows Application scheduled until 12:21 PM.",
              receiptCheck: {
                checkAt: "2026-12-14T12:21:30+01:00",
              },
            },
          },
        },
      ],
    ]);

    await runApplyAgent(
      makeConfig(makePage(), { submitApplication, recordSendOutcome }),
      client,
    );

    expect(recordSendOutcome).toHaveBeenCalledWith(
      expect.objectContaining({
        sendCallId: "send-sched-2",
        outcome: "uncertain",
        receiptCheck: {
          checkAt: "2026-12-14T12:21:30+01:00",
        },
      }),
    );
  });
});
