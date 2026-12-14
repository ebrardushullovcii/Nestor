import type { RawApplyPage } from "@nestor/contracts";
import { describe, expect, it, vi } from "vitest";
import type { LLMClient } from "../agent/contracts";
import { buildApplyFormObservation } from "../apply";
import type { ApplyFormObservation, ApplyPageHands } from "../apply/types";
import { runReplyCheckAgent } from "./reply-check-agent";

function observation(
  overrides: Partial<RawApplyPage> = {},
): ApplyFormObservation {
  return buildApplyFormObservation({
    url: "http://127.0.0.1:47950/reply-mailbox/synth/inbox",
    title: "Synthetic Mailbox — Inbox",
    headings: [{ level: 1, text: "Inbox" }],
    controls: [],
    actions: [],
    links: [
      {
        index: 0,
        ref: "l1",
        label: "Interview: Staff Backend Engineer",
        href: "http://127.0.0.1:47950/reply-mailbox/synth/message/m1",
        target: "",
        topOffset: 0,
        visible: true,
      },
      {
        index: 1,
        ref: "l2",
        label: "External RSVP link",
        href: "https://calendar.external.example/rsvp?token=secret123",
        target: "",
        topOffset: 0,
        visible: true,
      },
    ],
    clickables: [],
    openedTabs: [],
    validationErrors: [],
    stepLabel: null,
    loading: false,
    bodyText:
      "From: alice.recruiter@acme.example\nSubject: Confidential Interview Code 849201\nWe have a private body sentence about your upcoming discussion.",
    ...overrides,
  }, "2026-12-14T12:00:00Z");
}

function fakeHands(obs: ApplyFormObservation): {
  hands: ApplyPageHands;
  navigated: string[];
  followed: string[];
  typed: Array<{ ref: string; text: string }>;
} {
  const navigated: string[] = [];
  const followed: string[] = [];
  const typed: Array<{ ref: string; text: string }> = [];
  const hands: ApplyPageHands = {
    observe: vi.fn(() => Promise.resolve(obs)),
    readText: vi.fn(() =>
      Promise.resolve(obs.bodyTextForQuestions ?? obs.bodyTextExcerpt),
    ),
    navigate: vi.fn((url: string) => {
      navigated.push(url);
      return Promise.resolve({ ok: true as const, url });
    }),
    followLink: vi.fn((ref: string) => {
      followed.push(ref);
      return Promise.resolve({ ok: true as const, url: obs.url ?? "" });
    }),
    clickAction: vi.fn(() => Promise.resolve({ ok: true as const, observedValue: "" })),
    clickElement: vi.fn(() => Promise.resolve({ ok: true as const, observedValue: "" })),
    fillText: vi.fn((ref: string, text: string) => {
      typed.push({ ref, text });
      return Promise.resolve({ ok: true as const, observedValue: "" });
    }),
    chooseOption: vi.fn(() => Promise.resolve({ ok: true as const, observedValue: "" })),
    setToggle: vi.fn(() => Promise.resolve({ ok: true as const, observedValue: "" })),
    uploadFile: vi.fn(() => Promise.resolve({ ok: true as const, observedValue: "" })),
    scroll: vi.fn(() => Promise.resolve({ ok: true as const, observedValue: "" })),
    wait: vi.fn(() => Promise.resolve(undefined)),
    goBack: vi.fn(() => Promise.resolve({ ok: true as const, url: obs.url ?? "" })),
    pressKey: vi.fn(() => Promise.resolve({ ok: true as const, observedValue: "" })),
    closeAuxiliaryTabs: vi.fn(() => Promise.resolve(undefined)),
    readMailboxSession: vi.fn(() =>
      Promise.resolve({
        status: "signed_in" as const,
        accounts: [
          {
            email: "synthetic@example.test",
            url: "http://127.0.0.1:47950/reply-mailbox/synth/inbox",
          },
        ],
      }),
    ),
  };
  return { hands, navigated, followed, typed };
}

