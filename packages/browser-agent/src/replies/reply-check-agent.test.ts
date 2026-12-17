import type { RawApplyPage } from "@nestor/contracts";
import { describe, expect, it, vi } from "vitest";
import type { LLMClient } from "../agent/contracts";
import { buildApplyFormObservation } from "../apply";
import type { ApplyFormObservation, ApplyPageHands } from "../apply/types";
import {
  runReplyCheckAgent,
  sanitizeVisibleReplyText,
  type ReplyCheckTrackedApplication,
} from "./reply-check-agent";
import { webmailUrlForEmail } from "./webmail";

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
                  outcome: "rejected",
                  title: "Acme closed an application",
                  summary: "Rejection sent by alice.recruiter@acme.example, see https://mail.google.com/mail/u/0/#inbox/abc",
                  receivedAt: "2026-12-13T09:00:00Z",
                  dueAt: null,
                  place: null,
                  messageRef: { messageDate: "2026-12-13T09:00:00Z", subjectKey: "Your application at Acme" },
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
    // What it reported is kept so the person can assign it to the right role.
    expect(result.ambiguous[0]).toMatchObject({
      outcome: "rejected",
      title: "Acme closed an application",
      receivedAt: "2026-12-13T09:00:00Z",
      messageRef: { messageDate: "2026-12-13T09:00:00Z", subjectKey: "Your application at Acme" },
    });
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

  it("gives the model the incremental window, finding keys, ATS guidance and a processed-message lookup", async () => {
    const obs = observation({
      bodyText:
        "Inbox\nAcme Corp — Senior Machine Learning Engineer, Agents — Interview invitation\nGreenhouse — Senior Machine Learning Engineer, Agents — Thank you for your interest. Unfortunately we will not move forward.\nSubject: Interview for Senior Machine Learning Engineer, Agents",
    });
    const { hands } = fakeHands(obs);
    const lookups: unknown[] = [];
    const application: ReplyCheckTrackedApplication = {
      jobId: 101,
      company: "Acme Corp",
      title: "Senior Machine Learning Engineer, Agents",
      location: "Remote",
      url: "https://acme.example/jobs/101",
      applyUrl: null,
      status: "interview",
      statusSource: "mailbox",
      appliedAt: "2026-12-01T10:00:00Z",
      statusAt: "2026-12-05T10:00:00Z",
      statusAtPrecision: "day",
      manualStatusAt: null,
      archivedAt: null,
      events: [
        {
          id: 8, kind: "reply", at: "2026-12-12T08:00:00.000Z", title: "Update",
          body: null, dueAt: null, doneAt: null, place: null, source: "mailbox", atPrecision: "unknown",
        },
        {
          id: 7, kind: "interview", at: "2026-12-05T10:00:00.000Z", title: "Screen", atPrecision: "day",
          body: null, dueAt: "2026-12-20T10:00:00.000Z", doneAt: null, place: null, source: "mailbox",
        },
        {
          id: 6, kind: "note", at: "2026-12-09T10:00:00.000Z", title: "My note",
          body: null, dueAt: null, doneAt: null, place: null, source: "manual",
        },
      ],
    };
    const { llmClient, seenToolNames } = scriptedLlm([
      {
        toolCalls: [
          {
            id: "history",
            name: "read_reply_applications",
            arguments: JSON.stringify({ jobIds: [101] }),
          },
          {
            id: "p1",
            name: "was_message_processed",
            arguments: JSON.stringify({
              jobId: 101,
              outcome: "rejected",
              subjectKey: "Re: Your Staff Backend Engineer application",
              messageDate: "2026-12-14",
            }),
          },
        ],
      },
      {
        toolCalls: [
          {
            id: "f",
            name: "finish_reply_check",
            arguments: JSON.stringify({
              mailboxStatus: "available",
              findings: [
                {
                  jobId: 101,
                  key: "f1",
                  outcome: "interview",
                  title: "Interview for Senior Machine Learning Engineer, Agents",
                  dueAt: "2026-12-18T15:00:00Z",
                  messageRef: { messageDate: "2026-12-13", subjectKey: "Onsite" },
                },
                {
                  jobId: 101,
                  outcome: "rejected",
                  title: "AI interview invitation for Senior Machine Learning Engineer, Agents",
                  summary:
                    "Acme Corp closed the senior machine learning engineer, agents role. Unfortunately we will not move forward.",
                  cancelFindingKeys: ["f1"],
                  cancelEventIds: [7],
                  messageRef: {
                    messageDate: "2026-12-14",
                    subjectKey: "Your Staff Backend Engineer application",
                  },
                },
              ],
              ambiguous: [],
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
      applications: [application],
      nowIso: "2026-12-14T12:00:00Z",
      timeZone: "Europe/Berlin",
      lastCompletedCheckAt: "2026-12-12T08:00:00.000Z",
      isMessageProcessed: (message) => {
        lookups.push(message);
        return true;
      },
      signal: new AbortController().signal,
    });

    const [messages] = vi.mocked(llmClient.chatWithTools).mock.calls[0];
    const system = String(messages[0]?.content);
    const facts = JSON.parse(String(messages[1]?.content)) as {
      lastCompletedCheckAt: string | null;
      applicationColumns: string[];
      trackedApplications: unknown[][];
      knownWebmail: { name: string; url: string }[];
    };
    expect(facts.lastCompletedCheckAt).toBe("2026-12-12T08:00:00.000Z");
    expect(facts.applicationColumns.slice(-2)).toEqual([
      "lastMailboxEventDate",
      "mailboxReceipt",
    ]);
    expect(facts.trackedApplications[0]?.at(-2)).toBe("2026-12-05");
    expect(facts.trackedApplications[0]?.at(-1)).toBeNull();
    const history = vi.mocked(llmClient.chatWithTools).mock.calls[1]?.[0]
      .find((message) => message.role === "tool" && message.toolCallId === "history");
    expect(JSON.parse(String(history?.content))).toMatchObject([{
      statusAtPrecision: "day",
      existingEvents: [{ atPrecision: "unknown" }, { atPrecision: "day" }, { source: "manual" }],
    }]);
    expect(facts.knownWebmail.map((entry) => entry.name)).toContain("Outlook.com");
    expect(system).toMatch(/after:YYYY\/MM\/DD or newer_than/);
    expect(system).toMatch(/via Greenhouse", Workday, Lever, Ashby/);
    expect(system).toMatch(/no-reply/);
    expect(system).toMatch(/only acknowledges submission .* is not a finding; it is a receipt/);
    expect(system).toMatch(/rescheduleFindingKey/);
    expect(system).toMatch(/cancelFindingKeys/);
    expect(system).toMatch(/preview snippets/);
    expect(system).toMatch(/strictly read-only/);
    expect(seenToolNames).toContain("was_message_processed");
    expect(lookups).toEqual([
      {
        jobId: 101,
        outcome: "rejected",
        receivedAt: null,
        dueAt: null,
        messageRef: {
          messageDate: "2026-12-14",
          subjectKey: "Re: Your Staff Backend Engineer application",
        },
      },
    ]);
    const lookupReply = vi.mocked(llmClient.chatWithTools).mock.calls[1][0].at(-1);
    expect(String(lookupReply?.content)).toContain("Already processed");

    expect(result.findings).toHaveLength(2);
    const [invite, rejection] = result.findings;
    expect(invite?.key).toBe("f1");
    // The role's own name stays readable though the inbox showed it verbatim.
    expect(invite?.title).toBe("Interview for Senior Machine Learning Engineer, Agents");
    expect(rejection?.cancelFindingKeys).toEqual(["f1"]);
    expect(rejection?.cancelEventIds).toEqual([7]);
    // A title that was verbatim mailbox text becomes the plain outcome, never a placeholder.
    expect(rejection?.title).toBe("Application rejected");
    expect(rejection?.summary).toBe(
      "Acme Corp closed the senior machine learning engineer, agents role.",
    );
    expect(JSON.stringify(result)).not.toContain("omitted]");
  });

  it("never leaves privacy placeholders in visible text and keeps links and addresses redacted", () => {
    const origins = new Set(["https://mail.google.com"]);
    expect(
      sanitizeVisibleReplyText(
        "Interview for Google Cloud Engineer. See https://mail.google.com/mail/u/0/#inbox/abc or write to jane.doe@google.com.",
        origins,
        ["Google", "Cloud Engineer"],
      ),
    ).toBe("Interview for Google Cloud Engineer.");
    expect(
      sanitizeVisibleReplyText(
        "Panel with Google on Zoom. Questions go to jane.doe@google.com, and the notes are at https://docs.example.test/notes.",
        origins,
        ["Google"],
      ),
    ).toBe(
      "Panel with Google on Zoom. Questions go to @google.com, and the notes are at https://docs.example.test/notes.",
    );
  });

  it("picks the webmail for the intended address", () => {
    expect(webmailUrlForEmail("riley@gmail.com")).toBe("https://mail.google.com/mail/u/0/");
    expect(webmailUrlForEmail("riley@hotmail.co.uk")).toBe("https://outlook.live.com/mail/0/");
    expect(webmailUrlForEmail("riley@outlook.com")).toBe("https://outlook.live.com/mail/0/");
    expect(webmailUrlForEmail("riley@yahoo.de")).toBe("https://mail.yahoo.com/");
    expect(webmailUrlForEmail("riley@proton.me")).toBe("https://mail.proton.me/");
    expect(webmailUrlForEmail("riley@icloud.com")).toBe("https://www.icloud.com/mail/");
    expect(webmailUrlForEmail("riley@northwind.example")).toBe("https://mail.google.com/mail/u/0/");
    expect(webmailUrlForEmail(null)).toBe("https://mail.google.com/mail/u/0/");
  });

  it("instructs the reply-check agent to restore unread state on threads that were unread before opening", async () => {
    const seenPrompts: string[] = [];
    const llmClient: LLMClient = {
      chatWithTools: vi.fn((messages: ReadonlyArray<{ content?: unknown }>) => {
        for (const msg of messages) {
          if (typeof msg.content === "string") seenPrompts.push(msg.content);
        }
        return Promise.resolve({
          toolCalls: [
            {
              id: "call_finish",
              type: "function" as const,
              function: {
                name: "finish_reply_check",
                arguments: JSON.stringify({
                  mailboxStatus: "available",
                  statusNote: "Checked inbox.",
                  findings: [],
                  ambiguous: [],
                }),
              },
            },
          ],
        });
      }),
    };
    const hands = {
      observe: vi.fn(() => Promise.resolve(observation())),
      clickElement: vi.fn(),
      followLink: vi.fn(),
      navigate: vi.fn(),
      goBack: vi.fn(),
      scroll: vi.fn(),
      typeText: vi.fn(),
      pressKey: vi.fn(),
      readText: vi.fn(() => Promise.resolve("")),
    } as unknown as ApplyPageHands;

    const result = await runReplyCheckAgent({
      hands,
      llmClient,
      mailboxUrl: "http://127.0.0.1:47950/reply-mailbox/synth/inbox",
      candidateName: "Riley",
      candidateEmail: "riley@gmail.com",
      applications: [],
      timeZone: "UTC",
      nowIso: "2026-12-16T00:00:00Z",
      signal: new AbortController().signal,
    });
    expect(result.mailboxStatus).toBe("available");
    expect(seenPrompts.join("\n")).toContain("Mark as unread");
    expect(seenPrompts.join("\n")).toContain("Preserve the person's unread state");
  });
});

describe("runReplyCheckAgent receipts", () => {
  function tracked(
    jobId: number,
    mailboxReceipt: ReplyCheckTrackedApplication["mailboxReceipt"],
  ): ReplyCheckTrackedApplication {
    return {
      jobId,
      company: `Employer ${jobId}`,
      title: `Role ${jobId}`,
      location: "Remote",
      url: `https://employer.example/jobs/${jobId}`,
      applyUrl: null,
      status: "applied",
      statusSource: "apply",
      appliedAt: "2026-12-14T10:00:00Z",
      statusAt: "2026-12-14T10:00:00Z",
      manualStatusAt: null,
      archivedAt: null,
      events: [],
      mailboxReceipt,
    };
  }

  it("tells the model each send's receipt state and keeps one receipt per sent application", async () => {
    const { hands } = fakeHands(observation());
    const { llmClient } = scriptedLlm([
      {
        toolCalls: [
          {
            id: "f",
            name: "finish_reply_check",
            arguments: JSON.stringify({
              mailboxStatus: "available",
              findings: [],
              ambiguous: [],
              receipts: [
                { jobId: 201, result: "no_receipt_observed" },
                {
                  jobId: 201,
                  result: "receipt_observed",
                  receivedAt: "2026-12-14T10:14:00Z",
                },
                { jobId: 201, result: "no_receipt_observed" },
                // Nestor recorded no send for this role.
                { jobId: 202, result: "receipt_observed" },
                // Not a tracked application.
                { jobId: 999, result: "receipt_observed" },
                { jobId: 203, result: "no_receipt_observed" },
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
        tracked(201, "awaiting"),
        tracked(202, null),
        { ...tracked(203, "awaiting"), appliedAt: "2026-10-17T10:00:00Z" },
      ],
      lastCompletedCheckAt: "2026-12-13T10:00:00Z",
      nowIso: "2026-12-14T12:00:00Z",
      timeZone: "Europe/Berlin",
      signal: new AbortController().signal,
    });

    const [messages] = vi.mocked(llmClient.chatWithTools).mock.calls[0];
    const system = String(messages[0]?.content);
    const facts = JSON.parse(String(messages[1]?.content)) as {
      trackedApplications: unknown[][];
    };
    expect(facts).toMatchObject({
      pendingReceipts: { count: 2, earliestAppliedDate: "2026-10-17" },
    });
    expect(facts.trackedApplications.map((row) => row.at(-1))).toEqual([
      "awaiting",
      null,
      "awaiting",
    ]);
    expect(system).toMatch(/Receipts:/);
    expect(system).toMatch(/minutes to hours after the send/);
    expect(system).toMatch(/leave that application out so the next check looks again/);
    expect(result.receipts).toEqual([
      { jobId: 201, result: "receipt_observed", receivedAt: "2026-12-14T10:14:00Z" },
      { jobId: 203, result: "no_receipt_observed", receivedAt: null },
    ]);
  });
});
