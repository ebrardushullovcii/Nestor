import type { RawApplyPage } from "@nestor/contracts";
import { describe, expect, it, vi } from "vitest";
import type { LLMClient } from "../agent/contracts";
import { buildApplyFormObservation } from "../apply";
import type { ApplyFormObservation, ApplyPageHands } from "../apply/types";
import {
  runBoardCheckAgent,
  type BoardCheckAgentInput,
} from "./board-check-agent";
import type { ReplyCheckTrackedApplication } from "./reply-check-agent";

function observation(
  overrides: Partial<RawApplyPage> = {},
): ApplyFormObservation {
  return buildApplyFormObservation(
    {
      url: "https://board.example/jobs/applications",
      title: "My Applications — Board",
      headings: [{ level: 1, text: "Applications" }],
      controls: [],
      actions: [],
      links: [],
      clickables: [],
      openedTabs: [],
      validationErrors: [],
      stepLabel: null,
      loading: false,
      bodyText: "Applications",
      ...overrides,
    },
    "2026-12-14T12:00:00Z",
  );
}

function trackedApp(
  overrides: Partial<ReplyCheckTrackedApplication> & {
    jobId: number;
    company: string;
    title: string;
    url: string;
  },
): ReplyCheckTrackedApplication {
  return {
    location: "Remote",
    applyUrl: null,
    status: "applied",
    statusSource: "apply",
    appliedAt: "2026-11-18T10:00:00Z",
    statusAt: "2026-11-18T10:00:00Z",
    manualStatusAt: null,
    archivedAt: null,
    events: [],
    ...overrides,
  };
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

function statefulHands(
  initial: ApplyFormObservation,
  handlers?: {
    onNavigate?: (url: string) => ApplyFormObservation | null;
    onFollowLink?: (ref: string) => ApplyFormObservation | null;
    onClick?: (ref: string) => ApplyFormObservation | null;
    onSelect?: (ref: string, option: string) => ApplyFormObservation | null;
    onGoBack?: () => ApplyFormObservation | null;
  },
) {
  let current = initial;
  const history: ApplyFormObservation[] = [initial];
  const navigated: string[] = [];
  const followed: string[] = [];
  const clicked: string[] = [];
  const typed: Array<{ ref: string; text: string }> = [];
  const typedKeys: Array<{ ref: string; text: string }> = [];
  const selected: Array<{ ref: string; option: string }> = [];

  const hands: ApplyPageHands = {
    observe: vi.fn(() => Promise.resolve(current)),
    readText: vi.fn(() =>
      Promise.resolve(current.bodyTextForQuestions ?? current.bodyTextExcerpt),
    ),
    navigate: vi.fn((url: string) => {
      navigated.push(url);
      const next = handlers?.onNavigate?.(url);
      if (next) {
        history.push(next);
        current = next;
      }
      return Promise.resolve({ ok: true as const, url: current.url ?? url });
    }),
    followLink: vi.fn((ref: string) => {
      followed.push(ref);
      const next = handlers?.onFollowLink?.(ref);
      if (next) {
        history.push(next);
        current = next;
      }
      return Promise.resolve({ ok: true as const, url: current.url ?? "" });
    }),
    clickAction: vi.fn(() =>
      Promise.resolve({ ok: true as const, observedValue: "" }),
    ),
    clickElement: vi.fn((ref: string) => {
      clicked.push(ref);
      const next = handlers?.onClick?.(ref);
      if (next) {
        history.push(next);
        current = next;
      }
      return Promise.resolve({ ok: true as const, observedValue: "" });
    }),
    fillText: vi.fn((ref: string, text: string) => {
      typed.push({ ref, text });
      return Promise.resolve({ ok: true as const, observedValue: text });
    }),
    typeKeys: vi.fn((ref: string, text: string) => {
      typedKeys.push({ ref, text });
      return Promise.resolve({ ok: true as const, observedValue: text });
    }),
    chooseOption: vi.fn((ref: string, option: string) => {
      selected.push({ ref, option });
      const next = handlers?.onSelect?.(ref, option);
      if (next) {
        history.push(next);
        current = next;
      }
      return Promise.resolve({ ok: true as const, observedValue: option });
    }),
    setToggle: vi.fn(() =>
      Promise.resolve({ ok: true as const, observedValue: "" }),
    ),
    uploadFile: vi.fn(() =>
      Promise.resolve({ ok: true as const, observedValue: "" }),
    ),
    scroll: vi.fn(() =>
      Promise.resolve({ ok: true as const, observedValue: "" }),
    ),
    wait: vi.fn(() => Promise.resolve(undefined)),
    goBack: vi.fn(() => {
      const custom = handlers?.onGoBack?.();
      if (custom) {
        current = custom;
      } else if (history.length > 1) {
        history.pop();
        current = history[history.length - 1]!;
      }
      return Promise.resolve({ ok: true as const, url: current.url ?? "" });
    }),
    pressKey: vi.fn(() =>
      Promise.resolve({ ok: true as const, observedValue: "" }),
    ),
    closeAuxiliaryTabs: vi.fn(() => Promise.resolve(undefined)),
  };

  return {
    hands,
    navigated,
    followed,
    clicked,
    typed,
    typedKeys,
    selected,
    setCurrent: (obs: ApplyFormObservation) => {
      current = obs;
    },
  };
}

describe("runBoardCheckAgent", () => {
  it("walks root -> history -> archived pagination, passes full matching data, matches board IDs, and returns clean findings", async () => {
    const rootPage = observation({
      url: "https://board.example/",
      title: "Board Home",
      headings: [{ level: 1, text: "Discover roles" }],
      links: [
        {
          index: 0,
          ref: "l1",
          label: "Applied",
          href: "https://board.example/jobs/applications?tab=active&token=secret999",
          target: "",
          topOffset: 10,
          visible: true,
        },
      ],
      bodyText: "Signed in as Riley Synthetic (riley@example.test)",
    });

    const activeHistoryPage = observation({
      url: "https://board.example/jobs/applications?tab=active&token=secret999",
      title: "Applications — Active",
      headings: [{ level: 1, text: "Applications" }],
      links: [
        {
          index: 0,
          ref: "l_arch",
          label: "Archived",
          href: "https://board.example/jobs/applications?tab=archived",
          target: "",
          topOffset: 40,
          visible: true,
        },
        {
          index: 1,
          ref: "l_active1",
          label: "Platform Engineer at Northwind Labs",
          href: "https://board.example/jobs/applications/880111222-3300101",
          target: "",
          topOffset: 100,
          visible: true,
        },
        {
          index: 2,
          ref: "l_offsite",
          label: "Staff Engineer at External Co (Applied externally)",
          href: "https://external.example/careers/staff-eng",
          target: "_blank",
          topOffset: 160,
          visible: true,
        },
      ],
      bodyText: [
        "Active Applications",
        "Northwind Labs — Platform Engineer — Status: Applied — Applied Nov 20, 2026",
        "External Co — Staff Engineer — Applied externally on company website",
      ].join("\n"),
    });

    const archivedPage1 = observation({
      url: "https://board.example/jobs/applications?tab=archived&page=1",
      title: "Applications — Archived (Page 1)",
      headings: [{ level: 1, text: "Archived Applications" }],
      links: [
        {
          index: 0,
          ref: "l_row_id_match",
          label: "Acme AI — Senior Product Engineer with AI",
          href: "https://board.example/jobs/applications/990388753-4420223",
          target: "",
          topOffset: 80,
          visible: true,
        },
        {
          index: 1,
          ref: "l_next",
          label: "Next page",
          href: "https://board.example/jobs/applications?tab=archived&page=2",
          target: "",
          topOffset: 400,
          visible: true,
        },
      ],
      bodyText: [
        "Archived Applications — Page 1 of 2",
        "Acme AI — Senior Product Engineer with AI — Not Accepted — Applied Nov 18, 2026",
        "Acme AI — Engineer — Not Accepted (role details hidden)",
      ].join("\n"),
    });

    const archivedPage2 = observation({
      url: "https://board.example/jobs/applications?tab=archived&page=2",
      title: "Applications — Archived (Page 2)",
      headings: [{ level: 1, text: "Archived Applications" }],
      links: [
        {
          index: 0,
          ref: "l_row_dated",
          label: "Orbit Systems — Backend Engineer",
          href: "https://board.example/jobs/applications/990400111-5510999",
          target: "",
          topOffset: 80,
          visible: true,
        },
      ],
      bodyText: [
        "Archived Applications — Page 2 of 2",
        "Orbit Systems — Backend Engineer — Not Accepted on Dec 11, 2026 — Applied Nov 15, 2026",
        "Vertex Labs — ML Engineer — Not Accepted — Applied Nov 10, 2026",
      ].join("\n"),
    });

    const { hands, followed } = statefulHands(rootPage, {
      onFollowLink: (ref) => {
        if (ref === "l1") return activeHistoryPage;
        if (ref === "l_arch") return archivedPage1;
        if (ref === "l_next") return archivedPage2;
        return null;
      },
    });

    const applications: ReplyCheckTrackedApplication[] = [
      trackedApp({
        jobId: 42,
        company: "Acme AI",
        title: "Senior Product Engineer with AI",
        url: "https://board.example/jobs/4420223-senior-product-engineer-with-ai-remote",
        appliedAt: "2026-11-18T10:00:00Z",
      }),
      trackedApp({
        jobId: 43,
        company: "Acme AI",
        title: "Staff Product Engineer",
        url: "https://board.example/jobs/4420999-staff-product-engineer",
        appliedAt: "2026-11-19T10:00:00Z",
      }),
      trackedApp({
        jobId: 44,
        company: "Acme AI",
        title: "Founding Fullstack Engineer",
        url: "https://board.example/jobs/4421111-founding-fullstack-engineer",
        appliedAt: "2026-11-19T11:00:00Z",
      }),
      trackedApp({
        jobId: 45,
        company: "Northwind Labs",
        title: "Platform Engineer",
        url: "https://board.example/jobs/3300101-platform-engineer",
        appliedAt: "2026-11-20T10:00:00Z",
        status: "replied",
        statusSource: "mailbox",
        statusAt: "2026-12-13T10:00:00Z",
        statusAtPrecision: "unknown",
        events: [{
          id: 4, kind: "reply", title: "Update", source: "mailbox",
          at: "2026-12-13T10:00:00Z", atPrecision: "unknown",
          body: null, dueAt: null, doneAt: null, place: null,
        }],
      }),
      trackedApp({
        jobId: 46,
        company: "Orbit Systems",
        title: "Backend Engineer",
        url: "https://board.example/jobs/5510999-backend-engineer",
        appliedAt: "2026-11-15T10:00:00Z",
      }),
      trackedApp({
        jobId: 47,
        company: "Vertex Labs",
        title: "ML Engineer",
        url: "https://board.example/jobs/6610001-ml-engineer",
        status: "interview",
        statusSource: "manual",
        statusAt: "2026-12-12T09:00:00Z",
        manualStatusAt: "2026-12-12T09:00:00Z",
        events: [
          {
            id: 9,
            kind: "interview",
            at: "2026-12-12T09:00:00Z",
            title: "Hiring manager call",
            body: null,
            dueAt: "2026-12-18T15:00:00Z",
            doneAt: null,
            place: "Zoom",
            source: "manual",
          },
        ],
      }),
    ];

    const { llmClient } = scriptedLlm([
      {
        toolCalls: [
          {
            id: "c1",
            name: "follow_link",
            arguments: JSON.stringify({ ref: "l1" }),
          },
        ],
      },
      {
        toolCalls: [
          {
            id: "c2",
            name: "follow_link",
            arguments: JSON.stringify({ ref: "l_arch" }),
          },
        ],
      },
      {
        toolCalls: [
          {
            id: "c3",
            name: "follow_link",
            arguments: JSON.stringify({ ref: "l_next" }),
          },
        ],
      },
      {
        toolCalls: [
          {
            id: "c4",
            name: "finish_board_check",
            arguments: JSON.stringify({
              boardStatus: "available",
              historyUrl: "https://board.example/jobs/applications",
              matchedJobIds: [42, 45, 46, 47],
              ambiguousCount: 1,
              findings: [
                {
                  jobId: 42,
                  outcome: "rejected",
                  title: "Not accepted by Acme AI",
                  summary:
                    "Board application history shows Not Accepted for Senior Product Engineer with AI.",
                  date: null,
                },
                {
                  jobId: 46,
                  outcome: "rejected",
                  title: "Not accepted by Orbit Systems",
                  summary:
                    "Board application history shows Not Accepted on Dec 11, 2026.",
                  date: "2026-12-11",
                },
              ],
            }),
          },
        ],
      },
    ]);

    const result = await runBoardCheckAgent({
      hands,
      llmClient,
      boardUrl: "https://board.example/",
      candidateName: "Riley Synthetic",
      candidateEmail: "riley@example.test",
      applications,
      nowIso: "2026-12-14T12:00:00Z",
      timeZone: "UTC",
      signal: new AbortController().signal,
    });

    expect(followed).toEqual(["l1", "l_arch", "l_next"]);

    // Verify turn-1 prompt and facts give the model all real matching data and guidance
    const firstTurnMessages = vi.mocked(llmClient.chatWithTools).mock
      .calls[0]?.[0];
    const systemPrompt = String(firstTurnMessages?.[0]?.content);
    const facts = JSON.parse(String(firstTurnMessages?.[1]?.content)) as {
      boardUrl: string;
      candidate: { name: string | null; email: string | null };
      trackedApplications: Array<{
        jobId: number;
        url: string;
        status: string;
        statusSource: string;
        manualStatusAt: string | null;
        events: Array<{ kind: string; title: string }>;
      }>;
    };

    expect(facts.boardUrl).toBe("https://board.example/");
    expect(facts.candidate).toEqual({
      name: "Riley Synthetic",
      email: "riley@example.test",
    });
    expect(facts.trackedApplications[0]?.url).toBe(
      "https://board.example/jobs/4420223-senior-product-engineer-with-ai-remote",
    );
    expect(facts.trackedApplications[3]).toMatchObject({
      statusAtPrecision: "unknown",
      events: [{ atPrecision: "unknown" }],
    });
    expect(facts.trackedApplications[5]?.statusSource).toBe("manual");
    expect(facts.trackedApplications[5]?.manualStatusAt).toBe(
      "2026-12-12T09:00:00Z",
    );
    expect(facts.trackedApplications[5]?.events[0]?.title).toBe(
      "Hiring manager call",
    );

    // Ensure token was stripped from the observed link shown to the model
    const firstPagePrompt = String(firstTurnMessages?.[2]?.content);
    expect(firstPagePrompt).not.toContain("secret999");

    // Ensure the archived row link /jobs/applications/990388753-4420223 was surfaced to the model
    const archivedTurnMessages = vi.mocked(llmClient.chatWithTools).mock
      .calls[2]?.[0];
    expect(JSON.stringify(archivedTurnMessages)).toContain(
      "/jobs/applications/990388753-4420223",
    );

    expect(systemPrompt).toMatch(/strictly read-only/i);
    expect(systemPrompt).toMatch(/archived/i);
    expect(systemPrompt).toMatch(/Multiple applications at the same employer/i);
    expect(systemPrompt).toMatch(/offsite/i);
    expect(systemPrompt).toMatch(/expired/i);
    expect(systemPrompt).toMatch(/manual statuses/i);
    expect(systemPrompt).toMatch(
      /NEVER put the original application date in date/i,
    );

    expect(result).toEqual({
      boardStatus: "available",
      historyUrl: "https://board.example/jobs/applications",
      matchedJobIds: [42, 45, 46, 47],
      ambiguousCount: 1,
      findings: [
        {
          jobId: 42,
          outcome: "rejected",
          title: "Not accepted by Acme AI",
          summary:
            "Board application history shows Not Accepted for Senior Product Engineer with AI.",
          date: null,
        },
        {
          jobId: 46,
          outcome: "rejected",
          title: "Not accepted by Orbit Systems",
          summary:
            "Board application history shows Not Accepted on Dec 11, 2026.",
          date: "2026-12-11",
        },
      ],
    });
    expect(hands.closeAuxiliaryTabs).toHaveBeenCalledTimes(1);
  });

  it("enforces read-only board boundaries: blocks external links/navigation, placeholders, mailbox URLs, and credential typing", async () => {
    const boardPage = observation({
      url: "https://board.example/jobs/applications",
      controls: [
        {
          index: 0,
          ref: "c_pw",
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
        {
          index: 1,
          ref: "c_otp",
          tagName: "input",
          inputType: "text",
          role: "",
          id: "otp",
          name: "otp",
          label: "Verification code",
          groupLabel: "",
          placeholder: "",
          autocomplete: "one-time-code",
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
      links: [
        {
          index: 0,
          ref: "l_ext",
          label: "Apply on Company Site",
          href: "https://external.employer.example/apply",
          target: "",
          topOffset: 20,
          visible: true,
        },
        {
          index: 1,
          ref: "l_sso",
          label: "My Applications",
          href: "https://board.example/jobs/applications/private",
          target: "",
          topOffset: 40,
          visible: true,
        },
      ],
    });

    const redirectedSso = observation({
      url: "https://accounts.google.com/o/oauth2/auth?client_id=abc&token=topsecret",
      title: "Sign in",
      bodyText: "Sign in with Google",
    });

    const { hands, navigated, followed, clicked, typed, typedKeys } =
      statefulHands(boardPage, {
        onFollowLink: (ref) => (ref === "l_sso" ? redirectedSso : null),
      });

    const { llmClient, seenToolNames } = scriptedLlm([
      {
        toolCalls: [
          {
            id: "t1",
            name: "navigate",
            arguments: JSON.stringify({
              url: "https://external.employer.example/apply",
            }),
          },
          {
            id: "t2",
            name: "navigate",
            arguments: JSON.stringify({
              url: "https://mail.google.com/mail/u/0/",
            }),
          },
          {
            id: "t3",
            name: "navigate",
            arguments: JSON.stringify({
              url: "https://board.example/jobs/<id>",
            }),
          },
          {
            id: "t4",
            name: "follow_link",
            arguments: JSON.stringify({ ref: "l_ext" }),
          },
          {
            id: "t5",
            name: "click",
            arguments: JSON.stringify({ ref: "l_ext" }),
          },
          {
            id: "t6",
            name: "type",
            arguments: JSON.stringify({ ref: "c_pw", text: "super-secret" }),
          },
          {
            id: "t7",
            name: "type_keys",
            arguments: JSON.stringify({ ref: "c_otp", text: "123456" }),
          },
          {
            id: "t8",
            name: "follow_link",
            arguments: JSON.stringify({ ref: "l_sso" }),
          },
        ],
      },
      {
        toolCalls: [
          {
            id: "t9",
            name: "finish_board_check",
            arguments: JSON.stringify({
              boardStatus: "signed_out",
              historyUrl: "https://board.example/jobs/applications",
              matchedJobIds: [],
              ambiguousCount: 0,
              findings: [],
            }),
          },
        ],
      },
    ]);

    const result = await runBoardCheckAgent({
      hands,
      llmClient,
      boardUrl: "https://board.example/jobs/applications",
      candidateName: "Riley Synthetic",
      candidateEmail: "riley@example.test",
      applications: [],
      nowIso: "2026-12-14T12:00:00Z",
      timeZone: "UTC",
      signal: new AbortController().signal,
    });

    // No vault, upload, submit, checkbox, pointer, or tab-creation tools exposed
    expect(seenToolNames).not.toContain("fill_saved_credentials");
    expect(seenToolNames).not.toContain("list_saved_logins");
    expect(seenToolNames).not.toContain("submit_application");
    expect(seenToolNames).not.toContain("upload_file");
    expect(seenToolNames).not.toContain("open_tab");
    expect(seenToolNames).not.toContain("pointer");
    expect(seenToolNames).not.toContain("set_checkbox");

    // Blocked calls never touched the browser hands
    expect(navigated).toEqual([]);
    expect(clicked).toEqual([]);
    expect(typed).toEqual([]);
    expect(typedKeys).toEqual([]);

    // Same-board link that redirected to external SSO went back and reported sanitized redirect
    expect(followed).toEqual(["l_sso"]);
    expect(hands.goBack).toHaveBeenCalledTimes(1);
    const secondTurnMessages = vi.mocked(llmClient.chatWithTools).mock
      .calls[1]?.[0];
    const ssoReply = JSON.stringify(secondTurnMessages);
    expect(ssoReply).toContain("https://accounts.google.com/o/oauth2/auth");
    expect(ssoReply).not.toContain("topsecret");

    // When signed_out, historyUrl is always null
    expect(result).toEqual({
      boardStatus: "signed_out",
      historyUrl: null,
      matchedJobIds: [],
      ambiguousCount: 0,
      findings: [],
    });
  });

  it("validates finish_board_check contract on bad dates, returns unknown jobIds for correction, and sanitizes historyUrl", async () => {
    const historyPage = observation({
      url: "https://www.board.example/jobs/applications?tab=all&session_id=secret123&email=riley@example.test",
      bodyText:
        "Acme Corp — Senior Engineer — Interviewing (updated Dec 12, 2026)",
    });

    const { hands } = statefulHands(historyPage);
    const { llmClient } = scriptedLlm([
      {
        // Invalid ISO timestamp instead of YYYY-MM-DD should be rejected by contract
        toolCalls: [
          {
            id: "bad1",
            name: "finish_board_check",
            arguments: JSON.stringify({
              boardStatus: "available",
              historyUrl:
                "https://www.board.example/jobs/applications?tab=all&session_id=secret123&email=riley@example.test",
              matchedJobIds: [101],
              ambiguousCount: 0,
              findings: [
                {
                  jobId: 101,
                  outcome: "interview",
                  title: "Interviewing at Acme Corp",
                  summary: null,
                  date: "2026-12-12T10:00:00Z",
                },
              ],
            }),
          },
        ],
      },
      {
        // Invalid calendar date (Feb 30) should also be rejected by contract
        toolCalls: [
          {
            id: "bad2",
            name: "finish_board_check",
            arguments: JSON.stringify({
              boardStatus: "available",
              historyUrl:
                "https://www.board.example/jobs/applications?tab=all&session_id=secret123&email=riley@example.test",
              matchedJobIds: [101],
              ambiguousCount: 0,
              findings: [
                {
                  jobId: 101,
                  outcome: "interview",
                  title: "Interviewing at Acme Corp",
                  summary: null,
                  date: "2026-02-30",
                },
              ],
            }),
          },
        ],
      },
      {
        // An unknown posting ID must come back for correction.
        toolCalls: [
          {
            id: "wrong-id",
            name: "finish_board_check",
            arguments: JSON.stringify({
              boardStatus: "available",
              historyUrl:
                "https://www.board.example/jobs/applications?tab=all&session_id=secret123&email=riley@example.test",
              matchedJobIds: [999],
              ambiguousCount: 0,
              findings: [
                {
                  jobId: 101,
                  outcome: "interview",
                  title: "Interviewing at Acme Corp",
                  summary:
                    "Status moved to interviewing on https://www.board.example/jobs/applications?token=hidden.",
                  date: "2026-12-12",
                },
                {
                  jobId: 999,
                  outcome: "rejected",
                  title: "Unknown tracked job",
                  summary: null,
                  date: null,
                },
              ],
            }),
          },
        ],
      },
      {
        // Repeat the whole result with the tracked job IDs.
        toolCalls: [
          {
            id: "good",
            name: "finish_board_check",
            arguments: JSON.stringify({
              boardStatus: "available",
              historyUrl:
                "https://www.board.example/jobs/applications?tab=all&session_id=secret123&email=riley@example.test",
              matchedJobIds: [101],
              ambiguousCount: 0,
              findings: [
                {
                  jobId: 101,
                  outcome: "interview",
                  title: "Interviewing at Acme Corp",
                  summary:
                    "Status moved to interviewing on https://www.board.example/jobs/applications?token=hidden.",
                  date: "2026-12-12",
                },
              ],
            }),
          },
        ],
      },
    ]);

    const result = await runBoardCheckAgent({
      hands,
      llmClient,
      boardUrl: "https://board.example/jobs/applications",
      candidateName: "Riley Synthetic",
      candidateEmail: "riley@example.test",
      applications: [
        trackedApp({
          jobId: 101,
          company: "Acme Corp",
          title: "Senior Engineer",
          url: "https://board.example/jobs/101-senior-engineer",
        }),
      ],
      nowIso: "2026-12-14T12:00:00Z",
      timeZone: "UTC",
      signal: new AbortController().signal,
    });

    expect(vi.mocked(llmClient.chatWithTools)).toHaveBeenCalledTimes(4);
    expect(result).toEqual({
      boardStatus: "available",
      historyUrl: "https://www.board.example/jobs/applications?tab=all",
      matchedJobIds: [101],
      ambiguousCount: 0,
      findings: [
        {
          jobId: 101,
          outcome: "interview",
          title: "Interviewing at Acme Corp",
          summary:
            "Status moved to interviewing on https://www.board.example/jobs/applications.",
          date: "2026-12-12",
        },
      ],
    });
  });

  it("drops unobserved or off-board historyUrl and handles blank initial tab by navigating to boardUrl", async () => {
    const blankPage = observation({
      url: "about:blank",
      title: "",
      bodyText: "",
    });
    const loadedPage = observation({
      url: "https://board.example/jobs/applications",
      title: "My Applications",
      bodyText: "No status changes",
    });

    const { hands, navigated } = statefulHands(blankPage, {
      onNavigate: (url) =>
        url === "https://board.example/jobs/applications" ? loadedPage : null,
    });

    const { llmClient } = scriptedLlm([
      {
        toolCalls: [
          {
            id: "f1",
            name: "finish_board_check",
            arguments: JSON.stringify({
              boardStatus: "available",
              historyUrl: "https://board.example/guessed-unvisited-path",
              matchedJobIds: [],
              ambiguousCount: 0,
              findings: [],
            }),
          },
        ],
      },
    ]);

    const result = await runBoardCheckAgent({
      hands,
      llmClient,
      boardUrl: "https://board.example/jobs/applications",
      candidateName: null,
      candidateEmail: null,
      applications: [],
      nowIso: "2026-12-14T12:00:00Z",
      timeZone: "UTC",
      signal: new AbortController().signal,
    });

    expect(navigated).toEqual(["https://board.example/jobs/applications"]);
    expect(result.boardStatus).toBe("available");
    expect(result.historyUrl).toBeNull();
  });

  it("handles prose reminder into unavailable finish and cleans up auxiliary tabs if the model rejects", async () => {
    const { hands } = statefulHands(
      observation({
        url: "https://board.example/jobs/applications",
        bodyText: "503 Service Temporarily Unavailable",
      }),
    );
    const { llmClient } = scriptedLlm([
      { content: "The page returned 503." },
      {
        toolCalls: [
          {
            id: "u1",
            name: "finish_board_check",
            arguments: JSON.stringify({
              boardStatus: "unavailable",
              historyUrl: "https://board.example/jobs/applications",
              matchedJobIds: [],
              ambiguousCount: 0,
              findings: [],
            }),
          },
        ],
      },
    ]);

    const result = await runBoardCheckAgent({
      hands,
      llmClient,
      boardUrl: "https://board.example/jobs/applications",
      candidateName: "Riley Synthetic",
      candidateEmail: "riley@example.test",
      applications: [],
      nowIso: "2026-12-14T12:00:00Z",
      timeZone: "UTC",
      signal: new AbortController().signal,
    });

    expect(result).toEqual({
      boardStatus: "unavailable",
      historyUrl: null,
      matchedJobIds: [],
      ambiguousCount: 0,
      findings: [],
    });
    expect(hands.closeAuxiliaryTabs).toHaveBeenCalledTimes(1);

    const failingLlm: LLMClient = {
      chatWithTools: vi.fn(() =>
        Promise.reject(new Error("Upstream model unavailable")),
      ),
    };
    await expect(
      runBoardCheckAgent({
        hands,
        llmClient: failingLlm,
        boardUrl: "https://board.example/jobs/applications",
        candidateName: "Riley Synthetic",
        candidateEmail: "riley@example.test",
        applications: [],
        nowIso: "2026-12-14T12:00:00Z",
        timeZone: "UTC",
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow("Upstream model unavailable");
    expect(hands.closeAuxiliaryTabs).toHaveBeenCalledTimes(2);
  });

  it("supports read-only search typing, read_text, scroll, go_back, same-board tab adoption, and rejects secret-path historyUrl", async () => {
    let searchValue = "";
    const makeListPage = () =>
      observation({
        url: "https://board.example/users/riley@example.test/applications",
        controls: [
          {
            index: 0,
            ref: "c_search",
            tagName: "input",
            inputType: "search",
            role: "searchbox",
            id: "search",
            name: "q",
            label: "Search applications",
            groupLabel: "",
            placeholder: "Filter by company",
            autocomplete: "",
            required: false,
            invalid: false,
            validationMessage: "",
            disabled: false,
            readOnly: false,
            visible: true,
            value: searchValue,
            checked: false,
            multiple: false,
            options: [],
            selectedOptionLabel: "",
          },
        ],
        clickables: [
          {
            index: 0,
            ref: "x_row",
            label: "Open application details",
            role: "button",
            tagName: "div",
            topOffset: 100,
            visible: true,
            disabled: false,
          },
        ],
        bodyText: searchValue
          ? `Filtered: ${searchValue} — Assessment invited`
          : "All applications",
      });

    const detailTabPage = observation({
      url: "https://board.example/jobs/applications/777-888",
      bodyText: "Full assessment message: Take-home sent on Dec 13, 2026",
    });

    const pageWithOpenedTab = observation({
      url: "https://board.example/users/riley@example.test/applications",
      openedTabs: [
        {
          index: 1,
          url: "https://board.example/jobs/applications/777-888",
          title: "Application Details",
        },
      ],
      bodyText: "Opened detail tab",
    });

    const state = statefulHands(makeListPage(), {
      onClick: (ref) => (ref === "x_row" ? pageWithOpenedTab : null),
    });
    state.hands.fillText = vi.fn((_ref: string, text: string) => {
      searchValue = text;
      state.setCurrent(makeListPage());
      return Promise.resolve({ ok: true as const, observedValue: text });
    });
    state.hands.adoptOpenedTab = vi.fn(() => {
      state.setCurrent(detailTabPage);
      return Promise.resolve({
        ok: true as const,
        url: detailTabPage.url ?? "",
      });
    });

    const { llmClient } = scriptedLlm([
      {
        toolCalls: [
          {
            id: "s1",
            name: "type",
            arguments: JSON.stringify({ ref: "c_search", text: "Nova" }),
          },
          {
            id: "s2",
            name: "scroll",
            arguments: JSON.stringify({ direction: "down" }),
          },
          {
            id: "s3",
            name: "click",
            arguments: JSON.stringify({ ref: "x_row" }),
          },
          {
            id: "s4",
            name: "read_text",
            arguments: JSON.stringify({}),
          },
          {
            id: "s5",
            name: "go_back",
            arguments: JSON.stringify({}),
          },
        ],
      },
      {
        toolCalls: [
          {
            id: "f1",
            name: "finish_board_check",
            arguments: JSON.stringify({
              boardStatus: "available",
              historyUrl:
                "https://board.example/users/riley@example.test/applications",
              matchedJobIds: [201],
              ambiguousCount: 0,
              findings: [
                {
                  jobId: 201,
                  outcome: "assessment",
                  title: "Take-home assessment from Nova",
                  summary:
                    "Board detail shows take-home assessment sent Dec 13, 2026.",
                  date: "2026-12-13",
                },
              ],
            }),
          },
        ],
      },
    ]);

    const result = await runBoardCheckAgent({
      hands: state.hands,
      llmClient,
      boardUrl: "https://board.example/",
      candidateName: "Riley Synthetic",
      candidateEmail: "riley@example.test",
      applications: [
        trackedApp({
          jobId: 201,
          company: "Nova",
          title: "Systems Engineer",
          url: "https://board.example/jobs/888-systems-engineer",
        }),
      ],
      nowIso: "2026-12-14T12:00:00Z",
      timeZone: "UTC",
      signal: new AbortController().signal,
    });

    expect(state.hands.adoptOpenedTab).toHaveBeenCalledWith(1);
    expect(state.hands.readText).toHaveBeenCalledTimes(1);
    expect(state.hands.scroll).toHaveBeenCalledWith("down");
    expect(state.hands.goBack).toHaveBeenCalledTimes(1);
    // Email-bearing path in historyUrl is rejected
    expect(result.historyUrl).toBeNull();
    expect(result.findings).toEqual([
      {
        jobId: 201,
        outcome: "assessment",
        title: "Take-home assessment from Nova",
        summary: "Board detail shows take-home assessment sent Dec 13, 2026.",
        date: "2026-12-13",
      },
    ]);
  });

  it("supports select filter dropdowns on application history and aborts immediately when signal is aborted", async () => {
    const activePage = observation({
      url: "https://board.example/applications",
      controls: [
        {
          index: 0,
          ref: "c_filter",
          tagName: "select",
          inputType: "",
          role: "combobox",
          id: "status-filter",
          name: "status",
          label: "Filter applications",
          groupLabel: "",
          placeholder: "",
          autocomplete: "",
          required: false,
          invalid: false,
          validationMessage: "",
          disabled: false,
          readOnly: false,
          visible: true,
          value: "Active",
          checked: false,
          multiple: false,
          options: ["Active", "Archived", "All"],
          selectedOptionLabel: "Active",
        },
      ],
      bodyText: "Active applications (0)",
    });
    const archivedPage = observation({
      url: "https://board.example/applications?filter=archived",
      bodyText: "Acme Corp — Designer — Not Selected",
    });

    const { hands, selected } = statefulHands(activePage, {
      onSelect: (_ref, option) => (option === "Archived" ? archivedPage : null),
    });
    const { llmClient } = scriptedLlm([
      {
        toolCalls: [
          {
            id: "s1",
            name: "select",
            arguments: JSON.stringify({ ref: "c_filter", option: "Archived" }),
          },
        ],
      },
      {
        toolCalls: [
          {
            id: "f1",
            name: "finish_board_check",
            arguments: JSON.stringify({
              boardStatus: "available",
              historyUrl: "https://board.example/applications",
              matchedJobIds: [7],
              ambiguousCount: 0,
              findings: [
                {
                  jobId: 7,
                  outcome: "rejected",
                  title: "Not selected by Acme Corp",
                  summary: "Marked Not Selected in archived applications.",
                  date: null,
                },
              ],
            }),
          },
        ],
      },
    ]);

    const input: BoardCheckAgentInput = {
      hands,
      llmClient,
      boardUrl: "https://board.example/applications",
      candidateName: "Riley Synthetic",
      candidateEmail: "riley@example.test",
      applications: [
        trackedApp({
          jobId: 7,
          company: "Acme Corp",
          title: "Designer",
          url: "https://board.example/jobs/7-designer",
        }),
      ],
      nowIso: "2026-12-14T12:00:00Z",
      timeZone: "UTC",
      signal: new AbortController().signal,
    };

    const result = await runBoardCheckAgent(input);
    expect(selected).toEqual([{ ref: "c_filter", option: "Archived" }]);
    expect(result.historyUrl).toBe("https://board.example/applications");
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.jobId).toBe(7);

    const aborted = new AbortController();
    aborted.abort(new Error("cancelled"));
    await expect(
      runBoardCheckAgent({ ...input, signal: aborted.signal }),
    ).rejects.toThrow("cancelled");
  });

  it("allows sibling subdomains on the same registrable board domain and opens savedHistoryUrl when the tab starts blank", async () => {
    const blankPage = observation({
      url: "about:blank",
      title: "",
      bodyText: "",
    });
    const savedHistoryPage = observation({
      url: "https://my.board.example/applications",
      title: "My Applications",
      bodyText: "Acme Corp — Platform Engineer — Applied",
    });
    const { hands, navigated } = statefulHands(blankPage, {
      onNavigate: (url) =>
        url === "https://my.board.example/applications" ? savedHistoryPage : null,
    });
    const { llmClient } = scriptedLlm([
      {
        toolCalls: [
          {
            id: "f1",
            name: "finish_board_check",
            arguments: JSON.stringify({
              boardStatus: "available",
              historyUrl: "https://my.board.example/applications",
              matchedJobIds: [12],
              ambiguousCount: 0,
              findings: [],
            }),
          },
        ],
      },
    ]);

    const result = await runBoardCheckAgent({
      hands,
      llmClient,
      boardUrl: "https://de.board.example/jobs",
      savedHistoryUrl: "https://my.board.example/applications",
      siteSignInState: "signed_in",
      previousCheck: {
        status: "available",
        checkedAt: "2026-12-14T06:00:00.000Z",
      },
      candidateName: "Riley Synthetic",
      candidateEmail: "riley@example.test",
      applications: [
        trackedApp({
          jobId: 12,
          company: "Acme Corp",
          title: "Platform Engineer",
          url: "https://de.board.example/jobs/12",
        }),
      ],
      nowIso: "2026-12-14T12:00:00Z",
      timeZone: "UTC",
      signal: new AbortController().signal,
    });

    expect(navigated).toEqual(["https://my.board.example/applications"]);
    expect(result.historyUrl).toBe("https://my.board.example/applications");
    const firstTurnMessages = vi.mocked(llmClient.chatWithTools).mock
      .calls[0]?.[0];
    const facts = JSON.parse(String(firstTurnMessages?.[1]?.content ?? "{}")) as Record<
      string,
      unknown
    >;
    expect(facts).toMatchObject({
      boardUrl: "https://de.board.example/jobs",
      savedHistoryUrl: "https://my.board.example/applications",
      siteSignInState: "signed_in",
      previousCheck: {
        status: "available",
        checkedAt: "2026-12-14T06:00:00.000Z",
      },
    });
  });
});