function scriptedLlm(
  steps: Array<{
    toolCalls?: Array<{ id: string; name: string; arguments: string }>;
    content?: string;
  }>,
): { llmClient: LLMClient; seenToolNames: string[] } {
  let turn = 0;
  const seenToolNames: string[] = [];
  const chatWithTools: LLMClient["chatWithTools"] = (_messages, tools) => {
    if (turn === 0) {
      seenToolNames.push(...tools.map((tool) => tool.function.name));
    }
    const step = steps[turn++] ?? { content: "done" };
    return Promise.resolve({
      content: step.content,
      toolCalls: (step.toolCalls ?? []).map((call) => ({
        id: call.id,
        type: "function" as const,
        function: {
          name: call.name,
          arguments: call.arguments,
        },
      })),
    });
  };
  return { llmClient: { chatWithTools: vi.fn(chatWithTools) }, seenToolNames };
}

describe("runReplyCheckAgent", () => {
  it("enforces read-only mailbox boundary and redacts raw mailbox text, headers, codes and URLs", async () => {
    const obs = observation({
      controls: [
        {
          index: 0,
          ref: "c1",
          tagName: "input",
          inputType: "password",
          role: "",
          id: "pw",
          name: "password",
          label: "Password",
          groupLabel: "",
          placeholder: "",
          autocomplete: "current-password",
          required: true,
          invalid: false,
          validationMessage: "",
          disabled: false,
          readOnly: false,
          visible: true,
          value: "",
          checked: false,
          multiple: false,
          options: [],
          selectedOptionLabel: "",
        },
      ],
    });
    const { hands, navigated, followed, typed } = fakeHands(obs);
    const { llmClient, seenToolNames } = scriptedLlm([
      {
        toolCalls: [
          {
            id: "t1",
            name: "navigate",
            arguments: JSON.stringify({
              url: "https://external.employer.example/rsvp",
            }),
          },
          {
            id: "t2",
            name: "follow_link",
            arguments: JSON.stringify({ ref: "l2" }),
          },
          {
            id: "t3",
            name: "type",
            arguments: JSON.stringify({ ref: "c1", text: "super-secret" }),
          },
        ],
      },
      {
        toolCalls: [
          {
            id: "lookup",
            name: "read_reply_applications",
            arguments: JSON.stringify({ jobIds: [102] }),
          },
        ],
      },
      {
        toolCalls: [
          {
            id: "t4",
            name: "finish_reply_check",
            arguments: JSON.stringify({
              mailboxStatus: "available",
              statusNote:
                "Checked http://127.0.0.1:47950/reply-mailbox/synth/inbox and https://mail.google.com/mail/u/0/#inbox/abc",
              findings: [
                {
                  jobId: 101,
                  outcome: "interview",
                  title: "Technical interview with Acme",
                  summary:
                    "From: alice.recruiter@acme.example | Subject: Confidential Interview Code 849201. We have a private body sentence about your upcoming discussion. Invited for architecture review.",
                  receivedAt: "2026-12-14T10:00:00Z",
                  dueAt: "2026-12-16T15:00:00Z",
                  place: "https://meet.google.com/abc-defg-hij",
                  messageRef: {
                    messageDate: "2026-12-14T10:00:00Z",
                    senderHint: "acme.example",
                    subjectKey: "Confidential Interview Code 849201",
                  },
                },
                {
                  jobId: 999,
                  outcome: "replied",
                  title: "Unknown job id should be dropped",
                  messageRef: {
                    messageDate: "2026-12-14",
                    senderHint: "other.example",
                    subjectKey: "Other",
                  },
                },
              ],
              ambiguous: [
                {
                  candidateJobIds: [101, 102],
                  company: "Acme Corp",
                  reason:
                    "Email from alice.recruiter@acme.example did not name which Acme role it refers to.",
                },
              ],
            }),
          },
        ],
      },
    ]);

    const result = await runReplyCheckAgent({
      hands,
      llmClient,
      mailboxUrl: "http://127.0.0.1:47950/reply-mailbox/synth/inbox",
      candidateName: "Riley Synthetic",
      candidateEmail: "synthetic@example.test",
      applications: [
        {
          jobId: 101,
          company: "Acme Corp",
          title: "Staff Backend Engineer",
          location: "Remote",
          url: "https://acme.example/jobs/101",
          applyUrl: null,
          status: "applied",
          statusSource: "apply",
          appliedAt: "2026-12-10T10:00:00Z",
          statusAt: "2026-12-10T10:00:00Z",
          manualStatusAt: null,
          archivedAt: null,
          events: [],
        },
        {
          jobId: 102,
          company: "Acme Corp",
          title: "Frontend Engineer",
          location: "Remote",
          url: "https://acme.example/jobs/102",
          applyUrl: null,
          status: "applied",
          statusSource: "apply",
          appliedAt: "2026-12-10T11:00:00Z",
          statusAt: "2026-12-10T11:00:00Z",
          manualStatusAt: null,
          archivedAt: null,
          events: [],
        },
      ],
      nowIso: "2026-12-14T12:00:00Z",
      timeZone: "UTC",
      signal: new AbortController().signal,
    });

    const turns = vi.mocked(llmClient.chatWithTools).mock.calls;
    const initialContext = JSON.stringify(turns[0]?.[0]);
    const expandedContext = JSON.stringify(turns.at(-1)?.[0]);
    expect(initialContext).toContain("Staff Backend Engineer");
    expect(initialContext).toContain("Frontend Engineer");
    expect(initialContext).not.toContain("acme.example/jobs/");
    expect(expandedContext).toContain("acme.example/jobs/102");
    expect(expandedContext).not.toContain("acme.example/jobs/101");

    // No credential/vault, upload, submit, or open_tab tools exposed
    expect(seenToolNames).not.toContain("fill_saved_credentials");
    expect(seenToolNames).not.toContain("list_saved_logins");
    expect(seenToolNames).not.toContain("submit_application");
    expect(seenToolNames).not.toContain("upload_file");
    expect(seenToolNames).not.toContain("open_tab");

    // Cross-origin navigation, external RSVP follow_link, and password typing were all blocked
    expect(navigated).toEqual([]);
    expect(followed).toEqual([]);
    expect(typed).toEqual([]);

    // Output keeps valid job findings & clean meeting link, drops unknown jobId, redacts private content
    expect(result.mailboxStatus).toBe("available");
    expect(result.findings).toHaveLength(1);
    const [firstFinding] = result.findings;
    expect(firstFinding?.jobId).toBe(101);
    expect(firstFinding?.title).toBe("Technical interview with Acme");
    expect(firstFinding?.place).toBe("https://meet.google.com/abc-defg-hij");

    const serialized = JSON.stringify({
      statusNote: result.statusNote,
      title: firstFinding?.title,
      summary: firstFinding?.summary,
      ambiguous: result.ambiguous,
    });
    expect(serialized).not.toContain("alice.recruiter@acme.example");
    expect(serialized).not.toContain("849201");
    expect(serialized).not.toContain("private body sentence");
    expect(serialized).not.toContain("mail.google.com");
    expect(serialized).not.toContain("reply-mailbox/synth");
    expect(result.ambiguous).toHaveLength(1);
    expect(result.ambiguous[0]?.candidateJobIds).toEqual([101, 102]);
  });

  it("reports signed_out cleanly when mailbox redirects to sign-in", async () => {
    const obs = observation({
      url: "https://accounts.google.com/v3/signin",
      title: "Sign in",
      headings: [{ level: 1, text: "Sign in" }],
      bodyText: "Enter your email to sign in to Gmail.",
    });
    const { hands } = fakeHands(obs);
    const { llmClient } = scriptedLlm([
      {
        toolCalls: [
          {
            id: "t1",
            name: "finish_reply_check",
            arguments: JSON.stringify({
              mailboxStatus: "signed_out",
              statusNote: "Your mailbox is signed out in Nestor's browser.",
              findings: [],
              ambiguous: [],
            }),
          },
        ],
      },
    ]);

    const result = await runReplyCheckAgent({
      hands,
      llmClient,
      mailboxUrl: "https://mail.google.com/mail/u/0/",
      candidateName: "Riley Synthetic",
      candidateEmail: "synthetic@example.test",
      applications: [],
      nowIso: "2026-12-14T12:00:00Z",
      timeZone: "UTC",
      signal: new AbortController().signal,
    });

    expect(result.mailboxStatus).toBe("signed_out");
    expect(result.findings).toEqual([]);
  });
});
