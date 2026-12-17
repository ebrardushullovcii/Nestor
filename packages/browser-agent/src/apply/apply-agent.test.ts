import {
  CandidateProfileSchema,
  CandidateReusableAnswerSchema,
  JobSearchPreferencesSchema,
  type ApplicationAttemptProgress,
  type RawApplyControl,
  type RawApplyPage,
} from "@nestor/contracts";
import { describe, expect, test, vi } from "vitest";
import { z } from "zod";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createApplySystemPrompt,
  createApplyUserPrompt,
  describeObservation,
} from "./apply-prompts";
import type { LLMClient } from "../agent/contracts";
import { resolveFinishForPerson, runApplyAgent } from "./apply-agent";
import { buildApplyFormObservation } from "./page-hands";
import { createApplyGuardState, executeApplyProposal } from "./policy-executor";
import type { ApplyAgentConfig, ApplyPageHands } from "./types";
import { modelApplicationActivity } from "./model-facts";
import {
  compactAfterPressObservations,
  compactResponseText,
} from "./response-text";
import { aggregateSendOutcome } from "./send-outcome-state";
import { traceEvent } from "@nestor/core/run-trace";
function nameControl(): RawApplyControl {
  return {
    index: 0,
    tagName: "input",
    inputType: "text",
    role: "",
    id: "f0",
    name: "f0",
    label: "Full name",
    groupLabel: "",
    placeholder: "",
    autocomplete: "",
    required: true,
    invalid: false,
    validationMessage: "",
    disabled: false,
    readOnly: false,
    visible: true,
    value: "Robin Ashford",
    checked: false,
    multiple: false,
    options: [],
    selectedOptionLabel: "",
  };
}

function page(overrides: Partial<RawApplyPage> = {}): RawApplyPage {
  return {
    url: "https://apply.example.test/form",
    title: "Apply",
    bodyText: "Apply for the role",
    controls: [nameControl()],
    actions: [
      { index: 0, label: "Submit application", visible: true, disabled: false },
    ],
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

function hands(source: RawApplyPage): ApplyPageHands {
  return {
    observe: () =>
      Promise.resolve(
        buildApplyFormObservation(source, "2026-09-14T10:00:00.000Z"),
      ),
    navigate: () =>
      Promise.resolve({ ok: true, url: "https://apply.example.test/form" }),
    clickElement: () => Promise.resolve({ ok: true, observedValue: "clicked" }),
    scroll: () => Promise.resolve({ ok: true, observedValue: "down" }),
    wait: () => Promise.resolve(),
    goBack: () =>
      Promise.resolve({ ok: true, url: "https://apply.example.test/form" }),
    readText: () => Promise.resolve("Apply for the role"),
    fillText: (ref, value) => {
      const control = source.controls.find(
        (entry) => (entry.ref ?? `c${entry.index}`) === ref,
      );
      if (!control)
        return Promise.resolve({
          ok: false,
          error: "Stale control; observe again.",
        });
      if (control) control.value = value;
      return Promise.resolve({ ok: true, observedValue: value });
    },
    chooseOption: (_ref, option) =>
      Promise.resolve({ ok: true, observedValue: option }),
    setToggle: () => Promise.resolve({ ok: true, observedValue: "checked" }),
    uploadFile: (ref, file) => {
      const control = source.controls.find(
        (entry) =>
          (entry.ref ?? `c${entry.index}`) === ref &&
          entry.inputType === "file",
      );
      if (control)
        control.upload = {
          described: "",
          nearby: "",
          shown: true,
          inputFiles: [{ name: file.name, size: file.bytes.byteLength }],
          fileName: file.name,
        };
      return Promise.resolve({ ok: true, observedValue: file.name });
    },
    clickAction: () => Promise.resolve({ ok: true, observedValue: "clicked" }),
    followLink: () =>
      Promise.resolve({ ok: true, url: "https://apply.example.test/form" }),
  };
}

function config(
  source: RawApplyPage,
  overrides: Partial<ApplyAgentConfig> = {},
): ApplyAgentConfig {
  return {
    hands: hands(source),
    authority: {
      mode: "prepare_only",
      submitAuthorized: false,
      preApprovedAttestationKinds: [],
      salaryDisclosure: "pause_for_user",
      allowedOrigins: [],
    },
    sources: {
      profile: CandidateProfileSchema.parse({
        id: "candidate_test",
        firstName: "Robin",
        lastName: "Ashford",
        fullName: "Robin Ashford",
        headline: "Platform engineer",
        summary: "Builds dependable internal tools.",
        currentLocation: "Manchester",
        workEligibility: {
          authorizedWorkCountries: ["United Kingdom", "Germany"],
        },
        yearsExperience: 8,
        baseResume: {
          id: "resume_test",
          fileName: "resume.txt",
          uploadedAt: "2026-09-01T09:00:00.000Z",
          textContent: "8 years of platform engineering.",
          textUpdatedAt: "2026-09-01T09:00:00.000Z",
          extractionStatus: "ready",
        },
      }),
      resumeText: null,
      posting: {
        title: "Platform Engineer",
        company: "Northwind Tools",
        location: "Manchester",
        description: "Own the internal platform.",
      },
      reusableAnswers: [],
      documents: [],
    },
    application: {
      jobId: "job_test",
      applicationId: "application_test",
      startingUrl: "https://apply.example.test/form",
    },
    siteLabel: "the careers site",
    now: () => new Date("2026-09-14T10:00:00.000Z"),
    // Most of these tests walk a form step by step, which only Send for me
    // does; Fill in for me's own tests turn this off.
    intermediateWritesAuthorized: true,
    ...overrides,
  };
}

function model(
  calls: Array<{ name: string; args: Record<string, unknown>; id?: string }>,
): LLMClient {
  let index = 0;
  return {
    chatWithTools: vi.fn(async () => {
      await Promise.resolve();
      const call = calls[index++];
      if (!call) throw new Error("Unexpected model turn");
      return {
        content: "",
        toolCalls: [
          {
            id: call.id ?? `call_${index}`,
            type: "function" as const,
            function: { name: call.name, arguments: JSON.stringify(call.args) },
          },
        ],
      };
    }),
  };
}
const done = { name: "finish", args: { reason: "Finished", forPerson: [] } };

test("keeps every box of an employer verification code out of progress, review and receipts", async () => {
  const code = "ZQ7XV9WK";
  const source = page({
    bodyText: "Enter the code sent to your email.",
    controls: [
      nameControl(),
      ...Array.from(code, (_, index) => ({
        ...nameControl(),
        index: index + 1,
        id: "",
        name: "",
        label: `Character ${index + 1} of 8`,
        groupLabel: "Security Code",
        maxLength: 1,
        value: "",
      })),
    ],
  });
  const saveAttemptProgress =
    vi.fn<(progress: ApplicationAttemptProgress) => void>();
  const input = config(source, { saveAttemptProgress });
  const fillText = input.hands.fillText;
  input.hands.fillText = async (ref, value) => {
    const result = await fillText(ref, value);
    if (ref === "c8") source.bodyText = `Verification code ${code} accepted.`;
    return result;
  };
  const result = await runApplyAgent(
    input,
    model([
      ...Array.from(code, (text, index) => ({
        name: "type",
        args: { ref: `c${index + 1}`, text },
      })),
      done,
    ]),
  );
  expect(
    source.controls
      .slice(1)
      .map(({ value }) => value)
      .join(""),
  ).toBe(code);
  expect(result.filled).toEqual([]);
  expect(result.reviewFilled?.map(({ answer }) => answer.value)).toEqual([
    "Robin Ashford",
  ]);
  expect(result.reviewObservedFieldKeys).toHaveLength(1);
  expect(saveAttemptProgress).toHaveBeenCalled();
  for (const [progress] of saveAttemptProgress.mock.calls)
    expect(progress.filledValues).toEqual([
      { field: "Full name", value: "Robin Ashford" },
    ]);
  const receipts = result.stepReceipts ?? [];
  expect(receipts).toHaveLength(1);
  expect(receipts[0]?.instructions).toBe(
    "Verification code [code omitted] accepted.",
  );
  expect(receipts[0]?.fields).toEqual([
    expect.objectContaining({
      label: "Full name",
      value: "Robin Ashford",
      nativeValue: "Robin Ashford",
    }),
  ]);
  const exported = JSON.stringify({
    receipts,
    review: result.reviewFilled,
    progress: saveAttemptProgress.mock.calls,
  });
  expect(exported).not.toContain(code);
  expect(exported).not.toContain("Character ");
  expect(exported).not.toContain("Security Code");
  for (const char of code) expect(exported).not.toContain(JSON.stringify(char));
});

test("review uses carried-over composite answers and omits their backing choice IDs", async () => {
  const field = (
    index: number,
    label: string,
    extra: Partial<RawApplyControl>,
  ) => ({
    ...nameControl(),
    index,
    label,
    id: `f${index}`,
    name: `f${index}`,
    ...extra,
  });
  const source = page({
    controls: [
      field(0, "Degree", {
        groupLabel: "Education 1",
        tagName: "select",
        inputType: "select",
        formIndex: 0,
        scopeKey: "select-form",
        value: "Bachelors",
        selectedOptionLabel: "Bachelors",
      }),
      field(1, "Degree", {
        groupLabel: "Education 1",
        formIndex: 1,
        scopeKey: "backing-form",
        value: "a46e175d937b106cf4023cbaae82a491",
      }),
      field(2, "Phone Device Type", {
        groupLabel: "Phone",
        formIndex: 0,
        scopeKey: "phone-root",
        value: "a46e175d937b106cd9a3d35aab376ccc",
      }),
      field(3, "Phone Device Type", {
        tagName: "select",
        inputType: "select",
        formIndex: 0,
        scopeKey: "select-form",
        value: "Cell Phone",
        selectedOptionLabel: "Cell Phone",
      }),
      field(4, "Project ID", { value: "a7651213-1d0e-4359-8f16-fca9911f4d12" }),
    ],
  });
  const saveAttemptProgress =
    vi.fn<(progress: ApplicationAttemptProgress) => void>();
  const result = await runApplyAgent(
    config(source, { saveAttemptProgress }),
    model([done]),
  );
  expect(result.reviewFilled?.map(({ answer }) => answer.value)).toEqual([
    "Bachelors",
    "Cell Phone",
    "a7651213-1d0e-4359-8f16-fca9911f4d12",
  ]);
  expect(result.stepReceipts?.[0]?.fields.map(({ value }) => value)).toEqual([
    "Bachelors",
    "Cell Phone",
    "a7651213-1d0e-4359-8f16-fca9911f4d12",
  ]);
  expect(
    saveAttemptProgress.mock.lastCall?.[0].filledValues?.map(
      ({ value }) => value,
    ),
  ).toEqual([
    "Bachelors",
    "Cell Phone",
    "a7651213-1d0e-4359-8f16-fca9911f4d12",
  ]);
});

test("an employer's existing submission finishes Fill in for me as skipped", async () => {
  const evidence = "You applied on Nov 28";
  const input = config(page({ bodyText: evidence, controls: [], actions: [] }));
  input.authority.mode = "confirm_before_submit";
  const result = await runApplyAgent(
    input,
    model([
      {
        name: "finish",
        args: {
          reason: "The site shows a prior submission.",
          alreadyApplied: { evidence, appliedDate: "Nov 28" },
        },
      },
    ]),
  );
  expect(result).toMatchObject({
    outcome: "skipped",
    readyToSend: null,
    alreadyApplied: { evidence, appliedDate: "Nov 28" },
  });
  expect(result.duplicateOfApplication).toBeUndefined();
});

test("removes hidden carried-over choice IDs from the review even when the picker uses a different row or caption", async () => {
  const field = (
    index: number,
    label: string,
    extra: Partial<RawApplyControl>,
  ): RawApplyControl => ({
    ...nameControl(),
    index,
    id: `control-${index}`,
    name: `answer-${index}`,
    label,
    ...extra,
  });
  const phoneMirror = field(24, "Phone Device Type", {
    groupLabel: "Phone",
    rowScopeKey: "phone:hidden",
    value: "aa111111111111111111111111111111",
  });
  const degreeMirror = field(73, "Degree", {
    groupLabel: "Education 1",
    rowScopeKey: "education:hidden",
    value: "bb222222222222222222222222222222",
    visible: false,
  });
  const source = page({
    controls: [
      field(23, "Phone Device Type", {
        tagName: "select",
        inputType: "select",
        rowScopeKey: "phone:picker",
        value: "Cell Phone",
        selectedOptionLabel: "Cell Phone",
      }),
      phoneMirror,
      field(72, "Degree", {
        tagName: "select",
        inputType: "select",
        groupLabel: "Education 1",
        rowScopeKey: "education:picker",
        value: "Bachelors",
        selectedOptionLabel: "Bachelors",
      }),
      degreeMirror,
    ],
  });
  const input = config(source);
  input.hands.clickElement = () => {
    phoneMirror.visible = false;
    phoneMirror.label = "Phone";
    return Promise.resolve({ ok: true, observedValue: "clicked" });
  };
  const result = await runApplyAgent(
    input,
    model([{ name: "click", args: { ref: "a0" } }, done]),
  );
  expect(
    result.reviewFilled?.map(({ label, answer }) => [label, answer.value]),
  ).toEqual([
    ["Phone Device Type", "Cell Phone"],
    ["Education 1 — Degree", "Bachelors"],
  ]);
  expect(result.stepReceipts?.at(-1)?.fields.map(({ value }) => value)).toEqual(
    ["Cell Phone", "Bachelors"],
  );
});

test.each(["code used", "mfa handoff"])(
  "keeps every auxiliary mailbox observation out of durable records on %s",
  async (scenario) => {
    const codes = ["684213", "QH5TW9PZ", "VX4SY8FG"];
    const formUrl = "https://apply.example.test/verify";
    const mailUrl = "https://mail.google.com/mail/u/0/";
    const messageUrl = mailUrl + "message/private-verification-thread";
    const messageText = `Private verification mail: ${codes.join(", ")}`;
    const employer = page({
      url: formUrl,
      bodyText: "Enter the code from your email",
      controls: [
        {
          ...nameControl(),
          autocomplete: "one-time-code",
          label: "Verification code",
          value: "",
        },
      ],
    });
    const source = { ...employer };
    const formTab = {
      id: "form",
      url: formUrl,
      title: "Verify email",
      active: true,
      primary: true,
    };
    source.tabs = [formTab];
    const input = config(source);
    const openMail = (url: string) => {
      Object.assign(source, {
        url,
        bodyText: messageText,
        controls: [],
        tabs: [
          { ...formTab, active: false },
          { id: "tab1", url, title: "Inbox", active: true, primary: false },
        ],
      });
      return Promise.resolve({ ok: true as const, url });
    };
    const returnToForm = () => {
      Object.assign(source, employer, { tabs: [formTab] });
      return Promise.resolve({ ok: true as const, url: formUrl });
    };
    input.hands.openTab = openMail;
    input.hands.navigate = openMail;
    input.hands.switchTab = returnToForm;
    input.hands.closeAuxiliaryTabs = async () => {
      await returnToForm();
    };
    const write = input.hands.fillText;
    input.hands.fillText = (ref, value) => {
      source.bodyText = `The application echoed verification code ${value}`;
      return write(ref, value);
    };
    input.hands.clickElement = () => {
      source.controls = [];
      source.bodyText = `Application received. The application echoed verification code ${codes[0]}`;
      return Promise.resolve({ ok: true, observedValue: "clicked" });
    };
    const observe = input.hands.observe;
    input.hands.observe = async () => {
      const observation = await observe();
      if (observation.url === formUrl && source.controls.length === 0)
        traceEvent("page_snapshot", {
          url: formUrl,
          visibleText: source.bodyText,
        });
      if (observation.url?.startsWith(mailUrl))
        traceEvent("page_snapshot", {
          url: observation.url,
          visibleText: source.bodyText,
        });
      return observation;
    };

    const client = model([
      { name: "open_tab", args: { url: mailUrl } },
      { name: "navigate", args: { url: messageUrl } },
      { name: "navigate", args: { url: mailUrl + "search/no-matching-code" } },
      {
        name: "record_verification_code_lookup",
        args: { status: scenario === "code used" ? "matched" : "not_found" },
      },
      ...(scenario === "code used"
        ? [
            { name: "switch_tab", args: { tabId: "form" } },
            { name: "type", args: { ref: "c0", text: codes[0] } },
            { name: "click", args: { ref: "a0" } },
            { name: "observe", args: {} },
            {
              name: "finish",
              args: { reason: `Employer form echoed ${codes[0]}` },
            },
          ]
        : [
            {
              name: "finish",
              args: {
                reason:
                  "The mailbox attempt could not retrieve the right code.",
                needsPerson: true,
                forPerson: [
                  {
                    onPage: "mfa",
                    instructions:
                      "Enter the emailed code on this open application form.",
                  },
                ],
              },
            },
          ]),
    ]);
    const dir = mkdtempSync(join(tmpdir(), "nestor-mailbox-verification-"));
    const previous = process.env.NESTOR_RUN_TRACE_DIR;
    process.env.NESTOR_RUN_TRACE_DIR = dir;
    const { result, trace } = await (async () => {
      try {
        return {
          result: await runApplyAgent(input, client),
          trace: readdirSync(dir)
            .filter((name) => name.endsWith(".jsonl"))
            .map((name) => readFileSync(join(dir, name), "utf8"))
            .join(""),
        };
      } finally {
        if (previous === undefined) delete process.env.NESTOR_RUN_TRACE_DIR;
        else process.env.NESTOR_RUN_TRACE_DIR = previous;
        rmSync(dir, { recursive: true, force: true });
      }
    })();
    const mailboxTurn = JSON.stringify(
      vi.mocked(client.chatWithTools).mock.calls[2]?.[0],
    );
    for (const code of codes) expect(mailboxTurn).toContain(code);
    expect(result.finalUrl).toBe(formUrl);
    expect(result.stepReceipts).toMatchObject([
      { kind: "final", url: formUrl },
    ]);
    expect(result.reviewFilled).toEqual([]);
    expect(result.filled).toEqual([]);
    const durable = JSON.stringify(result);
    for (const item of [
      mailUrl,
      messageUrl,
      "Private verification mail",
      ...codes,
    ])
      expect(durable + trace).not.toContain(item);
    const lookupEvents = trace
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter(({ event }) => event === "verification_code_lookup");
    expect(lookupEvents).toEqual([
      {
        event: "verification_code_lookup",
        at: expect.any(String) as unknown,
        pid: process.pid,
        seq: expect.any(Number) as unknown,
        provider: "gmail",
        status: scenario === "code used" ? "matched" : "not_found",
        durationMs: expect.any(Number) as unknown,
      },
    ]);
    if (scenario === "code used") {
      expect(trace).toContain('"event":"page_snapshot"');
      expect(trace).toContain(
        "Application received. The application echoed verification code [code omitted]",
      );
      expect(trace).toMatch(/"name":"observe"[^\n]*"event":"tool_call"/u);
      expect(result.stepReceipts?.[0]?.instructions).toContain(
        "verification code [code omitted]",
      );
      expect(result.reason).toContain("[code omitted]");
    } else {
      expect(result.pauses[0]?.blocker?.code).toBe("multi_factor_required");
      expect(result.pauses[0]?.question).toBeNull();
    }
  },
);

test("vault traces retain the origin and status while omitting credential values and errors", async () => {
  const username = "vault-user-4719@example.test";
  const password = "synthetic-password-do-not-trace";
  const token = "synthetic-token-do-not-trace";
  const cookie = "synthetic-cookie-do-not-trace";
  const credential = {
    id: "vault-login",
    username,
    origin: "https://apply.example.test",
    createdAt: "2026-09-14T10:00:00Z",
    updatedAt: "2026-09-14T10:00:00Z",
  };
  const input = config(
    page({
      url: `https://apply.example.test/sign-in?token=${token}`,
    }),
  );
  input.hands.listSavedCredentials = () =>
    Promise.resolve({
      available: true,
      credentials: [credential],
      message: null,
    });
  input.hands.fillSavedCredential = vi
    .fn<NonNullable<ApplyPageHands["fillSavedCredential"]>>()
    .mockResolvedValueOnce(true)
    .mockRejectedValueOnce(
      new Error(`Vault transport error: ${password} ${cookie}`),
    );
  const client = model([
    { name: "list_saved_logins", args: {} },
    {
      name: "fill_saved_login",
      args: { ref: "c0", credentialId: credential.id },
    },
    {
      name: "fill_saved_login",
      args: { ref: "c1", credentialId: credential.id },
    },
    done,
  ]);
  const dir = mkdtempSync(join(tmpdir(), "nestor-vault-trace-"));
  const previous = process.env.NESTOR_RUN_TRACE_DIR;
  process.env.NESTOR_RUN_TRACE_DIR = dir;
  try {
    await runApplyAgent(input, client);
    expect(
      JSON.stringify(vi.mocked(client.chatWithTools).mock.calls[1]?.[0]),
    ).toContain(username);
    const trace = readFileSync(
      join(dir, `events-${process.pid}.jsonl`),
      "utf8",
    );
    for (const value of [username, password, token, cookie])
      expect(trace).not.toContain(value);
    const vaultEvents = trace
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter(
        ({ event }) => event === "vault_lookup" || event === "vault_fill",
      );
    expect(vaultEvents).toEqual(
      [
        ["vault_lookup", "matched"],
        ["vault_fill", "filled"],
        ["vault_fill", "error"],
      ].map(([event, status]) => ({
        event,
        status,
        origin: credential.origin,
        at: expect.any(String) as unknown,
        pid: process.pid,
        seq: expect.any(Number) as unknown,
      })),
    );
  } finally {
    if (previous === undefined) delete process.env.NESTOR_RUN_TRACE_DIR;
    else process.env.NESTOR_RUN_TRACE_DIR = previous;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("ordinary auxiliary tabs retain their tool and page traces", async () => {
  const source = page();
  const input = config(source);
  const url = "https://careers.example.test/application-help";
  input.hands.openTab = () => {
    Object.assign(source, {
      url,
      bodyText: "Employer application help",
      tabs: [
        {
          id: "tab1",
          url,
          title: "Application help",
          active: true,
          primary: false,
        },
      ],
    });
    return Promise.resolve({ ok: true, url });
  };
  const observe = input.hands.observe;
  input.hands.observe = () => {
    traceEvent("page_snapshot", {
      url: source.url,
      visibleText: source.bodyText,
    });
    return observe();
  };
  input.hands.closeAuxiliaryTabs = () => {
    Object.assign(source, page(), { tabs: [] });
    return Promise.resolve();
  };
  const dir = mkdtempSync(join(tmpdir(), "nestor-ordinary-aux-tab-"));
  const previous = process.env.NESTOR_RUN_TRACE_DIR;
  process.env.NESTOR_RUN_TRACE_DIR = dir;
  try {
    await runApplyAgent(
      input,
      model([{ name: "open_tab", args: { url } }, done]),
    );
    const trace = readdirSync(dir)
      .filter((name) => name.endsWith(".jsonl"))
      .map((name) => readFileSync(join(dir, name), "utf8"))
      .join("");
    expect(trace).toContain("Employer application help");
    expect(trace).toContain(url);
    expect(trace).not.toContain("private_tool_progress");
    expect(trace).not.toContain("verification history omitted");
  } finally {
    if (previous === undefined) delete process.env.NESTOR_RUN_TRACE_DIR;
    else process.env.NESTOR_RUN_TRACE_DIR = previous;
    rmSync(dir, { recursive: true, force: true });
  }
});

test.each(["type", "fill_fields"])(
  "%s enters an emailed code without retaining it as an answer",
  async (tool) => {
    const secret = randomBytes(5).toString("hex");
    const source = page({
      controls: [
        {
          ...nameControl(),
          autocomplete: "one-time-code",
          label: "Verification code",
          value: "",
        },
      ],
    });
    const input = config(source);
    const write = { ref: "c0", text: secret };
    const result = await runApplyAgent(
      input,
      model([
        { name: tool, args: tool === "type" ? write : { fields: [{ tool: "type", ...write }] } },
        done,
      ]),
    );
    expect(source.controls[0]?.value === secret).toBe(true);
    expect(result.filled).toEqual([]);
    expect(result.reviewFilled).toEqual([]);
    expect(JSON.stringify(result).includes(secret)).toBe(false);
  },
);

test.each([
  "prepare_only",
  "confirm_before_submit",
  "autonomous_submit",
] as const)(
  "%s receives the source, written-answer and work-eligibility instructions",
  (mode) => {
    const input = config(page());
    input.authority.mode = mode;
    const prompt = createApplySystemPrompt(input).replace(/\s+/gu, " ");
    expect(prompt).toContain(
      "Answer application-source from listingDiscovery and route taken",
    );
    expect(prompt).toContain("Job Board/Online Job Board/Other");
    expect(prompt).toContain(
      "Match skill and experience answers to Profile and attachedResume",
    );
    expect(prompt).toContain("confirmed facts take precedence over a tailored draft");
    expect(prompt).toContain(
      "clear unsupported earlier automated values via action history",
    );
    expect(prompt).toContain("Keep personal entries");
    expect(prompt).toContain(
      "Check willingToTravel for trips separately from relocation",
    );
    expect(prompt).toContain(
      "workAuthorizationInOwnWords and dated saved answers over general lists within their scope",
    );
    expect(prompt).toContain("call finish with applicationClosed: true");
    expect(prompt).toContain("check country scope");
    expect(prompt).toContain(
      "Distinguish physical residence from legal work authorization",
    );
    expect(prompt).toContain("leave unknown optional fields blank");
    expect(prompt).toContain(
      "Profile (citizenship, birth date, postal address), the original imported resume, and confirmed saved answers",
    );
    expect(prompt).toContain(
      "Missing records do not prove No for specific factual questions",
    );
    expect(prompt).toContain(
      "Compute tech/remote tenure only from dated roles",
    );
    expect(prompt).toContain(
      "Never invent authorization, visas, or work commitments (travel, shifts, on-call, office cadence); ask only for missing commitments",
    );
  },
);

test.each([
  "prepare_only",
  "confirm_before_submit",
  "autonomous_submit",
] as const)(
  "%s receives sign-in session facts, required agreement instructions and the vault account tool",
  async (mode) => {
    const input = config(page());
    input.authority.mode = mode;
    input.authority.preApprovedAttestationKinds = ["terms_acceptance"];
    input.hands.readMailboxSession = () =>
      Promise.resolve({
        status: "signed_in",
        accounts: [
          {
            email: "synthetic@example.test",
            url: "https://mail.google.com/mail/u/0/",
          },
        ],
      });
    const readProviderSessions = vi.fn(() =>
      Promise.resolve([
        { provider: "LinkedIn", status: "signed_in" as const },
        { provider: "Fixture Identity", status: "unknown" as const },
      ]),
    );
    input.hands.readProviderSessions = readProviderSessions;
    const client = model([done]);
    await runApplyAgent(input, client);
    const prompt = createApplySystemPrompt(input);
    for (const removed of [
      "You work in one tab",
      "This does not permit accepting a legal declaration",
      "If the banner offers only opt-in, leave it for the person",
      "If this job conflicts, ask how the person wants to handle that conflict",
    ])
      expect(prompt).not.toContain(removed);
    expect(prompt).toContain("including arbitration");
    expect(prompt).toContain("over creating a separate password account");
    expect(prompt).toContain(
      "Use onPage for a separate site action even with a saved answer",
    );
    const call = vi.mocked(client.chatWithTools).mock.calls[0];
    expect(JSON.stringify(call[0])).toContain("synthetic@example.test");
    expect(JSON.stringify(call[0])).toContain("Google accounts are signed in");
    expect(JSON.stringify(call[0])).toContain(
      "LinkedIn is signed in in this browser.",
    );
    expect(JSON.stringify(call[0])).toContain(
      "The run-start read did not confirm a Fixture Identity session in this browser.",
    );
    expect(readProviderSessions).toHaveBeenCalledOnce();
    expect(call[1].map((tool) => tool.function.name)).toEqual(
      expect.arrayContaining([
        "open_tab",
        "switch_tab",
        "close_tab",
        "generate_account_login",
        "resolve_account_login",
      ]),
    );
  },
);

test("the first model turn sees a Gmail redirect without losing its browser tools", async () => {
  const input = config(page());
  input.hands.readMailboxSession = () =>
    Promise.resolve({ status: "google_accounts_redirect" });
  input.hands.readProviderSessions = () =>
    Promise.reject(new Error("Provider probe unavailable"));
  const client = model([done]);
  await runApplyAgent(input, client);

  const [messages, tools] = vi.mocked(client.chatWithTools).mock.calls[0];
  expect(JSON.stringify(messages)).toContain(
    "At run start Gmail redirected to Google Accounts in this browser.",
  );
  expect(JSON.stringify(messages)).toContain(
    "tell them Google needs them to sign in again in Nestor’s browser",
  );
  expect(JSON.stringify(messages)).toContain(
    "For providers with unknown or unavailable session status, use any signed-in identity shown by the site's sign-in flow.",
  );
  expect(tools.map((tool) => tool.function.name)).toContain("open_tab");
});

test.each([
  ["prepare_only", "aggressive"],
  ["confirm_before_submit", "tailored"],
  ["autonomous_submit", "light"],
] as const)(
  "%s receives the real instruction and both labelled resume documents (%s)",
  async (mode, level) => {
    const input = config(page());
    input.authority.mode = mode;
    input.sources.preferences = {
      approvalMode: "review_before_submit",
      humanReviewRequired: true,
    } as unknown as NonNullable<ApplyAgentConfig["sources"]["preferences"]>;
    input.sources.resumeText =
      "Core Skills\nTypeScript, Rust, GraphQL, Optimizely and A/B testing.";
    input.sources.selectedResume = { source: "tailored_export", level };
    const client = model([done]);
    await runApplyAgent(input, client);
    const messages = vi.mocked(client.chatWithTools).mock.calls[0][0];
    const prompt = messages
      .map((message) => message.content)
      .join(" ")
      .replace(/\s+/gu, " ");
    expect(prompt).not.toContain("approvalMode");
    expect(prompt).not.toContain("humanReviewRequired");
    expect(prompt).toContain(mode);
    expect(prompt).toContain("Original imported resume");
    expect(prompt).toContain("8 years of platform engineering");
    expect(prompt).toContain("Resume selected for this application.");
    expect(prompt).not.toContain("resume attachment submitted");
    expect(prompt).toContain("Attribute imported jobs and titles to the site");
    expect(prompt).toContain("Use action receipts and the live page");
    expect(prompt).toContain(
      "Use selected skills for this application's skill list",
    );
    expect(prompt).toContain("production use, proficiency or tenure");
    expect(prompt).toContain("ask only for the missing fact");
    expect(prompt).toContain("Optimizely and A/B testing");
    expect(prompt).toContain('"skills":["TypeScript","Rust","GraphQL"');
    expect(prompt).toContain('"source":"tailored_export"');
    expect(prompt).toContain(`"level":"${level}"`);
    expect(prompt).toContain(
      "Profile (citizenship, birth date, postal address), the original imported resume, and confirmed saved answers",
    );
    expect(prompt).toContain(
      "Match skill and experience answers to Profile and attachedResume",
    );
    expect(prompt).toContain(
      "Compute tech/remote tenure only from dated roles",
    );
    expect(prompt).toContain(
      "the blank form opens in their browser with form/apply URL",
    );
  },
);

test("finish preserves the model's eligibility and role scope for single and grouped fields", async () => {
  const controls = ["Hiring support", "Permit", "Details"].map(
    (label, index) => ({
      ...nameControl(),
      index,
      label,
      value: "",
    }),
  );
  const result = await runApplyAgent(
    config(page({ controls })),
    model([
      {
        name: "finish",
        args: {
          reason: "Missing employment eligibility facts",
          forPerson: [
            {
              ref: "c0",
              eligibilityKind: "visa_sponsorship",
              eligibilityCountry: "DE",
            },
            {
              refs: ["c1", "c2"],
              question: "Does your permit allow these hours?",
              eligibilityKind: "work_authorization",
              eligibilityCountry: "GB",
              roleSpecific: true,
            },
          ],
        },
      },
      done,
    ]),
  );
  expect(result.pauses[0]?.questions).toMatchObject([
    { kind: "visa_sponsorship", eligibilityCountry: "DE" },
    {
      kind: "work_authorization",
      eligibilityCountry: "GB",
      roleSpecific: true,
    },
  ]);
});

test("an open shared Needs you question is shown with its bindings and can be linked by a live ref", async () => {
  const prompt = "Can you do the coding exercise without assistance?";
  const input = config(
    page({ controls: [{ ...nameControl(), label: prompt }] }),
    {
      openNeedsYouQuestions: [
        {
          id: 42,
          prompt: "Are you comfortable with an unassisted coding exercise?",
          input: "text",
          options: [],
          siteOrigin: "https://apply.example.test",
          applications: [
            { id: 3, jobId: 5, title: "Developer", company: "Example" },
          ],
        },
        {
          id: 43,
          prompt: "Can you complete a live coding test without AI?",
          input: "text",
          options: [],
          siteOrigin: "https://apply.example.test",
          applications: [
            { id: 4, jobId: 6, title: "Engineer", company: "Example" },
          ],
        },
        {
          id: 44,
          prompt: "Will you do an unassisted coding assessment?",
          input: "text",
          options: [],
          siteOrigin: "https://apply.example.test",
          applications: [
            { id: 5, jobId: 7, title: "Backend", company: "Example" },
          ],
        },
      ],
    },
  );
  const client = model([
    {
      name: "finish",
      args: {
        reason: "Your interview-format preference is needed.",
        forPerson: [
          {
            ref: "c0",
            existingQuestionId: 42,
            consolidateQuestionIds: [43, 44],
          },
        ],
      },
    },
  ]);
  const result = await runApplyAgent(input, client);
  const messages = vi.mocked(client.chatWithTools).mock.calls[0][0];
  const openQuestionsIdx = messages.findIndex(({ content }) =>
    String(content).startsWith("Open Needs you questions"),
  );
  const jobFactsIdx = messages.findIndex(({ content }) =>
    String(content).startsWith("Facts for this application"),
  );
  expect(openQuestionsIdx).toBeGreaterThan(0);
  expect(openQuestionsIdx).toBeLessThan(jobFactsIdx);
  expect(String(messages[openQuestionsIdx]?.content)).toContain(
    JSON.stringify(input.openNeedsYouQuestions),
  );
  expect(result.pauses[0]?.question).toMatchObject({
    prompt,
    existingQuestionId: 42,
    consolidateQuestionIds: [43, 44],
    currentFieldBinding: { pageUrl: input.application.startingUrl },
  });
});

test("finish rejects incompatible multi-ref grouped existingQuestionId / consolidateQuestionIds in-loop so the model self-corrects (app=298)", async () => {
  const input = config(
    page({
      controls: [
        {
          ...nameControl(),
          index: 0,
          id: "region",
          name: "region",
          tagName: "select",
          inputType: "",
          label: "Preferred region",
          value: "",
          options: ["EMEA", "Americas", "APAC"],
        },
        {
          ...nameControl(),
          index: 1,
          id: "city",
          name: "city",
          tagName: "input",
          inputType: "text",
          label: "City and country",
          value: "",
          options: [],
        },
      ],
    }),
    {
      openNeedsYouQuestions: [
        {
          id: 101,
          prompt: "Which region can you work from?",
          input: "choice",
          options: ["EMEA", "Americas", "APAC"],
          siteOrigin: "https://canonical.example.test",
          applications: [
            { id: 201, jobId: 501, title: "Engineer", company: "Canonical" },
          ],
        },
        {
          id: 102,
          prompt: "Where are you currently located?",
          input: "text",
          options: [],
          siteOrigin: "https://canonical.example.test",
          applications: [
            { id: 202, jobId: 502, title: "Engineer", company: "Canonical" },
          ],
        },
      ],
    },
  );
  const client = model([
    {
      name: "finish",
      args: {
        reason: "Location details are needed.",
        needsPerson: true,
        forPerson: [
          {
            refs: ["c0", "c1"],
            question: "Which region and city are you located in?",
            existingQuestionId: 101,
            consolidateQuestionIds: [102],
          },
        ],
      },
    },
    {
      name: "finish",
      args: {
        reason: "Location details are needed.",
        needsPerson: true,
        forPerson: [
          {
            refs: ["c0", "c1"],
            question: "Which region and city are you located in?",
            existingQuestionId: 102,
          },
        ],
      },
    },
  ]);

  const result = await runApplyAgent(input, client);
  expect(vi.mocked(client.chatWithTools)).toHaveBeenCalledTimes(2);
  const secondTurnMessages = vi.mocked(client.chatWithTools).mock.calls[1][0];
  const toolErrorMessage = secondTurnMessages.find(
    (msg) =>
      msg.role === "tool" &&
      String(msg.content).includes("existingQuestionId=101"),
  );
  expect(toolErrorMessage).toBeDefined();
  expect(String(toolErrorMessage?.content)).toContain(
    'input="choice", options=["EMEA","Americas","APAC"]',
  );
  expect(String(toolErrorMessage?.content)).toContain(
    'input="text", options=[]',
  );
  expect(result.pauses).toHaveLength(1);
  expect(result.pauses[0]?.questions).toHaveLength(1);
  expect(result.pauses[0]?.questions?.[0]).toMatchObject({
    prompt: "Which region and city are you located in?",
    answerControlType: "text",
    existingQuestionId: 102,
  });
  expect(
    result.pauses[0]?.questions?.[0]?.consolidateQuestionIds,
  ).toBeUndefined();
});

test("finish rejects missing or closed existingQuestionId / consolidateQuestionIds in-loop without exiting", async () => {
  const input = config(
    page({
      controls: [
        { ...nameControl(), ref: "c0", label: "Preferred start date" },
      ],
    }),
    {
      openNeedsYouQuestions: [
        {
          id: 55,
          prompt: "When can you start?",
          input: "text",
          options: [],
          siteOrigin: "https://apply.example.test",
          applications: [
            { id: 10, jobId: 20, title: "Engineer", company: "Example" },
          ],
        },
      ],
    },
  );
  const client = model([
    {
      name: "finish",
      args: {
        reason: "Start date is needed.",
        needsPerson: true,
        forPerson: [
          {
            ref: "c0",
            existingQuestionId: 55,
            consolidateQuestionIds: [999],
          },
        ],
      },
    },
    {
      name: "finish",
      args: {
        reason: "Start date is needed.",
        needsPerson: true,
        forPerson: [
          {
            ref: "c0",
            existingQuestionId: 55,
          },
        ],
      },
    },
  ]);

  const result = await runApplyAgent(input, client);
  expect(vi.mocked(client.chatWithTools)).toHaveBeenCalledTimes(2);
  const secondTurnMessages = vi.mocked(client.chatWithTools).mock.calls[1][0];
  const toolErrorMessage = secondTurnMessages.find(
    (msg) => msg.role === "tool" && String(msg.content).includes("999"),
  );
  expect(String(toolErrorMessage?.content)).toContain(
    "missing or no longer open",
  );
  expect(String(toolErrorMessage?.content)).toContain(
    'id=55 (input="text", options=[])',
  );
  expect(result.pauses[0]?.question).toMatchObject({
    existingQuestionId: 55,
  });
});

test("finish rejects cross-item same-survivor collision, duplicate consolidateQuestionIds, settledQuestionIds overlap, and does not taint compatible duplicates", async () => {
  const input = config(
    page({
      controls: [
        {
          ...nameControl(),
          index: 0,
          id: "q0",
          name: "q0",
          label: "Preferred start date",
          value: "",
        },
        {
          ...nameControl(),
          index: 1,
          id: "q1",
          name: "q1",
          label: "Earliest relocation date",
          value: "",
        },
        {
          ...nameControl(),
          index: 2,
          id: "q2",
          name: "q2",
          tagName: "select",
          inputType: "",
          label: "Preferred region",
          value: "",
          options: ["EMEA", "APAC"],
        },
      ],
    }),
    {
      openNeedsYouQuestions: [
        {
          id: 71,
          prompt: "When can you start?",
          input: "text",
          options: [],
          siteOrigin: "https://apply.example.test",
          applications: [
            { id: 10, jobId: 20, title: "Engineer", company: "Example" },
          ],
        },
        {
          id: 72,
          prompt: "Start date availability?",
          input: "text",
          options: [],
          siteOrigin: "https://apply.example.test",
          applications: [
            { id: 11, jobId: 21, title: "Engineer", company: "Example" },
          ],
        },
        {
          id: 73,
          prompt: "Which region can you work from?",
          input: "choice",
          options: ["EMEA", "APAC"],
          siteOrigin: "https://apply.example.test",
          applications: [
            { id: 12, jobId: 22, title: "Engineer", company: "Example" },
          ],
        },
        {
          id: 74,
          prompt: "Preferred work region?",
          input: "choice",
          options: ["EMEA", "APAC"],
          siteOrigin: "https://apply.example.test",
          applications: [
            { id: 13, jobId: 23, title: "Engineer", company: "Example" },
          ],
        },
        {
          id: 75,
          prompt: "Are you willing to relocate?",
          input: "boolean",
          options: ["Yes", "No"],
          siteOrigin: "https://apply.example.test",
          applications: [
            { id: 14, jobId: 24, title: "Engineer", company: "Example" },
          ],
        },
        {
          id: 76,
          prompt: "Earliest availability?",
          input: "text",
          options: [],
          siteOrigin: "https://apply.example.test",
          applications: [
            { id: 15, jobId: 25, title: "Engineer", company: "Example" },
          ],
        },
      ],
    },
  );

  const client = model([
    // Turn 1: two distinct items name the same survivor 71, repeat dup 76 across items, and overlap
    // settledQuestionIds with BOTH existingQuestionId (71) and consolidateQuestionIds (72);
    // item 3 has choice survivor 73 with incompatible boolean dup 75 AND compatible choice dup 74.
    {
      name: "finish",
      args: {
        reason: "Dates and region needed.",
        needsPerson: true,
        settledQuestionIds: [71, 72],
        forPerson: [
          {
            ref: "c0",
            existingQuestionId: 71,
            consolidateQuestionIds: [72, 76],
          },
          { ref: "c1", existingQuestionId: 71, consolidateQuestionIds: [76] },
          {
            ref: "c2",
            existingQuestionId: 73,
            consolidateQuestionIds: [75, 74],
          },
        ],
      },
    },
    // Turn 2: model self-corrects with distinct survivors and only compatible consolidation.
    {
      name: "finish",
      args: {
        reason: "Dates and region needed.",
        needsPerson: true,
        forPerson: [
          { ref: "c0", existingQuestionId: 71, consolidateQuestionIds: [76] },
          { ref: "c1" },
          { ref: "c2", existingQuestionId: 73, consolidateQuestionIds: [74] },
        ],
      },
    },
  ]);

  const result = await runApplyAgent(input, client);
  expect(vi.mocked(client.chatWithTools)).toHaveBeenCalledTimes(2);
  const secondTurnMessages = vi.mocked(client.chatWithTools).mock.calls[1][0];
  const toolError = String(
    secondTurnMessages.find(
      (msg) =>
        msg.role === "tool" &&
        String(msg.content).includes("existingQuestionId=71"),
    )?.content ?? "",
  );
  expect(toolError).toContain("already used by another item");
  expect(toolError).toContain("already consolidates into 71");
  expect(toolError).toContain(
    "existingQuestionId=71 is also listed in settledQuestionIds",
  );
  expect(toolError).toContain(
    "consolidateQuestionIds includes 72, which is also listed in settledQuestionIds",
  );
  // Incompatible boolean dup 75 is flagged, while compatible choice dup 74 is NOT falsely tainted!
  expect(toolError).toContain("consolidateQuestionIds includes 75");
  expect(toolError).not.toContain("consolidateQuestionIds includes 74");
  expect(result.pauses[0]?.questions).toHaveLength(3);
  expect(result.pauses[0]?.questions?.[0]).toMatchObject({
    existingQuestionId: 71,
    consolidateQuestionIds: [76],
  });
  expect(result.pauses[0]?.questions?.[2]).toMatchObject({
    existingQuestionId: 73,
    consolidateQuestionIds: [74],
  });
});

test("the apply model gets the pay range's tax basis and estimates the other basis itself", async () => {
  const input = config(page());
  input.authority.salaryDisclosure = "answer_from_profile";
  input.sources.preferences = JobSearchPreferencesSchema.parse({
    minimumSalaryUsd: null,
    approvalMode: "review_before_submit",
    tailoringMode: "balanced",
    compensation: {
      minimum: 2000,
      maximum: 4000,
      interval: "month",
      currency: "EUR",
      currencyStatus: "explicit",
      taxBasis: "after_tax",
    },
  });
  const system = createApplySystemPrompt(input).replace(/\s+/gu, " ");
  expect(system).toContain(
    "Read preferences.compensation and saved pay answers/rules for gross/net",
  );
  // The model is never handed an estimated net-to-gross multiplier.
  expect(system).not.toContain("net-to-gross");
  expect(system).toContain("net↔gross per saved rule, else ask once");
  expect(system).not.toContain("never convert net↔gross");
  expect(system).toContain("conversion math in groundedIn");
  expect(system).not.toContain("otherwise ask for it under Needs you");
  const client = model([done]);
  await runApplyAgent(input, client);
  const sent = JSON.stringify(vi.mocked(client.chatWithTools).mock.calls[0][0]);
  expect(sent).toContain('\\"taxBasis\\":\\"after_tax\\"');
});

test("the apply model gets the saved date of birth, postal address and citizenship as facts", async () => {
  const input = config(page());
  input.sources.profile = {
    ...input.sources.profile,
    streetAddress: "1 Synthetic Way",
    postalCode: "00000",
    dateOfBirth: "1990-01-31",
    citizenshipCountries: ["Examplestan", "Samplia"],
  };
  expect(createApplySystemPrompt(input)).toContain(
    "citizenship, birth date, postal address",
  );
  const client = model([done]);
  await runApplyAgent(input, client);
  const sent = JSON.stringify(vi.mocked(client.chatWithTools).mock.calls[0][0]);
  expect(sent).toContain('\\"postalCode\\":\\"00000\\"');
  expect(sent).toContain('\\"street\\":\\"1 Synthetic Way\\"');
  expect(sent).toContain('\\"dateOfBirth\\":\\"1990-01-31\\"');
  expect(sent).toContain(
    '\\"citizenshipCountries\\":[\\"Examplestan\\",\\"Samplia\\"]',
  );
  expect(sent).toContain('\\"id\\":\\"profile.dateOfBirth\\"');
  expect(sent).toContain('\\"id\\":\\"profile.citizenshipCountries.0\\"');
});

test("a stale planned ref names every unattempted batch entry and leaves them untouched", async () => {
  const source = page({
    controls: [0, 1, 2].map((index) => ({
      ...nameControl(),
      index,
      value: "",
    })),
  });
  const input = config(source);
  const write = input.hands.fillText;
  input.hands.fillText = async (ref, value) => {
    const result = await write(ref, value);
    source.controls = source.controls.filter((entry) => entry.index !== 1);
    return result;
  };
  const client = model([
    {
      name: "fill_fields",
      args: {
        fields: [0, 1, 2].map((index) => ({
          tool: "type",
          ref: `c${index}`,
          text: `Value ${index}`,
        })),
      },
    },
    done,
  ]);
  await runApplyAgent(input, client);
  const messages = JSON.stringify(
    vi.mocked(client.chatWithTools).mock.calls[1][0],
  );
  expect(messages).toContain("type c1: not attempted");
  expect(messages).toContain("type c2: not attempted");
  expect(source.controls.find((entry) => entry.index === 2)?.value).toBe("");
});

test("the model can report a closed posting without a failure classifier", async () => {
  const result = await runApplyAgent(
    config(page()),
    model([
      {
        name: "finish",
        args: {
          reason: "The employer says this posting is closed.",
          applicationClosed: true,
        },
      },
    ]),
  );
  expect(result.applicationClosed).toBe(true);
  expect(result.outcome).toBe("closed");
  expect(result.reason).toContain("posting is closed");
});
test.each(["prepare_only", "autonomous_submit"] as const)(
  "%s passes a closed-root site-check ref directly to click and checkbox hands",
  async (mode) => {
    const source = page({
      clickables: [
        {
          ref: "s42",
          index: 0,
          label: "Verify you are human",
          role: "checkbox",
          tagName: "input",
          visible: true,
          disabled: false,
          topOffset: 0,
        },
      ],
      actions: [
        {
          index: 0,
          label: "Submit Application",
          visible: true,
          disabled: true,
        },
      ],
    });
    const input = config(source);
    input.authority.mode = mode;
    const click = vi.fn((ref: string) => {
      expect(ref).toBe("s42");
      source.actions[0].disabled = false;
      return Promise.resolve({ ok: true as const, observedValue: "clicked" });
    });
    input.hands.clickElement = click;
    const toggle = vi.fn(input.hands.setToggle);
    input.hands.setToggle = toggle;
    const result = await runApplyAgent(
      input,
      model([
        { name: "click", args: { ref: "s42" } },
        { name: "set_checkbox", args: { ref: "s42", checked: true } },
        done,
      ]),
    );
    expect(click).toHaveBeenCalledOnce();
    expect(toggle).toHaveBeenCalledWith("s42", true);
    expect(source.actions[0]?.disabled).toBe(false);
    expect(result.pauses).toEqual([]);
  },
);
test("an empty required eligibility field and an optional portfolio never create code-originated Needs you", async () => {
  const source = page({
    controls: [
      { ...nameControl(), value: "", label: "Are you over 18?" },
      {
        ...nameControl(),
        index: 1,
        inputType: "file",
        label: "Portfolio",
        required: false,
        value: "",
      },
    ],
  });
  const input = config(source);
  const write = vi.fn(input.hands.fillText);
  input.hands.fillText = write;
  const result = await runApplyAgent(input, model([done]));
  expect(result.pauses).toEqual([]);
  expect(result.outcome).toBe("prepared");
  expect(write).not.toHaveBeenCalled();
});
test("an ordinary click leaves the model's named Needs you items intact", async () => {
  const source = page({
    controls: [
      { ...nameControl(), value: "", label: "Passport country" },
      { ...nameControl(), index: 1, value: "", label: "Email" },
    ],
  });
  const result = await runApplyAgent(
    config(source, {
      submitApplication: () =>
        Promise.reject(Error("An ordinary click must not enter the send path")),
      recordSendOutcome: () => Promise.reject(Error("No send was reported")),
    }),
    model([
      { name: "click", args: { ref: "a0" } },
      {
        name: "finish",
        args: {
          reason: "The passport country is absent.",
          needsPerson: true,
          forPerson: ["c0"],
        },
      },
    ]),
  );
  expect(result.pauses).toHaveLength(1);
  expect(result.pauses[0]?.questions?.map((q) => q.prompt)).toEqual([
    "Passport country",
  ]);
  expect(result.pauses[0]?.question?.currentFieldBinding?.pageUrl).toBe(
    source.url,
  );
});
test("the model can ask one question for three controls of a single fact", async () => {
  const groupLabel = "Fecha de nacimiento (DD/MM/AAAA)";
  const source = page({
    controls: ["Día", "Mes", "Año"].map((label, index) => ({
      ...nameControl(),
      id: `date_${index}`,
      name: `date_${index}`,
      index,
      value: "",
      label,
      groupLabel,
    })),
  });
  const input = config(source);
  const result = await runApplyAgent(
    input,
    model([
      {
        name: "finish",
        args: {
          reason: "The form needs a date of birth.",
          needsPerson: true,
          forPerson: [
            {
              refs: ["c0", "c1", "c2"],
              question: "¿Cuál es tu fecha de nacimiento? (DD/MM/AAAA)",
            },
          ],
        },
      },
      done,
    ]),
  );
  expect(result.outcome).toBe("paused");
  expect(result.pauses[0]?.questions).toHaveLength(1);
  const question = result.pauses[0].question!;
  expect(question).toMatchObject({
    prompt: "¿Cuál es tu fecha de nacimiento? (DD/MM/AAAA)",
    answerControlType: "text",
    answerOptions: [],
  });
  for (const label of ["Día", "Mes", "Año"])
    expect(question.description).toContain(label);

  const continuation = config(source);
  continuation.application.continuation = { sourceUrls: [] };
  continuation.sources.reusableAnswers = [
    CandidateReusableAnswerSchema.parse({
      id: "application_group_test",
      label: question.prompt,
      question: question.prompt,
      answer: "07/10/2000",
      context: { formContext: question.description },
    }),
  ];
  // A redraw may have moved the controls to new handles.
  for (const control of source.controls) control.ref = `c${control.index + 10}`;
  const retry = model([
    {
      name: "fill_fields",
      args: {
        fields: ["07", "10", "2000"].map((text, index) => ({
          tool: "type",
          ref: `c${index + 10}`,
          text,
          storedFactId: "answerLibrary.application_group_test",
        })),
      },
    },
    done,
  ]);
  await runApplyAgent(continuation, retry);
  const [messages] = vi.mocked(retry.chatWithTools).mock.calls[0];
  const facts = messages.find((message) =>
    String(message.content).startsWith("Facts for this application."),
  );
  expect(facts?.content).toContain('"answer":"07/10/2000"');
  expect(facts?.content).toContain('"formContext":"Fecha de nacimiento');
  expect(source.controls.map((control) => control.value)).toEqual([
    "07",
    "10",
    "2000",
  ]);
});

test("a grouped picker keeps its choices alongside observed action and element refs", async () => {
  const source = page({
    controls: [
      {
        ...nameControl(),
        ref: "c10",
        label: "Choose an application source",
        inputType: "select",
        tagName: "button",
        value: "",
      },
    ],
    actions: [
      {
        ref: "a38",
        index: 38,
        label: "Open sources",
        visible: true,
        disabled: false,
      },
    ],
    clickables: [
      {
        ref: "e6",
        index: 6,
        label: "Application sources",
        role: "option",
        tagName: "div",
        visible: true,
        disabled: false,
        topOffset: 0,
      },
    ],
  });
  const input = config(source);
  input.hands.readOptions = vi
    .fn()
    .mockResolvedValue(["Job board", "Search engine", "Referral"]);
  const question = "Which source did you use?";
  const result = await runApplyAgent(
    input,
    model([
      {
        name: "finish",
        args: {
          reason: "The source is unknown.",
          forPerson: [{ refs: ["c10", "a38", "e6"], question }],
        },
      },
    ]),
  );
  expect(input.hands.readOptions).toHaveBeenCalledWith("c10");
  expect(result.pauses[0]?.question).toMatchObject({
    prompt: question,
    description: "Choose an application source",
    answerControlType: "single_choice",
    answerOptions: ["Job board", "Search engine", "Referral"],
  });
});

test("a grouped radio question records its displayed choices and one description", async () => {
  const question = "When can you start?";
  const source = page({
    controls: ["Immediately", "In a month", "Later"].map((label, index) => ({
      ...nameControl(),
      index,
      name: "start",
      inputType: "radio",
      value: `value-${index}`,
      groupLabel: question,
      label,
      sectionPath: [question],
    })),
  });
  const result = await runApplyAgent(
    config(source),
    model([
      {
        name: "finish",
        args: {
          reason: "The form needs a start date.",
          forPerson: [{ refs: ["c0", "c1", "c2"], question }],
        },
      },
    ]),
  );
  expect(result.pauses[0]?.question).toMatchObject({
    prompt: question,
    description: question,
    answerControlType: "radio",
    answerOptions: ["Immediately", "In a month", "Later"],
  });
});

test("single-field { ref, question } and ref-prefixed plain strings bind the control, read options, and never leak the ref", async () => {
  for (const item of [
    {
      ref: "c156",
      question: "Do you have an active government security clearance?",
    },
    "c156 — Do you have an active government security clearance?",
    "c156: Do you have an active government security clearance?",
  ] as const) {
    const source = page({
      controls: [
        {
          ...nameControl(),
          ref: "c156",
          index: 156,
          tagName: "button",
          inputType: "select",
          role: "combobox",
          label: "Select One",
          groupLabel: "Required regulatory question on this application form",
          options: [],
        },
      ],
    });
    const input = config(source);
    input.hands.readOptions = vi.fn().mockResolvedValue(["Yes", "No"]);
    const result = await runApplyAgent(
      input,
      model([
        {
          name: "finish",
          args: {
            reason: "Needs your answer on the required clearance question.",
            needsPerson: true,
            forPerson: [item],
          },
        },
      ]),
    );
    expect(input.hands.readOptions).toHaveBeenCalledWith("c156");
    const question = result.pauses[0]?.question;
    expect(question).toMatchObject({
      prompt: "Do you have an active government security clearance?",
      answerControlType: "single_choice",
      answerOptions: ["Yes", "No"],
    });
    expect(question?.id).not.toMatch(/^named_/u);
    expect(question?.prompt).not.toContain("c156");
  }
});

test("strips combobox placeholder suffixes like ' — Select...' from extracted needs_you prompts", async () => {
  const source = page({
    controls: [
      {
        ...nameControl(),
        ref: "c12",
        index: 12,
        tagName: "input",
        inputType: "text",
        role: "combobox",
        label: "Select...",
        groupLabel:
          "Do you have professional working experience with Kubernetes?",
        options: ["Yes", "No"],
      },
      {
        ...nameControl(),
        ref: "c13",
        index: 13,
        tagName: "input",
        inputType: "text",
        role: "combobox",
        label: "Please select...",
        groupLabel: "Have you led an engineering team?",
        options: ["Yes", "No"],
      },
    ],
  });
  const result = await runApplyAgent(
    config(source),
    model([
      {
        name: "finish",
        args: {
          reason: "Needs your answers on two missing qualifications.",
          needsPerson: true,
          forPerson: [
            "c12",
            {
              ref: "c13",
              question: "Have you led an engineering team? — Please select...",
            },
          ],
        },
      },
    ]),
  );
  const questions = result.pauses[0]?.questions ?? [];
  expect(questions).toHaveLength(2);
  expect(questions[0]?.prompt).toBe(
    "Do you have professional working experience with Kubernetes?",
  );
  expect(questions[1]?.prompt).toBe("Have you led an engineering team?");
});

test("the Ready recap uses displayed radio text and omits navigation selections", async () => {
  const source = page({
    controls: [
      {
        ...nameControl(),
        inputType: "radio",
        label: "Immediately",
        groupLabel: "When can you start?",
        value: "aImmediately",
        checked: true,
      },
      {
        ...nameControl(),
        index: 1,
        pageChrome: true,
        inputType: "select",
        tagName: "button",
        label: "Career Site",
        value: "Settings",
        selectedOptionLabel: "Settings",
      },
    ],
  });
  const result = await runApplyAgent(
    config(source),
    model([{ name: "select", args: { ref: "c1", option: "Account" } }, done]),
  );
  expect(
    result.reviewFilled?.map(({ label, answer }) => [label, answer.value]),
  ).toEqual([["When can you start?", "Immediately"]]);
  expect(result.stepReceipts?.at(-1)?.fields.map(({ value }) => value)).toEqual(
    ["Immediately"],
  );
  expect(result.filled).toEqual([]);
});

test("needsPerson without forPerson returns schema error so the model supplies a handoff item instead of dropping to failed", async () => {
  const client = model([
    {
      name: "finish",
      args: {
        needsPerson: true,
        stuck: false,
        forPerson: [],
        reason:
          "All answers and the CV are still on the open page, so the remaining step is the verification challenge itself.",
      },
    },
    {
      name: "finish",
      args: {
        needsPerson: true,
        stuck: false,
        forPerson: [
          {
            onPage: "captcha",
            instructions:
              "Complete the verification challenge on the open page and submit.",
          },
        ],
        reason:
          "All answers and the CV are still on the open page, so the remaining step is the verification challenge itself.",
      },
    },
  ]);
  const result = await runApplyAgent(config(page()), client);
  const secondTurnMessages = JSON.stringify(
    vi.mocked(client.chatWithTools).mock.calls[1]?.[0],
  );
  expect(secondTurnMessages).toContain(
    "needsPerson: true requires at least one forPerson item",
  );
  expect(result.outcome).toBe("paused");
  expect(result.pauses).toHaveLength(1);
  expect(result.pauses[0]).toMatchObject({
    code: "page_blocked",
    blocker: {
      code: "security_challenge",
      requiresPerson: true,
    },
  });
});

test("resolveFinishForPerson preserves an explicit needsPerson handoff even if forPerson arrives empty", () => {
  const reason =
    "All answers and the CV are still on the open page, so the remaining step is the verification challenge itself.";
  expect(resolveFinishForPerson([], true, reason)).toEqual([
    { onPage: "other", instructions: reason },
  ]);
  expect(resolveFinishForPerson([], false, reason)).toEqual([]);
});
test("all saved answers reach the model with their original context and are never replayed", async () => {
  const source = page({
    controls: [
      { ...nameControl(), label: "Where did you hear about us?", value: "" },
    ],
  });
  const input = config(source);
  input.sources.reusableAnswers = [
    {
      id: "prior",
      kind: "other",
      label: "Source",
      question: "How did you hear about us?",
      answer: "LinkedIn",
      roleFamilies: [],
      proofEntryIds: [],
      context: {
        options: ["LinkedIn", "Company website"],
        company: "Other Company",
        siteOrigin: "https://other.example.test",
        savedAt: 123,
        givenBy: "person",
      },
    },
  ];
  input.replay = {
    answers: [
      {
        question: "Where did you hear about us?",
        answer: "LinkedIn",
        source: "old form",
        written: false,
        groundedIn: [],
      },
    ],
    attachments: [],
    path: [],
  };
  const client = model([done]);
  const result = await runApplyAgent(input, client);
  const sent = JSON.stringify(
    vi.mocked(client.chatWithTools).mock.calls[0]?.[0],
  );
  expect(sent).toContain("How did you hear about us?");
  expect(sent).toContain("Other Company");
  expect(sent).toContain("Company website");
  expect(sent).toContain("savedAt");
  expect(source.controls[0]?.value).toBe("");
  expect(result.filled).toEqual([]);
});
test("the model's chosen value wins even when it names a saved answer with different text", async () => {
  const source = page({
    controls: [
      { ...nameControl(), label: "How did you hear about us?", value: "" },
    ],
  });
  const input = config(source);
  input.sources.reusableAnswers = [
    {
      id: "prior",
      kind: "other",
      label: "Source",
      question: "How did you hear about us?",
      answer: "LinkedIn",
      roleFamilies: [],
      proofEntryIds: [],
    },
  ];
  await runApplyAgent(
    input,
    model([
      {
        name: "type",
        args: {
          ref: "c0",
          text: "Company website",
          storedFactId: "answerLibrary.prior",
        },
      },
      done,
    ]),
  );
  expect(source.controls[0]?.value).toBe("Company website");
});
test("fill_fields writes every planned field with a blank thenContinue despite step-shape changes", async () => {
  const source = page({
    controls: [0, 1, 2].map((index) => ({
      ...nameControl(),
      index,
      label: `Field ${index}`,
      value: "",
    })),
  });
  const input = config(source);
  input.hands.clickElement = vi.fn(input.hands.clickElement);
  const fill = input.hands.fillText;
  input.hands.fillText = async (ref, value) => {
    const result = await fill(ref, value);
    source.actions.push({
      index: source.actions.length,
      label: `Extra ${value}`,
      visible: true,
      disabled: false,
    });
    return result;
  };
  const result = await runApplyAgent(
    input,
    model([
      {
        name: "fill_fields",
        args: {
          thenContinue: "",
          fields: [0, 1, 2].map((index) => ({
            tool: "type",
            ref: `c${index}`,
            text: `Value ${index}`,
          })),
        },
      },
      done,
    ]),
  );
  expect(source.controls.map((c) => c.value)).toEqual([
    "Value 0",
    "Value 1",
    "Value 2",
  ]);
  expect(result.filled).toHaveLength(3);
  expect(input.hands.clickElement).not.toHaveBeenCalled();
});
test("a label change on a resolving ref does not stop fill_fields", async () => {
  const source = page({
    controls: [0, 1].map((index) => ({
      ...nameControl(),
      index,
      label: `Field ${index}`,
      value: "",
    })),
  });
  const input = config(source);
  const fill = input.hands.fillText;
  input.hands.fillText = async (ref, value) => {
    const result = await fill(ref, value);
    source.controls[1].label = "Different question";
    return result;
  };
  const result = await runApplyAgent(
    input,
    model([
      {
        name: "fill_fields",
        args: {
          fields: [
            { tool: "type", ref: "c0", text: "First" },
            { tool: "type", ref: "c1", text: "Second" },
          ],
        },
      },
      done,
    ]),
  );
  expect(result.filled).toHaveLength(2);
  expect(source.controls[1]?.value).toBe("Second");
});
test("fill_fields stops remaining entries when an upload is rejected, throws, or rejects on the last entry with finishWhenReady", async () => {
  const makeSource = () =>
    page({
      controls: [
        { ...nameControl(), index: 0, label: "Full name", value: "" },
        {
          ...nameControl(),
          index: 1,
          inputType: "file",
          label: "Resume",
          value: "",
        },
        {
          ...nameControl(),
          index: 2,
          inputType: "checkbox",
          label: "Privacy acknowledgement",
          value: "",
          checked: false,
        },
      ],
    });

  // 1. Mid-batch HTTP 403 upload rejection stops trailing checkbox write.
  const source1 = makeSource();
  const input1 = config(source1);
  input1.sources.documents = [
    {
      id: "doc_1",
      kind: "resume",
      label: "Resume PDF",
      fileName: "resume.pdf",
      mimeType: "application/pdf",
      loadBytes: () => Promise.resolve(new Uint8Array([1, 2, 3])),
    },
  ];
  const toggleSpy1 = vi.spyOn(input1.hands, "setToggle");
  const uploadSpy1 = vi.fn().mockImplementation(() => {
    source1.controls[1].upload = {
      described: "",
      nearby: "",
      shown: false,
      network: "rejected",
      error: "HTTP 403 security verification rejected upload",
      requests: [{ endpoint: "/upload", status: 403, blocked: true }],
    };
    return Promise.resolve({
      ok: false,
      error: "The site cleared the uploaded file.",
    });
  });
  input1.hands.uploadFile = uploadSpy1;
  const result1 = await runApplyAgent(
    input1,
    model([
      {
        name: "fill_fields",
        args: {
          fields: [
            { tool: "type", ref: "c0", text: "Ada" },
            { tool: "upload", ref: "c1", documentId: "doc_1" },
            { tool: "set_checkbox", ref: "c2", checked: true },
          ],
        },
      },
      done,
    ]),
  );
  expect(uploadSpy1).toHaveBeenCalledTimes(1);
  expect(source1.controls[0]?.value).toBe("Ada");
  expect(toggleSpy1).not.toHaveBeenCalled();
  expect(source1.controls[2]?.checked).toBe(false);
  expect(result1.filled.some((entry) => entry.label === "Full name")).toBe(
    true,
  );

  // 2. Thrown file read during upload stops trailing checkbox write.
  const source2 = makeSource();
  const input2 = config(source2);
  input2.sources.documents = [
    {
      id: "doc_1",
      kind: "resume",
      label: "Resume PDF",
      fileName: "resume.pdf",
      mimeType: "application/pdf",
      loadBytes: () => Promise.reject(new Error("disk read failed")),
    },
  ];
  const toggleSpy2 = vi.spyOn(input2.hands, "setToggle");
  await runApplyAgent(
    input2,
    model([
      {
        name: "fill_fields",
        args: {
          fields: [
            { tool: "type", ref: "c0", text: "Ada" },
            { tool: "upload", ref: "c1", documentId: "doc_1" },
            { tool: "set_checkbox", ref: "c2", checked: true },
          ],
        },
      },
      done,
    ]),
  );
  expect(toggleSpy2).not.toHaveBeenCalled();

  // 3. HTTP 403 upload rejection on the LAST entry prevents finishWhenReady from ending without another model turn.
  const source3 = makeSource();
  const input3 = config(source3);
  input3.sources.documents = [
    {
      id: "doc_1",
      kind: "resume",
      label: "Resume PDF",
      fileName: "resume.pdf",
      mimeType: "application/pdf",
      loadBytes: () => Promise.resolve(new Uint8Array([1, 2, 3])),
    },
  ];
  const uploadSpy3 = vi.fn().mockImplementation(() => {
    source3.controls[1].upload = {
      described: "",
      nearby: "",
      shown: true,
      network: "rejected",
      error: "HTTP 403 upload rejected",
      requests: [{ endpoint: "/upload", status: 403, blocked: true }],
    };
    return Promise.resolve({ ok: true, observedValue: "resume.pdf" });
  });
  input3.hands.uploadFile = uploadSpy3;
  const client3 = model([
    {
      name: "fill_fields",
      args: {
        fields: [
          { tool: "type", ref: "c0", text: "Ada" },
          { tool: "upload", ref: "c1", documentId: "doc_1" },
        ],
        finishWhenReady: true,
      },
    },
    done,
  ]);
  await runApplyAgent(input3, client3);
  expect(uploadSpy3).toHaveBeenCalledTimes(1);
  expect(client3.chatWithTools).toHaveBeenCalledTimes(2);
});
test("fill_fields binds upload halt to the current step, skips redraw retry on site rejection, and distinguishes internal failures", async () => {
  const makeSource = () =>
    page({
      controls: [
        { ...nameControl(), index: 0, label: "Full name", value: "" },
        {
          ...nameControl(),
          index: 1,
          inputType: "file",
          label: "Resume",
          value: "",
        },
        {
          ...nameControl(),
          index: 2,
          inputType: "checkbox",
          label: "Privacy acknowledgement",
          value: "",
          checked: false,
        },
      ],
    });
  const doc = {
    id: "doc_1",
    kind: "resume" as const,
    label: "Resume PDF",
    fileName: "resume.pdf",
    mimeType: "application/pdf",
    loadBytes: () => Promise.resolve(new Uint8Array([1, 2, 3])),
  };

  // 1. Earlier rejected upload on the same screen does NOT stop a later good upload.
  const source1 = makeSource();
  const input1 = config(source1);
  input1.sources.documents = [doc];
  let attempt1 = 0;
  input1.hands.uploadFile = vi.fn().mockImplementation(() => {
    attempt1 += 1;
    if (attempt1 === 1) {
      source1.controls[1].upload = {
        described: "",
        nearby: "",
        shown: false,
        network: "rejected",
        error: "HTTP 403 rejected",
        requests: [{ endpoint: "/upload", status: 403, blocked: true }],
      };
      return Promise.resolve({ ok: false, error: "Upload rejected." });
    }
    source1.controls[1].value = "resume.pdf";
    source1.controls[1].upload = {
      described: "",
      nearby: "",
      shown: true,
      fileName: "resume.pdf",
      network: "accepted",
      requests: [{ endpoint: "/upload", status: 200, blocked: false }],
    };
    return Promise.resolve({ ok: true, observedValue: "resume.pdf" });
  });
  const toggleSpy1 = vi.spyOn(input1.hands, "setToggle");
  await runApplyAgent(
    input1,
    model([
      { name: "upload", args: { ref: "c1", documentId: "doc_1" } },
      {
        name: "fill_fields",
        args: {
          fields: [
            { tool: "upload", ref: "c1", documentId: "doc_1" },
            { tool: "set_checkbox", ref: "c2", checked: true },
          ],
        },
      },
      done,
    ]),
  );
  expect(toggleSpy1).toHaveBeenCalledTimes(1);
  expect(toggleSpy1).toHaveBeenCalledWith("c2", true);

  // 2. Site-rejected upload whose file input redraws returns immediately WITHOUT a redraw retry.
  const source2 = makeSource();
  const input2 = config(source2);
  input2.sources.documents = [doc];
  const uploadSpy2 = vi.fn().mockImplementation(() => {
    // Simulate site wiping & redrawing the file input with a new index (c1 -> c9) after HTTP 403.
    source2.controls[1] = {
      ...source2.controls[1],
      index: 9,
      value: "",
      upload: {
        described: "",
        nearby: "",
        shown: false,
        network: "rejected",
        error: "HTTP 403 anti-bot wipe",
        requests: [{ endpoint: "/upload", status: 403, blocked: true }],
      },
    };
    return Promise.resolve({
      ok: false,
      error: "The site cleared the uploaded file.",
    });
  });
  input2.hands.uploadFile = uploadSpy2;
  const toggleSpy2 = vi.spyOn(input2.hands, "setToggle");
  const client2 = model([
    {
      name: "fill_fields",
      args: {
        fields: [
          { tool: "upload", ref: "c1", documentId: "doc_1" },
          { tool: "set_checkbox", ref: "c2", checked: true },
        ],
      },
    },
    done,
  ]);
  await runApplyAgent(input2, client2);
  expect(uploadSpy2).toHaveBeenCalledTimes(1);
  expect(toggleSpy2).not.toHaveBeenCalled();
  const secondTurnMessages2 =
    vi.mocked(client2.chatWithTools).mock.calls[1]?.[0] ?? [];
  const toolReply2 = secondTurnMessages2
    .filter((m) => m.role === "tool")
    .map((m) => String(m.content))
    .join("\n");
  expect(toolReply2).toContain("the site rejected or cleared the upload");

  // 3. Internal upload failure (e.g., unknown documentId, no site rejection) is NOT misreported as a site rejection.
  const source3 = makeSource();
  const input3 = config(source3);
  input3.sources.documents = [doc];
  const toggleSpy3 = vi.spyOn(input3.hands, "setToggle");
  const client3 = model([
    {
      name: "fill_fields",
      args: {
        fields: [
          { tool: "upload", ref: "c1", documentId: "missing_doc_id" },
          { tool: "set_checkbox", ref: "c2", checked: true },
        ],
      },
    },
    done,
  ]);
  await runApplyAgent(input3, client3);
  expect(toggleSpy3).not.toHaveBeenCalled();
  const secondTurnMessages3 =
    vi.mocked(client3.chatWithTools).mock.calls[1]?.[0] ?? [];
  const toolReply3 = secondTurnMessages3
    .filter((m) => m.role === "tool")
    .map((m) => String(m.content))
    .join("\n");
  expect(toolReply3).toContain(
    "the upload failed; inspect the updated page before continuing",
  );
  expect(toolReply3).not.toContain("the site rejected or cleared the upload");
});
test.each(["prepare_only", "autonomous_submit"] as const)(
  "%s executes security, submit-shaped, cookie and history clicks without a policy veto",
  async (mode) => {
    const source = page({
      bodyText: "Verify you are human. In your own words. Create an account",
      controls: [
        {
          ...nameControl(),
          inputType: "checkbox",
          label: "I am not a robot",
          value: "",
        },
      ],
      actions: [
        {
          index: 0,
          label: "Apply",
          submitsForm: true,
          visible: true,
          disabled: false,
        },
        {
          index: 1,
          label: "Delete experience",
          visible: true,
          disabled: false,
        },
        {
          index: 2,
          label: "Accept all cookies",
          visible: true,
          disabled: false,
        },
      ],
    });
    const input = config(source);
    input.authority.mode = mode;
    input.browserPermissions = {
      solveCaptchas: true,
      signIn: true,
      googleSignIn: true,
      createAccounts: true,
    };
    const click = vi.fn(input.hands.clickElement);
    input.hands.clickElement = click;
    const client = model([
      { name: "click", args: { ref: "c0" } },
      { name: "click", args: { ref: "a0" } },
      { name: "click", args: { ref: "a1" } },
      { name: "click", args: { ref: "a2" } },
      done,
    ]);
    const result = await runApplyAgent(input, client);
    expect(click).toHaveBeenCalledTimes(4);
    expect(result.pauses).toEqual([]);
  },
);
test("Fill and Send expose identical tools and neither invokes a second model for navigation", async () => {
  const tools: string[][] = [];
  for (const mode of ["prepare_only", "autonomous_submit"] as const) {
    const input = config(page());
    input.authority.mode = mode;
    const client = model([
      { name: "navigate", args: { url: "https://search.example.test/" } },
      done,
    ]);
    await runApplyAgent(input, client);
    tools.push(
      vi
        .mocked(client.chatWithTools)
        .mock.calls[0][1].map((t) => t.function.name),
    );
    expect(client.chatWithTools).toHaveBeenCalledTimes(2);
  }
  expect(tools[0]).toEqual(tools[1]);
});
test("a rejected Google page never vetoes another sign-in route", async () => {
  const source = page({
    url: "https://accounts.google.com/v3/signin/rejected",
    bodyText: "Couldn't sign you in. This browser may not be secure",
    links: [
      {
        index: 0,
        label: "Sign in",
        href: "https://linkedin.example.test/login",
        visible: true,
        target: "",
        topOffset: 0,
      },
    ],
  });
  const input = config(source);
  const navigate = vi.fn(input.hands.navigate);
  input.hands.navigate = navigate;
  await runApplyAgent(
    input,
    model([
      {
        name: "navigate",
        args: { url: "https://linkedin.example.test/login" },
      },
      done,
    ]),
  );
  expect(navigate).toHaveBeenCalledWith("https://linkedin.example.test/login");
});
test("upload history follows a rejected request past a removed input and records the repaired field separately", async () => {
  const field = {
    ...nameControl(),
    ref: "c1",
    inputType: "file",
    value: "",
    name: "resume",
    label: "Resume",
  };
  const source = page({ controls: [field] });
  const input = config(source);
  const fileName = "synthetic.pdf";
  input.sources.documents = [
    {
      id: "resume",
      kind: "resume",
      label: "Resume",
      fileName,
      mimeType: "application/pdf",
      loadBytes: () => Promise.resolve(new Uint8Array([1, 2, 3])),
    },
  ];
  input.hands.uploadFile = (ref) => {
    source.controls = [
      {
        ...field,
        ref: "c2",
        upload: {
          described: "",
          nearby: "",
          shown: false,
          inputFiles: [],
          ...(ref === "c2"
            ? {
                selectedFileName: fileName,
                network: "accepted" as const,
                requests: [
                  { endpoint: "/try", status: 422, blocked: false },
                  { endpoint: "/retry", status: 200, blocked: false },
                ],
              }
            : {}),
        },
      },
    ];
    source.uploads = [
      { fileName, network: ref === "c1" ? "rejected" : "accepted" },
    ];
    return Promise.resolve({
      ok: true,
      observedValue: "",
      attachedControlRef: ref,
    });
  };
  const client = model([
    { name: "upload", args: { ref: "c1", documentId: "resume" } },
    {
      name: "upload",
      args: { ref: "c2", documentId: "resume", method: "chooser" },
    },
    done,
  ]);
  const result = await runApplyAgent(input, client);
  const messages = vi.mocked(client.chatWithTools).mock.calls[2]?.[0] ?? [];
  const lineage = messages
    .map((message) => String(message.content))
    .reverse()
    .find((text) =>
      text.includes("Upload results on this screen, in action order"),
    );
  expect(lineage).toContain("replaced c1 with c2");
  expect(lineage).toContain("site accepted");
  expect(
    JSON.parse(lineage?.split("in action order (data): ").at(-1) ?? "[]"),
  ).toMatchObject([
    {
      ref: "c1",
      currentFileInputRef: "c2",
      network: "rejected",
    },
    {
      ref: "c2",
      method: "chooser",
      network: "accepted",
    },
  ]);
  expect(result.reviewAttachments).toMatchObject([{ fileName }]);
});

test.each(["c0", "e0"])("keeps the hash of the Word bytes uploaded through %s in the form review", async ref => {
  const fileName = "candidate.docx";
  const bytes = new Uint8Array([80, 75, 3, 4, 5, 6]);
  const documentId = "document_asset_resume_1_approved_docx";
  const source = page({
    controls: [{ ...nameControl(), inputType: "file", value: "", label: "Resume" }],
    clickables: [{
      index: 0,
      label: "Attach Word resume",
      role: "button",
      tagName: "div",
      topOffset: 0,
      visible: true,
      disabled: false,
    }],
  });
  const input = config(source);
  input.sources.documents = [{
    id: documentId, kind: "resume", label: "Word resume", fileName,
    mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    loadBytes: () => Promise.resolve(bytes),
  }];
  input.hands.uploadFile = () => {
    source.controls[0].upload = { described: fileName, nearby: fileName, shown: true,
      selectedFileName: fileName, fileName, network: "accepted", inputFiles: [{ name: fileName, size: bytes.length }] };
    return Promise.resolve({ ok: true, observedValue: fileName, attachedControlRef: "c0" });
  };
  const result = await runApplyAgent(input, model([{ name: "upload", args: { ref, documentId } }, done]));
  expect(result.reviewAttachments).toMatchObject([{
    fileName, documentId, savedSha256: createHash("sha256").update(bytes).digest("hex"),
  }]);
});

test("upload repeats are model decisions and the selected id determines the exact bytes and MIME", async () => {
  const source = page({
    controls: [
      { ...nameControl(), inputType: "file", value: "", label: "Resume" },
    ],
  });
  const input = config(source);
  input.sources.documents = [
    {
      id: "docx",
      kind: "resume",
      label: "Word resume",
      fileName: "resume.docx",
      mimeType:
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      loadBytes: () => Promise.resolve(new Uint8Array([1, 2, 3])),
    },
    {
      id: "pdf",
      kind: "resume",
      label: "PDF",
      fileName: "resume.pdf",
      mimeType: "application/pdf",
      loadBytes: () => Promise.resolve(new Uint8Array([4])),
    },
  ];
  const upload = vi.fn(input.hands.uploadFile);
  input.hands.uploadFile = upload;
  await runApplyAgent(
    input,
    model([
      ...Array.from({ length: 4 }, () => ({
        name: "upload",
        args: { ref: "c0", documentId: "docx" },
      })),
      done,
    ]),
  );
  expect(upload).toHaveBeenCalledTimes(4);
  expect(upload.mock.calls[0]?.[1]).toMatchObject({
    name: "resume.docx",
    mimeType: input.sources.documents[0]?.mimeType,
    bytes: new Uint8Array([1, 2, 3]),
  });
});
test("submit returns page and ledger facts, then the model records its observed result", async () => {
  const source = page({
    url: "https://apply.example.test/form?session=transient",
    headings: [{ level: 1, text: "Application form" }],
    controls: [
      nameControl(),
      {
        ...nameControl(),
        index: 1,
        label: "Country",
        value: "",
        invalid: true,
      },
    ],
  });
  const input = config(source);
  input.authority.mode = "autonomous_submit";
  const submit = vi.fn(() =>
    Promise.resolve({
      outcome: "outcome_uncertain" as const,
      content: "sendCallId=call_send; POST employer.example.test/api/apply 200",
    }),
  );
  input.submitApplication = submit;
  input.recordSendOutcome = vi.fn(() =>
    Promise.resolve({
      recorded: true,
      content: "Recorded confirmed",
    }),
  );
  const client = model([
    { name: "submit_application", id: "call_send", args: { ref: "a0" } },
    {
      name: "record_send_outcome",
      args: {
        sendCallId: "call_send",
        outcome: "confirmed",
        evidence: "Your application has arrived. Thank you!",
      },
    },
    done,
  ]);
  const result = await runApplyAgent(input, client);
  expect(submit).toHaveBeenCalledOnce();
  expect(submit).toHaveBeenCalledWith(
    expect.objectContaining({ callId: "call_send" }),
    expect.objectContaining({
      observation: {
        pageUrl: "https://apply.example.test/form",
        headings: ["Application form"],
        step: { label: null, index: null, total: null },
        answeredFields: ["Full name"],
        missingRequiredFields: ["Country"],
        invalidFields: ["Country"],
      },
    }),
    expect.any(Function),
  );
  expect(input.recordSendOutcome).toHaveBeenCalledWith(
    expect.objectContaining({
      sendCallId: "call_send",
      outcome: "confirmed",
      evidence: "Your application has arrived. Thank you!",
    }),
  );
  expect(result.outcome).toBe("submitted");
  expect(
    JSON.stringify(vi.mocked(client.chatWithTools).mock.calls[1]?.[0]),
  ).toContain("POST employer.example.test/api/apply 200");
});

test.each(["outcome_uncertain", "not_submitted"] as const)(
  "a rejected %s press keeps the corrected answer and verified PDF on the retry receipt",
  async (firstOutcome) => {
    const form = (
      formIndex: number,
      challengeRef: string,
      fileRef: string,
    ) => ({
      controls: [
        {
          ...nameControl(),
          ref: challengeRef,
          name: "challenge",
          label: "What is the result of the API exercise?",
          value: "",
          formIndex,
        },
        {
          ...nameControl(),
          index: 1,
          ref: fileRef,
          name: "resume",
          inputType: "file",
          label: "Resume",
          value: "",
          formIndex,
        },
      ],
      actions: [
        {
          ...page().actions[0],
          ref: `a${formIndex}`,
          formIndex,
        },
      ],
    });
    const bytes = Buffer.from("%PDF-1.7\nSynthetic retry fixture\n%%EOF\n");
    const fileName = "candidate-resume.pdf";
    const source = page(form(0, "c0", "c1"));
    const submitApplication = vi.fn<
      NonNullable<ApplyAgentConfig["submitApplication"]>
    >(({ callId }) => {
      if (callId === "rejected-send") {
        Object.assign(source, form(1, "c4", "c5"));
        source.headings = [{ level: 1, text: "Correct the rejected answer" }];
        return Promise.resolve({
          outcome: firstOutcome,
          content: "The first answer was rejected.",
        });
      }
      source.controls = [];
      source.actions = [];
      source.headings = [{ level: 1, text: "Application received" }];
      return Promise.resolve({
        outcome: "outcome_uncertain",
        content: "The retry was pressed.",
      });
    });
    const recordSendOutcome = vi.fn<
      NonNullable<ApplyAgentConfig["recordSendOutcome"]>
    >(({ sendCallId }) =>
      Promise.resolve({
        recorded: true,
        sendCallId,
        content: "Recorded",
      }),
    );
    const saveAttemptProgress =
      vi.fn<(progress: ApplicationAttemptProgress) => void>();
    const input = config(source, {
      submitApplication,
      recordSendOutcome,
      saveAttemptProgress,
    });
    input.authority.mode = "autonomous_submit";
    input.sources.documents = [
      {
        id: "resume",
        kind: "resume",
        label: "Selected resume",
        fileName,
        mimeType: "application/pdf",
        loadBytes: () => Promise.resolve(bytes),
      },
    ];
    const nativeUpload = input.hands.uploadFile;
    let reviewBeforeRetry: ApplicationAttemptProgress | undefined;
    const upload = vi.fn<ApplyPageHands["uploadFile"]>((ref, file) => {
      if (ref === "c5")
        reviewBeforeRetry = saveAttemptProgress.mock.lastCall?.[0];
      return nativeUpload(ref, file);
    });
    input.hands.uploadFile = upload;
    const client = model([
      { name: "type", args: { ref: "c0", text: "Rejected answer" } },
      { name: "upload", args: { ref: "c1", documentId: "resume" } },
      { name: "submit_application", id: "rejected-send", args: { ref: "a0" } },
      ...(firstOutcome === "outcome_uncertain"
        ? [
            {
              name: "record_send_outcome",
              args: {
                sendCallId: "rejected-send",
                outcome: "failed",
                evidence: "Correct the rejected answer",
              },
            },
          ]
        : []),
      {
        name: "fill_fields",
        args: {
          fields: [
            { tool: "upload", ref: "c5", documentId: "resume" },
            {
              tool: "type",
              ref: "c4",
              text: "Corrected answer",
              groundedIn: ["Result shown by the exercise"],
            },
          ],
        },
      },
      { name: "submit_application", id: "retry-send", args: { ref: "a1" } },
      {
        name: "record_send_outcome",
        args: {
          sendCallId: "retry-send",
          outcome: "confirmed",
          evidence: "Application received",
        },
      },
      done,
    ]);

    const result = await runApplyAgent(input, client);
    expect(result.outcome).toBe("submitted");
    expect(reviewBeforeRetry).toMatchObject({
      filledValues: [],
      uploadedFiles: [],
    });
    expect(upload.mock.calls.map(([ref]) => ref)).toEqual(["c1", "c5"]);
    expect(
      submitApplication.mock.calls.map(([decision]) => decision.callId),
    ).toEqual(["rejected-send", "retry-send"]);
    expect(recordSendOutcome).toHaveBeenLastCalledWith(
      expect.objectContaining({
        sendCallId: "retry-send",
        outcome: "confirmed",
      }),
    );
    expect(
      submitApplication.mock.calls[0]?.[1]?.review.reviewFilled,
    ).toMatchObject([{ ref: "c0", answer: { value: "Rejected answer" } }]);
    const retryReview = {
      reviewFilled: [
        {
          ref: "c4",
          answer: {
            value: "Corrected answer",
            sourceId: "chosen.c4",
            groundedIn: ["Result shown by the exercise"],
          },
        },
      ],
      reviewAttachments: [
        {
          documentId: "resume",
          fileName,
          savedSha256: createHash("sha256").update(bytes).digest("hex"),
        },
      ],
    };
    expect(submitApplication.mock.calls[1]?.[1]).toMatchObject({
      review: retryReview,
    });
    expect(result).toMatchObject(retryReview);
    const turns = JSON.stringify(vi.mocked(client.chatWithTools).mock.calls);
    expect(turns).toContain(`Attached ${fileName} to Resume.`);
    expect(turns).not.toContain("The page has not confirmed it is attached");
  },
);

test("a successful refill replaces the previous answer and provenance even if the field disappears", async () => {
  const source = page();
  const input = config(source);
  const fillText = input.hands.fillText;
  input.hands.fillText = async (ref, value) => {
    const result = await fillText(ref, value);
    if (value === "Corrected answer") source.controls = [];
    return result;
  };
  const result = await runApplyAgent(
    input,
    model([
      {
        name: "type",
        args: {
          ref: "c0",
          text: "Earlier answer",
          groundedIn: ["Earlier fact"],
        },
      },
      {
        name: "type",
        args: {
          ref: "c0",
          text: "Corrected answer",
          groundedIn: ["Updated fact"],
        },
      },
      {
        name: "finish",
        args: {
          reason: "Complete the remaining step in your browser.",
          needsPerson: true,
          forPerson: [
            {
              onPage: "own_browser",
              instructions: "Use the answer sheet for the form.",
            },
          ],
        },
      },
    ]),
  );
  expect(result.pauses[0]?.blocker?.code).toBe("browser_blocked");
  expect(result.reviewFilled).toMatchObject([
    {
      ref: "c0",
      answer: { value: "Corrected answer", groundedIn: ["Updated fact"] },
    },
  ]);
});

test("a consent checkbox in Needs you keeps its boolean control without non-boolean value kinds", async () => {
  const source = page({
    controls: [
      {
        ...nameControl(),
        inputType: "checkbox",
        label:
          "I consent to recruitment marketing emails, website privacy updates, and storing my CV based on my stated preferences.",
        value: "on",
      },
      { ...nameControl(), index: 1, label: "Current city", value: "" },
    ],
  });
  const result = await runApplyAgent(
    config(source),
    model([
      {
        name: "finish",
        args: {
          reason: "This consent is not enabled in your settings.",
          needsPerson: true,
          forPerson: [
            { ref: "c0", question: "Do you consent to recruitment marketing?" },
            "c1",
          ],
        },
      },
    ]),
  );
  expect(result.pauses[0]?.questions).toMatchObject([
    {
      kind: "other",
      answerControlType: "boolean",
      prompt: "Do you consent to recruitment marketing?",
      isRequired: true,
    },
    { kind: "location", prompt: "Current city" },
  ]);
});

test("confirming a send keeps sendingForm locked so a subsequent primary-tab read does not pollute reviewFilled", async () => {
  const source = page({
    controls: [
      {
        ...nameControl(),
        ref: "c0",
        index: 0,
        label: "Site search",
        value: "Query",
        formIndex: 0,
      },
      {
        ...nameControl(),
        ref: "c1",
        index: 1,
        label: "Full name",
        value: "",
        formIndex: 1,
      },
    ],
    actions: [
      {
        ...page().actions[0],
        ref: "a1",
        formIndex: 1,
      },
    ],
  });
  const submitApplication = vi.fn<
    NonNullable<ApplyAgentConfig["submitApplication"]>
  >(() => {
    source.headings = [{ level: 1, text: "Application received" }];
    return Promise.resolve({
      outcome: "outcome_uncertain",
      content: "Pressed submit.",
    });
  });
  const recordSendOutcome = vi.fn<
    NonNullable<ApplyAgentConfig["recordSendOutcome"]>
  >(({ sendCallId }) =>
    Promise.resolve({
      recorded: true,
      sendCallId,
      content: "Recorded confirmed.",
    }),
  );
  const input = config(source, { submitApplication, recordSendOutcome });
  input.authority.mode = "autonomous_submit";
  const result = await runApplyAgent(
    input,
    model([
      {
        name: "fill_fields",
        args: {
          fields: [
            {
              tool: "type",
              ref: "c1",
              text: "Ada Lovelace",
              groundedIn: ["Profile"],
            },
          ],
        },
      },
      {
        id: "confirmed-send",
        name: "submit_application",
        args: { ref: "a1" },
      },
      {
        name: "record_send_outcome",
        args: {
          sendCallId: "confirmed-send",
          outcome: "confirmed",
          evidence: "Confirmation email verified.",
        },
      },
      { name: "observe", args: {} },
      { name: "finish", args: { reason: "Confirmed." } },
    ]),
  );
  expect(result.outcome).toBe("submitted");
  expect(result.reviewFilled?.map((entry) => entry.label)).toEqual([
    "Full name",
  ]);
});

test.each([
  "prepare_only",
  "confirm_before_submit",
  "autonomous_submit",
] as const)(
  "the %s model gets site refusal and uncertain-send facts with the shared prompt guidance",
  async (mode) => {
    const input = config(
      page({ headings: [{ level: 1, text: "Check your application" }] }),
      {
        uncertainSendObservations: [
          {
            sendCallId: "original-call",
            observation: {
              pageUrl: "https://apply.example.test/form",
              headings: ["Application form"],
              step: { label: null, index: null, total: null },
              answeredFields: ["Full name"],
              missingRequiredFields: [],
              invalidFields: [],
            },
            filledValues: [{ field: "Full name", value: "Robin Ashford" }],
            afterPress: [
              {
                tool: "click",
                requests: [],
                headings: ["Other roles"],
                sendControlPresent: true,
              },
            ],
          },
        ],
        readPriorSiteSendOutcomes: vi.fn().mockResolvedValue([
          {
            outcome: "not_submitted",
            attemptedAt: "2026-09-13T10:00:00.000Z",
            evidence: ["Verification was refused after the challenge."],
          },
        ]),
      },
    );
    input.authority.mode = mode;
    const client = model([done]);
    await runApplyAgent(input, client);
    expect(input.readPriorSiteSendOutcomes).toHaveBeenCalledWith(
      "https://apply.example.test",
    );
    const [messages] = vi.mocked(client.chatWithTools).mock.calls[0];
    const system = String(messages[0]?.content).replace(/\s+/gu, " ");
    const opening = String(messages.at(-1)?.content);
    expect(opening).toContain('"sendCallId":"original-call"');
    expect(opening).toContain('"headings":["Application form"]');
    expect(opening).toContain('"answeredFields":["Full name"]');
    expect(opening).toContain('"headings":["Other roles"]');
    expect(opening).toContain('"value":"Robin Ashford"');
    expect(opening).toContain("Check your application");
    expect(opening).toContain("Verification was refused after the challenge.");
    expect(opening).toContain("the refusal has already repeated");
    for (const rule of [
      "never replay an uncertain call or retry an unchanged rejected form",
      "hand off on the open page (onPage: captcha",
      "security refusals repeatedly wiping uploads",
      "onPage: own_browser",
      "the blank form opens in their browser with form/apply URL",
      "explain the actual work/sponsorship arrangement when asked",
      "stop retrying/refilling wiped fields immediately",
      "Job Board/Online Job Board/Other over unrelated boards",
      "ask only for missing commitments",
      "For this application only, replace stale attachments with the selected resume",
      "skip finishWhenReady/Send if the selected CV is missing after repeated failures",
      "selected resume path, and copyable Answer sheet",
      "finish with alreadyApplied",
      "default-CV switch",
      "employerPageLocation",
      'finish with outcome: "declined"',
      "Distinguish physical residence from legal work authorization",
      "check employer history or mailbox and call record_send_investigation",
      "record the rejection as failed on its sendCallId",
      "submit_application for any press that may send an application (including a mail client's application Send)",
    ])
      expect(system).toContain(rule);
    // The detailed dialing-code rule travels in the shared guidance prefix.
    const userPrompt = messages
      .filter((message) => message.role === "user")
      .map((message) => String(message.content))
      .join("\n");
    expect(userPrompt).toContain("phoneFacts.primary.callingCode");
    expect(userPrompt).toContain("committed calling code");
  },
);

test("keeps the CAPTCHA submission refusal and its send ID visible through handoff", async () => {
  const source = page();
  const input = config(source);
  const refusal =
    "HTTP 412 Precondition Failed. Turnstile: Verification failed.";
  const submit = vi.fn(() => {
    source.bodyText = refusal;
    return Promise.resolve({
      outcome: "outcome_uncertain" as const,
      content: "Send press recorded.",
    });
  });
  input.authority.mode = "autonomous_submit";
  input.submitApplication = submit;
  input.recordSendOutcome = vi.fn().mockResolvedValue({
    recorded: true,
    content: "Outcome recorded.",
  });
  const client = model([
    { name: "submit_application", id: "captcha-send", args: { ref: "a0" } },
    {
      name: "record_send_outcome",
      args: {
        sendCallId: "captcha-send",
        outcome: "failed",
        evidence: refusal,
      },
    },
    { name: "observe", args: {} },
    {
      name: "finish",
      args: {
        reason: refusal,
        forPerson: [
          {
            onPage: "own_browser",
            instructions:
              "Open the form in your browser and complete the verification.",
          },
        ],
      },
    },
  ]);
  const result = await runApplyAgent(input, client);
  expect(submit).toHaveBeenCalledOnce();
  expect(input.recordSendOutcome).toHaveBeenCalledWith(
    expect.objectContaining({
      sendCallId: "captcha-send",
      outcome: "failed",
      evidence: refusal,
    }),
  );
  const turns = vi.mocked(client.chatWithTools).mock.calls;
  const recorded = String(turns[2]?.[0].at(-1)?.content);
  expect(recorded).toContain("Outcome recorded.");
  expect(recorded).toContain(
    `Send ledger: sendCallId=captcha-send failed on ${source.url}. The current page still shows the same form and send control. Recorded evidence: ${refusal}`,
  );
  expect(result.pauses[0]?.blocker?.code).toBe("browser_blocked");
});

test("finish without a send ID lets the ledger associate a confirmation from a restarted run", async () => {
  const input = config(
    page({ url: "https://apply.example.test/candidate-home" }),
  );
  input.recordSendOutcome = vi.fn(() =>
    Promise.resolve({
      recorded: true,
      sendCallId: "send-before-restart",
      content: "Confirmed send-before-restart.",
    }),
  );
  const result = await runApplyAgent(
    input,
    model([
      {
        name: "finish",
        id: "finish-after-restart",
        args: {
          reason: "Candidate Home lists the earlier application.",
          sendOutcome: {
            outcome: "confirmed",
            evidence: "Application received",
          },
        },
      },
    ]),
  );
  expect(input.recordSendOutcome).toHaveBeenCalledExactlyOnceWith({
    sendCallId: "finish-after-restart",
    inferSendCallId: true,
    outcome: "confirmed",
    evidence: "Application received",
    pageUrl: "https://apply.example.test/candidate-home",
  });
  expect(result.outcome).toBe("submitted");
});

test("a mailbox send records the mailbox as its destination after finish returns to the form", async () => {
  const formUrl = "https://employer.example.test/kontakt";
  const mailUrl = "https://mail.google.com/mail/u/0/#inbox?compose=new";
  const source = page({
    url: mailUrl,
    controls: [],
    actions: [{ index: 0, label: "Send", visible: true, disabled: false }],
    tabs: [
      {
        id: "form",
        url: formUrl,
        title: "Kontakt",
        active: false,
        primary: true,
      },
      {
        id: "tab1",
        url: mailUrl,
        title: "Compose",
        active: true,
        primary: false,
      },
    ],
  });
  const input = config(source);
  input.authority.mode = "autonomous_submit";
  input.hands.closeAuxiliaryTabs = () => {
    source.url = formUrl;
    source.tabs = [
      {
        id: "form",
        url: formUrl,
        title: "Kontakt",
        active: true,
        primary: true,
      },
    ];
    return Promise.resolve();
  };
  input.submitApplication = vi.fn(() =>
    Promise.resolve({
      outcome: "outcome_uncertain" as const,
      content: "Send ledger: sendCallId=mail-send",
    }),
  );
  input.recordSendOutcome = vi.fn(() =>
    Promise.resolve({ recorded: true, content: "Recorded confirmed" }),
  );
  const result = await runApplyAgent(
    input,
    model([
      { name: "submit_application", id: "mail-send", args: { ref: "a0" } },
      {
        name: "finish",
        args: {
          reason: "Gmail showed Message sent.",
          sendOutcome: { outcome: "confirmed", evidence: "Message sent" },
        },
      },
    ]),
  );
  expect(result.outcome).toBe("submitted");
  expect(input.recordSendOutcome).toHaveBeenCalledWith(
    expect.objectContaining({ sendCallId: "mail-send", pageUrl: mailUrl }),
  );
});
test("a click after an uncertain send can proceed as a new ledgered submit decision", async () => {
  const input = config(page());
  const submit = vi.fn<NonNullable<ApplyAgentConfig["submitApplication"]>>(() =>
    Promise.resolve({
      outcome: "outcome_uncertain",
      content: "The form stayed open.",
    }),
  );
  const save = vi.fn<NonNullable<ApplyAgentConfig["saveSendObservation"]>>();
  input.submitApplication = submit;
  input.saveSendObservation = save;
  input.hands.clickElement = vi.fn(input.hands.clickElement);
  const client = model([
    { name: "submit_application", id: "original-send", args: { ref: "a0" } },
    { name: "click", id: "unledgered-repress", args: { ref: "a0" } },
    { name: "submit_application", id: "new-send", args: { ref: "a0" } },
    done,
  ]);
  await runApplyAgent(input, client);
  expect(input.hands.clickElement).not.toHaveBeenCalled();
  expect(submit.mock.calls.map(([decision]) => decision.callId)).toEqual([
    "original-send",
    "new-send",
  ]);
  expect(
    save.mock.calls.map(([id, observation]) => [id, observation.tool]),
  ).toEqual([
    ["original-send", "submit_application"],
    ["new-send", "submit_application"],
  ]);
  const nextTurn = vi.mocked(client.chatWithTools).mock.calls[2]?.[0];
  const failure = nextTurn
    ?.filter((message) => message.role === "tool")
    .at(-1)?.content;
  expect(failure).toContain("sendCallId=original-send remains uncertain");
  expect(failure).toContain(
    "use submit_application so the new press gets its own intent",
  );
});

test("after several presses every tool result names the send calls still without an outcome, and finish reports the call it names", async () => {
  const input = config(page());
  input.authority.mode = "autonomous_submit";
  input.submitApplication = vi.fn(() =>
    Promise.resolve({
      outcome: "outcome_uncertain" as const,
      content: "No requests after the click.",
    }),
  );
  input.recordSendOutcome = vi.fn(() =>
    Promise.resolve({ recorded: true, content: "Recorded failed" }),
  );
  const client = model([
    { name: "submit_application", id: "press-1", args: { ref: "a0" } },
    { name: "submit_application", id: "press-2", args: { ref: "a0" } },
    {
      name: "record_send_outcome",
      args: {
        sendCallId: "press-1",
        outcome: "failed",
        evidence: "The form stayed on /apply with no request.",
      },
    },
    { name: "observe", args: {} },
    {
      name: "finish",
      args: {
        reason: "The site never took the form.",
        sendOutcome: {
          sendCallId: "press-2",
          outcome: "failed",
          evidence: "The form stayed on /apply with no request.",
        },
      },
    },
  ]);
  await runApplyAgent(input, client);
  const lastToolResult = (turn: number) =>
    String(
      vi
        .mocked(client.chatWithTools)
        .mock.calls[turn]?.[0].filter((message) => message.role === "tool")
        .at(-1)?.content,
    );
  expect(lastToolResult(2)).toMatch(
    /no outcome you recorded yet: sendCallId=press-1 .*; sendCallId=press-2 /u,
  );
  expect(lastToolResult(3)).toContain(
    "no outcome you recorded yet: sendCallId=press-2 ",
  );
  expect(lastToolResult(3)).not.toContain("sendCallId=press-1 (");
  expect(
    vi
      .mocked(input.recordSendOutcome)
      .mock.calls.map(([call]) => [call.sendCallId, call.outcome]),
  ).toEqual([
    ["press-1", "failed"],
    ["press-2", "failed"],
  ]);
});
test.each(["failed", "uncertain"] as const)(
  "a step handed to the person after a %s send waits on the person",
  async (outcome) => {
    const source = page({
      controls: [{ ...nameControl(), value: "", label: "Current location" }],
    });
    const input = config(source);
    input.authority.mode = "autonomous_submit";
    input.submitApplication = vi.fn(() =>
      Promise.resolve({
        outcome: "outcome_uncertain" as const,
        content: "sendCallId=call_send; no requests after the click",
      }),
    );
    input.recordSendOutcome = vi.fn(() =>
      Promise.resolve({ recorded: true, content: `Recorded ${outcome}` }),
    );
    const result = await runApplyAgent(
      input,
      model([
        { name: "submit_application", id: "call_send", args: { ref: "a0" } },
        {
          name: "record_send_outcome",
          args: {
            sendCallId: "call_send",
            outcome,
            evidence: "The form stayed open on its location field.",
          },
        },
        {
          name: "finish",
          args: {
            reason: "Please complete the Current location picker on this page.",
            needsPerson: true,
            forPerson: ["c0"],
          },
        },
      ]),
    );
    expect(input.submitApplication).toHaveBeenCalledOnce();
    expect(result.outcome).toBe("paused");
    expect(result.pauses[0]?.question?.currentFieldBinding?.pageUrl).toBe(
      source.url,
    );
  },
);
test.each([
  {
    args: { sendCallId: "send", evidence: "The form stayed open" },
    missing: "outcome",
  },
  {
    args: { outcome: "uncertain", evidence: "The form stayed open" },
    missing: "sendCallId",
  },
  { args: { sendCallId: "send", outcome: "uncertain" }, missing: "evidence" },
  {
    args: {
      sendCallId: "send",
      outcome: "unknown",
      evidence: "The form stayed open",
    },
    missing: "outcome",
  },
])(
  "send outcome contract errors name $missing instead of hiding the failure",
  async ({ args, missing }) => {
    const input = config(page());
    input.recordSendOutcome = vi.fn(() =>
      Promise.resolve({ recorded: true, content: "Recorded" }),
    );
    const client = model([{ name: "record_send_outcome", args }, done]);
    await runApplyAgent(input, client);
    const returned = JSON.stringify(
      vi.mocked(client.chatWithTools).mock.calls[1]?.[0],
    );
    expect(returned).toContain(`record_send_outcome contract: ${missing}`);
    expect(input.recordSendOutcome).not.toHaveBeenCalled();
  },
);

test("a send ledger exception returns its specific cause to the model", async () => {
  const input = config(page());
  input.recordSendOutcome = () =>
    Promise.reject(Error("Ledger storage unavailable"));
  const client = model([
    {
      name: "record_send_outcome",
      args: {
        sendCallId: "send",
        outcome: "uncertain",
        evidence: "No request or page change",
      },
    },
    done,
  ]);
  const result = await runApplyAgent(input, client);
  expect(
    JSON.stringify(vi.mocked(client.chatWithTools).mock.calls[1]?.[0]),
  ).toContain(
    "The send ledger could not record the outcome: Ledger storage unavailable",
  );
  expect(result.pauses).toEqual([]);
});

test("tool failures return to the model and never create questions", async () => {
  const input = config(page());
  input.hands.uploadFile = () =>
    Promise.resolve({ ok: false, error: "HTTP 503" });
  const result = await runApplyAgent(
    input,
    model([
      { name: "upload", args: { ref: "c0", documentId: "missing" } },
      done,
    ]),
  );
  expect(result.pauses).toEqual([]);
});

test.each(["confirmed", "failed", "uncertain"] as const)(
  "finish records a reported %s send without an earlier send call",
  async (outcome) => {
    const input = config(page());
    input.recordSendOutcome = vi.fn(() =>
      Promise.resolve({
        recorded: true,
        content: "Recorded model report",
      }),
    );
    input.submitApplication = vi.fn(() =>
      Promise.reject(Error("A report must never send")),
    );
    const result = await runApplyAgent(
      input,
      model([
        { name: "click", id: "unledgered-press", args: { ref: "a0" } },
        {
          name: "finish",
          id: "reported-finish",
          args: {
            reason: "The site showed the outcome",
            sendOutcome: { outcome, evidence: "Employer page evidence" },
          },
        },
      ]),
    );
    expect(result.outcome).toBe(
      outcome === "confirmed" ? "submitted" : outcome,
    );
    expect(input.submitApplication).not.toHaveBeenCalled();
    expect(input.recordSendOutcome).toHaveBeenCalledWith(
      expect.objectContaining({
        sendCallId: "reported-finish",
        outcome,
        evidence: "Employer page evidence",
      }),
    );
  },
);

test.each([
  "prepare_only",
  "confirm_before_submit",
  "autonomous_submit",
] as const)(
  "ordinary clicks execute directly without send records in %s",
  async (mode) => {
    const input = config(page());
    input.authority.mode = mode;
    input.submitApplication = vi.fn(() =>
      Promise.reject(Error("A click must not enter the send path")),
    );
    input.recordSendOutcome = vi.fn(() =>
      Promise.reject(Error("An ordinary click must not record a send")),
    );
    input.hands.clickElement = vi.fn(() =>
      Promise.resolve({
        ok: true as const,
        observedValue: "clicked",
        clickFacts: {
          pageBefore: {
            origin: "https://apply.example.test",
            safePath: "/form",
          },
          pageAfter: {
            origin: "https://apply.example.test",
            safePath: "/next",
          },
          urlChanged: true,
          requestsAfterClick: [
            {
              method: "GET",
              host: "apply.example.test",
              path: "/next",
              status: 200,
              failure: null,
              finalSubmit: false,
            },
          ],
        },
      }),
    );
    const client = model([
      { name: "click", id: "press-one", args: { ref: "a0" } },
      done,
    ]);
    const result = await runApplyAgent(input, client);
    expect(result.outcome).toBe(
      mode === "confirm_before_submit" ? "awaiting_your_review" : "prepared",
    );
    expect(input.hands.clickElement).toHaveBeenCalledExactlyOnceWith("a0");
    expect(input.submitApplication).not.toHaveBeenCalled();
    expect(input.recordSendOutcome).not.toHaveBeenCalled();
    const returned = JSON.stringify(
      vi.mocked(client.chatWithTools).mock.calls[1]?.[0],
    );
    expect(returned).toContain(
      "Press facts (requestsAfterClick lists only requests the harness observed)",
    );
    expect(returned).toContain("urlChanged");
    expect(returned).toContain("requestsAfterClick");
  },
);
test("finishWhenReady after batched clicks stays prepared without send records", async () => {
  const input = config(page());
  input.submitApplication = vi.fn(() =>
    Promise.reject(Error("A batched click must not enter the send path")),
  );
  input.hands.clickElement = vi.fn(input.hands.clickElement);
  input.recordSendOutcome = vi.fn(() =>
    Promise.resolve({ recorded: true, content: "Recorded" }),
  );
  const result = await runApplyAgent(
    input,
    model([
      {
        name: "fill_fields",
        id: "batch-press",
        args: { fields: [{ tool: "click", ref: "a0" }], finishWhenReady: true },
      },
    ]),
  );
  expect(result.outcome).toBe("prepared");
  expect(input.hands.clickElement).toHaveBeenCalledExactlyOnceWith("a0");
  expect(input.submitApplication).not.toHaveBeenCalled();
  expect(input.recordSendOutcome).not.toHaveBeenCalled();
});

test.each(["write failure", "site validation", "invalid control"])(
  "finishWhenReady returns the failed batch to the model after a %s",
  async (scenario) => {
    const source = page();
    const input = config(source);
    const fill = input.hands.fillText;
    const error = "Use the name shown on your identification.";
    input.hands.fillText = (ref, value) => {
      const rejected = value === "Robin";
      const control = source.controls[0];
      if (rejected && scenario === "write failure")
        return Promise.resolve({ ok: false, error });
      source.validationErrors =
        rejected && scenario === "site validation" ? [error] : [];
      control.invalid = rejected && scenario === "invalid control";
      control.validationMessage = control.invalid ? error : "";
      return fill(ref, value);
    };
    const batch = (text: string) => ({
      name: "fill_fields",
      args: {
        fields: [{ tool: "type", ref: "c0", text }],
        finishWhenReady: true,
      },
    });
    const client = model([batch("Robin"), batch("Robin Ashford")]);
    const result = await runApplyAgent(input, client);
    expect(client.chatWithTools).toHaveBeenCalledTimes(2);
    const correctiveTurn = vi.mocked(client.chatWithTools).mock.calls[1]?.[0];
    const failure = correctiveTurn
      ?.filter((message) => message.role === "tool")
      .at(-1)?.content;
    expect(failure).toContain(error);
    expect(failure).toContain("Full name");
    expect(result.outcome).toBe("prepared");
    expect(result.reviewFilled?.[0]?.answer.value).toBe("Robin Ashford");
  },
);

test("Stop interrupts the attempt and prevents the next batch write", async () => {
  const source = page({
    controls: [0, 1].map((index) => ({
      ...nameControl(),
      index,
      label: `Field ${index}`,
      value: "",
    })),
  });
  const controller = new AbortController(),
    input = config(source, { signal: controller.signal });
  const fill = input.hands.fillText;
  input.hands.fillText = async (ref, value) => {
    const result = await fill(ref, value);
    controller.abort();
    return result;
  };
  const result = await runApplyAgent(
    input,
    model([
      {
        name: "fill_fields",
        args: {
          fields: [
            { tool: "type", ref: "c0", text: "First" },
            { tool: "type", ref: "c1", text: "Second" },
          ],
        },
      },
    ]),
  );
  expect(result.outcome).toBe("interrupted");
  expect(source.controls[1]?.value).toBe("");
});
test("the model can correct a malformed source key before the batch writes and retain employer history", async () => {
  const source = page({
    controls: [
      { ...nameControl(), value: "" },
      {
        ...nameControl(),
        index: 1,
        id: "prior",
        name: "prior",
        label: "Have you worked here?",
        tagName: "select",
        inputType: "select",
        value: "",
      },
    ],
  });
  const input = config(source, {
    earlierQuestionAnswers: [{
      priorRole: { title: "Engineer", company: "Northwind Tools" },
      prompt: "Have you worked here?",
      answer: "Yes",
      options: ["Yes", "No"],
      storedFactId: "employerAnswer.19",
      country: "",
      siteOrigin: "https://apply.example.test",
      savedAt: 123,
    }],
  });
  input.hands.fillText = vi.fn(input.hands.fillText);
  input.hands.chooseOption = vi.fn((_ref: string, option: string) => {
    source.controls[1].value = option;
    source.controls[1].selectedOptionLabel = option;
    return Promise.resolve({ ok: true as const, observedValue: option });
  });
  const batch = (key: string) => ({
    name: "fill_fields",
    args: {
      fields: [
        { tool: "type", ref: "c0", text: "Robin Ashford" },
        { tool: "select", ref: "c1", option: "Yes", [key]: "employerAnswer.19" },
      ],
    },
  });
  const client = model([batch("storedFactId_fake"), batch("storedFactId"), done]);
  const result = await runApplyAgent(input, client);
  const tools = vi.mocked(client.chatWithTools).mock.calls[0][1];
  const fill = tools.find((tool) => tool.function.name === "fill_fields");
  expect(fill?.function.description).toContain('{"storedFactId":"employerAnswer.19"}');
  expect(JSON.stringify(vi.mocked(client.chatWithTools).mock.calls[1][0]))
    .toContain("fill_fields.fields[1] has an unknown argument");
  expect(input.hands.fillText).toHaveBeenCalledTimes(1);
  expect(input.hands.chooseOption).toHaveBeenCalledTimes(1);
  expect(result.filled[1]?.answer).toMatchObject({
    value: "Yes",
    sourceId: "employerAnswer.19",
    sourceKind: "answer_library",
  });
});

test("a missed source can be recorded without another site write, and only on the current answer", async () => {
  const input = config(page(), {
    earlierQuestionAnswers: [{
      priorRole: { title: "Analyst", company: "Northwind Tools" },
      prompt: "Contact name",
      answer: "Robin",
      options: [],
      storedFactId: "employerAnswer.2",
      country: "",
      siteOrigin: "https://apply.example.test",
      savedAt: 123,
    }],
  });
  input.hands.fillText = vi.fn(input.hands.fillText);
  const cite = (ref: string, storedFactId: string) => ({
    name: "record_answer_source", args: { ref, storedFactId },
  });
  const client = model([
    { name: "type", args: { ref: "c0", text: "Robin" } },
    { name: "type", args: { ref: "c0", text: "Robin Ashford" } },
    cite("missing", "employerAnswer.2"),
    cite("c0", "employerAnswer.2"),
    cite("c0", "employerAnswer.99"),
    done,
  ]);
  const result = await runApplyAgent(input, client);
  expect(input.hands.fillText).toHaveBeenCalledTimes(2);
  expect(result.filled).toHaveLength(2);
  expect(result.filled[0]?.answer.sourceId).toBe("chosen.c0");
  const updated = {
    value: "Robin Ashford",
    sourceId: "employerAnswer.2",
    provenanceLabel: "your answer for Analyst at Northwind Tools",
  };
  expect(result.filled[1]?.answer).toMatchObject(updated);
  expect(result.reviewFilled?.[0]?.answer).toMatchObject(updated);
  const history = JSON.stringify(vi.mocked(client.chatWithTools).mock.calls.at(-1)?.[0]);
  expect(history).toContain("Source recorded");
  expect(history).toContain("No current answer");
  expect(history).toContain("Unknown storedFactId");
});

test("credits a source ID in groundedIn without guessing from the question or answer", async () => {
  const input = config(page(), {
    earlierQuestionAnswers: [{
      priorRole: { title: "Analyst", company: "Northwind Tools" },
      prompt: "Contact name",
      answer: "Robin",
      options: [],
      storedFactId: "employerAnswer.2",
      country: "",
      siteOrigin: "https://apply.example.test",
      savedAt: 123,
    }],
  });
  const run = (groundedIn: string[]) => runApplyAgent(input, model([
    { name: "type", args: { ref: "c0", text: "Robin Ashford", groundedIn } },
    done,
  ]));
  const result = await run(["employerAnswer.2"]);
  expect(result.filled[0]?.answer).toMatchObject({
    sourceId: "employerAnswer.2",
    provenanceLabel: "your answer for Analyst at Northwind Tools",
    groundedIn: ["your answer for Analyst at Northwind Tools"],
  });
  for (const entries of [
    ["employerAnswer.5"],
    ["Refer to employerAnswer.2"],
    ["employerAnswer.2", "profile.fullName"],
  ]) {
    expect((await run(entries)).filled[0]?.answer.sourceId).toBe("chosen.c0");
  }
});

test("malformed and stale calls return a contract failure before writing", async () => {
  const input = config(page());
  const outcome = await executeApplyProposal(
    { tool: "type", ref: "missing", text: "wrong" },
    "",
    { config: input, now: input.now!, guardState: createApplyGuardState() },
  );
  expect(outcome.kind).toBe("refused");
});

test("a visible radio-card e13 is clicked directly without redirecting to set_checkbox", async () => {
  const source = page({
    controls: [],
    clickables: [
      {
        index: 13,
        label: "7+ years",
        role: "radio",
        tagName: "div",
        visible: true,
        disabled: false,
        topOffset: 0,
      },
    ],
  });
  const input = config(source),
    click = vi.fn(input.hands.clickElement),
    toggle = vi.fn(input.hands.setToggle);
  input.hands.clickElement = click;
  input.hands.setToggle = toggle;
  await runApplyAgent(
    input,
    model([{ name: "click", args: { ref: "e13" } }, done]),
  );
  expect(click).toHaveBeenCalledWith("e13");
  expect(toggle).not.toHaveBeenCalled();
});
test("a Google passkey challenge leaves alternate routes and the vault available", async () => {
  const source = page({
    url: "https://accounts.google.com/v3/signin/challenge/pk",
    bodyText: "Use your passkey or Try another way",
    actions: [
      { index: 0, label: "Try another way", visible: true, disabled: false },
    ],
  });
  const input = config(source),
    click = vi.fn(input.hands.clickElement),
    prepare = vi.fn(() => Promise.resolve(true));
  input.hands.clickElement = click;
  input.hands.fillSavedCredential = prepare;
  await runApplyAgent(
    input,
    model([
      { name: "click", args: { ref: "a0" } },
      { name: "fill_saved_login", args: { ref: "c0", credentialId: "chosen" } },
      done,
    ]),
  );
  expect(click).toHaveBeenCalledWith("a0");
  expect(prepare).toHaveBeenCalledWith("c0", "chosen");
});

test.each(["generate_account_login", "fill_account_draft", "fill_saved_login"])(
  "%s returns the redacted form and updates Apply before the next action",
  async (name) => {
    const password = {
      ...nameControl(),
      inputType: "password",
      value: "",
      label: "Password",
    };
    const source = page({ controls: [password], actions: [] });
    const progress: ApplicationAttemptProgress[] = [];
    const input = config(source, {
      saveAttemptProgress: (entry) => progress.push(entry),
    });
    const fill = () => {
      password.value = "synthetic-redaction-marker";
      source.url = "https://apply.example.test/continue";
      source.actions = [
        { index: 9, label: "Continue signup", visible: true, disabled: false },
      ];
      return Promise.resolve(true);
    };
    input.hands.fillSavedCredential = fill;
    input.hands.fillAccountDraft = fill;
    input.hands.generateAccountCredential = async ({ username }) => ({
      ok: await fill(),
      username,
      credentialId: "pending",
      origin: "https://apply.example.test",
      message: "Draft filled.",
    });
    const click = vi.spyOn(input.hands, "clickElement");
    const client = model([
      {
        name,
        args:
          name === "generate_account_login"
            ? { username: "alex@example.test", passwordRefs: ["c0"] }
            : { credentialId: "pending", ref: "c0" },
      },
      { name: "click", args: { ref: "a9" } },
      done,
    ]);
    const result = await runApplyAgent(input, client);
    const after = vi.mocked(client.chatWithTools).mock.calls[1]?.[0].at(-1);
    expect(after?.content).toContain("Continue signup");
    expect(after?.content).toContain("already answered");
    expect(after?.content).toContain("a9");
    expect(click).toHaveBeenCalledOnce();
    expect(progress.some((entry) => entry.pageUrl === source.url)).toBe(true);
    expect(
      JSON.stringify([
        vi.mocked(client.chatWithTools).mock.calls,
        progress,
        result,
      ]),
    ).not.toContain("synthetic-redaction-marker");
  },
);

test("the model chooses among all saved login metadata and privately fills the chosen password", async () => {
  const source = page({
    url: "https://accounts.google.com/v3/signin/challenge/pwd",
    controls: [
      { ...nameControl(), inputType: "password", value: "", label: "Password" },
    ],
  });
  const input = config(source),
    metadata = {
      available: true,
      message: null,
      credentials: [
        {
          id: "first",
          origin: "https://accounts.google.com",
          username: "other@example.test",
          createdAt: "2026-01-01",
          updatedAt: "2026-01-01",
        },
        {
          id: "chosen",
          origin: "https://accounts.google.com",
          username: "robin@example.test",
          createdAt: "2026-02-01",
          updatedAt: "2026-02-01",
        },
      ],
    };
  input.hands.listSavedCredentials = () => Promise.resolve(metadata);
  input.hands.fillSavedCredential = vi.fn(() => Promise.resolve(true));
  const client = model([
    { name: "list_saved_logins", args: {} },
    { name: "fill_saved_login", args: { ref: "c0", credentialId: "chosen" } },
    done,
  ]);
  const result = await runApplyAgent(input, client);
  expect(input.hands.fillSavedCredential).toHaveBeenCalledExactlyOnceWith(
    "c0",
    "chosen",
  );
  expect(
    JSON.stringify(vi.mocked(client.chatWithTools).mock.calls[1]?.[0]),
  ).toContain("other@example.test");
  expect(result.pauses).toEqual([]);
});
test("only an explicit model handoff creates an on-page passkey request without a saved secret question", async () => {
  const input = config(
    page({
      url: "https://accounts.google.com/v3/signin/challenge/pk",
      bodyText: "Tap your passkey",
    }),
  );
  const result = await runApplyAgent(
    input,
    model([
      {
        name: "finish",
        args: {
          reason: "A physical passkey tap is needed.",
          forPerson: [
            {
              onPage: "passkey",
              instructions: "Tap your passkey on this open page.",
            },
          ],
        },
      },
    ]),
  );
  expect(result.outcome).toBe("paused");
  expect(result.pauses).toHaveLength(1);
  expect(result.pauses[0]).toMatchObject({
    code: "page_blocked",
    question: null,
  });
  expect(result.pauses[0]?.blocker).toMatchObject({
    code: "multi_factor_required",
    requiresPerson: true,
  });
});

test("an explicit browser continuation can name a blank verification step without inventing a server rejection", async () => {
  const input = config(page(), { companion: { state: "available" } });
  const reason = "The next verification page stayed blank after the previous page completed.";
  const result = await runApplyAgent(input, model([{
    name: "finish",
    args: {
      needsPerson: true, reason, continueInCompanion: true,
      forPerson: [{ onPage: "captcha", instructions: "Open the application to review the blank step." }],
    },
  }]));
  expect(result.pauses[0]?.blocker?.code).toBe("security_challenge");
  expect(result.companionContinuation).toEqual({ failedSendIds: [] });
});

test("an uncertain send remains a receipt check even when a browser switch is requested", async () => {
  const input = config(page(), {
    companion: { state: "available" },
    priorUncertainSendIds: ["uncertain-press"],
  });
  const instructions = "Check the employer's receipt in your browser.";
  const result = await runApplyAgent(
    input,
    model([{
      name: "finish",
      args: {
        reason: instructions,
        needsPerson: true,
        continueInCompanion: true,
        forPerson: [{ onPage: "own_browser", instructions }],
      },
    }]),
  );
  expect(result.companionContinuation).toBe("keep_page");
  expect(result.pauses[0]?.blocker?.code).toBe("browser_blocked");
});

test("the model can hand a refused submission to the person's own browser", async () => {
  const instructions =
    "Verification failed. Finish this posting in your browser.";
  const result = await runApplyAgent(
    config(page()),
    model([
      {
        name: "finish",
        args: {
          reason: instructions,
          forPerson: [{ onPage: "own_browser", instructions }],
        },
      },
    ]),
  );
  expect(result.outcome).toBe("paused");
  expect(result.pauses).toMatchObject([
    {
      question: null,
      blocker: {
        code: "browser_blocked",
        requiresPerson: true,
        detail: instructions,
        nextActionLabel: "Open in my browser",
      },
    },
  ]);
});

test("keeps the model's site-step instructions on the observed checkout page", async () => {
  const url = "https://board.example.test/checkout";
  const instructions =
    "Decide whether to subscribe before opening the application.";
  const result = await runApplyAgent(
    config(page({ url })),
    model([
      {
        name: "finish",
        args: {
          reason: "The board requires a subscription to apply.",
          forPerson: [{ onPage: "other", instructions }],
        },
      },
    ]),
  );
  expect(result).toMatchObject({
    outcome: "paused",
    finalUrl: url,
    pauses: [
      {
        question: null,
        summary: instructions,
        blocker: { code: "person_step_required", detail: instructions },
      },
    ],
  });
});

test("presents experience questions and declarations with the site's own wording", () => {
  const experience = "Diagnosed service incidents using distributed traces";
  const declaration = "I certify that my answers are accurate";
  const source = page({
    controls: [experience, declaration].map((label, index) => ({
      ...nameControl(),
      index,
      id: `question${index}`,
      name: `question${index}`,
      label,
      inputType: "checkbox",
      value: "on",
    })),
  });
  const view = describeObservation(
    buildApplyFormObservation(source, "2026-09-14T10:00:00.000Z"),
  );
  expect(view).toContain(`c0 [checkbox] · ${experience} · required · empty`);
  expect(view).toContain(`c1 [checkbox] · ${declaration} · required · empty`);
  expect(view).not.toContain("a declaration:");
});

test("hands an attestation the model leaves to the person back as one site step", async () => {
  const url = "https://apply.example.test/review";
  const label = "I certify that I prepared and submitted this form myself";
  const instructions =
    "The site asks you to certify personal preparation and submission. Review the statement on this page and choose your answer.";
  const source = page({
    url,
    controls: [
      {
        ...nameControl(),
        tagName: "select",
        inputType: "",
        label,
        options: ["I Agree", "I Disagree"],
        value: "",
      },
    ],
  });
  const input = config(source);
  input.sources.reusableAnswers = [
    CandidateReusableAnswerSchema.parse({
      id: "prior-answer",
      label,
      question: label,
      answer: "I Agree",
    }),
  ];
  const client = model([
    {
      name: "finish",
      args: {
        reason: "The person must complete the attestation on the review page.",
        needsPerson: true,
        forPerson: [{ onPage: "other", instructions }],
      },
    },
  ]);
  const result = await runApplyAgent(input, client);

  expect(client.chatWithTools).toHaveBeenCalledTimes(1);
  expect(result).toMatchObject({
    outcome: "paused",
    finalUrl: url,
    pauses: [
      {
        question: null,
        blocker: { code: "person_step_required", detail: instructions },
      },
    ],
  });
});

test("a restarted application request includes the previous form step, fields and attachment before the fresh view", async () => {
  const source = page({
    url: "https://apply.example.test/form?session=ephemeral",
    stepLabel: "Experience, step 2 of 5",
    controls: [
      { ...nameControl(), value: "" },
      {
        ...nameControl(),
        index: 1,
        id: "resume",
        inputType: "file",
        label: "Resume",
        value: "",
      },
    ],
  });
  let saved: ApplicationAttemptProgress | undefined;
  const input = config(source, {
    saveAttemptProgress: (progress) => {
      saved = progress;
    },
  });
  input.sources.documents = [
    {
      id: "resume",
      label: "Resume",
      fileName: "resume.pdf",
      mimeType: "application/pdf",
      kind: "resume",
      loadBytes: () => Promise.resolve(new Uint8Array([1])),
    },
  ];
  const prior = model([
    {
      name: "fill_fields",
      args: {
        fields: [
          { tool: "type", ref: "c0", text: "Robin Ashford" },
          { tool: "upload", ref: "c1", documentId: "resume" },
        ],
      },
    },
    done,
  ]);
  let savedBeforeFinish: ApplicationAttemptProgress | undefined;
  await runApplyAgent(input, {
    async chatWithTools(messages, tools, options) {
      if (messages.some((message) => message.role === "tool"))
        savedBeforeFinish = saved;
      return prior.chatWithTools(messages, tools, options);
    },
  });
  expect(savedBeforeFinish).toEqual({
    pageUrl: "https://apply.example.test/form",
    step: { label: "Experience, step 2 of 5", index: 2, total: 5 },
    filledFields: ["Full name"],
    filledValues: [{ field: "Full name", value: "Robin Ashford" }],
    uploadedFiles: [
      { field: "Resume", fileName: "resume.pdf", documentId: "resume" },
    ],
  });
  const retry = model([done]);
  await runApplyAgent(
    config(page({ url: "https://apply.example.test/posting" }), {
      earlierAttemptProgress: [{ attempt: 1, ...savedBeforeFinish! }],
    }),
    retry,
  );
  const messages = vi.mocked(retry.chatWithTools).mock.calls[0]?.[0];
  const opening = String(messages?.at(-1)?.content);
  expect(opening).toContain('"earlierAttemptProgress":[{"attempt":1');
  expect(opening).toContain('"index":2,"total":5');
  expect(opening).toContain('"filledFields":["Full name"]');
  expect(opening).toContain(
    '"filledValues":[{"field":"Full name","value":"Robin Ashford"}]',
  );
  expect(opening).toContain('"fileName":"resume.pdf"');
  expect(opening).toContain("unsent draft");
  expect(opening).toContain("Page: https://apply.example.test/posting");
});
test("What was sent records the sending application page and excludes previous search and quote fields", async () => {
  const source = page({
    url: "https://listing.example.test/search",
    controls: [{ ...nameControl(), label: "Search", value: "Circuit board" }],
  });
  const input = config(source);
  input.hands.navigate = (url) => {
    source.url = url;
    source.controls = [
      { ...nameControl(), label: "Application name", value: "" },
    ];
    return Promise.resolve({ ok: true, url });
  };
  input.submitApplication = () =>
    Promise.resolve({
      outcome: "outcome_uncertain",
      content: "Issued call_send",
    });
  const result = await runApplyAgent(
    input,
    model([
      {
        name: "navigate",
        args: { url: "https://employer.example.test/application" },
      },
      { name: "type", args: { ref: "c0", text: "Robin" } },
      { name: "submit_application", id: "call_send", args: { ref: "a0" } },
      done,
    ]),
  );
  expect(result.reviewFilled?.map((f) => f.label)).toEqual([
    "Application name",
  ]);
  expect(result.reviewFilled?.[0]?.answer.value).toBe("Robin");
  expect(JSON.stringify(result.reviewObservedFieldKeys)).not.toContain(
    "listing.example.test",
  );
});

test("a text write the site clears does not leave an answer in the review", async () => {
  const source = page({
    controls: [{ ...nameControl(), label: "Optional name", required: false }],
  });
  const input = config(source);
  const fill = input.hands.fillText;
  input.hands.fillText = (ref) => fill(ref, "");
  const result = await runApplyAgent(
    input,
    model([{ name: "type", args: { ref: "c0", text: "Robin" } }, done]),
  );
  expect(source.controls[0]?.value).toBe("");
  expect(result.reviewFilled).toEqual([]);
  expect(result.reviewObservedFieldKeys).toHaveLength(1);
});

test("What was sent excludes a search widget in another native form on the same page", async () => {
  const source = page({
    controls: [
      {
        ...nameControl(),
        index: 0,
        formIndex: 0,
        label: "Search",
        value: "Query",
      },
      {
        ...nameControl(),
        index: 1,
        formIndex: 1,
        label: "Application name",
        value: "Robin",
      },
    ],
    actions: [
      { index: 0, formIndex: 1, label: "Send", visible: true, disabled: false },
    ],
  });
  const input = config(source);
  input.submitApplication = () =>
    Promise.resolve({ outcome: "outcome_uncertain", content: "Issued" });
  const result = await runApplyAgent(
    input,
    model([{ name: "submit_application", args: { ref: "a0" } }, done]),
  );
  expect(result.reviewFilled?.map((f) => f.label)).toEqual([
    "Application name",
  ]);
});

test("an eligibility pause retains a confirmed upload and its byte digest before any send", async () => {
  const fileName = "resume.pdf";
  const bytes = new TextEncoder().encode("synthetic resume");
  const source = page({
    controls: [
      { ...nameControl(), inputType: "file", label: "Resume", value: "" },
    ],
  });
  const input = config(source);
  input.authority.mode = "confirm_before_submit";
  input.authority.eligibilityConflictPolicy = "ask_once";
  input.sources.documents = [
    {
      id: "resume",
      fileName,
      label: "Resume",
      kind: "resume",
      mimeType: "application/pdf",
      loadBytes: () => Promise.resolve(bytes),
    },
  ];
  const file = source.controls[0];
  input.hands.uploadFile = () => {
    source.uploads = [{ fileName, network: "pending" }];
    file.upload = {
      described: "",
      nearby: "",
      shown: false,
      inputFiles: [],
      selectedFileName: fileName,
      network: "pending",
    };
    return Promise.resolve({ ok: true, observedValue: fileName });
  };
  const client = model([
    { name: "upload", args: { ref: "c0", documentId: "resume" } },
    {
      name: "finish",
      args: {
        reason: "Confirm eligibility",
        eligibilityConflictConfirmation: {
          kind: "work_authorization",
          requirement: "Swedish work permit required.",
          applicantFact: "No Swedish work permit.",
        },
      },
    },
  ]);
  const task = createApplyUserPrompt(input);
  expect(task).toContain('"eligibilityConflictBehavior":"ask_once"');
  expect(task).toContain('"residence":{"location":"Manchester"');
  expect(task).toContain("Kosovo is in Europe and EMEA");
  const result = await runApplyAgent(input, {
    chatWithTools: (...args) => {
      // The upload finishes while the model is preparing the final choice.
      if (file.upload) {
        file.upload.network = "accepted";
        source.uploads = [{ fileName, network: "accepted" }];
      }
      return client.chatWithTools(...args);
    },
  });
  expect(result.eligibilityConflictConfirmation?.kind).toBe(
    "work_authorization",
  );
  expect(result.timing?.requests.map((request) => request.uploadsAttached))
    .toEqual([1, 0]);
  expect(result.reviewAttachments).toMatchObject([
    {
      fileName,
      documentId: "resume",
      savedSha256: createHash("sha256").update(bytes).digest("hex"),
    },
  ]);
});

test.each([
  "removed on Review",
  "removed before the step label updates",
  "cleared",
  "rejected",
] as const)(
  "send and finish reconcile an accepted upload when the file field is %s",
  async (state) => {
    const fileName = "tailored-resume.pdf";
    const onReview = state !== "cleared" && state !== "rejected";
    const file: RawApplyControl = {
      ...nameControl(),
      inputType: "file",
      label: "Resume",
      name: "resume",
      value: "",
      scopeKey: "experience",
      formIndex: 0,
    };
    const source = page({
      stepLabel: "Step 1 of 2: My Experience",
      controls: [file],
      actions: [
        { index: 0, label: "Continue", visible: true, disabled: false },
      ],
    });
    const submitApplication = vi.fn<
      NonNullable<ApplyAgentConfig["submitApplication"]>
    >(() => Promise.resolve({ outcome: "outcome_uncertain", content: "Sent" }));
    const input = config(source, { submitApplication });
    input.sources.documents = [
      {
        id: "resume",
        fileName,
        label: "Tailored resume",
        kind: "resume",
        mimeType: "application/pdf",
        loadBytes: () => Promise.resolve(new Uint8Array([1])),
      },
    ];
    input.hands.clickElement = () => {
      if (onReview) {
        if (state === "removed on Review")
          source.stepLabel = "Step 2 of 2: Review";
        source.controls = [
          { ...nameControl(), scopeKey: "review", formIndex: 1 },
        ];
      } else {
        file.upload = {
          described: "",
          nearby: "",
          shown: true,
          inputFiles: [],
          ...(state === "rejected" ? { error: "Upload was rejected." } : {}),
        };
      }
      source.actions = [
        {
          index: 0,
          label: "Submit application",
          scopeKey: onReview ? "review" : "experience",
          formIndex: onReview ? 1 : 0,
          visible: true,
          disabled: false,
        },
      ];
      return Promise.resolve({ ok: true, observedValue: "clicked" });
    };
    const result = await runApplyAgent(
      input,
      model([
        { name: "upload", args: { ref: "c0", documentId: "resume" } },
        { name: "click", args: { ref: "a0" } },
        { name: "submit_application", args: { ref: "a0" } },
        done,
      ]),
    );
    expect(result.attachments).toHaveLength(1);
    expect(submitApplication).toHaveBeenCalledOnce();
    const expected = onReview
      ? [expect.objectContaining({ fileName, label: "Tailored resume" })]
      : [];
    expect(
      submitApplication.mock.calls[0]?.[1]?.review.reviewAttachments,
    ).toEqual(expected);
    expect(result.reviewAttachments).toEqual(expected);
  },
);

test("a changed HTML id does not veto a write to a resolving DOM ref", async () => {
  const source = page({
    controls: [
      { ...nameControl(), index: 0, value: "" },
      {
        ...nameControl(),
        index: 1,
        id: "second",
        name: "second",
        label: "Company",
        value: "",
      },
    ],
  });
  const input = config(source),
    fill = input.hands.fillText;
  input.hands.fillText = async (ref, value) => {
    const result = await fill(ref, value);
    source.controls[1].id = "replacement";
    return result;
  };
  await runApplyAgent(
    input,
    model([
      {
        name: "fill_fields",
        args: {
          fields: [
            { tool: "type", ref: "c0", text: "Robin" },
            { tool: "type", ref: "c1", text: "Employer" },
          ],
        },
      },
      done,
    ]),
  );
  expect(source.controls[1]?.value).toBe("Employer");
});

test("What was sent binds a dialog's fields without including the underlying page's widgets", async () => {
  const source = page({
    controls: [
      {
        ...nameControl(),
        index: 0,
        scopeKey: "search",
        label: "Search",
        value: "Query",
      },
      {
        ...nameControl(),
        index: 1,
        scopeKey: "dialog",
        label: "Applicant",
        value: "Robin",
      },
    ],
    actions: [
      {
        index: 0,
        scopeKey: "dialog",
        label: "Send",
        visible: true,
        disabled: false,
      },
    ],
  });
  const input = config(source);
  input.submitApplication = () =>
    Promise.resolve({ outcome: "outcome_uncertain", content: "Issued send" });
  const result = await runApplyAgent(
    input,
    model([{ name: "submit_application", args: { ref: "a0" } }, done]),
  );
  expect(result.reviewFilled?.map((entry) => entry.label)).toEqual([
    "Applicant",
  ]);
});

test("keeps the send-page answers when the send button is outside the form's scope", async () => {
  const source = page({
    controls: [{ ...nameControl(), formIndex: 0, scopeKey: "r0form0" }],
    actions: [
      {
        index: 0,
        scopeKey: "r0root",
        label: "Submit application",
        visible: true,
        disabled: false,
      },
    ],
  });
  const submitApplication = vi.fn<
    NonNullable<ApplyAgentConfig["submitApplication"]>
  >(() =>
    Promise.resolve({
      outcome: "outcome_uncertain",
      content: "Pressed the button",
    }),
  );
  const result = await runApplyAgent(
    config(source, { submitApplication }),
    model([{ name: "submit_application", args: { ref: "a0" } }, done]),
  );
  expect(submitApplication.mock.calls[0]?.[1]).toMatchObject({
    observation: { answeredFields: ["Full name"] },
    review: {
      reviewFilled: [
        { label: "Full name", answer: { value: "Robin Ashford" } },
      ],
    },
  });
  expect(result.reviewFilled).toHaveLength(1);
  expect(result.reviewObservedFieldKeys).toHaveLength(1);
});

test("a failed batch field does not stop independent fields", async () => {
  const source = page({
    controls: [0, 1, 2].map((index) => ({
      ...nameControl(),
      index,
      value: "",
    })),
  });
  const input = config(source),
    write = input.hands.fillText;
  input.hands.fillText = (ref, value) =>
    ref === "c0"
      ? Promise.reject(new Error("Field request failed"))
      : write(ref, value);
  const result = await runApplyAgent(
    input,
    model([
      {
        name: "fill_fields",
        args: {
          fields: [0, 1, 2].map((index) => ({
            tool: "type",
            ref: `c${index}`,
            text: `Value ${index}`,
          })),
        },
      },
      done,
    ]),
  );
  expect(source.controls.map((entry) => entry.value)).toEqual([
    "",
    "Value 1",
    "Value 2",
  ]);
  expect(result.filled).toHaveLength(2);
});

test.each([
  "prepare_only",
  "confirm_before_submit",
  "autonomous_submit",
] as const)(
  "all modes receive history and instructions for contradictory sends and application email (%s)",
  async (mode) => {
    const input = config(page());
    input.authority.mode = mode;
    input.sources.history = {
      applications: [],
      tracker: [
        {
          source: "tracker",
          jobId: 17,
          title: "Engineer",
          company: "Northwind Tools",
          status: "rejected",
          statusAt: "2026-09-10T10:00:00Z",
          appliedAt: "2026-09-01T10:00:00Z",
          events: [
            {
              id: 31,
              kind: "interview",
              at: "2026-09-02T10:00:00Z",
              title: "Technical interview",
              body: "Met the platform team",
              dueAt: null,
              doneAt: null,
              place: null,
            },
          ],
        },
      ],
    };
    const client = model([done]);
    await runApplyAgent(input, client);
    const request = JSON.stringify(
      vi.mocked(client.chatWithTools).mock.calls[0]?.[0],
    );
    expect(request).toContain("Technical interview");
    expect(request).toContain("Met the platform team");
    expect(request).toContain("tracker");
    expect(request).toContain("31");
    const prompt = createApplySystemPrompt(input);
    expect(prompt).toContain(
      "Missing records do not prove No for specific factual questions",
    );
    expect(prompt).toContain("record uncertain and quote both");
    expect(prompt).toContain("mail client's application Send");
    const outcome = vi
      .mocked(client.chatWithTools)
      .mock.calls[0]?.[1].find(
        (tool) => tool.function.name === "record_send_outcome",
      );
    expect(outcome?.function.description).toContain("Application scheduled");
    expect(outcome?.function.description).toContain("delivery is still pending");
    expect(outcome?.function.description).toContain("scheduled interview");
  },
);

test("22 batch entries return their resulting values before exactly one fresh page", async () => {
  const source = page({
    controls: Array.from({ length: 22 }, (_, index) => ({
      ...nameControl(),
      index,
      label: `Field ${index}`,
      value: "",
    })),
  });
  const input = config(source);
  const client = model([
    {
      name: "fill_fields",
      args: {
        fields: source.controls.map((control) => ({
          tool: "type",
          ref: `c${control.index}`,
          text: `Value ${control.index}`,
        })),
      },
    },
    done,
  ]);
  await runApplyAgent(input, client);
  const messages = vi.mocked(client.chatWithTools).mock.calls[1][0];
  const returned = [...messages]
    .reverse()
    .find((message) => message.role === "tool")!.content;
  for (let index = 0; index < 22; index++)
    expect(returned).toContain(
      `${index + 1}. type c${index}: Field ${index} now holds "Value ${index}"`,
    );
  expect(
    returned.match(/Page: https:\/\/apply.example.test\/form/g),
  ).toHaveLength(1);
  expect(returned.lastIndexOf("22. type")).toBeLessThan(
    returned.indexOf("Page:"),
  );
});

async function requestsOfAnObservingRun(appendOnlyHistory: boolean) {
  let views = 0;
  const source = page();
  const input = config(source);
  // Each look shows a changed page, so every earlier view is superseded.
  input.hands.observe = () => {
    views += 1;
    return Promise.resolve(
      buildApplyFormObservation(
        {
          ...source,
          bodyText: `View ${views}. ${"Role details. ".repeat(900)}`,
        },
        "2026-09-14T10:00:00.000Z",
      ),
    );
  };
  const requests: unknown[][] = [];
  const refresh = appendOnlyHistory
    ? { name: "wait", args: { milliseconds: 1 } }
    : { name: "observe", args: {} };
  const calls = [refresh, refresh, { name: "observe", args: {} }, done];
  const client: LLMClient = {
    chatWithTools: (messages) => {
      requests.push(structuredClone(messages));
      const call = calls[requests.length - 1];
      return Promise.resolve({
        content: "",
        toolCalls: [
          {
            id: `call_${requests.length}`,
            type: "function" as const,
            function: { name: call.name, arguments: JSON.stringify(call.args) },
          },
        ],
        ...(appendOnlyHistory ? { appendOnlyHistory: true } : {}),
      });
    },
  };
  await runApplyAgent(input, client);
  return requests;
}

test("on an append-only route each apply request starts with the previous request word for word", async () => {
  const requests = await requestsOfAnObservingRun(true);
  expect(requests).toHaveLength(4);
  for (let turn = 1; turn < requests.length; turn += 1) {
    const previous = requests[turn - 1];
    const current = requests[turn];
    expect(current.length).toBeGreaterThan(previous.length);
    expect(JSON.stringify(current.slice(0, previous.length))).toBe(
      JSON.stringify(previous),
    );
  }
  const transcript = JSON.stringify(requests.at(-1));
  expect(transcript).not.toContain("Saved-answer changes");
  expect(transcript.match(/Fields:/gu)).toHaveLength(2);
  expect(transcript.match(/Page update:/gu)).toHaveLength(2);
  const lastReceipt = JSON.stringify(requests.at(-1)?.at(-1));
  expect(lastReceipt).toContain("Fields:\\n- c0");
  expect(lastReceipt).toContain("Page text:\\nView 6.");
});

test("append-only history recovery restores a full page when its delta bases move to the archive", async () => {
  const source = page();
  const input = config(source, { modelContextWindowTokens: 40_000 });
  let views = 0;
  input.hands.observe = () => {
    views += 1;
    return Promise.resolve(
      buildApplyFormObservation(
        {
          ...source,
          bodyText: `Current view ${views}`,
        },
        "2026-09-14T10:00:00.000Z",
      ),
    );
  };
  const scripted = model([
    ...Array.from({ length: 5 }, () => ({
      name: "wait",
      args: { milliseconds: 1 },
    })),
    done,
  ]);
  let recovered: { content: string; view: number } | undefined;
  await runApplyAgent(input, {
    async chatWithTools(messages, tools, options) {
      const pageAfterRecovery = messages.find(({ content }) =>
        content.startsWith("Current page after history recovery:"),
      );
      if (pageAfterRecovery && !recovered)
        recovered = { content: pageAfterRecovery.content, view: views };
      const response = await scripted.chatWithTools(messages, tools, options);
      return {
        ...response,
        content: "Recorded observation. ".repeat(1100),
        appendOnlyHistory: true,
      };
    },
  });
  expect(recovered?.content).toContain("Fields:\n- c0 [text] · Full name");
  expect(recovered?.content).toContain(
    `Page text:\nCurrent view ${recovered?.view}`,
  );
});

test("repeated activity keeps each checkpoint and references the exact first detail", () => {
  const detail = "A full past browser observation. ".repeat(10);
  const first = {
    label: "Observation",
    at: "2026-09-14T10:00:00.000Z",
    detail,
  };
  const later = { ...first, label: "Retry", at: "2026-09-14T10:01:00.000Z" };
  expect(modelApplicationActivity([first, later])).toEqual([
    first,
    { ...later, detail: { sameAs: "/earlierActivity/0/detail" } },
  ]);
  expect(later.detail).toBe(detail);
});

test.each(["finish","record_send_outcome"] as const)(
  "%s resolves the original submit tool call to its ledger ID even after another press",
  async (via) => {
    const input = config(page());
    input.authority.mode = "autonomous_submit";
    input.submitApplication = vi.fn(({callId})=>Promise.resolve({
      sendCallId: `ledger-${callId}`, outcome: "outcome_uncertain" as const,
      content: "The site still shows the form.",
    }));
    input.recordSendOutcome = vi.fn(()=>Promise.resolve({recorded:true,content:"Noted"}));
    const report = {sendCallId:"press-b",outcome:"confirmed",evidence:"Receipt for this role."};
    await runApplyAgent(input,model([
      {name:"submit_application",id:"press-a",args:{ref:"a0"}},
      {name:"record_send_outcome",args:{sendCallId:"press-a",outcome:"failed",evidence:"Form validation failed."}},
      {name:"submit_application",id:"press-b",args:{ref:"a0"}},
      ...(via==="finish" ? [{name:"finish",args:{reason:"Application received.",sendOutcome:report}}] :
         [{name:"record_send_outcome",args:report},done]),
    ]));
    expect(vi.mocked(input.recordSendOutcome).mock.calls.map(([call])=>[call.sendCallId,call.outcome])).toEqual([
      ["ledger-press-a","failed"],["ledger-press-b","confirmed"]
    ]);
  },
);

test("an append-only transcript repeats unsettled send facts on fresh form observations and stops once settled", async () => {
  const input = config(page());
  input.authority.mode = "autonomous_submit";
  input.submitApplication = () =>
    Promise.resolve({
      outcome: "outcome_uncertain",
      content: "The form remained open after the press.",
    });
  input.recordSendOutcome = () =>
    Promise.resolve({ recorded: true, content: "Recorded failed" });
  const scripted = model([
    { name: "submit_application", id: "press-1", args: { ref: "a0" } },
    { name: "observe", args: {} },
    {
      name: "record_send_investigation",
      args: {
        checked: ["employer_applied_list"],
        evidence: "Employer applied list does not show this posting.",
      },
    },
    {
      name: "record_send_outcome",
      args: {
        sendCallId: "press-1",
        outcome: "failed",
        evidence: "The form reported an error.",
      },
    },
    { name: "observe", args: {} },
    done,
  ]);
  await runApplyAgent(input, {
    async chatWithTools(messages, tools, options) {
      return {
        ...(await scripted.chatWithTools(messages, tools, options)),
        appendOnlyHistory: true,
      };
    },
  });
  const latest = vi.mocked(scripted.chatWithTools).mock.calls.at(-1)?.[0] ?? [];
  const receipts = latest
    .filter((message) => message.role === "tool")
    .map((message) => String(message.content));
  expect(receipts[0]).toContain("sendCallId=press-1");
  // Fresh observation of the form while unsettled repeats the unsettled-send fact.
  expect(receipts[1]).toContain("Send ledger:");
  expect(receipts[1]).toContain("sendCallId=press-1");
  // Non-form tool calls without a ledger state change do not repeat it.
  expect(receipts[2]).not.toContain("Send ledger:");
  expect(receipts[3]).toContain(
    "all previously listed sends now have a recorded outcome",
  );
  // Once settled, later form observations stop repeating send-ledger reminders.
  expect(receipts[4]).not.toContain("Send ledger:");
});

test("the opening has the refreshed saved answers once and changes append only the changed records", async () => {
  const input = config(page());
  const answer = (id: string, value: string) =>
    CandidateReusableAnswerSchema.parse({
      id,
      label: id,
      question: id,
      answer: value,
    });
  const original = answer("start-date", "Original date");
  const refreshed = answer(original.id, "Previously saved date");
  const changed = answer(original.id, "Newly saved date");
  const unchanged = answer("notice-period", "A unique unchanged answer");
  input.sources.reusableAnswers = [original, unchanged];
  input.readReusableAnswers = vi
    .fn()
    .mockResolvedValueOnce([refreshed, unchanged])
    .mockResolvedValueOnce([changed, unchanged])
    .mockResolvedValue([changed, unchanged]);
  const scripted = model([
    { name: "observe", args: {} },
    { name: "observe", args: {} },
    done,
  ]);
  const turns: string[][] = [];
  await runApplyAgent(input, {
    async chatWithTools(messages, tools, options) {
      turns.push(messages.map(({ content }) => String(content)));
      expect(options?.stableLeadBreakpoints).toEqual([
        messages[1]?.content,
        messages[2]?.content,
      ]);
      return {
        ...(await scripted.chatWithTools(messages, tools, options)),
        appendOnlyHistory: true,
      };
    },
  });
  expect(turns).toHaveLength(3);
  expect(turns[0].join("\n")).not.toContain("Original date");
  expect(turns[0].join("\n").split("Previously saved date")).toHaveLength(2);
  expect(turns[0].join("\n")).not.toContain("Saved-answer changes");
  const update = turns[1].at(-1)!;
  expect(update).toContain("Saved-answer changes");
  expect(update).toContain("Newly saved date");
  expect(update).not.toContain("A unique unchanged answer");
  expect(turns[2].slice(0, turns[1].length)).toEqual(turns[1]);
  expect(
    turns[2].filter((text) => text.includes("Saved-answer changes")),
  ).toHaveLength(1);
});

test("an edited answer can disappear and return during Apply without resurrecting the opening value", async () => {
  const input = config(page());
  const answer = (value: string) =>
    CandidateReusableAnswerSchema.parse({
      id: "notice",
      label: "Notice",
      question: "Notice period",
      answer: value,
    });
  const first = answer("Initial notice");
  const edited = answer("Updated notice");
  input.sources.reusableAnswers = [first];
  input.readReusableAnswers = vi
    .fn()
    .mockResolvedValueOnce([first])
    .mockResolvedValueOnce([edited])
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([])
    .mockResolvedValue([edited]);
  const scripted = model([
    { name: "observe", args: {} },
    { name: "observe", args: {} },
    {
      name: "type",
      args: {
        ref: "c0",
        text: "A new value",
        storedFactId: "answerLibrary.notice",
      },
    },
    { name: "observe", args: {} },
    done,
  ]);
  const turns: string[][] = [];
  const result = await runApplyAgent(input, {
    async chatWithTools(messages, tools, options) {
      turns.push(messages.map(({ content }) => String(content)));
      return {
        ...(await scripted.chatWithTools(messages, tools, options)),
        appendOnlyHistory: true,
      };
    },
  });
  expect(turns[1]?.at(-1)).toContain("Updated notice");
  const removal = turns[2]?.at(-1);
  expect(removal).toContain("Saved answers removed");
  expect(removal).toContain("answerLibrary.notice");
  expect(removal).not.toContain("Initial notice");
  expect(removal).not.toContain("Updated notice");
  expect(turns[3]?.filter((text) => text === removal)).toHaveLength(1);
  expect(result.filled[0]?.answer.sourceKind).not.toBe("answer_library");
  expect(result.filled[0]?.answer.value).toBe("A new value");
  expect(turns[4]?.at(-1)).toContain("Updated notice");
});

test("different postings and retained attempts share a profile cache prefix", async () => {
  const first = config(page());
  const retry = config(page());
  retry.application.continuation = { sourceUrls: [] };
  const otherPosting = config(page({ title: "A different page" }));
  otherPosting.sources.posting = {
    ...first.sources.posting,
    title: "Different role",
  };
  otherPosting.sources.reusableAnswers = [
    CandidateReusableAnswerSchema.parse({
      id: "general_notice",
      label: "Notice period",
      question: "What is your notice period?",
      answer: "Two weeks",
    }),
  ];
  const run = async (input: ApplyAgentConfig) => {
    const scripted = model([done]);
    await runApplyAgent(input, scripted);
    return vi.mocked(scripted.chatWithTools).mock.calls[0];
  };
  const [initialMessages, , initialOptions] = await run(first);
  const [retryMessages, , retryOptions] = await run(retry);
  const [otherMessages, , otherOptions] = await run(otherPosting);
  expect(initialOptions?.conversationKey).toBe("apply:candidate_test");
  expect(retryOptions?.conversationKey).toBe(initialOptions?.conversationKey);
  expect(otherOptions?.conversationKey).toBe(initialOptions?.conversationKey);
  expect(retryMessages.slice(0, 4)).toEqual(initialMessages.slice(0, 4));
  expect(otherMessages.slice(0, 2)).toEqual(initialMessages.slice(0, 2));
  expect(otherMessages[2]?.content).toContain("Two weeks");
  // Static Apply guidance and browser sign-in session facts stay ahead of
  // per-job facts so batch applications reuse the full shared prefix cache.
  expect(otherMessages.slice(3, 5)).toEqual(initialMessages.slice(2, 4));
  expect(String(otherMessages[3]?.content)).toContain(
    "The page view already lists every visible control",
  );
  expect(String(otherMessages[3]?.content)).not.toContain("Different role");
  expect(String(otherMessages[3]?.content)).not.toContain("Current local time");
  expect(JSON.stringify(retryMessages.slice(4))).toContain(
    "The exact live form is already open",
  );
  expect(JSON.stringify(otherMessages.slice(5))).toContain("Different role");
  expect(otherOptions?.stableLeadBreakpoints).toEqual([
    otherMessages[1]?.content,
    otherMessages[2]?.content,
  ]);
});

test("elsewhere superseded page views still fold to receipts", async () => {
  const requests = await requestsOfAnObservingRun(false);
  expect(JSON.stringify(requests.at(-1))).toContain("read_context_history");
});

test("reports a validation exception before Send as a preparation failure", async () => {
  const input = config(page(), {
    submitApplication: () => {
      z.object({ applicationRecordId: z.string() }).parse({});
      throw new Error("Unreachable");
    },
  });
  const client = model([
    { name: "submit_application", args: { ref: "a0" } },
    done,
  ]);
  const result = await runApplyAgent(input, client);
  const messages = JSON.stringify(
    vi.mocked(client.chatWithTools).mock.calls.at(-1)?.[0],
  );
  expect(messages).toContain("application_send_preparation");
  expect(messages).toContain('\\"browserPressIssued\\":false');
  expect(messages).toContain("applicationRecordId:");
  expect(messages).not.toContain("([)");
  expect(result.pauses).toEqual([]);
});

test.each(["bound page identity", "legacy page URL"])(
  "restores a waiting send from its %s before the first model turn",
  async (binding) => {
    const origin = "https://apply.example.test";
    const pageUrl = origin + "/verify";
    const source = page({
      url: pageUrl + "?request=synthetic",
      controls: [
        {
          ...nameControl(),
          id: "code",
          name: "code",
          label: "Verification code",
          value: "",
          autocomplete: "one-time-code",
          formIndex: 0,
          scopeKey: "r0form0",
        },
      ],
      actions: [
        {
          index: 0,
          label: "Verify",
          visible: true,
          disabled: false,
          formIndex: 0,
        },
      ],
    });
    const submitApplication =
      vi.fn<NonNullable<ApplyAgentConfig["submitApplication"]>>();
    const saveSendObservation =
      vi.fn<NonNullable<ApplyAgentConfig["saveSendObservation"]>>();
    const prior = {
      sendCallId: "waiting-from-previous-attempt",
      pressedAt: "2026-09-14T10:00:00.000Z",
      ...(binding === "bound page identity"
        ? {
            verificationForm: {
              origin,
              pathDigest: createHash("sha256").update("/verify").digest("hex"),
            },
          }
        : { pageUrl }),
    };
    const input = config(source, {
      priorWaitingSend: prior,
      submitApplication,
      saveSendObservation,
      recordSendOutcome: () =>
        Promise.resolve({ recorded: true, content: "Recorded" }),
    });
    input.hands.clickElement = vi.fn<ApplyPageHands["clickElement"]>(() => {
      source.actions = [];
      source.controls = [];
      source.headings = [{ level: 1, text: "Application received" }];
      return Promise.resolve({ ok: true, observedValue: "clicked" });
    });
    const client = model([
      { name: "type", args: { ref: "c0", text: "123456" } },
      {
        name: "submit_application",
        id: "verification-press",
        args: { ref: "a0" },
      },
      {
        name: "submit_application",
        id: "verification-press",
        args: { ref: "a0" },
      },
      {
        name: "record_send_outcome",
        args: {
          sendCallId: prior.sendCallId,
          outcome: "confirmed",
          evidence: "Application received",
        },
      },
      done,
    ]);
    expect((await runApplyAgent(input, client)).outcome).toBe("submitted");
    expect(
      JSON.stringify(vi.mocked(client.chatWithTools).mock.calls[0]?.[0]),
    ).toContain(
      `sendCallId=${prior.sendCallId} is waiting for verification on ${pageUrl}`,
    );
    expect(submitApplication).not.toHaveBeenCalled();
    expect(input.hands.clickElement).toHaveBeenCalledWith("a0", {
      applicationSend: true,
    });
    expect(input.hands.clickElement).toHaveBeenCalledOnce();
    expect(saveSendObservation).toHaveBeenCalledWith(
      prior.sendCallId,
      expect.objectContaining({
        tool: "submit_application",
        headings: ["Application received"],
      }),
    );
  },
);

test("records a waiting send and its redrawn verification press under the same call ID", async () => {
  const source = page();
  const saveSendObservation =
    vi.fn<NonNullable<ApplyAgentConfig["saveSendObservation"]>>();
  const request = {
    method: "POST",
    host: "apply.example.test",
    path: "/candidates",
    status: 422,
    responseText:
      '{"message":"Already applied to other roles","token":"private-token","password":"private-password"}',
    failure: null,
    finalSubmit: false,
  };
  const submitApplication = vi.fn<
    NonNullable<ApplyAgentConfig["submitApplication"]>
  >(() => {
    source.actions[0].ref = "a4";
    source.headings = [{ level: 1, text: "Verify the application" }];
    return Promise.resolve({
      sendCallId: "first-send",
      outcome: "outcome_uncertain" as const,
      content: "The click ran.",
      requestsAfterClick: [{ ...request, host: "captcha.example.test" }],
    });
  });
  const input = config(source, {
    saveSendObservation,
    submitApplication,
    recordSendOutcome: ({ sendCallId }) =>
      Promise.resolve({ recorded: true, sendCallId, content: "Recorded" }),
  });
  input.hands.clickElement = vi.fn<ApplyPageHands["clickElement"]>(() => {
    source.actions = [];
    source.headings = [{ level: 1, text: "Something went wrong" }];
    const at = { origin: "https://apply.example.test", safePath: "/form" };
    return Promise.resolve({
      ok: true as const,
      observedValue: "clicked",
      clickFacts: {
        pageBefore: at,
        pageAfter: at,
        urlChanged: false,
        requestsAfterClick: [request],
      },
    });
  });

  await runApplyAgent(
    input,
    model([
      { name: "submit_application", id: "first-send", args: { ref: "a0" } },
      {
        name: "record_send_outcome",
        args: {
          sendCallId: "first-send",
          outcome: "waiting",
          evidence: "The page asks to verify the application.",
        },
      },
      { name: "click", args: { ref: "a4" } },
      done,
    ]),
  );
  expect(submitApplication).toHaveBeenCalledOnce();
  expect(input.hands.clickElement).toHaveBeenCalledWith("a4", {
    applicationSend: true,
  });
  expect(saveSendObservation.mock.calls).toEqual([
    [
      "first-send",
      {
        tool: "submit_application",
        requests: [],
        headings: ["Verify the application"],
        sendControlPresent: true,
        observedAt: expect.any(String) as unknown,
        pageUrl: "https://apply.example.test/form",
        title: "Apply",
        pageText: "Apply for the role",
      },
    ],
    [
      "first-send",
      {
        tool: "click",
        requests: [
          {
            ...request,
            responseText:
              '{"message":"Already applied to other roles","token":"[secret omitted]","password":"[secret omitted]"}',
          },
        ],
        headings: ["Something went wrong"],
        sendControlPresent: false,
        observedAt: expect.any(String) as unknown,
        pageUrl: "https://apply.example.test/form",
        title: "Apply",
        pageText: "Apply for the role",
      },
    ],
  ]);
});

// The owner: "our agent can try to see from final screen if it says thank you
// or whatever and verify on its own". The model decides from the page; Nestor
// keeps each page it read after the send so a restart or a receipt check sees
// what the site said. No mail is involved in any of these.
describe("employer page evidence after a send", () => {
  const sendHarness = (sendCallId: string, afterPress: () => void) => {
    const source = page();
    const saveSendObservation =
      vi.fn<NonNullable<ApplyAgentConfig["saveSendObservation"]>>();
    const submitApplication = vi.fn<
      NonNullable<ApplyAgentConfig["submitApplication"]>
    >(() => {
      afterPress();
      return Promise.resolve({
        sendCallId,
        outcome: "outcome_uncertain" as const,
        content: "The click ran.",
      });
    });
    const recordSendOutcome = vi.fn<
      NonNullable<ApplyAgentConfig["recordSendOutcome"]>
    >(({ sendCallId: id }) =>
      Promise.resolve({ recorded: true, sendCallId: id, content: "Recorded" }),
    );
    const input = config(source, {
      submitApplication,
      saveSendObservation,
      recordSendOutcome,
    });
    input.authority.mode = "autonomous_submit";
    const pages = () =>
      saveSendObservation.mock.calls.map(([id, facts]) => ({
        id,
        tool: facts.tool,
        pageUrl: facts.pageUrl,
        pageText: facts.pageText,
        ...(facts.validationErrors
          ? { validationErrors: facts.validationErrors }
          : {}),
        ...(facts.otherTab ? { otherTab: facts.otherTab } : {}),
      }));
    return {
      source,
      input,
      submitApplication,
      recordSendOutcome,
      saveSendObservation,
      pages,
    };
  };

  test("explicit success after a delayed redirect: the later thank-you page is kept with the send", async () => {
    const h = sendHarness("delayed-send", () => {
      h.source.actions = [];
      h.source.controls = [];
      h.source.headings = [{ level: 1, text: "Submitting your application" }];
      h.source.bodyText =
        "Submitting your application… Please do not close this page.";
    });
    h.input.hands.wait = vi.fn<ApplyPageHands["wait"]>(() => {
      h.source.url = "https://apply.example.test/thank-you";
      h.source.headings = [{ level: 1, text: "Thank you for applying" }];
      h.source.bodyText =
        "Thank you for applying. We received your application for Senior Engineer.";
      return Promise.resolve();
    });
    const result = await runApplyAgent(
      h.input,
      model([
        { name: "submit_application", id: "delayed-send", args: { ref: "a0" } },
        { name: "wait", args: { milliseconds: 5000 } },
        // An unchanged page is not stored twice.
        { name: "observe", args: {} },
        {
          name: "finish",
          args: {
            reason: "The site confirmed the application.",
            sendOutcome: {
              outcome: "confirmed",
              evidence:
                "Thank you for applying. We received your application for Senior Engineer.",
            },
          },
        },
      ]),
    );
    expect(result.outcome).toBe("submitted");
    expect(h.submitApplication).toHaveBeenCalledOnce();
    expect(h.pages()).toEqual([
      {
        id: "delayed-send",
        tool: "submit_application",
        pageUrl: "https://apply.example.test/form",
        pageText: "Submitting your application… Please do not close this page.",
      },
      {
        id: "delayed-send",
        tool: "observe",
        pageUrl: "https://apply.example.test/thank-you",
        pageText:
          "Thank you for applying. We received your application for Senior Engineer.",
      },
    ]);
    expect(h.recordSendOutcome).toHaveBeenCalledWith(
      expect.objectContaining({
        sendCallId: "delayed-send",
        outcome: "confirmed",
      }),
    );
  });

  test("still processing: the model records uncertain, the processing page is kept once and nothing is sent again", async () => {
    const h = sendHarness("processing-send", () => {
      h.source.actions = [];
      h.source.controls = [];
      h.source.headings = [{ level: 1, text: "Processing" }];
      h.source.bodyText =
        "Your application is being processed. This can take a few minutes.";
    });
    const result = await runApplyAgent(
      h.input,
      model([
        {
          name: "submit_application",
          id: "processing-send",
          args: { ref: "a0" },
        },
        { name: "wait", args: { milliseconds: 20000 } },
        {
          name: "record_send_outcome",
          args: {
            sendCallId: "processing-send",
            outcome: "uncertain",
            evidence:
              "The page still says the application is being processed; no receipt yet.",
          },
        },
        done,
      ]),
    );
    expect(result.outcome).toBe("uncertain");
    expect(h.submitApplication).toHaveBeenCalledOnce();
    expect(h.pages()).toEqual([
      {
        id: "processing-send",
        tool: "submit_application",
        pageUrl: "https://apply.example.test/form",
        pageText:
          "Your application is being processed. This can take a few minutes.",
      },
    ]);
    expect(h.recordSendOutcome).toHaveBeenCalledWith(
      expect.objectContaining({
        sendCallId: "processing-send",
        outcome: "uncertain",
      }),
    );
  });

  test("explicit failure: the site's error and the still-present form are kept with the send", async () => {
    const h = sendHarness("rejected-send", () => {
      h.source.validationErrors = ["Phone number is invalid"];
      h.source.bodyText = "Apply for the role\nPhone number is invalid";
    });
    await runApplyAgent(
      h.input,
      model([
        { name: "submit_application", id: "rejected-send", args: { ref: "a0" } },
        {
          name: "record_send_outcome",
          args: {
            sendCallId: "rejected-send",
            outcome: "failed",
            evidence: "The form shows 'Phone number is invalid' and stayed open.",
          },
        },
        done,
      ]),
    );
    expect(h.pages()).toEqual([
      {
        id: "rejected-send",
        tool: "submit_application",
        pageUrl: "https://apply.example.test/form",
        pageText: "Apply for the role\nPhone number is invalid",
        validationErrors: ["Phone number is invalid"],
      },
    ]);
    expect(h.saveSendObservation.mock.calls[0]?.[1].sendControlPresent).toBe(
      true,
    );
    expect(h.recordSendOutcome).toHaveBeenCalledWith(
      expect.objectContaining({ sendCallId: "rejected-send", outcome: "failed" }),
    );
  });

  test("Wellfound-style follow-up: the model skips the optional step and the page behind it is kept, with no second send", async () => {
    const h = sendHarness("easy-apply", () => {
      h.source.controls = [];
      h.source.headings = [{ level: 2, text: "Application scheduled" }];
      h.source.bodyText =
        "Your application to Acme is scheduled to send in 5 minutes. Undo\nWant to stand out? Add a short intro video. Skip";
      h.source.actions = [
        { index: 1, label: "Undo", visible: true, disabled: false },
        { index: 2, label: "Skip", visible: true, disabled: false },
      ];
    });
    h.input.hands.clickElement = vi.fn<ApplyPageHands["clickElement"]>(
      (ref) => {
        expect(ref).toBe("a2");
        h.source.actions = [];
        h.source.headings = [{ level: 1, text: "Applied" }];
        h.source.bodyText =
          "Applied to Acme · Senior Engineer on Dec 16. Browse similar jobs";
        return Promise.resolve({ ok: true, observedValue: "clicked" });
      },
    );
    const result = await runApplyAgent(
      h.input,
      model([
        { name: "submit_application", id: "easy-apply", args: { ref: "a0" } },
        { name: "click", args: { ref: "a2" } },
        {
          name: "finish",
          args: {
            reason: "Acme's page lists the application as applied.",
            sendOutcome: {
              sendCallId: "easy-apply",
              outcome: "confirmed",
              evidence: "Applied to Acme · Senior Engineer on Dec 16.",
            },
          },
        },
      ]),
    );
    expect(result.outcome).toBe("submitted");
    expect(h.submitApplication).toHaveBeenCalledOnce();
    expect(h.input.hands.clickElement).toHaveBeenCalledOnce();
    expect(h.pages()).toEqual([
      {
        id: "easy-apply",
        tool: "submit_application",
        pageUrl: "https://apply.example.test/form",
        pageText:
          "Your application to Acme is scheduled to send in 5 minutes. Undo\nWant to stand out? Add a short intro video. Skip",
      },
      {
        id: "easy-apply",
        tool: "observe",
        pageUrl: "https://apply.example.test/form",
        pageText:
          "Applied to Acme · Senior Engineer on Dec 16. Browse similar jobs",
      },
    ]);
  });

  test("a confirmation the press opened in another tab is kept; a mailbox tab never is", async () => {
    const formUrl = "https://apply.example.test/form";
    const popupUrl = "https://apply.example.test/confirmation";
    const popup = {
      url: popupUrl,
      headings: [{ level: 1, text: "Application received" }],
      bodyText: "Application received. Your reference is AB-123.",
      tabs: [
        { id: "main", url: formUrl, title: "Apply", active: false, primary: true },
        {
          id: "popup",
          url: popupUrl,
          title: "Confirmation",
          active: true,
          primary: false,
        },
      ],
    };
    const h = sendHarness("popup-send", () => Object.assign(h.source, popup));
    let waits = 0;
    h.input.hands.wait = vi.fn<ApplyPageHands["wait"]>(() => {
      waits += 1;
      if (waits === 1)
        Object.assign(h.source, {
          url: "https://mail.google.com/mail/u/0/#inbox",
          headings: [{ level: 1, text: "Inbox" }],
          bodyText: "Inbox private message from a friend",
          tabs: [
            { ...popup.tabs[0] },
            { ...popup.tabs[1], active: false },
            {
              id: "mail",
              url: "https://mail.google.com/mail/u/0/#inbox",
              title: "Inbox",
              active: true,
              primary: false,
            },
          ],
        });
      else Object.assign(h.source, popup);
      return Promise.resolve();
    });
    await runApplyAgent(
      h.input,
      model([
        { name: "submit_application", id: "popup-send", args: { ref: "a0" } },
        { name: "wait", args: { milliseconds: 1000 } },
        { name: "wait", args: { milliseconds: 1000 } },
        {
          name: "finish",
          args: {
            reason: "The confirmation tab shows the application was received.",
            sendOutcome: {
              outcome: "confirmed",
              evidence: "Application received. Your reference is AB-123.",
            },
          },
        },
      ]),
    );
    expect(h.submitApplication).toHaveBeenCalledOnce();
    expect(h.pages()).toEqual([
      {
        id: "popup-send",
        tool: "submit_application",
        pageUrl: popupUrl,
        pageText: "Application received. Your reference is AB-123.",
        otherTab: true,
      },
    ]);
    expect(h.saveSendObservation.mock.calls[0]?.[1].sendControlPresent).toBe(
      null,
    );
    expect(JSON.stringify(h.saveSendObservation.mock.calls)).not.toMatch(
      /mail\.google|private message/u,
    );
  });

  test("after a restart the model reads the kept page text of an uncertain send", async () => {
    const input = config(page(), {
      uncertainSendObservations: [
        {
          sendCallId: "earlier-send",
          observation: {
            pageUrl: "https://apply.example.test/form",
            headings: ["Apply"],
            step: { label: null, index: null, total: null },
            answeredFields: ["Full name"],
            missingRequiredFields: [],
            invalidFields: [],
          },
          afterPress: [
            {
              tool: "observe",
              requests: [],
              headings: ["Processing"],
              sendControlPresent: false,
              observedAt: "2026-09-14T10:01:00.000Z",
              pageUrl: "https://apply.example.test/status",
              title: "Status",
              pageText:
                "Your application is being processed. Check back in a few minutes.",
            },
          ],
        },
      ],
    });
    const client = model([done]);
    await runApplyAgent(input, client);
    const opening = (vi.mocked(client.chatWithTools).mock.calls[0]?.[0] ?? [])
      .map((message) => String(message.content ?? ""))
      .join("\n");
    expect(opening).toContain(
      "Your application is being processed. Check back in a few minutes.",
    );
    expect(opening).toContain("Its entries with a pageUrl also keep");
  });
});

test.each([
  ["click", "uncertain", "https://apply.example.test"],
  ["submit_application", "uncertain", "https://apply.example.test"],
  ["submit_application", "waiting", "https://verify.example.test"],
] as const)(
  "a %s on an emailed-code form continues a send recorded as %s",
  async (tool, outcome, verificationOrigin) => {
    const source = page();
    const submitApplication = vi.fn<
      NonNullable<ApplyAgentConfig["submitApplication"]>
    >(() => {
      source.url = verificationOrigin + "/verify";
      source.actions = [
        {
          index: 0,
          ref: "a4",
          label: "Verify and submit",
          visible: true,
          disabled: false,
          formIndex: 1,
        },
      ];
      source.controls = [
        {
          ...nameControl(),
          label: "Verification code",
          autocomplete: "one-time-code",
          value: "",
          formIndex: 1,
          scopeKey: "r0form1",
        },
      ];
      return Promise.resolve({
        sendCallId: "original-send",
        outcome: "outcome_uncertain",
        content: "The click ran.",
      });
    });
    const saveSendObservation =
      vi.fn<NonNullable<ApplyAgentConfig["saveSendObservation"]>>();
    const recordSendOutcome = vi.fn<
      NonNullable<ApplyAgentConfig["recordSendOutcome"]>
    >(({ sendCallId }) =>
      Promise.resolve({ recorded: true, sendCallId, content: "Recorded" }),
    );
    const input = config(source, {
      submitApplication,
      saveSendObservation,
      recordSendOutcome,
    });
    input.hands.clickElement = vi.fn<ApplyPageHands["clickElement"]>(() => {
      source.actions = [];
      source.controls = [];
      source.headings = [{ level: 1, text: "Application received" }];
      return Promise.resolve({ ok: true, observedValue: "clicked" });
    });
    const verify = {
      name: tool,
      id: "verification-press",
      args: { ref: "a4" },
    };
    const result = await runApplyAgent(
      input,
      model([
        {
          name: "submit_application",
          id: "original-send",
          args: { ref: "a0" },
        },
        {
          name: "record_send_outcome",
          args: {
            sendCallId: "original-send",
            outcome,
            evidence: "The form has not shown a receipt.",
          },
        },
        { name: "type", args: { ref: "c0", text: "123456" } },
        verify,
        verify,
        {
          name: "record_send_outcome",
          args: {
            sendCallId: "original-send",
            outcome: "confirmed",
            evidence: "Application received",
          },
        },
        done,
      ]),
    );
    expect(result.outcome).toBe("submitted");
    expect(submitApplication).toHaveBeenCalledOnce();
    if (outcome === "waiting")
      expect(recordSendOutcome).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          sendCallId: "original-send",
          verificationForm: {
            origin: verificationOrigin,
            pathDigest: createHash("sha256").update("/verify").digest("hex"),
          },
        }),
      );
    expect(input.hands.clickElement).toHaveBeenCalledExactlyOnceWith("a4", {
      applicationSend: true,
    });
    expect(saveSendObservation).toHaveBeenCalledTimes(2);
    expect(saveSendObservation).toHaveBeenLastCalledWith(
      "original-send",
      expect.objectContaining({
        tool,
        headings: ["Application received"],
      }),
    );
    expect(recordSendOutcome).toHaveBeenLastCalledWith(
      expect.objectContaining({
        sendCallId: "original-send",
        outcome: "confirmed",
      }),
    );
  },
);

test.each([false, true])(
  "shows a delayed response once and clears pending facts when the send resolves (append only: %s)",
  async (appendOnlyHistory) => {
    const source = page();
    const request = {
      method: "POST",
      host: "apply.example.test",
      path: "/candidates",
      status: 422,
      responseText:
        '{"message":"Location is required","token":"private-response"}',
      failure: null,
      finalSubmit: false,
    };
    const queue: Array<typeof request> = [];
    const stop = vi.fn();
    const saveSendObservation =
      vi.fn<NonNullable<ApplyAgentConfig["saveSendObservation"]>>();
    const input = config(source, {
      saveSendObservation,
      submitApplication: () => {
        source.actions.push({
          index: 1,
          label: "Verify",
          visible: true,
          disabled: false,
        });
        return Promise.resolve({
          sendCallId: "durable-id",
          outcome: "outcome_uncertain",
          content: "The press opened verification.",
        });
      },
      recordSendOutcome: ({ sendCallId, outcome }) => {
        if (outcome === "failed")
          queue.push({
            ...request,
            responseText: "Response drained at resolution",
          });
        return Promise.resolve({
          recorded: true,
          sendCallId,
          content: "Recorded",
        });
      },
    });
    const watch = vi.fn<NonNullable<ApplyPageHands["watchFormMutations"]>>(
      () => ({ stop, flush: () => Promise.resolve(queue.splice(0)) }),
    );
    input.hands.watchFormMutations = watch;
    input.hands.clickElement = (ref) => {
      expect(ref).toBe("a1");
      expect(stop).not.toHaveBeenCalled();
      expect(watch.mock.calls[0]?.[1]()).toBe(true);
      queue.push(request);
      return Promise.resolve({ ok: true, observedValue: "clicked" });
    };
    const client = model([
      { name: "submit_application", id: "tool-id", args: { ref: "a0" } },
      {
        name: "record_send_outcome",
        args: {
          sendCallId: "durable-id",
          outcome: "waiting",
          evidence: "Verification is open",
        },
      },
      { name: "click", args: { ref: "a1" } },
      { name: "observe", args: {} },
      {
        name: "record_send_outcome",
        args: {
          sendCallId: "durable-id",
          outcome: "failed",
          evidence: "Location is required",
        },
      },
      done,
    ]);
    const chat = vi.mocked(client.chatWithTools);
    const respond = chat.getMockImplementation()!;
    chat.mockImplementation(async (...args) => ({
      ...(await respond(...args)),
      appendOnlyHistory,
    }));
    await runApplyAgent(input, client);
    expect(watch).toHaveBeenCalledWith(
      "https://apply.example.test",
      expect.any(Function),
      expect.any(Function),
    );
    expect(saveSendObservation).toHaveBeenCalledWith("durable-id", {
      tool: "submit_application",
      headings: null,
      sendControlPresent: null,
      requests: [
        {
          ...request,
          responseText:
            '{"message":"Location is required","token":"[secret omitted]"}',
        },
      ],
    });
    const postVerification = JSON.stringify(
      vi.mocked(client.chatWithTools).mock.calls[3]?.[0],
    );
    expect(postVerification).toContain(
      "responses observed after the press window for sendCallId=durable-id",
    );
    expect(postVerification).toContain("Location is required");
    expect(postVerification).not.toContain("private-response");
    expect(saveSendObservation).toHaveBeenLastCalledWith(
      "durable-id",
      expect.objectContaining({
        requests: [
          { ...request, responseText: "Response drained at resolution" },
        ],
      }),
    );
    const toolResults = chat.mock.calls
      .at(-1)![0]
      .filter(({ role }) => role === "tool");
    expect(
      toolResults
        .filter(({ content }) =>
          content?.includes(
            "responses observed after the press window for sendCallId=durable-id",
          ),
        )
        .map((message) => message.role === "tool" && message.toolCallId),
    ).toEqual(["call_3"]);
    expect(JSON.stringify(toolResults)).not.toContain(
      "Response drained at resolution",
    );
    expect(stop).toHaveBeenCalledOnce();
  },
);

test("retains a no-receipt mailbox check and emits only safe progress while the tab is private", async () => {
  const source = page();
  const resumeForm = { ...source };
  const formTab = {
    id: "form",
    url: source.url!,
    title: "Apply",
    active: true,
    primary: true,
  };
  source.tabs = [formTab];
  const privateUrl =
    "https://mail.example.test/search?query=private-mailbox-query";
  const saveAttemptProgress =
    vi.fn<(progress: ApplicationAttemptProgress) => void>();
  const input = config(source, { saveAttemptProgress });
  input.hands.openTab = (url) => {
    Object.assign(source, {
      url,
      bodyText:
        "No matches for private-mailbox-query. Example subject: your code is 135791.",
      controls: [],
      tabs: [
        { ...formTab, active: false },
        { id: "tab1", url, title: "Mailbox", active: true, primary: false },
      ],
    });
    return Promise.resolve({ ok: true, url });
  };
  input.hands.closeAuxiliaryTabs = () => {
    Object.assign(source, resumeForm, { tabs: [formTab] });
    return Promise.resolve();
  };
  const dir = mkdtempSync(join(tmpdir(), "nestor-private-apply-"));
  const previous = process.env.NESTOR_RUN_TRACE_DIR;
  process.env.NESTOR_RUN_TRACE_DIR = dir;
  try {
    await runApplyAgent(
      input,
      model([
        { name: "open_tab", args: { url: privateUrl } },
        { name: "observe", args: {} },
        {
          name: "record_send_investigation",
          args: { channel: "mailbox", result: "no_receipt_observed" },
        },
        done,
      ]),
    );
    expect(saveAttemptProgress).toHaveBeenLastCalledWith(
      expect.objectContaining({
        pageUrl: formTab.url,
        filledValues: [{ field: "Full name", value: "Robin Ashford" }],
        investigations: [
          { channel: "auxiliary_tab", result: "visited" },
          { channel: "mailbox", result: "no_receipt_observed" },
        ],
      }),
    );
    const trace = readdirSync(dir)
      .filter((name) => name.endsWith(".jsonl"))
      .map((name) => readFileSync(join(dir, name), "utf8"))
      .join("");
    for (const saved of [
      trace,
      JSON.stringify(saveAttemptProgress.mock.calls),
    ]) {
      expect(saved).not.toMatch(
        /private-mailbox-query|mail\.example\.test|135791/u,
      );
    }
    const progress = trace
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter(({ event }) => event === "private_tool_progress");
    expect(progress).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: "open_tab",
          phase: "finish",
          tabId: "tab1",
        }),
        expect.objectContaining({
          name: "observe",
          phase: "start",
          tabId: "tab1",
        }),
        expect.objectContaining({
          name: "observe",
          phase: "finish",
          tabId: "tab1",
        }),
      ]),
    );
  } finally {
    if (previous === undefined) delete process.env.NESTOR_RUN_TRACE_DIR;
    else process.env.NESTOR_RUN_TRACE_DIR = previous;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("reconciles one observed control as its placeholder changes to a selected value", async () => {
  const picker: RawApplyControl = {
    ...nameControl(),
    ref: "c0",
    id: "residency",
    name: "residency",
    inputType: "",
    tagName: "select",
    label: "",
    placeholder: "Choose residence",
    value: "de",
    selectedOptionLabel: "Germany",
    options: ["Germany", "Kosovo"],
  };
  const source = page({ controls: [picker] });
  const input = config(source);
  input.hands.clickElement = () => {
    picker.ref = "c2";
    picker.placeholder = "Current residence";
    picker.selectedOptionLabel = "Kosovo";
    picker.value = "xk";
    return Promise.resolve({ ok: true, observedValue: "clicked" });
  };
  const result = await runApplyAgent(
    input,
    model([{ name: "click", args: { ref: "a0" } }, done]),
  );
  expect(result.reviewFilled).toHaveLength(1);
  expect(result.reviewFilled?.[0]).toMatchObject({
    label: "Current residence",
    answer: {
      sourceKind: "observed",
      sourceId: "observed.c2",
      value: "Kosovo",
    },
  });
});

test("keeps only the latest review entry for redrawn radio groups and file controls", async () => {
  const radios = ["Immediately", "Later"].map(
    (label, index): RawApplyControl => ({
      ...nameControl(),
      index,
      inputType: "radio",
      id: `start-${index}`,
      name: "start",
      label,
      value: label,
      groupLabel: "When can you start?",
      checked: index === 0,
      choiceGroupKey: "group:initial",
    }),
  );
  const file: RawApplyControl = {
    ...nameControl(),
    index: 2,
    inputType: "file",
    id: "resume-old",
    name: "resume",
    label: "Upload file",
    value: "",
  };
  const source = page({ controls: [...radios, file] });
  const input = config(source);
  input.sources.documents = ["first", "second"].map((id) => ({
    id,
    fileName: `${id}.pdf`,
    label: "Resume",
    kind: "resume",
    mimeType: "application/pdf",
    loadBytes: () => Promise.resolve(new Uint8Array([1])),
  }));
  input.hands.clickElement = () => {
    source.controls = [
      ...radios.map((radio, index) => ({
        ...radio,
        index: 3 + index,
        checked: index === 1,
        groupLabel: "When can you start? *",
        choiceGroupKey: "group:redrawn",
      })),
      { ...file, index: 5, label: "Upload your file", id: "resume-new" },
    ];
    return Promise.resolve({ ok: true, observedValue: "clicked" });
  };
  const result = await runApplyAgent(
    input,
    model([
      { name: "upload", args: { ref: "c2", documentId: "first" } },
      { name: "click", args: { ref: "a0" } },
      { name: "upload", args: { ref: "c5", documentId: "second" } },
      done,
    ]),
  );
  expect(result.reviewFilled).toMatchObject([{ answer: { value: "Later" } }]);
  expect(result.reviewAttachments).toMatchObject([{ fileName: "second.pdf" }]);
});

test.each([
  {
    ref: "c6",
    question: "How did you hear about this role?",
    value: "Job board",
    radios: false,
  },
  {
    ref: "c3",
    question: "Location Country you're currently residing in",
    value: "Kosovo",
    radios: true,
  },
])(
  "keeps just the original review questions when $ref opens its popover",
  async ({ ref, question, value, radios }) => {
    const combo: RawApplyControl = {
      ...nameControl(),
      ref,
      role: "combobox",
      id: "",
      name: "",
      label: question,
      value,
    };
    const radio = (
      index: number,
      label: string,
      groupLabel: string,
    ): RawApplyControl => ({
      ...nameControl(),
      index,
      inputType: "radio",
      label,
      groupLabel,
      checked: true,
      value: label,
      choiceGroupKey: `group:${index}`,
    });
    const discovery = radio(
      7,
      "Job board",
      "How did you hear about this employer?",
    );
    const notice = radio(
      19,
      "Up to 4 weeks",
      "What is your current notice period?",
    );
    const source = page({
      controls: [combo, ...(radios ? [discovery, notice] : [])],
    });
    const input = config(source);
    input.hands.clickElement = () => {
      source.controls = [
        { ...combo, label: "Start typing...", placeholder: "Start typing..." },
        ...(radios
          ? [
              { ...discovery, groupLabel: "", choiceGroupKey: "ref:c7" },
              {
                ...notice,
                groupLabel: "",
                choiceGroupKey: "ref:c19",
                visible: false,
                visibility: {
                  x: 0,
                  y: 0,
                  width: 10,
                  height: 10,
                  viewportWidth: 800,
                  viewportHeight: 600,
                  inViewport: true,
                  offCanvas: false,
                  zeroSize: false,
                  ariaHidden: true,
                  cssHidden: false,
                },
              },
            ]
          : []),
      ];
      return Promise.resolve({ ok: true, observedValue: "Opened the picker" });
    };
    const result = await runApplyAgent(
      input,
      model([{ name: "click", args: { ref } }, done]),
    );
    expect(
      result.reviewFilled?.map(({ label, answer }) => [label, answer.value]),
    ).toEqual([
      [question, value],
      ...(radios
        ? [
            [discovery.groupLabel, discovery.value],
            [notice.groupLabel, notice.value],
          ]
        : []),
    ]);
  },
);

test("leaves an anonymous picker placeholder out of the review before its first labeled observation", async () => {
  const source = page({
    controls: [
      {
        ...nameControl(),
        id: "",
        name: "",
        role: "combobox",
        label: "Start typing...",
        placeholder: "Start typing...",
        value: "Example",
      },
    ],
  });
  const result = await runApplyAgent(config(source), model([done]));
  expect(result.reviewFilled).toEqual([]);
});

test("keeps both radio answers when two unnumbered steps reuse a route and group ordinal", async () => {
  const radios = (question: string, labels: string[]) =>
    labels.map(
      (label, index): RawApplyControl => ({
        ...nameControl(),
        index,
        inputType: "radio",
        id: `radio-${index}`,
        name: "answer",
        label,
        value: label,
        groupLabel: question,
        checked: index === 0,
        choiceGroupKey: "application:choice:0",
      }),
    );
  const source = page({
    url: "https://apply.example.test/apply",
    controls: radios("What is your work authorization status?", [
      "Sponsorship required",
      "Authorized",
    ]),
  });
  const input = config(source);
  input.hands.clickElement = () => {
    source.controls = radios("When can you start?", ["Immediately", "Later"]);
    return Promise.resolve({ ok: true, observedValue: "clicked" });
  };
  const result = await runApplyAgent(
    input,
    model([{ name: "click", args: { ref: "a0" } }, done]),
  );
  expect(
    result.reviewFilled?.map(({ label, answer }) => [label, answer.value]),
  ).toEqual([
    ["What is your work authorization status?", "Sponsorship required"],
    ["When can you start?", "Immediately"],
  ]);
});

test("omits unlabeled backing inputs and keeps a location picker’s label when it opens", async () => {
  const picker: RawApplyControl = {
    ...nameControl(),
    id: "location",
    name: "location",
    label: "Current location",
    role: "combobox",
    selectedOptionLabel: "Paris",
    value: "Paris",
  };
  const source = page({
    controls: [
      picker,
      {
        ...nameControl(),
        index: 1,
        label: "",
        placeholder: "",
        visible: false,
        value: "Yes",
      },
    ],
  });
  const input = config(source);
  input.hands.clickElement = () => {
    picker.ref = "c5";
    picker.label = picker.placeholder = "Start typing...";
    picker.value = picker.selectedOptionLabel = "Lyon";
    return Promise.resolve({ ok: true, observedValue: "clicked" });
  };
  const result = await runApplyAgent(
    input,
    model([{ name: "click", args: { ref: "a0" } }, done]),
  );
  expect(result.reviewFilled).toMatchObject([
    { ref: "c5", label: "Current location", answer: { value: "Lyon" } },
  ]);
});

test("retains a parsed resume when the same file input takes the filename as its label", async () => {
  const fileName = "candidate-resume.pdf";
  const file: RawApplyControl = {
    ...nameControl(),
    id: "",
    name: "",
    inputType: "file",
    label: "",
  };
  const source = page({ controls: [file] });
  const input = config(source);
  input.sources.documents = [
    {
      id: "resume",
      fileName,
      label: "Tailored resume",
      kind: "resume",
      mimeType: "application/pdf",
      loadBytes: () => Promise.resolve(new Uint8Array([1])),
    },
  ];
  input.hands.uploadFile = () => {
    file.upload = {
      described: "",
      nearby: "",
      shown: false,
      inputFiles: [{ name: fileName, size: 1 }],
      selectedFileName: fileName,
      fileName,
      network: "pending",
    };
    return Promise.resolve({ ok: true, observedValue: fileName });
  };
  input.hands.clickElement = () => {
    file.label = fileName;
    file.upload = {
      ...file.upload!,
      network: "unconfirmed",
      nearby: `${fileName} A resume is required The file attachment is limited to 50MB`,
    };
    return Promise.resolve({ ok: true, observedValue: "clicked" });
  };
  const result = await runApplyAgent(
    input,
    model([
      { name: "upload", args: { ref: "c0", documentId: "resume" } },
      { name: "click", args: { ref: "a0" } },
      done,
    ]),
  );
  expect(result.reviewAttachments).toMatchObject([
    { fileName, controlLabel: "file", label: "Tailored resume" },
  ]);
});

test.each([
  "visible filename",
  "accepted",
  "rejected",
  "different file",
  "cleared",
  "browser failure",
  "validation error",
] as const)(
  "reconciles the same uploaded resume across routes when the later observation is %s",
  async (state) => {
    const source = page({
      url: "https://apply.example.test/apply/cv",
      controls: [
        {
          ...nameControl(),
          inputType: "file",
          label: "Resume",
          name: "resume",
        },
      ],
    });
    const input = config(source);
    const fileName = "tailored-cv.pdf";
    input.sources.documents = [
      {
        id: "resume",
        fileName,
        label: "Tailored resume",
        kind: "resume",
        mimeType: "application/pdf",
        loadBytes: () => Promise.resolve(new Uint8Array([1])),
      },
    ];
    const nativeUpload = input.hands.uploadFile;
    input.hands.clickElement = () => {
      source.url = "https://apply.example.test/apply";
      source.controls = [
        {
          ...nameControl(),
          index: 3,
          inputType: "file",
          label: "Your CV",
          name: "resume",
        },
      ];
      return Promise.resolve({ ok: true, observedValue: "clicked" });
    };
    input.hands.uploadFile = (ref, file) => {
      if (ref === "c0") return nativeUpload(ref, file);
      source.controls[0].upload = {
        described: "",
        nearby:
          state === "visible filename"
            ? `Attached: ${fileName}`
            : "account-cv.pdf",
        shown: false,
        inputFiles: [],
        ...(state === "accepted" || state === "rejected"
          ? { network: state, selectedFileName: fileName }
          : {}),
        ...(state === "different file" ? { fileName: "account-cv.pdf" } : {}),
        ...(state === "validation error"
          ? { fileName, error: "Security verification blocked the upload." }
          : {}),
      };
      if (state === "browser failure") {
        source.controls[0].upload.fileName = "account-cv.pdf";
        return Promise.resolve({
          ok: false,
          error: "The file would not attach.",
        });
      }
      return Promise.resolve({ ok: true, observedValue: fileName });
    };
    const result = await runApplyAgent(
      input,
      model([
        { name: "upload", args: { ref: "c0", documentId: "resume" } },
        { name: "click", args: { ref: "a0" } },
        { name: "upload", args: { ref: "c3", documentId: "resume" } },
        done,
      ]),
    );
    expect(result.reviewAttachments).toMatchObject(
      state === "visible filename" || state === "accepted"
        ? [{ fileName, controlLabel: "Your CV" }]
        : [],
    );
  },
);

test.each(["retained", "retained after loading", "cleared", "rejected"])(
  "rechecks a %s resume on the original page after resuming without an upload",
  async (state) => {
    const fileName = "candidate-resume.pdf";
    const originalBytes = new Uint8Array([1]);
    const digest = createHash("sha256").update(originalBytes).digest("hex");
    const file: RawApplyControl = {
      ...nameControl(),
      inputType: "file",
      label: "Resume/CV ✱",
      name: "resume",
      value: "",
    };
    const source = page({ controls: [file] });
    const first = config(source);
    first.sources.documents = [
      {
        id: "resume",
        fileName,
        label: "Candidate resume",
        kind: "resume",
        mimeType: "application/pdf",
        loadBytes: () => Promise.resolve(originalBytes),
      },
    ];
    const paused = await runApplyAgent(
      first,
      model([
        { name: "upload", args: { ref: "c0", documentId: "resume" } },
        {
          name: "finish",
          args: {
            reason: "The open page requires a separate step.",
            forPerson: [
              { onPage: "other", instructions: "Complete the remaining step." },
            ],
          },
        },
      ]),
    );
    expect(paused.outcome).toBe("paused");
    expect(paused.reviewAttachments).toMatchObject([
      { fileName, documentId: "resume", savedSha256: digest },
    ]);
    file.upload = {
      described: "",
      nearby: state === "cleared" ? "" : `Success! ${fileName}`,
      shown: true,
      inputFiles: [],
      ...(state === "rejected"
        ? { error: "The site rejected this upload." }
        : {}),
    };
    const input = config(source, {
      earlierAttachments: paused.reviewAttachments?.map((entry) => ({
        fieldKey: entry.fieldKey,
        field: entry.controlLabel,
        label: entry.label,
        fileName: entry.fileName,
        documentId: entry.documentId,
        savedSha256: entry.savedSha256,
      })),
    });
    input.sources.documents = first.sources.documents.map((document) => ({
      ...document,
      id: "replacement",
      loadBytes: () => Promise.resolve(new Uint8Array([2])),
    }));
    const upload = vi.fn(input.hands.uploadFile);
    input.hands.uploadFile = upload;
    const observe = vi.fn(input.hands.observe);
    input.hands.observe = observe;
    if (state === "retained after loading")
      observe.mockResolvedValueOnce(
        buildApplyFormObservation(
          { ...source, controls: [], loading: true },
          input.now!().toISOString(),
        ),
      );
    const resumed = await runApplyAgent(
      input,
      model([
        ...(state === "retained after loading"
          ? [{ name: "observe", args: {} }]
          : []),
        done,
      ]),
    );
    expect(upload).not.toHaveBeenCalled();
    expect(resumed.attachments).toEqual([]);
    if (state === "retained" || state === "retained after loading")
      expect(resumed.reviewAttachments).toMatchObject([
        {
          fieldKey: paused.reviewAttachments?.[0]?.fieldKey,
          fileName,
          label: "Candidate resume",
          documentId: "resume",
          savedSha256: digest,
          retained: true,
        },
      ]);
    else expect(resumed.reviewAttachments).toEqual([]);
  },
);

test("shows successive upload refusals on the form and records the handoff without an attachment", async () => {
  const file: RawApplyControl = {
    ...nameControl(),
    inputType: "file",
    label: "Resume",
  };
  const input = config(page({ controls: [file] }));
  input.sources.documents = [
    {
      id: "resume",
      fileName: "candidate-resume.pdf",
      label: "Resume",
      kind: "resume",
      mimeType: "application/pdf",
      loadBytes: () => Promise.resolve(new Uint8Array([1])),
    },
  ];
  input.hands.uploadFile = () => {
    file.upload = {
      described: "",
      nearby: "",
      shown: true,
      network: "rejected",
      error: "Security verification blocked the upload.",
    };
    return Promise.resolve({ ok: false, error: "Upload refused." });
  };
  const upload = { name: "upload", args: { ref: "c0", documentId: "resume" } };
  const client = model([
    upload,
    { name: "wait", args: { milliseconds: 500 } },
    upload,
    {
      name: "finish",
      args: {
        reason: "Security verification blocked both uploads.",
        forPerson: [
          {
            onPage: "own_browser",
            instructions: "Upload the resume in your browser.",
          },
        ],
      },
    },
  ]);
  const result = await runApplyAgent(input, client);
  const messages = vi.mocked(client.chatWithTools).mock.calls[3]?.[0] ?? [];
  const latest = messages
    .map(({ content }) => String(content))
    .reverse()
    .find((content) =>
      content.includes("Upload results on this screen, in action order"),
    );
  const lineage = latest?.split("in action order (data): ").at(-1);
  expect(JSON.parse(lineage ?? "[]")).toMatchObject([
    {
      network: "rejected",
      siteMessage: "Security verification blocked the upload.",
    },
    {
      network: "rejected",
      siteMessage: "Security verification blocked the upload.",
    },
  ]);
  expect(result.reviewAttachments).toEqual([]);
  expect(result.pauses[0]?.blocker?.code).toBe("browser_blocked");
});

test("an explicit decline keeps its reason and the employer's narrower location evidence", async () => {
  const employerPageLocation = {
    pageUrl: "https://apply.example.test/form",
    quote: "Applicants must currently live in Canada.",
  };
  const reason =
    "The employer requires current residence in Canada and the applicant lives elsewhere.";
  const submitApplication =
    vi.fn<NonNullable<ApplyAgentConfig["submitApplication"]>>();
  const result = await runApplyAgent(
    config(page(), { submitApplication }),
    model([
      {
        name: "finish",
        args: { outcome: "declined", reason, employerPageLocation },
      },
    ]),
  );
  expect(result).toMatchObject({
    outcome: "declined",
    reason,
    employerPageLocation,
    readyToSend: null,
    filled: [],
    pauses: [],
  });
  expect(submitApplication).not.toHaveBeenCalled();
});

test("choice fields retain their grounding and fact IDs while uncommitted selections stay out of the review", async () => {
  const select: RawApplyControl = {
    ...nameControl(),
    tagName: "select",
    label: "Eligible to work",
    value: "",
    options: ["Yes", "No"],
  };
  const failedSelect: RawApplyControl = {
    ...select,
    index: 3,
    id: "f3",
    label: "Can relocate",
  };
  const radio: RawApplyControl = {
    ...nameControl(),
    index: 1,
    id: "f1",
    name: "day",
    inputType: "radio",
    label: "Monday",
    groupLabel: "Preferred day",
    value: "Monday",
  };
  const checkbox: RawApplyControl = {
    ...nameControl(),
    index: 2,
    id: "f2",
    inputType: "checkbox",
    label: "Available for travel",
    value: "on",
  };
  const source = page({ controls: [select, radio, checkbox, failedSelect] });
  const input = config(source);
  input.hands.chooseOption = (ref, option) => {
    if (ref === "c0") select.value = option;
    return Promise.resolve({
      ok: true,
      observedValue: option,
      controlState: { present: true, value: ref === "c0" ? option : "" },
    });
  };
  input.hands.setToggle = (ref, checked) => {
    (ref === "c1" ? radio : checkbox).checked = checked;
    return Promise.resolve({ ok: true, observedValue: "checked" });
  };
  const client = model([
    {
      name: "select",
      args: {
        ref: "c0",
        option: "Yes",
        groundedIn: ["Your saved work authorization"],
        storedFactId: "profile.workEligibility",
      },
    },
    {
      name: "fill_fields",
      args: {
        fields: [
          {
            tool: "set_checkbox",
            ref: "c1",
            checked: true,
            groundedIn: ["Your saved preferred day"],
          },
          {
            tool: "set_checkbox",
            ref: "c2",
            checked: true,
            groundedIn: ["Your saved travel availability"],
          },
          { tool: "select", ref: "c3", option: "Yes" },
        ],
      },
    },
    done,
  ]);
  const result = await runApplyAgent(input, client);
  expect(result.filled.map(({ answer }) => answer)).toMatchObject([
    {
      value: "Yes",
      groundedIn: ["Your saved work authorization"],
      sourceId: "profile.workEligibility",
    },
    { value: "Monday", groundedIn: ["Your saved preferred day"] },
    { value: "Yes", groundedIn: ["Your saved travel availability"] },
  ]);
  expect(result.reviewFilled?.map(({ ref }) => ref)).not.toContain("c3");
  const feedback = JSON.stringify(
    vi.mocked(client.chatWithTools).mock.calls.at(-1)?.[0],
  );
  expect(feedback).toContain("The picker did not keep");
  expect(feedback).not.toContain("Can relocate now holds");
});

test("finish carries the employer's location quote through the Apply result", async () => {
  const employerPageLocation = {
    pageUrl: "https://apply.example.test/form",
    quote: "You must currently live in Northern Ireland.",
  };
  const result = await runApplyAgent(
    config(page()),
    model([{ name: "finish", args: { ...done.args, employerPageLocation } }]),
  );
  expect(result.employerPageLocation).toEqual(employerPageLocation);
});

test.each([
  "prepare_only",
  "confirm_before_submit",
  "autonomous_submit",
] as const)(
  "%s retains committed keyboard and pointer edits without claiming search text, unrelated changes or credentials",
  async (mode) => {
    const field = (
      index: number,
      label: string,
      extra: Partial<RawApplyControl> = {},
    ): RawApplyControl => ({
      ...nameControl(),
      index,
      id: `field${index}`,
      name: `field${index}`,
      label,
      value: "",
      interaction: { editRevision: 0, focused: false },
      ...extra,
    });
    const note = field(0, "Additional note");
    const skills = field(1, "Skills", { role: "combobox", selectedItems: [] });
    const updates = field(2, "Marketing updates", {
      inputType: "checkbox",
      checked: true,
      value: "on",
    });
    const office = field(3, "Office");
    const code = field(4, "Verification code", {
      autocomplete: "one-time-code",
    });
    const password = field(5, "Password", { inputType: "password" });
    const fields = [note, skills, updates, office, code, password];
    const saveAttemptProgress =
      vi.fn<(progress: ApplicationAttemptProgress) => void>();
    const input = config(page({ controls: fields }), { saveAttemptProgress });
    input.authority.mode = mode;
    input.hands.typeKeys = (ref, text) => {
      for (const control of fields) {
        const focused = ref === `c${control.index}`;
        control.interaction = {
          focused,
          editRevision: control.interaction!.editRevision + (focused ? 1 : 0),
        };
        if (focused) control.value = text;
      }
      return Promise.resolve({ ok: true, observedValue: text });
    };
    input.hands.pressKey = (ref, key) => {
      expect(ref).toBeUndefined();
      if (key === "Enter") {
        skills.selectedItems = ["TypeScript"];
        skills.value = "";
      }
      return Promise.resolve({ ok: true, observedValue: key });
    };
    input.hands.pointer = () => {
      updates.checked = false;
      updates.interaction = { focused: true, editRevision: 2 };
      office.value = "Set by site";
      return Promise.resolve({ ok: true, observedValue: "click" });
    };
    const result = await runApplyAgent(
      input,
      model([
        { name: "type_keys", args: { ref: "c0", text: "Available tomorrow" } },
        { name: "type_keys", args: { ref: "c1", text: "ts-query" } },
        { name: "press_key", args: { key: "ArrowDown" } },
        { name: "press_key", args: { key: "Enter" } },
        { name: "pointer", args: { action: "click", x: 122, y: 218 } },
        { name: "type_keys", args: { ref: "c4", text: "synthetic-code" } },
        { name: "type_keys", args: { ref: "c5", text: "synthetic-password" } },
        done,
      ]),
    );
    expect(result.filled.map((entry) => entry.answer.value)).toEqual([
      "Available tomorrow",
      "TypeScript",
      "No",
    ]);
    expect(
      result.reviewFilled?.map((entry) => [
        entry.answer.value,
        entry.answer.sourceKind,
      ]),
    ).toEqual(
      expect.arrayContaining([
        ["Available tomorrow", "generated"],
        ["TypeScript", "generated"],
        ["No", "generated"],
        ["Set by site", "observed"],
      ]),
    );
    expect(result.stepReceipts?.at(-1)?.fields).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          value: "TypeScript",
          provenance: "executor_write",
        }),
        expect.objectContaining({
          value: "Set by site",
          provenance: "observed_unverified",
        }),
      ]),
    );
    const retained = JSON.stringify([
      result.filled,
      result.reviewFilled,
      result.stepReceipts,
      saveAttemptProgress.mock.calls,
    ]);
    expect(retained).not.toMatch(/ts-query|synthetic-code|synthetic-password/u);
  },
);

test.each(["type", "type_keys"])(
  "%s keeps picker searches out of answer history, checkpoints and receipts",
  async (tool) => {
    const place: RawApplyControl = {
      ...nameControl(),
      role: "combobox",
      label: "Location",
      name: "",
      value: "",
      selectedItems: [],
      options: ["Cloud Harbor"],
      interaction: { editRevision: 0, focused: true },
    };
    const skills: RawApplyControl = {
      ...place,
      index: 1,
      id: "skills",
      label: "Skills",
      selectedItems: ["TypeScript"],
      value: "another-query",
      interaction: { editRevision: 0, focused: false },
    };
    const saveAttemptProgress =
      vi.fn<(progress: ApplicationAttemptProgress) => void>();
    const input = config(page({ controls: [place, skills] }), {
      saveAttemptProgress,
    });
    input.hands.typeKeys = input.hands.fillText;
    const result = await runApplyAgent(
      input,
      model([{ name: tool, args: { ref: "c0", text: "Clo" } }, done]),
    );
    expect(result.filled).toEqual([]);
    expect(result.reviewFilled?.map((e) => e.answer.value)).toEqual([
      "TypeScript",
    ]);
    expect(result.stepReceipts?.at(-1)?.fields.map((f) => f.value)).toEqual([
      "TypeScript",
    ]);
    expect(saveAttemptProgress).toHaveBeenCalled();
    expect(
      JSON.stringify([
        result.stepReceipts,
        result.reviewFilled,
        saveAttemptProgress.mock.calls,
      ]),
    ).not.toMatch(/"Clo"|another-query/u);
  },
);

test.each(["type", "type_keys"])(
  "%s records an explicit picker clear",
  async (tool) => {
    const place: RawApplyControl = {
      ...nameControl(),
      role: "combobox",
      label: "Location",
      name: "",
      value: "Cloud Harbor",
    };
    const saveAttemptProgress =
      vi.fn<(progress: ApplicationAttemptProgress) => void>();
    const input = config(page({ controls: [place] }), { saveAttemptProgress });
    input.hands.fillText = (_ref, text) => {
      place.value = text;
      place.selectedItems = [];
      return Promise.resolve({ ok: true, observedValue: text });
    };
    input.hands.typeKeys = input.hands.fillText;
    const result = await runApplyAgent(
      input,
      model([{ name: tool, args: { ref: "c0", text: "" } }, done]),
    );
    expect(result.filled.map((entry) => entry.answer.value)).toEqual([""]);
    expect(result.reviewFilled).toEqual([]);
    expect(result.stepReceipts?.at(-1)?.fields).toEqual([]);
    expect(saveAttemptProgress.mock.calls.at(-1)?.[0].filledValues).toEqual([]);
  },
);

test("a redrawn picker cannot turn the echoed type query into a saved value", async () => {
  const source = page({
    controls: [
      {
        ...nameControl(),
        role: "combobox",
        label: "Location",
        value: "",
        selectedItems: [],
      },
    ],
  });
  const input = config(source);
  input.hands.fillText = (_ref, text) => {
    source.controls = [];
    return Promise.resolve({
      ok: true,
      observedValue: text,
      controlState: { present: false },
    });
  };
  const result = await runApplyAgent(
    input,
    model([{ name: "type", args: { ref: "c0", text: "Clo" } }, done]),
  );
  expect(result.filled).toEqual([]);
  expect(result.reviewFilled).toEqual([]);
});

test("Enter commits a single picker choice without an input event, even if it blurs immediately", async () => {
  const place: RawApplyControl = {
    ...nameControl(),
    role: "combobox",
    label: "Location",
    name: "",
    value: "Clo",
    selectedItems: [],
    interaction: { editRevision: 3, focused: true },
  };
  const input = config(page({ controls: [place] }));
  input.hands.pressKey = () => {
    delete place.selectedItems;
    place.value = "Cloud Harbor";
    place.interaction = { editRevision: 3, focused: false };
    return Promise.resolve({ ok: true, observedValue: "Enter" });
  };
  const result = await runApplyAgent(
    input,
    model([{ name: "press_key", args: { key: "Enter" } }, done]),
  );
  expect(result.filled.map((entry) => entry.answer.value)).toEqual([
    "Cloud Harbor",
  ]);
  expect(result.reviewFilled?.[0]?.answer.sourceKind).toBe("generated");
  expect(result.stepReceipts?.at(-1)?.fields[0]).toMatchObject({
    value: "Cloud Harbor",
    provenance: "executor_write",
  });
});

test("an explicit model toggle clears a pre-checked account default and replaces the observed answer", async () => {
  const checkbox: RawApplyControl = {
    ...nameControl(),
    label: "Use this CV as my default for future applications",
    inputType: "checkbox",
    value: "on",
    required: false,
    checked: true,
  };
  const input = config(page({ controls: [checkbox] }));
  input.hands.setToggle = vi.fn<ApplyPageHands["setToggle"]>(
    (_ref, checked) => {
      checkbox.checked = checked;
      return Promise.resolve({
        ok: true,
        observedValue: checked ? "checked" : "unchecked",
      });
    },
  );
  const result = await runApplyAgent(
    input,
    model([
      { name: "set_checkbox", args: { ref: "c0", checked: false } },
      done,
    ]),
  );
  expect(input.hands.setToggle).toHaveBeenCalledWith("c0", false);
  expect(result.reviewFilled).toHaveLength(1);
  expect(result.reviewFilled?.[0]).toMatchObject({
    label: checkbox.label,
    answer: { value: "No", sourceId: "chosen.c0" },
  });
});

test("a non-structural option_not_offered on select does not cancel independent sibling calls in the same turn", async () => {
  const source = page({
    controls: [
      {
        ...nameControl(),
        index: 0,
        tagName: "select",
        inputType: "select",
        label: "Phone country code",
        value: "",
        options: ["Albania +355", "Germany +49", "Kosovo +383"],
      },
      {
        ...nameControl(),
        index: 1,
        id: "f1",
        name: "f1",
        label: "City",
        value: "",
      },
      {
        ...nameControl(),
        index: 2,
        id: "f2",
        name: "f2",
        label: "Postal code",
        value: "",
      },
    ],
  });
  const input = config(source);
  input.hands.chooseOption = vi.fn<ApplyPageHands["chooseOption"]>(
    (_ref, option) => {
      if (option === "Kosovo") {
        return Promise.resolve({
          ok: false,
          reason: "option_not_offered",
          offeredOptions: ["Albania +355", "Germany +49", "Kosovo +383"],
          error:
            'The list did not offer "Kosovo". Matching offered labels: "Kosovo +383".',
        });
      }
      source.controls[0].selectedOptionLabel = option;
      source.controls[0].value = option;
      return Promise.resolve({ ok: true, observedValue: option });
    },
  );
  let turn = 0;
  let capturedSecondTurn = "";
  const client: LLMClient = {
    chatWithTools: vi.fn<LLMClient["chatWithTools"]>(
      async (messages, _tools, options) => {
        await Promise.resolve();
        expect(options?.parallelToolCalls).toBe(true);
        turn += 1;
        if (turn === 1) {
          return {
            content: "",
            toolCalls: [
              {
                id: "call_select_miss",
                type: "function" as const,
                function: {
                  name: "select",
                  arguments: JSON.stringify({ ref: "c0", option: "Kosovo" }),
                },
              },
              {
                id: "call_type_city",
                type: "function" as const,
                function: {
                  name: "type",
                  arguments: JSON.stringify({ ref: "c1", text: "Pristina" }),
                },
              },
              {
                id: "call_type_postal",
                type: "function" as const,
                function: {
                  name: "type",
                  arguments: JSON.stringify({ ref: "c2", text: "10000" }),
                },
              },
            ],
          };
        }
        capturedSecondTurn = JSON.stringify(messages);
        return {
          content: "",
          toolCalls: [
            {
              id: "call_finish",
              type: "function" as const,
              function: {
                name: "finish",
                arguments: JSON.stringify({ reason: "Filled", forPerson: [] }),
              },
            },
          ],
        };
      },
    ),
  };
  await runApplyAgent(input, client);
  expect(source.controls[1].value).toBe("Pristina");
  expect(source.controls[2].value).toBe("10000");
  expect(capturedSecondTurn).toContain(
    'Matching offered labels: \\"Kosovo +383\\"',
  );
  expect(capturedSecondTurn).not.toContain(
    "This batch stopped before this call",
  );
});

test("long append-only apply runs preserve the request prefix across former fold cycles", async () => {
  const source = page();
  const input = config(source);
  let step = 0;
  input.hands.observe = () => {
    step += 1;
    const screen = Math.floor((step - 1) / 2);
    return Promise.resolve(
      buildApplyFormObservation(
        {
          ...source,
          url: `https://apply.example.test/form/step-${screen}`,
          bodyText: `Step ${screen} observation ${step}. ${"Detailed employer form copy. ".repeat(140)}`,
        },
        "2026-09-14T10:00:00.000Z",
      ),
    );
  };
  const requests: Array<Parameters<LLMClient["chatWithTools"]>[0]> = [];
  let turn = 0;
  const client: LLMClient = {
    chatWithTools: vi.fn<LLMClient["chatWithTools"]>(async (messages) => {
      await Promise.resolve();
      requests.push(structuredClone(messages));
      turn += 1;
      return {
        content: "",
        appendOnlyHistory: true,
        toolCalls: [
          turn <= 12
            ? {
                id: `call_${turn}`,
                type: "function" as const,
                function: {
                  name: "observe",
                  arguments: "{}",
                },
              }
            : {
                id: "call_done",
                type: "function" as const,
                function: {
                  name: "finish",
                  arguments: JSON.stringify({
                    reason: "Done",
                    forPerson: [],
                  }),
                },
              },
        ],
      };
    }),
  };
  await runApplyAgent(input, client);
  const finalMessages = requests.at(-1)!;
  const toolMessages = finalMessages.filter((m) => m.role === "tool");
  expect(toolMessages.length).toBe(12);
  expect(requests).toHaveLength(13);
  for (let turn = 1; turn < requests.length; turn += 1) {
    const previous = requests[turn - 1];
    expect(requests[turn]?.slice(0, previous.length)).toEqual(previous);
  }
  const newestTool = toolMessages.at(-1)!.content;
  expect(newestTool).toContain("Fields:\n- c0 [text] · Full name");
  expect(newestTool).toContain("Detailed employer form copy.");
});

test("surfaces attempt send-ledger summary, HTTP 400 rejections, and upload resets on repeated anti-bot refusals", async () => {
  const fileControl: RawApplyControl = {
    ...nameControl(),
    index: 0,
    tagName: "input",
    inputType: "file",
    id: "resume",
    name: "resume",
    label: "Attach resume/CV",
    value: "",
    upload: { described: "", nearby: "", shown: true, inputFiles: [] },
  };
  const source = page({
    url: "https://jobs.eu.lever.co/example/abc-123/apply",
    controls: [fileControl],
  });
  const input = config(source);
  input.authority.mode = "autonomous_submit";
  input.sources.documents = [
    {
      id: "resume",
      fileName: "candidate-resume.pdf",
      label: "Resume",
      kind: "resume",
      mimeType: "application/pdf",
      loadBytes: () => Promise.resolve(new Uint8Array([1, 2, 3])),
    },
  ];
  input.hands.uploadFile = () => {
    fileControl.upload = {
      described: "candidate-resume.pdf",
      nearby: "candidate-resume.pdf",
      shown: true,
      fileName: "candidate-resume.pdf",
      fileSize: 3,
      inputFiles: [{ name: "candidate-resume.pdf", size: 3 }],
    };
    return Promise.resolve({ ok: true, observedValue: "candidate-resume.pdf" });
  };
  const leverRefusal =
    "There was an error verifying your application. Please try again.";
  input.submitApplication = vi.fn(() => {
    // Lever returns HTTP 400 and wipes the uploaded resume back to empty.
    fileControl.upload = {
      described: "",
      nearby: "",
      shown: true,
      inputFiles: [],
    };
    source.validationErrors = [leverRefusal];
    return Promise.resolve({
      outcome: "outcome_uncertain" as const,
      content: `Send press recorded. HTTP 400: ${leverRefusal}`,
      requestsAfterClick: [
        {
          method: "POST",
          host: "jobs.eu.lever.co",
          path: "/example/abc-123/apply",
          status: 400,
          finalSubmit: true,
          failure: null,
          responseText: leverRefusal,
        },
      ],
    });
  });
  input.recordSendOutcome = vi.fn().mockResolvedValue({
    recorded: true,
    content: "Outcome recorded.",
  });

  const client = model([
    { name: "upload", args: { ref: "c0", documentId: "resume" } },
    { name: "submit_application", id: "lever-send-1", args: { ref: "a0" } },
    {
      name: "record_send_outcome",
      args: {
        sendCallId: "lever-send-1",
        outcome: "failed",
        evidence: `HTTP 400: ${leverRefusal}`,
      },
    },
    { name: "upload", args: { ref: "c0", documentId: "resume" } },
    { name: "submit_application", id: "lever-send-2", args: { ref: "a0" } },
    {
      name: "record_send_outcome",
      args: {
        sendCallId: "lever-send-2",
        outcome: "failed",
        evidence: `HTTP 400: ${leverRefusal}`,
      },
    },
    {
      name: "finish",
      args: {
        reason:
          "Lever rejected verification twice with HTTP 400 and wiped the resume.",
        needsPerson: true,
        forPerson: [
          {
            onPage: "own_browser",
            instructions:
              "Open https://jobs.eu.lever.co/example/abc-123/apply in your own browser and attach candidate-resume.pdf.",
          },
        ],
      },
    },
  ]);

  const result = await runApplyAgent(input, client);
  expect(result.pauses[0]?.blocker?.code).toBe("browser_blocked");
  const finalMessages =
    vi.mocked(client.chatWithTools).mock.calls.at(-1)?.[0] ?? [];
  const secondOutcomeReceipt = String(finalMessages.at(-1)?.content ?? "");
  expect(secondOutcomeReceipt).toContain(
    "Send ledger summary (this attempt): 2 failed, 0 uncertain.",
  );
  expect(secondOutcomeReceipt).toContain(
    "POST /example/abc-123/apply -> HTTP 400",
  );
  expect(secondOutcomeReceipt).toContain(leverRefusal);
  expect(secondOutcomeReceipt).toContain(
    "Upload resets observed on this screen: 2 (Attach resume/CV: candidate-resume.pdf cleared after being attached).",
  );
});

test("keeps a 2,820-option combobox bounded in Apply tool results while allowing full inspection via read_context_part", async () => {
  const schools = Array.from(
    { length: 2820 },
    (_, index) => `School Option ${String(index + 1).padStart(4, "0")}`,
  );
  const schoolControl: RawApplyControl = {
    ...nameControl(),
    index: 0,
    tagName: "input",
    inputType: "text",
    role: "combobox",
    id: "school",
    name: "school",
    label: "School",
    groupLabel: "Education",
    value: "",
    options: [],
  };
  const source = page({
    url: "https://job-boards.greenhouse.io/example/jobs/225",
    controls: [schoolControl],
    bodyText: "Education\nSchool\nSubmit application",
  });
  const input = config(source);
  input.hands.fillText = (_ref, text) => {
    schoolControl.value = text;
    schoolControl.options = schools;
    source.clickables = [];
    source.bodyText = `Education\nSchool\n${schools.join("\n")}\nSubmit application`;
    return Promise.resolve({
      ok: true,
      observedValue: text,
      controlState: { present: true, value: text },
      optionList: {
        open: true,
        busy: false,
        complete: true,
        options: schools,
      },
    });
  };
  let turn = 0;
  let typeResult = "";
  let readPartResult = "";
  const client: LLMClient = {
    chatWithTools: vi.fn<LLMClient["chatWithTools"]>(async (messages) => {
      await Promise.resolve();
      const latestTool = [...messages]
        .reverse()
        .find((message) => message.role === "tool");
      if (turn === 0) {
        turn += 1;
        return {
          content: "",
          toolCalls: [
            {
              id: "call_type",
              type: "function",
              function: {
                name: "type",
                arguments: JSON.stringify({ ref: "c0", text: "" }),
              },
            },
          ],
        };
      }
      if (turn === 1) {
        turn += 1;
        typeResult = String(latestTool?.content ?? "");
        const id = typeResult.match(/"id":"(context-\d+)"/u)?.[1] ?? "";
        return {
          content: "",
          toolCalls: [
            {
              id: "call_part",
              type: "function",
              function: {
                name: "read_context_part",
                arguments: JSON.stringify({ id, offset: 0 }),
              },
            },
          ],
        };
      }
      readPartResult = String(latestTool?.content ?? "");
      return {
        content: "",
        toolCalls: [
          {
            id: "call_finish",
            type: "function",
            function: {
              name: "finish",
              arguments: JSON.stringify({ reason: "Inspected school picker." }),
            },
          },
        ],
      };
    }),
  };

  await runApplyAgent(input, client);
  expect(typeResult.length).toBeLessThan(8000);
  expect(typeResult).toContain('"totalOptionCount":2820');
  expect(typeResult).toContain("option preview (2820 choices, e.g.");
  expect(typeResult).not.toContain("choices: School Option");
  expect(typeResult).not.toContain("Other clickable things:");
  expect(typeResult).not.toContain("School Option 1500");
  expect(readPartResult).toContain('"totalChars":');
  expect(readPartResult).toContain("School Option 0001");
});

test("post-mailbox traces keep raw tool arguments/results redacted while preserving structured safe lifecycle diagnostics", async () => {
  const employerUrl = "https://jobs.eu.lever.co/example/creatio-242/apply";
  const mailUrl = "https://mail.google.com/mail/u/0/#inbox";
  const privateSubject = "Private Flight Receipt ZX99";
  const inboxSentence = "Your dental appointment on Tuesday is confirmed.";
  const otp = "648291";
  const ordinaryControl = nameControl();
  const source = page({
    url: employerUrl,
    controls: [ordinaryControl],
    bodyText: "Apply for Engineer at Example",
    tabs: [
      {
        id: "form",
        url: employerUrl,
        title: "Apply",
        active: true,
        primary: true,
      },
    ],
  });
  const input = config(source);
  input.authority.mode = "autonomous_submit";
  input.hands.openTab = () => {
    Object.assign(source, {
      url: mailUrl,
      bodyText: `Inbox (1) — ${privateSubject} — ${inboxSentence} — Security code: ${otp}`,
      tabs: [
        {
          id: "form",
          url: employerUrl,
          title: "Apply",
          active: false,
          primary: true,
        },
        {
          id: "tab1",
          url: mailUrl,
          title: "Gmail",
          active: true,
          primary: false,
        },
      ],
    });
    return Promise.resolve({ ok: true, url: mailUrl });
  };
  input.hands.closeTab = () => {
    Object.assign(source, {
      url: employerUrl,
      bodyText: "Apply for Engineer at Example",
      tabs: [
        {
          id: "form",
          url: employerUrl,
          title: "Apply",
          active: true,
          primary: true,
        },
      ],
    });
    return Promise.resolve({ ok: true, url: employerUrl });
  };
  input.hands.closeAuxiliaryTabs = () => Promise.resolve();
  input.hands.fillText = (_ref, text) => {
    ordinaryControl.value = text;
    return Promise.resolve({ ok: true, observedValue: text });
  };
  input.submitApplication = vi.fn().mockResolvedValue({
    outcome: "outcome_uncertain" as const,
    content:
      "Send press recorded. HTTP 400: There was an error verifying your application.",
    requestsAfterClick: [
      {
        method: "POST",
        host: "jobs.eu.lever.co",
        path: "/example/creatio-242/apply",
        status: 400,
        finalSubmit: true,
        failure: null,
        responseText: "There was an error verifying your application.",
      },
    ],
  });
  input.recordSendOutcome = vi.fn().mockResolvedValue({
    recorded: true,
    content: "Outcome recorded.",
  });

  const dir = mkdtempSync(join(tmpdir(), "nestor-apply-post-mail-trace-"));
  const previous = process.env.NESTOR_RUN_TRACE_DIR;
  process.env.NESTOR_RUN_TRACE_DIR = dir;
  try {
    await runApplyAgent(
      input,
      model([
        { name: "open_tab", args: { url: mailUrl } },
        {
          name: "record_send_investigation",
          args: { channel: "mailbox", result: "no_receipt_observed" },
        },
        { name: "close_tab", args: { tabId: "tab1" } },
        // Echo the emailed code into an ordinary (non-verification) employer input!
        { name: "type", args: { ref: "c0", text: otp } },
        {
          name: "submit_application",
          id: "post-mail-send",
          args: { ref: "a0" },
        },
        {
          name: "record_send_outcome",
          args: {
            sendCallId: "post-mail-send",
            outcome: "failed",
            evidence:
              "HTTP 400: There was an error verifying your application.",
          },
        },
        {
          name: "finish",
          args: {
            reason: `Lever rejected submission with HTTP 400 after code ${otp}.`,
            needsPerson: true,
            forPerson: [
              {
                onPage: "own_browser",
                instructions: `Complete at ${employerUrl}.`,
              },
            ],
          },
        },
      ]),
    );

    const events = readdirSync(dir)
      .filter((name) => name.endsWith(".jsonl"))
      .flatMap((name) =>
        readFileSync(join(dir, name), "utf8")
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line) as Record<string, unknown>),
      );
    const rawTrace = JSON.stringify(events);
    expect(rawTrace).not.toContain(privateSubject);
    expect(rawTrace).not.toContain(inboxSentence);
    expect(rawTrace).not.toContain(otp);
    expect(rawTrace).not.toContain("mail.google.com");

    // open_tab's mailbox URL is redacted before opening; its mailbox read result is omitted.
    expect(
      events.find(
        (ev) => ev.event === "tool_call_started" && ev.name === "open_tab",
      ),
    ).toMatchObject({
      name: "open_tab",
      arguments: "[secret omitted]",
    });
    expect(
      events.find((ev) => ev.event === "tool_call" && ev.name === "open_tab"),
    ).toMatchObject({
      name: "open_tab",
      arguments: "[verification history omitted]",
      result: "[verification history omitted]",
    });
    // Employer-tab tool calls retain diagnostics while exact typed OTP codes are scrubbed.
    expect(
      events.find(
        (ev) => ev.event === "tool_call" && ev.name === "record_send_outcome",
      )?.arguments,
    ).toContain("HTTP 400: There was an error verifying your application.");

    // Structured safe lifecycle events preserve known-provenance employer diagnostics.
    expect(events.find((ev) => ev.event === "apply_send_press")).toMatchObject({
      origin: "https://jobs.eu.lever.co",
      outcome: "outcome_uncertain",
      httpStatus: 400,
      requestCount: 1,
      httpErrorCount: 1,
      transportFailureCount: 0,
      sendControlPresent: true,
    });
    expect(
      events.find((ev) => ev.event === "apply_send_outcome"),
    ).toMatchObject({
      origin: "https://jobs.eu.lever.co",
      outcome: "failed",
      confirmedCount: 0,
      failedCount: 1,
      uncertainCount: 0,
      waitingCount: 0,
    });
    // Employer-tab apply_outcome survives intact after mailbox closes (with typed OTP scrubbed).
    expect(events.find((ev) => ev.event === "apply_outcome")).toMatchObject({
      outcome: "paused",
      pauseCount: 1,
      failedCount: 1,
    });
    expect(
      Array.isArray(events.find((ev) => ev.event === "apply_outcome")?.pauses),
    ).toBe(true);
  } finally {
    if (previous === undefined) delete process.env.NESTOR_RUN_TRACE_DIR;
    else process.env.NESTOR_RUN_TRACE_DIR = previous;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("send summary distinguishes draft-field POSTs, post-header transport failures, confirmed sends, waiting-only ledgers, and deduplicated prior send IDs", async () => {
  // 1 & 2: Draft-field POST + post-header transport failure (status 200 + failure)
  const source1 = page({
    url: "https://apply.example.test/jobs/1",
  });
  const input1 = config(source1);
  input1.authority.mode = "autonomous_submit";
  input1.readPriorSiteSendOutcomes = vi.fn().mockResolvedValue([
    // One consumed send ID with a failure row + resolution row -> counts as 1, not 2!
    {
      sendCallId: "prior-send-1",
      outcome: "not_submitted",
      attemptedAt: "2026-12-01T10:00:00.000Z",
      evidence: ["Initial failure"],
    },
    {
      sendCallId: "prior-send-1",
      outcome: "not_submitted",
      attemptedAt: "2026-12-01T10:00:00.000Z",
      evidence: ["Resolved failed"],
    },
    // Another send ID initially failed then resolved as submitted -> counts as 0 failed!
    {
      sendCallId: "prior-send-2",
      outcome: "not_submitted",
      attemptedAt: "2026-12-02T10:00:00.000Z",
      evidence: ["Initial failure"],
    },
    {
      sendCallId: "prior-send-2",
      outcome: "submitted",
      attemptedAt: "2026-12-02T10:00:00.000Z",
      evidence: ["Later confirmed"],
    },
  ]);
  input1.submitApplication = vi.fn().mockResolvedValue({
    outcome: "outcome_uncertain" as const,
    content: "Send press recorded.",
    requestsAfterClick: [
      {
        method: "POST",
        host: "apply.example.test",
        path: "/draft/save",
        status: 400,
        finalSubmit: false,
        sourceAction: "type" as const,
        failure: null,
      },
      {
        method: "POST",
        host: "apply.example.test",
        path: "/jobs/1/submit",
        status: 200,
        finalSubmit: false,
        failure: "net::ERR_CONNECTION_RESET",
      },
    ],
  });
  input1.recordSendOutcome = vi.fn().mockResolvedValue({
    recorded: true,
    content: "Outcome recorded.",
  });
  const client1 = model([
    {
      name: "submit_application",
      id: "send-draft-transport",
      args: { ref: "a0" },
    },
    {
      name: "record_send_outcome",
      args: {
        sendCallId: "send-draft-transport",
        outcome: "failed",
        evidence: "Connection dropped during submission.",
      },
    },
    done,
  ]);
  await runApplyAgent(input1, client1);
  const receipt1 = String(
    vi.mocked(client1.chatWithTools).mock.calls.at(-1)?.[0]?.at(-1)?.content ??
      "",
  );
  // Draft-field POST does NOT appear under Rejections.
  const rejectionsPart = receipt1.match(/Rejections: ([^.]+)\./u)?.[1] ?? "";
  expect(rejectionsPart).not.toContain("/draft/save");
  expect(receipt1).toContain(
    "Draft/non-final mutation errors (not final submit): send-draft-transport (failed): type: POST /draft/save -> HTTP 400.",
  );
  // Transport failure after HTTP 200 headers is reported as transport failure, never plain HTTP 200.
  expect(receipt1).toContain(
    "Transport failures: send-draft-transport (failed): POST /jobs/1/submit -> transport failure: net::ERR_CONNECTION_RESET (after HTTP 200).",
  );
  expect(receipt1).not.toMatch(/\/jobs\/1\/submit -> HTTP 200\b/u);
  // Historical prior origin count collapsed failure + resolution for prior-send-1 into 1 (and excluded prior-send-2 resolved as submitted).
  expect(receipt1).toContain(
    "Earlier attempts on this origin also recorded 1 unsuccessful send.",
  );

  // 3: Confirmed send with earlier HTTP 400 request is NEVER labeled "(unsettled)" or listed in Rejections.
  const source2 = page({ url: "https://apply.example.test/jobs/2" });
  const input2 = config(source2);
  input2.authority.mode = "autonomous_submit";
  input2.submitApplication = vi.fn().mockResolvedValue({
    outcome: "outcome_uncertain" as const,
    content: "Send press recorded.",
    requestsAfterClick: [
      {
        method: "POST",
        host: "apply.example.test",
        path: "/jobs/2/submit",
        status: 400,
        finalSubmit: true,
        failure: null,
      },
    ],
  });
  input2.recordSendOutcome = vi.fn().mockResolvedValue({
    recorded: true,
    content: "Outcome recorded.",
  });
  const client2 = model([
    { name: "submit_application", id: "send-confirmed", args: { ref: "a0" } },
    {
      name: "record_send_outcome",
      args: {
        sendCallId: "send-confirmed",
        outcome: "confirmed",
        evidence: "Thank you for applying!",
      },
    },
    done,
  ]);
  await runApplyAgent(input2, client2);
  const receipt2 = String(
    vi.mocked(client2.chatWithTools).mock.calls.at(-1)?.[0]?.at(-1)?.content ??
      "",
  );
  expect(receipt2).toContain(
    "Send ledger summary (this attempt): 1 confirmed, 0 failed, 0 uncertain.",
  );
  expect(receipt2).not.toContain("(unsettled)");
  expect(receipt2).not.toContain("Rejections:");

  // 4: Waiting-only ledger emits a summary (not empty string).
  const source3 = page({ url: "https://apply.example.test/jobs/3" });
  const input3 = config(source3);
  input3.authority.mode = "autonomous_submit";
  input3.submitApplication = vi.fn().mockResolvedValue({
    outcome: "outcome_uncertain" as const,
    content: "Send press recorded.",
  });
  input3.recordSendOutcome = vi.fn().mockResolvedValue({
    recorded: true,
    content: "Waiting recorded.",
  });
  const client3 = model([
    { name: "submit_application", id: "send-waiting", args: { ref: "a0" } },
    {
      name: "record_send_outcome",
      args: {
        sendCallId: "send-waiting",
        outcome: "waiting",
        evidence: "Site asked for an emailed verification code.",
      },
    },
    done,
  ]);
  await runApplyAgent(input3, client3);
  const receipt3 = String(
    vi.mocked(client3.chatWithTools).mock.calls.at(-1)?.[0]?.at(-1)?.content ??
      "",
  );
  expect(receipt3).toContain(
    "Send ledger summary (this attempt): 0 failed, 0 uncertain, 1 waiting.",
  );
});

test("does not count a pending or rejected file still present in the input as an upload reset", async () => {
  const fileControl: RawApplyControl = {
    ...nameControl(),
    index: 0,
    tagName: "input",
    inputType: "file",
    id: "resume",
    name: "resume",
    label: "Attach resume/CV",
    value: "",
    upload: { described: "", nearby: "", shown: true, inputFiles: [] },
  };
  const source = page({
    url: "https://apply.example.test/upload-status",
    controls: [fileControl],
  });
  const input = config(source);
  input.sources.documents = [
    {
      id: "resume",
      fileName: "candidate-resume.pdf",
      label: "Resume",
      kind: "resume",
      mimeType: "application/pdf",
      loadBytes: () => Promise.resolve(new Uint8Array([1, 2, 3])),
    },
  ];
  let observePhase = 0;
  input.hands.uploadFile = () => {
    fileControl.upload = {
      described: "candidate-resume.pdf",
      nearby: "candidate-resume.pdf",
      shown: true,
      fileName: "candidate-resume.pdf",
      selectedFileName: "candidate-resume.pdf",
      fileSize: 3,
      network: "accepted",
      inputFiles: [{ name: "candidate-resume.pdf", size: 3 }],
    };
    return Promise.resolve({ ok: true, observedValue: "candidate-resume.pdf" });
  };
  const baseObserve = input.hands.observe;
  input.hands.observe = async () => {
    if (observePhase === 1) {
      // File is still present in inputFiles while network upload is pending.
      fileControl.upload = {
        described: "",
        nearby: "",
        shown: true,
        fileName: "candidate-resume.pdf",
        selectedFileName: "candidate-resume.pdf",
        network: "pending",
        inputFiles: [{ name: "candidate-resume.pdf", size: 3 }],
      };
    } else if (observePhase === 2) {
      // File is still present in inputFiles with a rejected network state.
      fileControl.upload = {
        described: "",
        nearby: "",
        shown: true,
        fileName: "candidate-resume.pdf",
        selectedFileName: "candidate-resume.pdf",
        network: "rejected",
        error: "File scan failed",
        inputFiles: [{ name: "candidate-resume.pdf", size: 3 }],
      };
    } else if (observePhase === 3) {
      // Control actually lost the file (cleared).
      fileControl.upload = {
        described: "",
        nearby: "",
        shown: true,
        inputFiles: [],
      };
    }
    return baseObserve();
  };

  let turn = 0;
  const toolContents: string[] = [];
  const client: LLMClient = {
    chatWithTools: vi.fn<LLMClient["chatWithTools"]>(async (messages) => {
      await Promise.resolve();
      const latestTool = [...messages].reverse().find((m) => m.role === "tool");
      if (latestTool) toolContents.push(String(latestTool.content ?? ""));
      turn += 1;
      if (turn === 1) {
        return {
          content: "",
          toolCalls: [
            {
              id: "u1",
              type: "function",
              function: {
                name: "upload",
                arguments: JSON.stringify({ ref: "c0", documentId: "resume" }),
              },
            },
          ],
        };
      }
      if (turn === 2) {
        observePhase = 1;
        return {
          content: "",
          toolCalls: [
            {
              id: "o1",
              type: "function",
              function: { name: "observe", arguments: "{}" },
            },
          ],
        };
      }
      if (turn === 3) {
        observePhase = 2;
        return {
          content: "",
          toolCalls: [
            {
              id: "o2",
              type: "function",
              function: { name: "observe", arguments: "{}" },
            },
          ],
        };
      }
      if (turn === 4) {
        observePhase = 3;
        return {
          content: "",
          toolCalls: [
            {
              id: "o3",
              type: "function",
              function: { name: "observe", arguments: "{}" },
            },
          ],
        };
      }
      return {
        content: "",
        toolCalls: [
          {
            id: "f1",
            type: "function",
            function: {
              name: "finish",
              arguments: JSON.stringify({ reason: "Checked upload states." }),
            },
          },
        ],
      };
    }),
  };

  await runApplyAgent(input, client);
  const afterPending = toolContents[1] ?? "";
  const afterRejected = toolContents[2] ?? "";
  const afterCleared = toolContents[3] ?? "";

  // Pending file still present in input -> reported as Upload status (pending), NOT an upload reset!
  expect(afterPending).not.toContain("Upload resets observed");
  expect(afterPending).toContain(
    "Upload status on this screen: Attach resume/CV: candidate-resume.pdf (pending).",
  );

  // Rejected file still present in input -> reported as Upload status (rejected), NOT an upload reset!
  expect(afterRejected).not.toContain("Upload resets observed");
  expect(afterRejected).toContain(
    "Upload status on this screen: Attach resume/CV: candidate-resume.pdf (rejected: File scan failed).",
  );

  // Genuinely cleared control -> counted as 1 upload reset!
  expect(afterCleared).toContain(
    "Upload resets observed on this screen: 1 (Attach resume/CV: candidate-resume.pdf cleared after being attached).",
  );
});

test("fresh outcome_uncertain send counts as 1 uncertain and mailbox codes typed into ordinary fields stay out of reviewFilled", async () => {
  let onMailbox = false;
  let typedValue = "";
  const employerPage = (): RawApplyPage => ({
    ...page({
      url: "https://apply.example.test/jobs/privacy-check",
      controls: [
        {
          ...nameControl(),
          id: "notes",
          name: "notes",
          label: "Additional notes",
          value: typedValue,
        },
      ],
    }),
    tabs: [
      {
        id: "tab-0",
        primary: true,
        active: !onMailbox,
        url: "https://apply.example.test/jobs/privacy-check",
        title: "Apply",
      },
      ...(onMailbox
        ? [
            {
              id: "tab-1",
              primary: false,
              active: true,
              url: "https://mail.google.com/mail/u/0/#inbox",
              title: "Inbox",
            },
          ]
        : []),
    ],
  });
  const mailboxPage = (): RawApplyPage => ({
    ...page({
      url: "https://mail.google.com/mail/u/0/#inbox",
      title: "Inbox",
      bodyText: "Sent: Dec 3\n1947 is your verification code.",
      controls: [],
      actions: [],
    }),
    tabs: [
      {
        id: "tab-0",
        primary: true,
        active: false,
        url: "https://apply.example.test/jobs/privacy-check",
        title: "Apply",
      },
      {
        id: "tab-1",
        primary: false,
        active: true,
        url: "https://mail.google.com/mail/u/0/#inbox",
        title: "Inbox",
      },
    ],
  });
  const input = config(employerPage());
  input.sources.profile.email = "robin@example.test";
  input.authority.mode = "autonomous_submit";
  input.hands = {
    ...input.hands,
    observe: vi.fn(() =>
      Promise.resolve(
        buildApplyFormObservation(
          onMailbox ? mailboxPage() : employerPage(),
          "2026-12-03T10:00:00.000Z",
        ),
      ),
    ),
    fillText: vi.fn((_ref: string, text: string) => {
      typedValue = text;
      return Promise.resolve({ ok: true as const, observedValue: text });
    }),
    openTab: vi.fn(() => {
      onMailbox = true;
      return Promise.resolve({
        ok: true as const,
        url: "https://mail.google.com/mail/u/0/#inbox",
      });
    }),
    switchTab: vi.fn((tabId: string) => {
      onMailbox = tabId === "tab-1";
      return Promise.resolve({
        ok: true as const,
        url: onMailbox
          ? "https://mail.google.com/mail/u/0/#inbox"
          : "https://apply.example.test/jobs/privacy-check",
      });
    }),
  };
  let capturedSubmitReview: unknown = null;
  input.submitApplication = vi.fn((_decision, context: unknown) => {
    capturedSubmitReview = context ?? null;
    return Promise.resolve({
      outcome: "outcome_uncertain" as const,
      content: "Send press recorded.",
      requestsAfterClick: [
        {
          method: "POST",
          host: "apply.example.test",
          path: "/jobs/privacy-check/submit",
          status: 400,
          finalSubmit: true,
          failure: null,
        },
      ],
    });
  });
  const client = model([
    {
      name: "open_tab",
      args: { url: "https://mail.google.com/mail/u/0/#inbox" },
    },
    { name: "switch_tab", args: { tabId: "tab-0" } },
    { name: "type", args: { ref: "c0", text: "1947" } },
    { name: "submit_application", id: "send-uncertain-1", args: { ref: "a0" } },
    done,
  ]);
  const result = await runApplyAgent(input, client);
  const afterSendContent = String(
    vi.mocked(client.chatWithTools).mock.calls.at(-1)?.[0]?.at(-1)?.content ??
      "",
  );
  // Fresh outcome_uncertain receipt counts as 1 uncertain (not 0 uncertain).
  expect(afterSendContent).toContain("0 failed, 1 uncertain");
  // Four-digit emailed code ("1947") typed into ordinary field NEVER reaches submit review or final reviewFilled.
  expect(JSON.stringify(capturedSubmitReview)).not.toContain("1947");
  expect(JSON.stringify(result.reviewFilled)).not.toContain("1947");
});

test("own_browser handoff preserves Full Name, Email, and HTTP-400-wiped fields after a Gmail receipt check and tells the model not to refill", async () => {
  const employerUrl = "https://jobs.eu.lever.co/creatio/role-1/apply";
  const mailUrl = "https://mail.google.com/mail/u/0/#inbox";
  let onMailbox = false;
  const fullNameControl: RawApplyControl = {
    ...nameControl(),
    index: 0,
    id: "full-name",
    name: "name",
    label: "Full name",
    value: "",
  };
  const emailControl: RawApplyControl = {
    ...nameControl(),
    index: 1,
    id: "email",
    name: "email",
    inputType: "email",
    label: "Email",
    value: "",
  };
  const locationControl: RawApplyControl = {
    ...nameControl(),
    index: 2,
    id: "location",
    name: "location",
    label: "Current location",
    value: "",
  };
  const resumeControl: RawApplyControl = {
    ...nameControl(),
    index: 3,
    id: "resume",
    name: "resume",
    inputType: "file",
    label: "Resume/CV",
    value: "",
    upload: { described: "", nearby: "", shown: true, inputFiles: [] },
  };
  const employerPage = (): RawApplyPage => ({
    ...page({
      url: employerUrl,
      controls: [fullNameControl, emailControl, locationControl, resumeControl],
      bodyText: "Apply for Senior Engineer at Creatio",
    }),
    tabs: [
      {
        id: "tab-0",
        primary: true,
        active: !onMailbox,
        url: employerUrl,
        title: "Creatio",
      },
      ...(onMailbox
        ? [
            {
              id: "tab-1",
              primary: false,
              active: true,
              url: mailUrl,
              title: "Gmail",
            },
          ]
        : []),
    ],
  });
  const mailboxPage = (): RawApplyPage => ({
    ...page({
      url: mailUrl,
      title: "Gmail",
      bodyText:
        "Google Account: Robin Ashford <robin@example.test>\nInbox — Private Bank Notice 991234 — No results for Creatio.",
      controls: [],
      actions: [],
    }),
    tabs: [
      {
        id: "tab-0",
        primary: true,
        active: false,
        url: employerUrl,
        title: "Creatio",
      },
      {
        id: "tab-1",
        primary: false,
        active: true,
        url: mailUrl,
        title: "Gmail",
      },
    ],
  });
  const input = config(employerPage());
  input.companion = { state: "available" };
  input.sources.profile.email = "robin@example.test";
  input.authority.mode = "autonomous_submit";
  input.sources.documents = [
    {
      id: "resume",
      fileName: "candidate-resume.pdf",
      label: "Resume",
      kind: "resume",
      mimeType: "application/pdf",
      loadBytes: () => Promise.resolve(new Uint8Array([1, 2, 3])),
    },
  ];
  input.hands = {
    ...input.hands,
    observe: vi.fn(() =>
      Promise.resolve(
        buildApplyFormObservation(
          onMailbox ? mailboxPage() : employerPage(),
          "2026-12-03T10:00:00.000Z",
        ),
      ),
    ),
    fillText: vi.fn((ref: string, text: string) => {
      if (ref === "c0") fullNameControl.value = text;
      else if (ref === "c1") emailControl.value = text;
      else if (ref === "c2") locationControl.value = text;
      return Promise.resolve({ ok: true as const, observedValue: text });
    }),
    uploadFile: vi.fn(() => {
      resumeControl.upload = {
        described: "candidate-resume.pdf",
        nearby: "candidate-resume.pdf",
        shown: true,
        fileName: "candidate-resume.pdf",
        selectedFileName: "candidate-resume.pdf",
        fileSize: 3,
        network: "accepted",
        inputFiles: [{ name: "candidate-resume.pdf", size: 3 }],
      };
      return Promise.resolve({
        ok: true as const,
        observedValue: "candidate-resume.pdf",
      });
    }),
    openTab: vi.fn(() => {
      onMailbox = true;
      return Promise.resolve({ ok: true as const, url: mailUrl });
    }),
    closeTab: vi.fn(() => {
      onMailbox = false;
      return Promise.resolve({ ok: true as const, url: employerUrl });
    }),
    closeAuxiliaryTabs: vi.fn(() => {
      onMailbox = false;
      return Promise.resolve();
    }),
  };
  input.submitApplication = vi.fn(() => {
    // Simulate Lever HTTP 400 wiping Location and Resume on server-side rejection.
    locationControl.value = "";
    resumeControl.upload = {
      described: "",
      nearby: "",
      shown: true,
      inputFiles: [],
    };
    return Promise.resolve({
      outcome: "outcome_uncertain" as const,
      content:
        "Send press recorded. HTTP 400: There was an error verifying your application.",
      requestsAfterClick: [
        {
          method: "POST",
          host: "jobs.eu.lever.co",
          path: "/creatio/role-1/apply",
          status: 400,
          finalSubmit: true,
          failure: null,
          responseText: "There was an error verifying your application.",
        },
      ],
    });
  });
  input.recordSendOutcome = vi.fn().mockResolvedValue({
    recorded: true,
    content: "Outcome recorded.",
  });

  const client = model([
    { name: "open_tab", args: { url: mailUrl } },
    {
      name: "record_send_investigation",
      args: { channel: "mailbox", result: "no_receipt_observed" },
    },
    { name: "close_tab", args: { tabId: "tab-1" } },
    {
      name: "fill_fields",
      args: {
        fields: [
          { tool: "type", ref: "c0", text: "Robin Ashford" },
          { tool: "type", ref: "c1", text: "robin@example.test" },
          { tool: "type", ref: "c2", text: "Austin, TX" },
          { tool: "upload", ref: "c3", documentId: "resume" },
        ],
      },
    },
    { name: "submit_application", id: "creatio-send-1", args: { ref: "a0" } },
    {
      name: "record_send_outcome",
      args: {
        sendCallId: "creatio-send-1",
        outcome: "failed",
        evidence: "HTTP 400: There was an error verifying your application.",
      },
    },
    {
      name: "finish",
      args: {
        reason:
          "Lever rejected submission with HTTP 400: There was an error verifying your application.",
        needsPerson: true,
        continueInCompanion: true,
        forPerson: [
          {
            onPage: "own_browser",
            instructions: `Open ${employerUrl} in your own browser and submit using the Answer sheet.`,
          },
        ],
      },
    },
  ]);

  const dir = mkdtempSync(join(tmpdir(), "nestor-creatio-audit-"));
  const previousTraceDir = process.env.NESTOR_RUN_TRACE_DIR;
  process.env.NESTOR_RUN_TRACE_DIR = dir;
  let result!: Awaited<ReturnType<typeof runApplyAgent>>;
  try {
    result = await runApplyAgent(input, client);
    const traceEvents = readdirSync(dir)
      .filter((name) => name.endsWith(".jsonl"))
      .flatMap((name) =>
        readFileSync(join(dir, name), "utf8")
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line) as Record<string, unknown>),
      );
    const rawTrace = JSON.stringify(traceEvents);
    expect(rawTrace).not.toContain("Private Bank Notice");
    expect(rawTrace).not.toContain("991234");
    expect(rawTrace).not.toContain("mail.google.com");
    expect(
      traceEvents.find(
        (ev) => ev.event === "tool_call" && ev.name === "submit_application",
      )?.result,
    ).toContain("HTTP 400: There was an error verifying your application.");
    expect(
      traceEvents.find(
        (ev) => ev.event === "tool_call" && ev.name === "record_send_outcome",
      )?.arguments,
    ).toContain("HTTP 400: There was an error verifying your application.");
    const applyOutcome = traceEvents.find((ev) => ev.event === "apply_outcome");
    expect(applyOutcome).toMatchObject({
      outcome: "paused",
      pauseCount: 1,
      failedCount: 1,
    });
    expect(
      (
        applyOutcome?.pauses as
          | Array<{ blocker?: { code?: string } }>
          | undefined
      )?.[0]?.blocker?.code,
    ).toBe("browser_blocked");
  } finally {
    if (previousTraceDir === undefined) delete process.env.NESTOR_RUN_TRACE_DIR;
    else process.env.NESTOR_RUN_TRACE_DIR = previousTraceDir;
    rmSync(dir, { recursive: true, force: true });
  }
  expect(
    result.reviewFilled?.map(({ label, answer }) => [label, answer.value]),
  ).toEqual([
    ["Full name", "Robin Ashford"],
    ["Email", "robin@example.test"],
    ["Current location", "Austin, TX"],
  ]);
  expect(result.reviewAttachments?.map((a) => a.fileName)).toEqual([
    "candidate-resume.pdf",
  ]);
  expect(result.companionContinuation).toEqual({
    failedSendIds: ["creatio-send-1"],
  });
  const afterRecordOutcome = String(
    vi.mocked(client.chatWithTools).mock.calls.at(-1)?.[0]?.at(-1)?.content ??
      "",
  );
  expect(afterRecordOutcome).toMatch(/own_browser/u);
  expect(afterRecordOutcome).toMatch(/without refilling|no refill/iu);
});

test("compacts legacy raw HTML responseText with Bugsnag scripts in Earlier application state and uncertainSendObservations", async () => {
  const legacyHtml = `<!DOCTYPE html><html><head><title>Application error</title><script data-apikey="bugsnag-legacy-key-999">${"x".repeat(40_000)}</script></head><body><div role="alert">Security verification failed.</div><p>Please try again in your browser.</p></body></html>`;
  const source = page({ url: "https://jobs.lever.co/olo/role-1/apply" });
  const input = config(source);
  input.earlierAttemptProgress = [
    {
      attempt: 1,
      pageUrl: "https://jobs.lever.co/olo/role-1/apply",
      step: { label: null, index: null, total: null },
      filledFields: ["Full name"],
      uploadedFiles: [],
      sends: [
        {
          sendCallId: "olo-send-1",
          observation: {
            pageUrl: "https://jobs.lever.co/olo/role-1/apply",
            headings: ["Apply"],
            step: { label: null, index: null, total: null },
            answeredFields: ["Full name"],
            missingRequiredFields: [],
            invalidFields: [],
          },
          filledValues: [{ field: "Full name", value: "Robin Ashford" }],
          afterPress: [
            {
              tool: "submit_application",
              requests: [
                {
                  method: "POST",
                  host: "jobs.lever.co",
                  path: "/olo/role-1/apply",
                  status: 400,
                  failure: null,
                  finalSubmit: true,
                  responseText: legacyHtml,
                },
              ],
              headings: ["Apply"],
              sendControlPresent: true,
            },
          ],
        },
      ],
    },
  ];
  input.uncertainSendObservations = [
    {
      sendCallId: "olo-send-2",
      observation: {
        pageUrl: "https://jobs.lever.co/olo/role-1/apply",
        headings: ["Apply"],
        step: { label: null, index: null, total: null },
        answeredFields: ["Full name"],
        missingRequiredFields: [],
        invalidFields: [],
      },
      filledValues: [{ field: "Full name", value: "Robin Ashford" }],
      afterPress: [
        {
          tool: "submit_application",
          requests: [
            {
              method: "POST",
              host: "jobs.lever.co",
              path: "/olo/role-1/apply",
              status: 400,
              failure: null,
              finalSubmit: true,
              responseText: legacyHtml,
            },
          ],
          headings: ["Apply"],
          sendControlPresent: true,
        },
      ],
    },
  ];
  const client = model([done]);
  await runApplyAgent(input, client);
  const openingMessages = (
    vi.mocked(client.chatWithTools).mock.calls[0]?.[0] ?? []
  )
    .map((m) => String(m.content ?? ""))
    .join("\n");
  expect(openingMessages).toContain("Security verification failed.");
  expect(openingMessages).not.toContain("<script");
  expect(openingMessages).not.toContain("bugsnag-legacy-key-999");
  expect(openingMessages.length).toBeLessThan(60_000);
});

test("profile postal code (847291) and short saved answer (1947) never exempt emailed codes from tool_call, reviewFilled, or saveProgress redaction", async () => {
  const dir = mkdtempSync(join(tmpdir(), "nestor-postal-exempt-"));
  const previousTraceDir = process.env.NESTOR_RUN_TRACE_DIR;
  process.env.NESTOR_RUN_TRACE_DIR = dir;
  let onMailbox = false;
  let codeFieldA = "";
  let codeFieldB = "";
  const employerPage = (): RawApplyPage => ({
    ...page({
      url: "https://apply.example.test/jobs/postal-check",
      controls: [
        {
          ...nameControl(),
          index: 0,
          id: "field_a",
          name: "field_a",
          label: "Additional note A",
          value: codeFieldA,
        },
        {
          ...nameControl(),
          index: 1,
          id: "field_b",
          name: "field_b",
          label: "Additional note B",
          value: codeFieldB,
        },
      ],
    }),
    tabs: [
      {
        id: "tab-0",
        primary: true,
        active: !onMailbox,
        url: "https://apply.example.test/jobs/postal-check",
        title: "Apply",
      },
      ...(onMailbox
        ? [
            {
              id: "tab-1",
              primary: false,
              active: true,
              url: "https://mail.google.com/mail/u/0/#inbox",
              title: "Inbox",
            },
          ]
        : []),
    ],
  });
  const mailboxPage = (): RawApplyPage => ({
    ...page({
      url: "https://mail.google.com/mail/u/0/#inbox",
      title: "Inbox",
      bodyText: "Primary code: 847291\nBackup code: 1947",
      controls: [],
      actions: [],
    }),
    tabs: [
      {
        id: "tab-0",
        primary: true,
        active: false,
        url: "https://apply.example.test/jobs/postal-check",
        title: "Apply",
      },
      {
        id: "tab-1",
        primary: false,
        active: true,
        url: "https://mail.google.com/mail/u/0/#inbox",
        title: "Inbox",
      },
    ],
  });
  const input = config(employerPage());
  input.sources.profile.postalCode = "847291";
  input.sources.reusableAnswers = [
    CandidateReusableAnswerSchema.parse({
      id: "saved-short",
      label: "Birth year",
      question: "Birth year",
      answer: "1947",
    }),
  ];
  const savedProgressSnapshots: ApplicationAttemptProgress[] = [];
  input.saveAttemptProgress = (progress) => {
    savedProgressSnapshots.push(progress);
  };
  input.hands = {
    ...input.hands,
    observe: vi.fn(() =>
      Promise.resolve(
        buildApplyFormObservation(
          onMailbox ? mailboxPage() : employerPage(),
          "2026-12-03T10:00:00.000Z",
        ),
      ),
    ),
    fillText: vi.fn((ref: string, text: string) => {
      if (ref === "c0") codeFieldA = text;
      if (ref === "c1") codeFieldB = text;
      return Promise.resolve({ ok: true as const, observedValue: text });
    }),
    openTab: vi.fn(() => {
      onMailbox = true;
      return Promise.resolve({
        ok: true as const,
        url: "https://mail.google.com/mail/u/0/#inbox",
      });
    }),
    switchTab: vi.fn((tabId: string) => {
      onMailbox = tabId === "tab-1";
      return Promise.resolve({
        ok: true as const,
        url: onMailbox
          ? "https://mail.google.com/mail/u/0/#inbox"
          : "https://apply.example.test/jobs/postal-check",
      });
    }),
  };
  const client = model([
    {
      name: "open_tab",
      args: { url: "https://mail.google.com/mail/u/0/#inbox" },
    },
    { name: "switch_tab", args: { tabId: "tab-0" } },
    {
      name: "type",
      args: { ref: "c0", text: "847291", storedFactId: "profile.postalCode" },
    },
    {
      name: "type",
      args: {
        ref: "c1",
        text: "1947",
        storedFactId: "answerLibrary.saved-short",
      },
    },
    done,
  ]);
  try {
    const result = await runApplyAgent(input, client);
    expect(JSON.stringify(result.reviewFilled)).not.toContain("847291");
    expect(JSON.stringify(result.reviewFilled)).not.toContain("1947");
    expect(JSON.stringify(savedProgressSnapshots)).not.toContain("847291");
    expect(JSON.stringify(savedProgressSnapshots)).not.toContain("1947");
    const traceEvents = readdirSync(dir)
      .filter((name) => name.endsWith(".jsonl"))
      .flatMap((name) =>
        readFileSync(join(dir, name), "utf8")
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line) as Record<string, unknown>),
      );
    const openTabIndex = traceEvents.findIndex(
      (ev) => ev.event === "tool_call_started" && ev.name === "open_tab",
    );
    expect(openTabIndex).toBeGreaterThanOrEqual(0);
    const postMailboxEvents = traceEvents.slice(openTabIndex);
    const rawPostMailboxTrace = JSON.stringify(postMailboxEvents);
    expect(rawPostMailboxTrace).not.toContain("847291");
    expect(rawPostMailboxTrace).not.toContain("1947");
    const typeCalls = postMailboxEvents.filter(
      (ev) =>
        (ev.event === "tool_call" || ev.event === "tool_call_started") &&
        ev.name === "type",
    );
    expect(typeCalls.length).toBeGreaterThanOrEqual(4);
    for (const ev of typeCalls) {
      expect(String(ev.arguments)).toContain("[code omitted]");
      expect(String(ev.arguments)).not.toContain("847291");
      expect(String(ev.arguments)).not.toContain("1947");
    }
  } finally {
    if (previousTraceDir === undefined) delete process.env.NESTOR_RUN_TRACE_DIR;
    else process.env.NESTOR_RUN_TRACE_DIR = previousTraceDir;
    rmSync(dir, { recursive: true, force: true });
  }
});

test.each(["form tools", "keyboard and pointer"])(
  "own_browser handoff restores site-wiped fields without resurrecting fields explicitly cleared by the model after Send using %s",
  async (method) => {
    const employerUrl = "https://jobs.eu.lever.co/creatio/role-clear/apply";
    let locationValue = "Austin, TX";
    let notesValue = "Keep this note";
    let consentChecked = true;
    const employerPage = (): RawApplyPage =>
      page({
        url: employerUrl,
        controls: [
          {
            ...nameControl(),
            index: 0,
            id: "full-name",
            name: "name",
            label: "Full name",
            value: "Robin Ashford",
          },
          {
            ...nameControl(),
            index: 1,
            id: "location",
            name: "location",
            label: "Current location",
            value: locationValue,
          },
          {
            ...nameControl(),
            index: 2,
            id: "notes",
            name: "notes",
            label: "Additional note",
            value: notesValue,
            interaction: { focused: true, editRevision: notesValue ? 0 : 1 },
          },
          {
            ...nameControl(),
            index: 3,
            tagName: "input",
            inputType: "checkbox",
            interaction: {
              focused: false,
              editRevision: consentChecked ? 0 : 2,
            },
            id: "consent",
            name: "consent",
            label: "Marketing updates",
            value: "yes",
            checked: consentChecked,
          },
        ],
      });
    const input = config(employerPage());
    input.authority.mode = "autonomous_submit";
    input.hands = {
      ...input.hands,
      observe: vi.fn(() =>
        Promise.resolve(
          buildApplyFormObservation(employerPage(), "2026-12-03T10:00:00.000Z"),
        ),
      ),
      fillText: vi.fn((ref: string, text: string) => {
        if (ref === "c2") notesValue = text;
        return Promise.resolve({ ok: true as const, observedValue: text });
      }),
      setToggle: vi.fn((ref: string, checked: boolean) => {
        if (ref === "c3") consentChecked = checked;
        return Promise.resolve({
          ok: true as const,
          observedValue: checked ? "Yes" : "No",
        });
      }),
    };
    input.submitApplication = vi.fn(() => {
      // In the keyboard case the site clears Location on the next edit.
      if (method === "form tools") locationValue = "";
      return Promise.resolve({
        sendCallId: "send-clear-check",
        outcome: "not_submitted" as const,
        content: "HTTP 400 verification failure.",
        requestsAfterClick: [
          {
            method: "POST",
            host: "jobs.eu.lever.co",
            path: "/creatio/role-clear/apply",
            status: 400,
            finalSubmit: true,
            failure: null,
          },
        ],
      });
    });
    input.recordSendOutcome = vi.fn(() =>
      Promise.resolve({ recorded: true, content: "Recorded failed." }),
    );
    input.hands.typeKeys = () => {
      // The site rejects a non-empty replacement and clears the field.
      locationValue = "";
      return Promise.resolve({ ok: true, observedValue: "" });
    };
    input.hands.pressKey = (_ref, key) => {
      if (key === "Backspace") notesValue = "";
      return Promise.resolve({ ok: true, observedValue: key });
    };
    input.hands.pointer = () => {
      consentChecked = false;
      return Promise.resolve({ ok: true, observedValue: "click" });
    };
    const client = model([
      {
        name: "submit_application",
        id: "send-clear-check",
        args: { ref: "a0" },
      },
      {
        name: "record_send_outcome",
        args: {
          sendCallId: "send-clear-check",
          outcome: "failed",
          evidence: "HTTP 400",
        },
      },
      // Model deliberately clears Additional note and unchecks Marketing updates after Send.
      ...(method === "form tools"
        ? [
            { name: "type", args: { ref: "c2", text: "" } },
            { name: "set_checkbox", args: { ref: "c3", checked: false } },
          ]
        : [
            { name: "type_keys", args: { ref: "c1", text: "Austin, Texas" } },
            { name: "press_key", args: { key: "ControlOrMeta+A" } },
            { name: "press_key", args: { key: "Backspace" } },
            { name: "pointer", args: { action: "click", x: 100, y: 200 } },
          ]),
      {
        name: "finish",
        args: {
          reason: "Handing off to own browser after HTTP 400.",
          needsPerson: true,
          forPerson: [
            {
              onPage: "own_browser",
              instructions: "Submit in your own browser.",
            },
          ],
        },
      },
    ]);
    const result = await runApplyAgent(input, client);
    const entries = result.reviewFilled?.map(({ label, answer }) => [
      label,
      answer.value,
    ]);
    // Site-wiped Location IS restored; deliberately cleared Additional note is NOT resurrected; Marketing updates stays No (not resurrected to Yes).
    expect(entries).toContainEqual(["Full name", "Robin Ashford"]);
    expect(entries).toContainEqual(["Current location", "Austin, TX"]);
    expect(entries?.some(([label]) => label === "Additional note")).toBe(false);
    expect(entries).toContainEqual(["Marketing updates", "No"]);
    expect(result.postSendClearedLabels).toContain("additional note");
  },
);

test("compactResponseText strips scripts from inline HTML fragments and prefixed HTML responses while keeping visible prefix and alert text", () => {
  const inlineFragment =
    "<strong>Submission blocked</strong><script>window.__BUGSNAG__='secret-payload'</script><p>Please retry.</p>";
  const compactedInline = compactResponseText(inlineFragment);
  expect(compactedInline).toContain("Submission blocked");
  expect(compactedInline).toContain("Please retry.");
  expect(compactedInline).not.toContain("<script");
  expect(compactedInline).not.toContain("__BUGSNAG__");

  const prefixedHtml = `HTTP 400: <html><head><script>${"var s=1;".repeat(2000)}</script></head><body><div role='alert'>Verification failed</div></body></html>`;
  const compactedPrefixed = compactResponseText(prefixedHtml);
  expect(compactedPrefixed).toBe("HTTP 400: Verification failed");
  expect(compactedPrefixed).not.toContain("<script");

  const bracketedHtml =
    "[HTTP 400] <div>Blocked<script>window.__LEAK__='bad'</script><p>Try again</p></div>";
  const compactedBracketed = compactResponseText(bracketedHtml);
  expect(compactedBracketed).toBe("[HTTP 400] Blocked Try again");
  expect(compactedBracketed).not.toContain("<script");
  expect(compactedBracketed).not.toContain("__LEAK__");

  const longPrefixHtml = `${"prefix-".repeat(100)}<div><script>alert('bad')</script><p>Failure</p></div>`;
  const capped = compactResponseText(longPrefixHtml, undefined, {
    maxChars: 120,
  });
  expect(capped).toBeDefined();
  expect(capped!.length).toBeLessThanOrEqual(120);
  expect(capped).toContain("[Response body truncated]");
  expect(capped).not.toContain("<script");
  expect(capped).not.toContain("alert");

  const jsonWithComment = JSON.stringify({
    error: "Unexpected <!-- token in input",
    field: "email",
  });
  expect(compactResponseText(jsonWithComment, "application/json")).toBe(
    jsonWithComment,
  );
  expect(compactResponseText(jsonWithComment)).toBe(jsonWithComment);

  // Oversized JSON containing literal "<!--" must preserve its structured format across both capture (16 KiB) and replay compaction.
  const oversizedJson = JSON.stringify({
    error: "Unexpected <!-- token in input",
    field: "email",
    details: "x".repeat(20_000),
  });
  const captured = compactResponseText(oversizedJson, "application/json", {
    maxChars: 16_384,
  });
  expect(captured).toBeDefined();
  expect(captured).toContain('"field":"email"');
  expect(captured).toContain("[Response body truncated]");
  const replayed = compactAfterPressObservations([
    {
      tool: "submit_application",
      headings: null,
      sendControlPresent: true,
      requests: [
        {
          method: "POST",
          host: "apply.example.test",
          path: "/submit",
          status: 400,
          failure: null,
          finalSubmit: true,
          responseText: captured,
        },
      ],
    },
  ]);
  const replayedText = replayed?.[0]?.requests[0]?.responseText;
  expect(replayedText).toBeDefined();
  expect(replayedText).toContain('"error":"Unexpected <!-- token in input"');
  expect(replayedText).toContain('"field":"email"');

  // Truncated JSON array whose first element is a long string spanning the cutoff (both 16 KiB and 256 KiB) must not collapse to HTML.
  const longArrayJson = JSON.stringify([
    `Unexpected <!-- token ${"a".repeat(270_000)}`,
  ]);
  for (const captureLimit of [16_384, 256 * 1024]) {
    const capturedArr = compactResponseText(longArrayJson, "application/json", {
      maxChars: captureLimit,
    });
    expect(capturedArr).toBeDefined();
    expect(capturedArr).toContain("[Response body truncated]");
    const replayedArr = compactAfterPressObservations([
      {
        tool: "submit_application",
        headings: null,
        sendControlPresent: true,
        requests: [
          {
            method: "POST",
            host: "apply.example.test",
            path: "/submit",
            status: 400,
            failure: null,
            finalSubmit: true,
            responseText: capturedArr,
          },
        ],
      },
    ]);
    const replayedArrText = replayedArr?.[0]?.requests[0]?.responseText;
    expect(replayedArrText).toBeDefined();
    expect(replayedArrText!.length).toBeGreaterThan(1000);
    expect(replayedArrText).toContain('["Unexpected <!-- token ');
  }
});

test("typing a 3-digit emailed code into an ordinary input triggers verification handling and never saves the code", async () => {
  const employerUrl = "https://apply.example.test/jobs/three-digit-code";
  const mailUrl = "https://mail.google.com/mail/u/0/#inbox";
  let onMailbox = false;
  let typedValue = "";
  const employerPage = (): RawApplyPage =>
    page({
      url: employerUrl,
      controls: [
        {
          ...nameControl(),
          index: 0,
          id: "notes",
          name: "notes",
          label: "Additional notes",
          value: typedValue,
          required: false,
        },
      ],
      tabs: [
        {
          id: "tab-0",
          primary: true,
          active: !onMailbox,
          url: employerUrl,
          title: "Apply",
        },
        ...(onMailbox
          ? [
              {
                id: "tab-1",
                primary: false,
                active: true,
                url: mailUrl,
                title: "Inbox",
              },
            ]
          : []),
      ],
    });
  const mailboxPage = (): RawApplyPage =>
    page({
      url: mailUrl,
      title: "Inbox",
      bodyText: "Subject: Verification\nYour one-time code is 123.",
      controls: [],
      tabs: [
        {
          id: "tab-0",
          primary: true,
          active: false,
          url: employerUrl,
          title: "Apply",
        },
        {
          id: "tab-1",
          primary: false,
          active: true,
          url: mailUrl,
          title: "Inbox",
        },
      ],
    });
  const input = config(employerPage());
  input.hands = {
    ...input.hands,
    observe: vi.fn(() =>
      Promise.resolve(
        buildApplyFormObservation(
          onMailbox ? mailboxPage() : employerPage(),
          "2026-12-03T10:00:00.000Z",
        ),
      ),
    ),
    fillText: vi.fn<ApplyPageHands["fillText"]>((_ref, value) => {
      typedValue = value;
      return Promise.resolve({ ok: true, observedValue: value });
    }),
    openTab: vi.fn(() => {
      onMailbox = true;
      return Promise.resolve({ ok: true as const, url: mailUrl });
    }),
    switchTab: vi.fn((tabId: string) => {
      onMailbox = tabId === "tab-1";
      return Promise.resolve({
        ok: true as const,
        url: onMailbox ? mailUrl : employerUrl,
      });
    }),
  };

  const result = await runApplyAgent(
    input,
    model([
      { name: "open_tab", args: { url: mailUrl } },
      { name: "switch_tab", args: { tabId: "tab-0" } },
      { name: "type", args: { ref: "c0", text: "123" } },
      done,
    ]),
  );

  expect(input.hands.fillText).toHaveBeenCalledWith("c0", "123");
  expect(result.filled).toEqual([]);
  expect(result.reviewFilled).toEqual([]);
  expect(JSON.stringify(result)).not.toContain('"123"');
});

test("resumed run without a current-run send snapshot records explicit clears and removes them if refilled", async () => {
  const noteControl: RawApplyControl = {
    ...nameControl(),
    index: 0,
    id: "note",
    name: "note",
    label: "Additional note",
    value: "Old note",
    required: false,
  };
  const refilledControl: RawApplyControl = {
    ...nameControl(),
    index: 1,
    id: "city",
    name: "city",
    label: "Current city",
    value: "Old city",
    required: false,
  };
  const marketingControl: RawApplyControl = {
    ...nameControl(),
    index: 2,
    id: "marketing",
    name: "marketing",
    inputType: "checkbox",
    label: "Marketing updates",
    value: "on",
    checked: true,
    required: false,
  };
  let noteValue = "Old note";
  let cityValue = "Old city";
  let marketingChecked = true;
  const input = config(
    page({ controls: [noteControl, refilledControl, marketingControl] }),
  );
  input.hands.observe = vi.fn(() =>
    Promise.resolve(
      buildApplyFormObservation(
        page({
          controls: [
            { ...noteControl, value: noteValue },
            { ...refilledControl, value: cityValue },
            { ...marketingControl, checked: marketingChecked },
          ],
        }),
        "2026-12-03T10:00:00.000Z",
      ),
    ),
  );
  input.hands.fillText = vi.fn<ApplyPageHands["fillText"]>((ref, value) => {
    if (ref === "c0") noteValue = value;
    if (ref === "c1") cityValue = value;
    return Promise.resolve({ ok: true, observedValue: value });
  });
  input.hands.setToggle = vi.fn<ApplyPageHands["setToggle"]>(
    (_ref, checked) => {
      marketingChecked = checked;
      return Promise.resolve({
        ok: true,
        observedValue: checked ? "checked" : "unchecked",
      });
    },
  );

  const result = await runApplyAgent(
    input,
    model([
      { name: "type", args: { ref: "c0", text: "" } },
      { name: "type", args: { ref: "c1", text: "" } },
      { name: "type", args: { ref: "c1", text: "Austin, TX" } },
      { name: "set_checkbox", args: { ref: "c2", checked: false } },
      done,
    ]),
  );

  expect(result.postSendClearedLabels).toContain("additional note");
  expect(result.postSendClearedLabels).toContain("marketing updates");
  expect(result.postSendClearedLabels).not.toContain("current city");
  expect(
    result.postSendClearedFieldKeys?.some((key) => key.includes("note")),
  ).toBe(true);
  expect(
    result.postSendClearedFieldKeys?.some((key) => key.includes("marketing")),
  ).toBe(true);
  expect(
    result.postSendClearedFieldKeys?.some((key) => key.includes("city")),
  ).toBe(false);
});

test("own_browser handoff preserves a site-wiped keyed City answer when another keyed City field is deliberately cleared", async () => {
  const city1Control: RawApplyControl = {
    ...nameControl(),
    index: 0,
    id: "home_city",
    name: "home_city",
    label: "City",
    value: "",
    required: true,
  };
  const city2Control: RawApplyControl = {
    ...nameControl(),
    index: 1,
    id: "work_city",
    name: "work_city",
    label: "City",
    value: "",
    required: false,
  };
  let city1 = "";
  let city2 = "";
  const buildCurrentPage = (): RawApplyPage =>
    page({
      controls: [
        { ...city1Control, value: city1 },
        { ...city2Control, value: city2 },
      ],
    });
  const input = config(buildCurrentPage());
  input.authority = {
    ...input.authority,
    mode: "autonomous_submit",
    submitAuthorized: true,
  };
  input.hands.observe = vi.fn(() =>
    Promise.resolve(
      buildApplyFormObservation(buildCurrentPage(), "2026-12-03T10:00:00.000Z"),
    ),
  );
  input.hands.fillText = vi.fn<ApplyPageHands["fillText"]>((ref, value) => {
    if (ref === "c0") city1 = value;
    if (ref === "c1") city2 = value;
    return Promise.resolve({ ok: true, observedValue: value });
  });
  input.submitApplication = vi.fn(() => {
    // Simulate site wiping home_city after an anti-bot HTTP 400 rejection.
    city1 = "";
    return Promise.resolve({
      outcome: "not_submitted" as const,
      sendCallId: "send-two-cities",
      content: "HTTP 400 verification rejected; form wiped home_city.",
    });
  });
  input.recordSendOutcome = vi.fn(() =>
    Promise.resolve({ recorded: true, content: "Recorded failed." }),
  );

  const result = await runApplyAgent(
    input,
    model([
      { name: "type", args: { ref: "c0", text: "Prishtina" } },
      { name: "type", args: { ref: "c1", text: "London" } },
      {
        name: "submit_application",
        id: "send-two-cities",
        args: { ref: "a0" },
      },
      {
        name: "record_send_outcome",
        args: {
          sendCallId: "send-two-cities",
          outcome: "failed",
          evidence: "HTTP 400",
        },
      },
      // Model deliberately clears work_city (c1), NOT home_city (c0).
      { name: "type", args: { ref: "c1", text: "" } },
      {
        name: "finish",
        args: {
          reason:
            "Site anti-bot rejected submission. Finish in your own browser.",
          needsPerson: true,
          forPerson: [
            {
              onPage: "own_browser",
              instructions: "Submit in your own browser.",
            },
          ],
        },
      },
    ]),
  );

  const cityValues = (result.reviewFilled ?? [])
    .filter((entry) => entry.label === "City")
    .map((entry) => entry.answer.value);
  expect(cityValues).toEqual(["Prishtina"]);
});

test("site-rejected non-empty type preserves prior answer for own_browser handoff while explicit empty type still clears it", async () => {
  const cityControl: RawApplyControl = {
    ...nameControl(),
    index: 0,
    id: "home_city",
    name: "home_city",
    label: "City",
    value: "",
    required: true,
  };
  const noteControl: RawApplyControl = {
    ...nameControl(),
    index: 1,
    id: "additional_note",
    name: "additional_note",
    label: "Additional note",
    value: "",
    required: false,
  };
  let city = "";
  let note = "";
  let rejectCityWrites = false;
  const buildCurrentPage = (): RawApplyPage =>
    page({
      controls: [
        { ...cityControl, value: city },
        { ...noteControl, value: note },
      ],
    });
  const input = config(buildCurrentPage());
  input.authority = {
    ...input.authority,
    mode: "autonomous_submit",
    submitAuthorized: true,
  };
  input.hands.observe = vi.fn(() =>
    Promise.resolve(
      buildApplyFormObservation(buildCurrentPage(), "2026-12-03T10:00:00.000Z"),
    ),
  );
  input.hands.fillText = vi.fn<ApplyPageHands["fillText"]>((ref, value) => {
    if (ref === "c0") {
      // Simulate the site rejecting/wiping a non-empty retry back to "".
      city = rejectCityWrites ? "" : value;
      return Promise.resolve({ ok: true, observedValue: city });
    }
    if (ref === "c1") {
      note = value;
      return Promise.resolve({ ok: true, observedValue: note });
    }
    return Promise.resolve({ ok: true, observedValue: value });
  });
  input.submitApplication = vi.fn(() => {
    rejectCityWrites = true;
    city = "";
    return Promise.resolve({
      outcome: "not_submitted" as const,
      sendCallId: "send-site-rejected-type",
      content: "HTTP 400 verification rejected; form wiped City.",
    });
  });
  input.recordSendOutcome = vi.fn(() =>
    Promise.resolve({ recorded: true, content: "Recorded failed." }),
  );

  const result = await runApplyAgent(
    input,
    model([
      { name: "type", args: { ref: "c0", text: "Prishtina" } },
      { name: "type", args: { ref: "c1", text: "Remove me" } },
      {
        name: "submit_application",
        id: "send-site-rejected-type",
        args: { ref: "a0" },
      },
      {
        name: "record_send_outcome",
        args: {
          sendCallId: "send-site-rejected-type",
          outcome: "failed",
          evidence: "HTTP 400",
        },
      },
      // Non-empty retry on City is rejected/wiped to "" by the site: must preserve "Prishtina".
      { name: "type", args: { ref: "c0", text: "Prishtina" } },
      // Explicit clear on Additional note: must still clear it from handoff.
      { name: "type", args: { ref: "c1", text: "" } },
      {
        name: "finish",
        args: {
          reason:
            "Site anti-bot rejected submission. Finish in your own browser.",
          needsPerson: true,
          forPerson: [
            {
              onPage: "own_browser",
              instructions: "Submit in your own browser.",
            },
          ],
        },
      },
    ]),
  );

  expect(
    (result.reviewFilled ?? []).map((entry) => [
      entry.label,
      entry.answer.value,
    ]),
  ).toEqual([["City", "Prishtina"]]);
  expect(result.postSendClearedLabels ?? []).not.toContain("city");
  expect(result.postSendClearedLabels ?? []).toContain("additional note");
  expect(
    (result.postSendClearedFieldKeys ?? []).some((key) => key.includes("city")),
  ).toBe(false);
  expect(
    (result.postSendClearedFieldKeys ?? []).some((key) => key.includes("note")),
  ).toBe(true);
});

test("detached-control ok:false non-empty type preserves latest accepted answer instead of reverting to stale pre-send value", async () => {
  const cityControl: RawApplyControl = {
    ...nameControl(),
    index: 0,
    id: "home_city",
    name: "home_city",
    label: "City",
    value: "",
    required: true,
  };
  let city = "";
  let detachOnWrite = false;
  const buildCurrentPage = (): RawApplyPage =>
    page({
      controls: [{ ...cityControl, value: city }],
    });
  const input = config(buildCurrentPage());
  input.authority = {
    ...input.authority,
    mode: "autonomous_submit",
    submitAuthorized: true,
  };
  input.hands.observe = vi.fn(() =>
    Promise.resolve(
      buildApplyFormObservation(buildCurrentPage(), "2026-12-03T10:00:00.000Z"),
    ),
  );
  input.hands.fillText = vi.fn<ApplyPageHands["fillText"]>((ref, value) => {
    if (ref === "c0") {
      if (detachOnWrite) {
        // Simulate site detaching/clearing the control on a refused write (ok: false).
        city = "";
        return Promise.resolve({
          ok: false,
          error: "Element was detached from the DOM.",
          controlState: { present: false },
        });
      }
      city = value;
      return Promise.resolve({ ok: true, observedValue: city });
    }
    return Promise.resolve({ ok: true, observedValue: value });
  });
  input.submitApplication = vi.fn(() => {
    return Promise.resolve({
      outcome: "not_submitted" as const,
      sendCallId: "send-detached-control-refused",
      content: "HTTP 400 verification rejected.",
    });
  });
  input.recordSendOutcome = vi.fn(() =>
    Promise.resolve({ recorded: true, content: "Recorded failed." }),
  );

  let typeCalls = 0;
  const baseFillText = input.hands.fillText;
  input.hands.fillText = vi.fn<ApplyPageHands["fillText"]>((ref, value) => {
    typeCalls += 1;
    if (typeCalls === 3) detachOnWrite = true;
    return baseFillText(ref, value);
  });

  const result = await runApplyAgent(
    input,
    model([
      // 1. Pre-send value "Prishtina" captured in preSendReviewSnapshot.
      { name: "type", args: { ref: "c0", text: "Prishtina" } },
      {
        name: "submit_application",
        id: "send-detached-control-refused",
        args: { ref: "a0" },
      },
      {
        name: "record_send_outcome",
        args: {
          sendCallId: "send-detached-control-refused",
          outcome: "failed",
          evidence: "HTTP 400",
        },
      },
      // 2. Post-send newer accepted value "Tirana" succeeds.
      { name: "type", args: { ref: "c0", text: "Tirana" } },
      // 3. Subsequent non-empty write fails with ok:false and clears/detaches control.
      { name: "type", args: { ref: "c0", text: "Berlin" } },
      {
        name: "finish",
        args: {
          reason: "Site rejected submission. Finish in your own browser.",
          needsPerson: true,
          forPerson: [
            {
              onPage: "own_browser",
              instructions: "Submit in your own browser.",
            },
          ],
        },
      },
    ]),
  );

  // Handoff must keep the latest accepted answer ("Tirana"), NOT the stale pre-send "Prishtina".
  expect(
    (result.reviewFilled ?? []).map((entry) => [
      entry.label,
      entry.answer.value,
    ]),
  ).toEqual([["City", "Tirana"]]);
});

test("plain-string forPerson question when a phone dialing-code picker omits +383 produces a free-text Needs you card rather than trapping the person in wrong options", async () => {
  const formPage = page({
    url: "https://solstice.factorial.example/apply/full-stack",
    controls: [
      {
        index: 0,
        tagName: "select",
        inputType: "select",
        role: "",
        id: "phone_prefix",
        name: "phone_prefix",
        label: "Prefijo telefónico",
        groupLabel: "",
        placeholder: "",
        autocomplete: "",
        required: true,
        invalid: false,
        validationMessage: "",
        disabled: false,
        readOnly: false,
        visible: true,
        value: "",
        checked: false,
        multiple: false,
        options: ["Albania (+355)", "Spain (+34)", "Germany (+49)"],
        selectedOptionLabel: "",
      },
    ],
  });
  const policyQuestion =
    "When a phone dialing-code picker omits Kosovo (+383) and offers alternatives like Albania (+355) or Spain (+34), what should I do (pick a substitute, leave blank, or skip)?";
  const client = model([
    {
      name: "finish",
      args: {
        reason:
          "Phone dialing-code picker omits +383; asking the person once for their reusable policy.",
        needsPerson: true,
        forPerson: [policyQuestion],
      },
    },
  ]);
  const result = await runApplyAgent(config(formPage), client);
  const pause = result.pauses.find((p) => p.code === "question_needs_you");
  expect(pause?.questions).toHaveLength(1);
  expect(pause?.questions?.[0]).toMatchObject({
    prompt: policyQuestion,
    answerControlType: "text",
    answerOptions: [],
  });
});

test("distinguishes page-prefilled vs agent-set control provenance across initial load, side-effect auto-population, agent writes, and page mutation", async () => {
  const fullName = "Robin Ashford";
  let country = "";
  let phoneCodeItems: string[] = [];
  let phoneNumber = "";

  const currentPage = (): RawApplyPage =>
    page({
      controls: [
        {
          ...nameControl(),
          index: 0,
          id: "full_name",
          name: "full_name",
          label: "Full name",
          value: fullName,
        },
        {
          ...nameControl(),
          index: 1,
          tagName: "select",
          inputType: "select",
          role: "",
          id: "country",
          name: "country",
          label: "Country*",
          value: country,
          selectedOptionLabel: country,
          options: ["Kosovo", "Germany"],
        },
        {
          ...nameControl(),
          index: 2,
          tagName: "input",
          inputType: "text",
          role: "combobox",
          id: "country_phone_code",
          name: "country_phone_code",
          label: "Country Phone Code*",
          value: "",
          selectedItems: [...phoneCodeItems],
        },
        {
          ...nameControl(),
          index: 3,
          tagName: "input",
          inputType: "tel",
          role: "",
          id: "phone_number",
          name: "phone_number",
          label: "Phone Number*",
          value: phoneNumber,
        },
      ],
    });

  const input = config(currentPage());
  input.hands.observe = vi.fn(() =>
    Promise.resolve(
      buildApplyFormObservation(currentPage(), "2026-12-04T12:00:00.000Z"),
    ),
  );
  input.hands.chooseOption = vi.fn<ApplyPageHands["chooseOption"]>(
    (ref, option) => {
      if (ref === "c1") {
        country = option;
        // Side-effect: page JS auto-populates Country Phone Code* with Kosovo (+386).
        phoneCodeItems = ["Kosovo (+386)"];
      } else if (ref === "c2") {
        phoneCodeItems = [option];
      }
      return Promise.resolve({ ok: true, observedValue: option });
    },
  );
  input.hands.typeKeys = vi.fn<NonNullable<ApplyPageHands["typeKeys"]>>(
    (ref, text) => {
      if (ref === "c3") {
        phoneNumber = text;
        // Side-effect: page JS mutates Country Phone Code* back to Kosovo (+386).
        phoneCodeItems = ["Kosovo (+386)"];
      }
      return Promise.resolve({ ok: true, observedValue: text });
    },
  );

  const seenViews: string[] = [];
  const scripted = model([
    // Turn 1: choose Country* (triggers page auto-fill of c2 to Kosovo (+386)).
    {
      name: "fill_fields",
      args: { fields: [{ tool: "select", ref: "c1", option: "Kosovo" }] },
    },
    // Turn 2: explicitly select Country Phone Code* = Kosovo (+383).
    { name: "select", args: { ref: "c2", option: "Kosovo (+383)" } },
    // Turn 3: type phone number via type_keys (triggers page JS mutating c2 back to Kosovo (+386)).
    { name: "type_keys", args: { ref: "c3", text: "49123456" } },
    done,
  ]);

  const result = await runApplyAgent(input, {
    chatWithTools(messages, tools, options) {
      const latest = String(messages.at(-1)?.content ?? "");
      seenViews.push(latest);
      return scripted.chatWithTools(messages, tools, options);
    },
  });

  expect(result.outcome).toBe("prepared");
  expect(seenViews).toHaveLength(4);

  const line = (view: string, ref: string) =>
    view.split("\n").find((entry) => entry.startsWith(`- ${ref} `)) ?? "";

  // Initial load: prefilled Full name is page-prefilled; empty fields have no provenance.
  expect(line(seenViews[0], "c0")).toContain("page-prefilled");
  expect(line(seenViews[0], "c1")).not.toContain("page-prefilled");
  expect(line(seenViews[0], "c2")).not.toContain("page-prefilled");

  // After selecting c1: c1 is agent-set; side-effect-populated c2 is page-prefilled with +386.
  expect(line(seenViews[1], "c1")).toContain("agent-set");
  expect(line(seenViews[1], "c2")).toContain("page-prefilled");
  expect(line(seenViews[1], "c2")).toContain('committed calling code: "+386"');

  // After explicitly selecting c2: c2 becomes agent-set with +383.
  expect(line(seenViews[2], "c2")).toContain("agent-set");
  expect(line(seenViews[2], "c2")).toContain('committed calling code: "+383"');

  // After type_keys on c3 mutates c2 back to +386: c3 is agent-set, c2 reverts to page-prefilled.
  expect(line(seenViews[3], "c3")).toContain("agent-set");
  expect(line(seenViews[3], "c2")).toContain("page-prefilled");
  expect(line(seenViews[3], "c2")).toContain('committed calling code: "+386"');
});

test("provenance ignores no-op navigation keys, tracks multi-choice checkboxes per option, and invalidates replaced values", async () => {
  let city = "Prishtina";
  const optA = true;
  let optB = false;

  const currentPage = () => ({
    url: "https://apply.example.test/form",
    title: "Application",
    bodyText: "Application",
    controls: [
      {
        index: 0,
        tagName: "input",
        inputType: "text",
        role: "",
        name: "city",
        id: "city",
        label: "City",
        groupLabel: "",
        placeholder: "",
        autocomplete: "",
        required: true,
        disabled: false,
        readOnly: false,
        visible: true,
        invalid: false,
        validationMessage: "",
        multiple: false,
        value: city,
        checked: false,
        options: [],
        selectedOptionLabel: "",
      },
      {
        index: 1,
        tagName: "input",
        inputType: "checkbox",
        role: "checkbox",
        name: "work_mode",
        id: "wm-remote",
        label: "Remote",
        groupLabel: "Preferred work modes",
        choiceGroupKey: "work_mode",
        placeholder: "",
        autocomplete: "",
        required: false,
        disabled: false,
        readOnly: false,
        visible: true,
        invalid: false,
        validationMessage: "",
        multiple: false,
        value: "remote",
        checked: optA,
        options: [],
        selectedOptionLabel: "",
      },
      {
        index: 2,
        tagName: "input",
        inputType: "checkbox",
        role: "checkbox",
        name: "work_mode",
        id: "wm-hybrid",
        label: "Hybrid",
        groupLabel: "Preferred work modes",
        choiceGroupKey: "work_mode",
        placeholder: "",
        autocomplete: "",
        required: false,
        disabled: false,
        readOnly: false,
        visible: true,
        invalid: false,
        validationMessage: "",
        multiple: false,
        value: "hybrid",
        checked: optB,
        options: [],
        selectedOptionLabel: "",
      },
    ],
    actions: [
      {
        index: 0,
        tagName: "button",
        role: "button",
        label: "Submit application",
        disabled: false,
        visible: true,
      },
    ],
    links: [],
    headings: [{ level: 1, text: "Application" }],
    clickables: [],
    openedTabs: [],
    loading: false,
    validationErrors: [],
    stepLabel: null,
  });

  const input = config(currentPage());
  input.hands.observe = vi.fn(() =>
    Promise.resolve(
      buildApplyFormObservation(currentPage(), "2026-12-04T12:00:00.000Z"),
    ),
  );
  input.hands.pressKey = vi.fn<NonNullable<ApplyPageHands["pressKey"]>>(() =>
    Promise.resolve({ ok: true, observedValue: "Tab" }),
  );
  input.hands.setToggle = vi.fn<ApplyPageHands["setToggle"]>((ref, checked) => {
    if (ref === "c2") optB = checked;
    return Promise.resolve({ ok: true, observedValue: String(checked) });
  });
  input.hands.fillText = vi.fn<ApplyPageHands["fillText"]>((ref, text) => {
    if (ref === "c0") city = text;
    return Promise.resolve({ ok: true, observedValue: text });
  });

  const seenViews: string[] = [];
  let turn = 0;
  const scripted = model([
    // Turn 1: Tab navigation key on prefilled c0 -> must stay page-prefilled.
    { name: "press_key", args: { ref: "c0", key: "Tab" } },
    // Turn 2: check sibling checkbox c2 -> c2 agent-set, prefilled sibling c1 stays page-prefilled.
    { name: "set_checkbox", args: { ref: "c2", checked: true } },
    // Turn 3: agent types c0 = "Tirana" -> agent-set; then page clears & restores "Tirana" across observe turns.
    { name: "type", args: { ref: "c0", text: "Tirana" } },
    { name: "observe", args: {} },
    { name: "observe", args: {} },
    done,
  ]);

  const result = await runApplyAgent(input, {
    chatWithTools(messages, tools, options) {
      const latest = String(messages.at(-1)?.content ?? "");
      seenViews.push(latest);
      turn += 1;
      if (turn === 4) {
        // Before first observe call: page clears c0.
        city = "";
      } else if (turn === 5) {
        // Before second observe call: page restores "Tirana" on its own.
        city = "Tirana";
      }
      return scripted.chatWithTools(messages, tools, options);
    },
  });

  expect(result.outcome).toBe("prepared");
  const line = (view: string, ref: string) =>
    view
      .split("\n")
      .find((entry) => entry.trimStart().startsWith(`- ${ref} `)) ?? "";

  expect(line(seenViews[1], "c0")).toContain("page-prefilled");
  expect(line(seenViews[2], "c1")).toContain("page-prefilled");
  expect(line(seenViews[2], "c2")).toContain("agent-set");
  expect(line(seenViews[3], "c0")).toContain("agent-set");
  // After page cleared c0 (turn 4) and later restored "Tirana" (turn 5), c0 is invalidated -> page-prefilled.
  expect(line(seenViews[5], "c0")).toContain("page-prefilled");
});

test("records agent-set provenance for click with requireChange and omits provenance when redraw identity is ambiguous", async () => {
  let radioYes = false;
  let radioNo = true;
  let cardOption = "";
  let redrawn = false;
  const source = page();
  const buildPage = (): RawApplyPage => ({
    ...source,
    controls: redrawn
      ? [
          {
            index: 0,
            tagName: "input",
            inputType: "text",
            role: "",
            id: "remounted-country-code",
            name: "remounted-country-code",
            label: "Dialing Prefix",
            groupLabel: "",
            placeholder: "",
            autocomplete: "",
            required: false,
            invalid: false,
            validationMessage: "",
            disabled: false,
            readOnly: false,
            visible: true,
            value: "Kosovo (+383)",
            checked: false,
            multiple: false,
            options: [],
            selectedOptionLabel: "",
          },
          {
            index: 1,
            tagName: "input",
            inputType: "text",
            role: "",
            id: "dup-a",
            name: "dup",
            label: "Note",
            groupLabel: "",
            placeholder: "",
            autocomplete: "",
            required: false,
            invalid: false,
            validationMessage: "",
            disabled: false,
            readOnly: false,
            visible: true,
            value: "Alpha",
            checked: false,
            multiple: false,
            options: [],
            selectedOptionLabel: "",
          },
          {
            index: 2,
            tagName: "input",
            inputType: "text",
            role: "",
            id: "dup-b",
            name: "dup",
            label: "Note",
            groupLabel: "",
            placeholder: "",
            autocomplete: "",
            required: false,
            invalid: false,
            validationMessage: "",
            disabled: false,
            readOnly: false,
            visible: true,
            value: "Beta",
            checked: false,
            multiple: false,
            options: [],
            selectedOptionLabel: "",
          },
        ]
      : [
          {
            index: 0,
            tagName: "input",
            inputType: "radio",
            role: "",
            id: "auth-yes",
            name: "work_auth",
            label: "Yes",
            groupLabel: "Authorized to work?",
            choiceGroupKey: "work_auth",
            placeholder: "",
            autocomplete: "",
            required: true,
            invalid: false,
            validationMessage: "",
            disabled: false,
            readOnly: false,
            visible: true,
            value: "yes",
            checked: radioYes,
            multiple: false,
            options: [],
            selectedOptionLabel: "",
          },
          {
            index: 1,
            tagName: "input",
            inputType: "radio",
            role: "",
            id: "auth-no",
            name: "work_auth",
            label: "No",
            groupLabel: "Authorized to work?",
            choiceGroupKey: "work_auth",
            placeholder: "",
            autocomplete: "",
            required: true,
            invalid: false,
            validationMessage: "",
            disabled: false,
            readOnly: false,
            visible: true,
            value: "no",
            checked: radioNo,
            multiple: false,
            options: [],
            selectedOptionLabel: "",
          },
          {
            index: 2,
            tagName: "input",
            inputType: "text",
            role: "",
            id: "orig-country-code",
            name: "orig-country-code",
            label: "Country Phone Code",
            groupLabel: "",
            placeholder: "",
            autocomplete: "",
            required: false,
            invalid: false,
            validationMessage: "",
            disabled: false,
            readOnly: false,
            visible: true,
            value: cardOption,
            checked: false,
            multiple: false,
            options: [],
            selectedOptionLabel: "",
          },
        ],
    clickables: redrawn
      ? []
      : [
          {
            index: 0,
            label: "Kosovo (+383)",
            tagName: "button",
            role: "option",
            visible: true,
            disabled: false,
            topOffset: 100,
          },
        ],
  });

  const input = config(source);
  input.hands.observe = () =>
    Promise.resolve(
      buildApplyFormObservation(buildPage(), "2026-12-04T12:00:00.000Z"),
    );
  input.hands.clickElement = (ref) => {
    if (ref === "c0") {
      radioYes = true;
      radioNo = false;
    } else if (ref === "e0") {
      cardOption = "Kosovo (+383)";
    }
    return Promise.resolve({ ok: true, observedValue: "clicked" });
  };

  const seenViews: string[] = [];
  let turn = 0;
  const scripted = model([
    // Turn 1: no-op click on already-checked prefilled radio c1 -> stays page-prefilled.
    { name: "click", args: { ref: "c1" } },
    // Turn 2: click radio c0 -> becomes agent-set.
    { name: "click", args: { ref: "c0" } },
    // Turn 3: click clickable option e0 setting c2 -> c2 becomes agent-set.
    { name: "click", args: { ref: "e0" } },
    // Turn 4: observe after redraw changes c2's id/label and adds duplicate Note fields -> provenance omitted.
    { name: "observe", args: {} },
    done,
  ]);

  const result = await runApplyAgent(input, {
    chatWithTools(messages, tools, options) {
      seenViews.push(String(messages.at(-1)?.content ?? ""));
      turn += 1;
      if (turn === 4) redrawn = true;
      return scripted.chatWithTools(messages, tools, options);
    },
  });

  expect(result.outcome).toBe("prepared");
  const line = (view: string, ref: string) =>
    view
      .split("\n")
      .find((entry) => entry.trimStart().startsWith(`- ${ref} `)) ?? "";

  expect(line(seenViews[1], "c1")).toContain("page-prefilled");
  expect(line(seenViews[2], "c0")).toContain("agent-set");
  expect(line(seenViews[3], "c2")).toContain("agent-set");
  // Redrawn control with vanished agent-set identity omits provenance rather than mislabeling page-prefilled.
  expect(line(seenViews[4], "c0")).not.toContain("page-prefilled");
  expect(line(seenViews[4], "c0")).not.toContain("agent-set");
  // Duplicate provenance keys also omit provenance.
  expect(line(seenViews[4], "c1")).not.toContain("page-prefilled");
  expect(line(seenViews[4], "c2")).not.toContain("page-prefilled");
});

test("aggregate sendOutcome keeps uncertain ahead of a later failed send and repeats unsettled sendCallIds on fresh form observations", async () => {
  const input = config(page());
  input.authority.mode = "autonomous_submit";
  input.submitApplication = () =>
    Promise.resolve({
      outcome: "outcome_uncertain",
      content: "Send press recorded.",
    });
  input.recordSendOutcome = () =>
    Promise.resolve({ recorded: true, content: "Recorded outcome" });
  const scripted = model([
    { name: "submit_application", id: "send-1", args: { ref: "a0" } },
    {
      name: "record_send_outcome",
      args: {
        sendCallId: "send-1",
        outcome: "uncertain",
        evidence: "Page remained open without a clear HTTP receipt.",
      },
    },
    { name: "observe", args: {} },
    { name: "submit_application", id: "send-2", args: { ref: "a0" } },
    {
      name: "record_send_outcome",
      args: {
        sendCallId: "send-2",
        outcome: "failed",
        evidence: "Turnstile verification blocked submission.",
      },
    },
    { name: "observe", args: {} },
    done,
  ]);
  const capturedTools: string[] = [];
  const result = await runApplyAgent(input, {
    async chatWithTools(messages, tools, options) {
      if (capturedTools.length === 0) {
        const recordTool = tools.find(
          (tool) => tool.function.name === "record_send_outcome",
        );
        if (recordTool) capturedTools.push(recordTool.function.description);
      }
      return {
        ...(await scripted.chatWithTools(messages, tools, options)),
        appendOnlyHistory: true,
      };
    },
  });

  // Strict precedence: [uncertain, failed] must stay uncertain, never failed.
  expect(result.outcome).toBe("uncertain");
  expect(aggregateSendOutcome(["uncertain", "failed"])).toBe("uncertain");
  expect(aggregateSendOutcome(["waiting", "failed"])).toBe("waiting");
  expect(aggregateSendOutcome(["uncertain", "waiting"])).toBe("uncertain");
  expect(aggregateSendOutcome(["uncertain", "submitted", "failed"])).toBe(
    "submitted",
  );
  expect(aggregateSendOutcome(["failed"])).toBe("failed");
  expect(aggregateSendOutcome([])).toBeNull();

  // Unsettled sendCallId=send-1 must repeat on fresh observations of the form.
  const latest = vi.mocked(scripted.chatWithTools).mock.calls.at(-1)?.[0] ?? [];
  const receipts = latest
    .filter((message) => message.role === "tool")
    .map((message) => String(message.content));
  expect(receipts[2]).toContain("sendCallId=send-1 remains uncertain");
  expect(receipts[5]).toContain("sendCallId=send-1 remains uncertain");

  // record_send_outcome tool description aligns with receipt-check settlement.
  expect(capturedTools[0]).toContain("Turnstile/verification-blocked press");
  expect(capturedTools[0]).toContain("record_send_investigation");
});

test("retains canonical Profile name, email, and phone in own_browser reviewFilled after a Gmail visit while strictly redacting observed OTP codes", async () => {
  const formUrl = "https://apply.example.test/form";
  const mailUrl = "https://mail.google.com/mail/u/0/";
  const observedOtp = "X9K4M2";
  const typedOtp = "482913";
  const mailBody = `Hi robin ashford (robin@example.test), phone +49 170 5551234. Your verification code is ${observedOtp} and backup code: ${typedOtp}.`;
  const employer = page({
    url: formUrl,
    bodyText: "Complete your application",
    controls: [
      {
        ...nameControl(),
        index: 0,
        id: "first_name",
        name: "first_name",
        label: "First name",
        value: "Robin",
      },
      {
        ...nameControl(),
        index: 1,
        id: "last_name",
        name: "last_name",
        label: "Last name",
        value: "Ashford",
      },
      {
        ...nameControl(),
        index: 2,
        id: "email",
        name: "email",
        inputType: "email",
        label: "Email",
        value: "robin@example.test",
      },
      {
        ...nameControl(),
        index: 3,
        id: "phone",
        name: "phone",
        inputType: "tel",
        label: "Phone",
        value: "+49 170 5551234",
      },
      {
        ...nameControl(),
        index: 4,
        id: "note",
        name: "note",
        label: "Candidate note",
        value: observedOtp,
      },
      {
        ...nameControl(),
        index: 5,
        id: "otp",
        name: "otp",
        autocomplete: "one-time-code",
        label: "Verification code",
        value: "",
      },
    ],
  });
  const source = { ...employer };
  const formTab = {
    id: "form",
    url: formUrl,
    title: "Apply",
    active: true,
    primary: true,
  };
  source.tabs = [formTab];
  const input = config(source);
  input.sources.profile.firstName = "Robin";
  input.sources.profile.lastName = "Ashford";
  input.sources.profile.fullName = "Robin Ashford";
  input.sources.profile.email = "robin@example.test";
  input.sources.profile.phone = "+49 170 5551234";
  const openMail = (url: string) => {
    Object.assign(source, {
      url,
      bodyText: mailBody,
      controls: [],
      tabs: [
        { ...formTab, active: false },
        { id: "mail", url, title: "Gmail Inbox", active: true, primary: false },
      ],
    });
    return Promise.resolve({ ok: true as const, url });
  };
  const returnToForm = () => {
    Object.assign(source, employer, { tabs: [formTab] });
    return Promise.resolve({ ok: true as const, url: formUrl });
  };
  input.hands.openTab = openMail;
  input.hands.switchTab = returnToForm;
  input.hands.closeTab = returnToForm;
  const fillText = input.hands.fillText;
  input.hands.fillText = (ref, value) => {
    if (ref === "c5" && employer.controls[5]) {
      employer.controls[5].value = value;
    }
    return fillText(ref, value);
  };

  const result = await runApplyAgent(
    input,
    model([
      { name: "open_tab", args: { url: mailUrl } },
      { name: "close_tab", args: { tabId: "mail" } },
      { name: "type", args: { ref: "c5", text: typedOtp } },
      {
        name: "finish",
        args: {
          reason: "Server-side verification blocked Nestor's browser.",
          needsPerson: true,
          forPerson: [
            {
              onPage: "own_browser",
              instructions: "Finish this application in your own browser.",
            },
          ],
        },
      },
    ]),
  );

  const reviewValues = (result.reviewFilled ?? []).map(({ label, answer }) => [
    label,
    answer.value,
  ]);
  expect(reviewValues).toContainEqual(["First name", "Robin"]);
  expect(reviewValues).toContainEqual(["Last name", "Ashford"]);
  expect(reviewValues).toContainEqual(["Email", "robin@example.test"]);
  expect(reviewValues).toContainEqual(["Phone", "+49 170 5551234"]);
  const serialized = JSON.stringify(result.reviewFilled ?? []);
  expect(serialized).not.toContain(observedOtp);
  expect(serialized).not.toContain(typedOtp);
});

test("redacts a mailbox verification code matching the profile first name on a non-identity field while retaining First name", async () => {
  const formUrl = "https://apply.example.test/form";
  const mailUrl = "https://mail.google.com/mail/u/0/";
  // Explicit verification code in Gmail happens to match the applicant's first name.
  const mailBody =
    "Your verification code is Robin. Enter this security code to continue.";
  const employer = page({
    url: formUrl,
    bodyText: "Complete your application",
    controls: [
      {
        ...nameControl(),
        index: 0,
        id: "first_name",
        name: "first_name",
        label: "First name",
        value: "Robin",
      },
      {
        ...nameControl(),
        index: 1,
        id: "email",
        name: "email",
        inputType: "email",
        label: "Email",
        value: "robin@example.test",
      },
      {
        ...nameControl(),
        index: 2,
        id: "candidate_note",
        name: "candidate_note",
        label: "Candidate note",
        value: "Robin",
      },
      {
        ...nameControl(),
        index: 3,
        id: "reference_code",
        name: "reference_code",
        label: "Reference code",
        value: "Robin",
      },
    ],
  });
  const source = { ...employer };
  const formTab = {
    id: "form",
    url: formUrl,
    title: "Apply",
    active: true,
    primary: true,
  };
  source.tabs = [formTab];
  const input = config(source);
  input.sources.profile.firstName = "Robin";
  input.sources.profile.lastName = "Ashford";
  input.sources.profile.fullName = "Robin Ashford";
  input.sources.profile.email = "robin@example.test";
  const openMail = (url: string) => {
    Object.assign(source, {
      url,
      bodyText: mailBody,
      controls: [],
      tabs: [
        { ...formTab, active: false },
        { id: "mail", url, title: "Gmail Inbox", active: true, primary: false },
      ],
    });
    return Promise.resolve({ ok: true as const, url });
  };
  const returnToForm = () => {
    Object.assign(source, employer, { tabs: [formTab] });
    return Promise.resolve({ ok: true as const, url: formUrl });
  };
  input.hands.openTab = openMail;
  input.hands.switchTab = returnToForm;
  input.hands.closeTab = returnToForm;

  const result = await runApplyAgent(
    input,
    model([
      { name: "open_tab", args: { url: mailUrl } },
      { name: "close_tab", args: { tabId: "mail" } },
      {
        name: "finish",
        args: {
          reason: "Server-side verification blocked Nestor's browser.",
          needsPerson: true,
          forPerson: [
            {
              onPage: "own_browser",
              instructions: "Finish this application in your own browser.",
            },
          ],
        },
      },
    ]),
  );

  const reviewValues = (result.reviewFilled ?? []).map(({ label, answer }) => [
    label,
    answer.value,
  ]);
  expect(reviewValues).toContainEqual(["First name", "Robin"]);
  expect(reviewValues).toContainEqual(["Email", "robin@example.test"]);
  expect(reviewValues.some(([label]) => label === "Candidate note")).toBe(
    false,
  );
  expect(reviewValues.some(([label]) => label === "Reference code")).toBe(
    false,
  );
});

test("receiptOnly check refuses waiting outcome, fresh submit_application, and verification-form continuation clicks without pressing Send", async () => {
  const formUrl = "https://apply.example.test/verify";
  const source = page({
    url: formUrl,
    bodyText: "Enter the emailed verification code and click Verify & Submit.",
    controls: [
      {
        ...nameControl(),
        index: 0,
        id: "otp",
        name: "otp",
        autocomplete: "one-time-code",
        label: "Verification code",
        value: "123456",
        formIndex: 0,
      },
    ],
    actions: [
      {
        index: 0,
        label: "Verify & Submit",
        formIndex: 0,
        disabled: false,
        visible: true,
      },
    ],
  });
  const clickSpy = vi.fn(() =>
    Promise.resolve({ ok: true as const, observedValue: "clicked" }),
  );
  const submitSpy = vi.fn(() =>
    Promise.resolve({
      outcome: "outcome_uncertain" as const,
      content: "Should never be invoked in receiptOnly mode.",
    }),
  );
  const recordSpy = vi.fn(() =>
    Promise.resolve({ recorded: true, content: "Recorded failed" }),
  );
  const input = config(source, {
    receiptOnly: true,
    priorUncertainSendIds: ["prior-send-1"],
    priorWaitingSend: {
      sendCallId: "prior-waiting-1",
      pressedAt: "2026-12-01T10:00:00.000Z",
      pageUrl: formUrl,
    },
    submitApplication: submitSpy,
    recordSendOutcome: recordSpy,
  });
  input.hands.clickElement = clickSpy;

  const scripted = model([
    {
      name: "record_send_outcome",
      args: {
        sendCallId: "prior-send-1",
        outcome: "waiting",
        evidence:
          "Attempting to arm waiting continuation during receipt check.",
      },
    },
    { name: "submit_application", id: "repress-1", args: { ref: "a0" } },
    { name: "click", id: "continuation-click-1", args: { ref: "a0" } },
    {
      name: "record_send_investigation",
      args: { channel: "employer_site", result: "no_receipt_observed" },
    },
    {
      name: "record_send_outcome",
      args: {
        sendCallId: "prior-send-1",
        outcome: "failed",
        evidence: "Employer portal confirms no application exists.",
      },
    },
    done,
  ]);
  await runApplyAgent(input, scripted);

  // Neither fresh submit_application nor continuation click may ever fire!
  expect(clickSpy).not.toHaveBeenCalled();
  expect(submitSpy).not.toHaveBeenCalled();
  expect(recordSpy).toHaveBeenCalledTimes(1);
  expect(recordSpy).toHaveBeenCalledWith(
    expect.objectContaining({ sendCallId: "prior-send-1", outcome: "failed" }),
  );

  const latest = vi.mocked(scripted.chatWithTools).mock.calls.at(-1)?.[0] ?? [];
  const receipts = latest
    .filter((message) => message.role === "tool")
    .map((message) => String(message.content));
  const directions = latest.map((message) => message.content).join("\n");
  expect(directions).toContain("This is a receipt check only");
  expect(directions).toContain("confirmed, failed, or uncertain");
  expect(directions).toContain("Finish without sending or retrying");
  expect(directions).not.toContain("before a new submit_application decision");
  expect(directions).not.toContain("Only refill");
  expect(directions).not.toContain("Fill, send with submit_application");
  expect(receipts[0]).toContain("Verification-only check cannot arm");
  expect(receipts[1]).toContain("Verification-only check");
  expect(receipts[2]).toContain("Verification-only check");
  expect(receipts[3]).toContain(
    "Recorded the posting receipt check without mailbox content. This does not settle a send: record each sendCallId's outcome with record_send_outcome.",
  );
});

test.each([
  ["https://apply.example.test/status?private=value", true],
  ["https://mail.example.test/inbox", false],
])("a receipt check attributes only the employer's own address, even on a retained primary page at %s", async (url, onSite) => {
  const save = vi.fn<NonNullable<ApplyAgentConfig["saveAttemptProgress"]>>();
  const input = config(page({ url, controls: [], actions: [] }), {
    receiptOnly: true,
    saveAttemptProgress: save,
    priorUncertainSendIds: ["earlier"],
  });
  input.application.applicationOrigin = "https://apply.example.test";
  input.application.startingUrl = url;
  const claim = { channel: "employer_site", result: "inconclusive" };
  await runApplyAgent(input, model([
    { name: "record_send_investigation", args: claim },
    { name: "record_send_investigation", args: { channel: "mailbox", result: "no_receipt_observed" } },
    done,
  ]));
  expect(save.mock.calls.at(-1)?.[0].investigations).toEqual([
    onSite
      ? { ...claim, observedPage: { origin: "https://apply.example.test", safePath: "/status" } }
      : claim,
    { channel: "mailbox", result: "no_receipt_observed" },
  ]);
});

test("seeds repeating unsettled-send facts from priorUncertainSendIds and instructs record_send_outcome until settled", async () => {
  const input = config(page(), {
    priorUncertainSendIds: ["prior-uncertain-1"],
  });
  input.recordSendOutcome = () =>
    Promise.resolve({ recorded: true, content: "Recorded failed" });
  const scripted = model([
    { name: "observe", args: {} },
    {
      name: "record_send_investigation",
      args: { channel: "employer_site", result: "no_receipt_observed" },
    },
    { name: "observe", args: {} },
    {
      name: "record_send_outcome",
      args: {
        sendCallId: "prior-uncertain-1",
        outcome: "failed",
        evidence: "Employer portal confirms this posting was not submitted.",
      },
    },
    { name: "observe", args: {} },
    done,
  ]);
  await runApplyAgent(input, {
    async chatWithTools(messages, tools, options) {
      return {
        ...(await scripted.chatWithTools(messages, tools, options)),
        appendOnlyHistory: true,
      };
    },
  });

  const latest = vi.mocked(scripted.chatWithTools).mock.calls.at(-1)?.[0] ?? [];
  const receipts = latest
    .filter((message) => message.role === "tool")
    .map((message) => String(message.content));
  expect(receipts[0]).toContain(
    "sendCallId=prior-uncertain-1 remains uncertain",
  );
  expect(receipts[0]).toContain(
    "call record_send_outcome (confirmed or failed) on each uncertain sendCallId before a new submit_application decision",
  );
  expect(receipts[1]).toContain(
    "Recorded the posting receipt check without mailbox content. This does not settle a send: record each sendCallId's outcome with record_send_outcome.",
  );
  // Still repeated on fresh form observation after investigation alone (not settled yet).
  expect(receipts[2]).toContain(
    "sendCallId=prior-uncertain-1 remains uncertain",
  );
  // Cleared once record_send_outcome settles it.
  expect(receipts[4]).not.toContain(
    "sendCallId=prior-uncertain-1 remains uncertain",
  );
});

test("retains a confirmed multi-step Workday upload across transient Save and Continue pending state and unmounted Review step", async () => {
  const fileName = "ebrar-workday-322.pdf";
  const pdfBytes = new Uint8Array([37, 80, 68, 70, 45, 51, 50, 50]);
  const digest = createHash("sha256").update(pdfBytes).digest("hex");
  const baseUrl =
    "https://acme.wd5.myworkdayjobs.com/en-US/External/job/Platform-Engineer_R322/apply/applyManually";

  let step: "experience" | "experience_pending_save" | "review" = "experience";
  const resumeControl: RawApplyControl = {
    ...nameControl(),
    id: "workday-resume",
    name: "resume",
    inputType: "file",
    label: "Resume",
    value: "",
  };

  const buildCurrentPage = (): RawApplyPage => {
    if (step === "review") {
      return page({
        url: baseUrl,
        title: "Review - Workday",
        bodyText: "Review your application and submit.",
        stepLabel: "Review, step 5 of 5",
        controls: [],
        actions: [
          {
            index: 0,
            label: "Submit",
            visible: true,
            disabled: false,
            submitsForm: true,
          },
        ],
      });
    }
    return {
      ...page({
        url: baseUrl,
        title: "My Experience - Workday",
        bodyText: "Upload your resume and click Save and Continue.",
        stepLabel: "My Experience, step 2 of 5",
        controls: [resumeControl],
        actions: [
          {
            index: 0,
            label: "Save and Continue",
            visible: true,
            disabled: false,
          },
        ],
      }),
      ...(step === "experience_pending_save"
        ? {
            uploads: [
              { fileName, network: "accepted" },
              { fileName, network: "pending" },
            ],
          }
        : {}),
    };
  };

  const input = config(buildCurrentPage());
  input.sources.documents = [
    {
      id: "document_resume_322",
      fileName,
      label: "Tailored resume",
      kind: "resume",
      mimeType: "application/pdf",
      loadBytes: () => Promise.resolve(pdfBytes),
    },
  ];
  input.hands.observe = () =>
    Promise.resolve(
      buildApplyFormObservation(buildCurrentPage(), input.now!().toISOString()),
    );
  input.hands.uploadFile = () => {
    resumeControl.value = `C:\\fakepath\\${fileName}`;
    resumeControl.upload = {
      fileName,
      selectedFileName: fileName,
      described: "",
      nearby: `${fileName} Successfully Uploaded`,
      shown: true,
      network: "accepted",
      inputFiles: [{ name: fileName, size: pdfBytes.length }],
    };
    return Promise.resolve({ ok: true, observedValue: fileName });
  };
  input.hands.clickElement = () => {
    // Workday's Save and Continue fires POST .../resumeattachments while still
    // rendering the Experience step briefly before mounting Review.
    step = "experience_pending_save";
    resumeControl.upload = {
      ...resumeControl.upload!,
      network: "pending",
    };
    return Promise.resolve({ ok: true, observedValue: "clicked" });
  };
  const submitApplication = vi
    .fn<NonNullable<ApplyAgentConfig["submitApplication"]>>()
    .mockResolvedValue({
      sendCallId: "send-wd-322",
      outcome: "submitted",
      content: "Send ledger: sendCallId=send-wd-322, submitted.",
    });
  input.submitApplication = submitApplication;
  input.recordSendOutcome = vi.fn().mockResolvedValue({
    recorded: true,
    sendCallId: "send-wd-322",
    content: "Recorded confirmed.",
  });

  let turn = 0;
  const result = await runApplyAgent(input, {
    chatWithTools: vi.fn(() => {
      turn += 1;
      if (turn === 1) {
        return Promise.resolve({
          content: "",
          toolCalls: [
            {
              id: "u1",
              type: "function" as const,
              function: {
                name: "upload",
                arguments: JSON.stringify({
                  ref: "c0",
                  documentId: "document_resume_322",
                }),
              },
            },
          ],
        });
      }
      if (turn === 2) {
        return Promise.resolve({
          content: "",
          toolCalls: [
            {
              id: "c1",
              type: "function" as const,
              function: {
                name: "click",
                arguments: JSON.stringify({ ref: "a0" }),
              },
            },
          ],
        });
      }
      if (turn === 3) {
        // Next step finishes mounting and unmounts the file input control.
        step = "review";
        return Promise.resolve({
          content: "",
          toolCalls: [
            {
              id: "o1",
              type: "function" as const,
              function: { name: "observe", arguments: "{}" },
            },
          ],
        });
      }
      if (turn === 4) {
        return Promise.resolve({
          content: "",
          toolCalls: [
            {
              id: "s1",
              type: "function" as const,
              function: {
                name: "submit_application",
                arguments: JSON.stringify({ ref: "a0" }),
              },
            },
          ],
        });
      }
      if (turn === 5) {
        return Promise.resolve({
          content: "",
          toolCalls: [
            {
              id: "r1",
              type: "function" as const,
              function: {
                name: "record_send_outcome",
                arguments: JSON.stringify({
                  sendCallId: "send-wd-322",
                  outcome: "confirmed",
                  evidence: "Workday confirmed receipt.",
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
            id: "f1",
            type: "function" as const,
            function: {
              name: "finish",
              arguments: JSON.stringify({
                reason: "Submitted Workday application.",
              }),
            },
          },
        ],
      });
    }),
  });

  expect(result.outcome).toBe("submitted");
  expect(submitApplication).toHaveBeenCalledOnce();
  expect(
    submitApplication.mock.calls[0]?.[1]?.review.reviewAttachments,
  ).toMatchObject([
    {
      fileName,
      documentId: "document_resume_322",
      savedSha256: digest,
      controlLabel: "Resume",
    },
  ]);
  expect(result.reviewAttachments).toMatchObject([
    {
      fileName,
      documentId: "document_resume_322",
      savedSha256: digest,
      controlLabel: "Resume",
    },
  ]);
});

test.each(["pending", "accepted"] as const)(
  "retains the earlier PDF until the next step's Word replacement is confirmed (%s)",
  async (network) => {
    const pdf = "document_resume_resume_322";
    const word = "document_asset_resume_322_docx";
    const files = [
      { id: pdf, fileName: "candidate.pdf", mimeType: "application/pdf" },
      {
        id: word,
        fileName: "candidate.docx",
        mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      },
    ];
    const bytes = [new Uint8Array([1, 2, 3]), new Uint8Array([4, 5, 6])];
    const control = (id: string, label: string): RawApplyControl => ({
      ...nameControl(), id, name: id, label, inputType: "file", value: "",
    });
    const first = control("resume", "Resume PDF");
    const second = control("word", "Replace CV with Word document");
    const source = page({
      controls: [first],
      stepLabel: "Profile",
      actions: [{ index: 0, label: "Continue", visible: true, disabled: false }],
    });
    const input = config(source);
    input.sources.documents = files.map((file, index) => ({
      ...file,
      label: "Candidate resume",
      kind: "resume",
      loadBytes: () => Promise.resolve(bytes[index]),
    }));
    input.hands.clickElement = () => {
      source.controls = [second];
      source.stepLabel = "Documents";
      source.url = "https://apply.example.test/documents";
      return Promise.resolve({ ok: true, observedValue: "Continue" });
    };
    input.hands.uploadFile = (_ref, file) => {
      const target = source.controls[0];
      const pending = target === second && network === "pending";
      target.upload = {
        fileName: file.name,
        selectedFileName: file.name,
        nearby: pending ? `Uploading ${file.name}` : `${file.name} uploaded`,
        network: pending ? "pending" : "accepted",
        inputFiles: [{ name: file.name, size: 3 }],
        described: "",
        shown: true,
      };
      return Promise.resolve({ ok: true, observedValue: file.name });
    };
    const result = await runApplyAgent(input, model([
      { name: "upload", args: { ref: "c0", documentId: pdf } },
      { name: "click", args: { ref: "a0" } },
      { name: "upload", args: { ref: "c0", documentId: word } },
      done,
    ]));
    const index = network === "accepted" ? 1 : 0;
    expect(second.upload?.network).toBe(network);
    expect(result.reviewAttachments).toMatchObject([{
      documentId: files[index].id,
      fileName: files[index].fileName,
      savedSha256: createHash("sha256").update(bytes[index]).digest("hex"),
    }]);
  },
);

test("drops a confirmed upload on explicit rejection, replacement, or confirmed removal while preserving it during pending", async () => {
  const originalName = "original-resume.pdf";
  const replacementName = "replacement-resume.pdf";
  const runCase = async (mode: "rejected" | "cleared" | "replaced_pending") => {
    const file: RawApplyControl = {
      ...nameControl(),
      id: "resume-input",
      name: "resume",
      inputType: "file",
      label: "Resume",
      value: "",
    };
    const source = page({ controls: [file] });
    const input = config(source);
    input.sources.documents = [
      {
        id: "doc_orig",
        fileName: originalName,
        label: "Original resume",
        kind: "resume",
        mimeType: "application/pdf",
        loadBytes: () => Promise.resolve(new Uint8Array([1, 2])),
      },
      {
        id: "doc_repl",
        fileName: replacementName,
        label: "Replacement resume",
        kind: "resume",
        mimeType: "application/pdf",
        loadBytes: () => Promise.resolve(new Uint8Array([3, 4])),
      },
    ];
    let uploads = 0;
    input.hands.uploadFile = (_ref, uploaded) => {
      uploads += 1;
      if (uploads === 1) {
        file.upload = {
          fileName: uploaded.name,
          selectedFileName: uploaded.name,
          described: "",
          nearby: `${uploaded.name} uploaded`,
          shown: true,
          network: "accepted",
          inputFiles: [{ name: uploaded.name, size: 2 }],
        };
      } else {
        // Replacement upload still pending: must NOT retain originalName!
        file.upload = {
          fileName: uploaded.name,
          selectedFileName: uploaded.name,
          described: "",
          nearby: `Uploading ${uploaded.name}...`,
          shown: true,
          network: "pending",
          inputFiles: [{ name: uploaded.name, size: 2 }],
        };
      }
      return Promise.resolve({ ok: true, observedValue: uploaded.name });
    };
    input.hands.clickElement = () => {
      if (mode === "rejected") {
        file.upload = {
          ...file.upload!,
          network: "rejected",
          error: "Upload rejected by server.",
        };
      } else if (mode === "cleared") {
        file.value = "";
        file.upload = {
          described: "",
          nearby: "",
          shown: true,
          inputFiles: [],
        };
      }
      return Promise.resolve({ ok: true, observedValue: "clicked" });
    };
    const steps =
      mode === "replaced_pending"
        ? [
            { name: "upload", args: { ref: "c0", documentId: "doc_orig" } },
            { name: "upload", args: { ref: "c0", documentId: "doc_repl" } },
            done,
          ]
        : [
            { name: "upload", args: { ref: "c0", documentId: "doc_orig" } },
            { name: "click", args: { ref: "a0" } },
            done,
          ];
    return runApplyAgent(input, model(steps));
  };

  expect((await runCase("rejected")).reviewAttachments).toEqual([]);
  expect((await runCase("cleared")).reviewAttachments).toEqual([]);
  expect((await runCase("replaced_pending")).reviewAttachments).toEqual([]);
});

test("retains a verified cross-attempt upload receipt on the same origin without a file input, and updates or clears on replacement or deletion", async () => {
  const fileName = "ebrar-jobscore-319.pdf";
  const replacementName = "ebrar-jobscore-replacement.pdf";
  const digest = createHash("sha256").update("tailored-319").digest("hex");
  const replacementBytes = new Uint8Array([37, 80, 68, 70, 45, 50]);
  const replacementDigest = createHash("sha256")
    .update(replacementBytes)
    .digest("hex");

  const receipt = {
    origin: "https://careers.jobscore.com",
    field: "Resume",
    label: "Tailored resume",
    fileName,
    documentId: "document_resume_319",
    savedSha256: digest,
  };

  // 1. Same origin, no file input, exact filename visibly present -> retained into submit_application & result.
  const retainedSource = page({
    url: "https://careers.jobscore.com/careers/acme/jobs/319/apply",
    bodyText: `Attached resume: ${fileName} (on file)`,
    controls: [],
    actions: [
      {
        index: 0,
        label: "Submit Application",
        visible: true,
        disabled: false,
        submitsForm: true,
      },
    ],
  });
  const submitRetained = vi
    .fn<NonNullable<ApplyAgentConfig["submitApplication"]>>()
    .mockResolvedValue({
      sendCallId: "send-js-319",
      outcome: "submitted",
      content: "Send ledger: sendCallId=send-js-319, submitted.",
    });
  const retainedInput = config(retainedSource, {
    earlierAttachments: [],
    priorUploadReceipts: [receipt],
    submitApplication: submitRetained,
    recordSendOutcome: vi.fn().mockResolvedValue({
      recorded: true,
      sendCallId: "send-js-319",
      content: "Recorded confirmed.",
    }),
  });
  const retainedResult = await runApplyAgent(
    retainedInput,
    model([
      { name: "submit_application", args: { ref: "a0" } },
      {
        name: "record_send_outcome",
        args: {
          sendCallId: "send-js-319",
          outcome: "confirmed",
          evidence: "JobScore confirmed receipt.",
        },
      },
      done,
    ]),
  );
  expect(retainedResult.outcome).toBe("submitted");
  expect(
    submitRetained.mock.calls[0]?.[1]?.review.reviewAttachments,
  ).toMatchObject([
    {
      fileName,
      documentId: "document_resume_319",
      savedSha256: digest,
      retained: true,
    },
  ]);
  expect(retainedResult.reviewAttachments).toMatchObject([
    {
      fileName,
      documentId: "document_resume_319",
      savedSha256: digest,
      retained: true,
    },
  ]);

  // 2. Explicit deletion on the form clears the prior receipt before submit.
  const deletedSource = page({
    url: "https://careers.jobscore.com/careers/acme/jobs/319/apply",
    bodyText: `Attached resume: ${fileName} [Remove]`,
    controls: [],
    actions: [
      {
        index: 0,
        label: "Remove resume",
        visible: true,
        disabled: false,
      },
      {
        index: 1,
        label: "Submit Application",
        visible: true,
        disabled: false,
        submitsForm: true,
      },
    ],
  });
  const submitDeleted = vi
    .fn<NonNullable<ApplyAgentConfig["submitApplication"]>>()
    .mockResolvedValue({
      sendCallId: "send-js-del",
      outcome: "submitted",
      content: "Send ledger: sendCallId=send-js-del, submitted.",
    });
  const deletedInput = config(deletedSource, {
    earlierAttachments: [],
    priorUploadReceipts: [receipt],
    submitApplication: submitDeleted,
    recordSendOutcome: vi.fn().mockResolvedValue({
      recorded: true,
      sendCallId: "send-js-del",
      content: "Recorded confirmed.",
    }),
  });
  deletedInput.hands.clickElement = () => {
    deletedSource.bodyText = "No resume attached.";
    return Promise.resolve({ ok: true, observedValue: "clicked" });
  };
  const deletedResult = await runApplyAgent(
    deletedInput,
    model([
      { name: "click", args: { ref: "a0" } },
      { name: "submit_application", args: { ref: "a1" } },
      {
        name: "record_send_outcome",
        args: {
          sendCallId: "send-js-del",
          outcome: "confirmed",
          evidence: "Submitted without resume.",
        },
      },
      done,
    ]),
  );
  expect(submitDeleted.mock.calls[0]?.[1]?.review.reviewAttachments).toEqual(
    [],
  );
  expect(deletedResult.reviewAttachments).toEqual([]);

  // 3. Replacement upload supersedes the prior receipt so only the replacement is recorded.
  const replacementFile: RawApplyControl = {
    ...nameControl(),
    id: "resume-replace",
    name: "resume",
    inputType: "file",
    label: "Resume",
    value: "",
  };
  const replacedSource = page({
    url: "https://careers.jobscore.com/careers/acme/jobs/319/apply",
    bodyText: `Attached resume: ${fileName}`,
    controls: [],
    actions: [
      {
        index: 0,
        label: "Replace resume",
        visible: true,
        disabled: false,
      },
    ],
  });
  const replacedInput = config(replacedSource, {
    earlierAttachments: [],
    priorUploadReceipts: [receipt],
  });
  replacedInput.sources.documents = [
    {
      id: "document_resume_replacement",
      fileName: replacementName,
      label: "Updated resume",
      kind: "resume",
      mimeType: "application/pdf",
      loadBytes: () => Promise.resolve(replacementBytes),
    },
  ];
  replacedInput.hands.clickElement = () => {
    replacedSource.controls = [replacementFile];
    return Promise.resolve({ ok: true, observedValue: "clicked" });
  };
  replacedInput.hands.uploadFile = () => {
    replacedSource.bodyText = `Attached resume: ${replacementName}`;
    replacementFile.upload = {
      fileName: replacementName,
      selectedFileName: replacementName,
      described: "",
      nearby: `${replacementName} uploaded`,
      shown: true,
      network: "accepted",
      inputFiles: [{ name: replacementName, size: replacementBytes.length }],
    };
    return Promise.resolve({ ok: true, observedValue: replacementName });
  };
  const replacedResult = await runApplyAgent(
    replacedInput,
    model([
      { name: "click", args: { ref: "a0" } },
      {
        name: "upload",
        args: { ref: "c0", documentId: "document_resume_replacement" },
      },
      done,
    ]),
  );
  expect(replacedResult.reviewAttachments).toMatchObject([
    {
      fileName: replacementName,
      documentId: "document_resume_replacement",
      savedSha256: replacementDigest,
    },
  ]);

  // 4. Different origin or filename not visibly present never retains the prior receipt.
  const wrongOriginResult = await runApplyAgent(
    config(
      page({
        url: "https://other.example.test/apply/319",
        bodyText: `Attached resume: ${fileName}`,
        controls: [],
      }),
      { earlierAttachments: [], priorUploadReceipts: [receipt] },
    ),
    model([done]),
  );
  expect(wrongOriginResult.reviewAttachments).toEqual([]);

  const missingNameResult = await runApplyAgent(
    config(
      page({
        url: "https://careers.jobscore.com/careers/acme/jobs/319/apply",
        bodyText: "Please attach your resume.",
        controls: [],
      }),
      { earlierAttachments: [], priorUploadReceipts: [receipt] },
    ),
    model([done]),
  );
  expect(missingNameResult.reviewAttachments).toEqual([]);
});

test("evicts a Workday upload from reviewAttachments when a post-unmount background request settles as network: rejected", async () => {
  const fileName = "ebrar-workday-rejected.pdf";
  const pdfBytes = new Uint8Array([37, 80, 68, 70, 45, 52, 48, 48]);
  const baseUrl =
    "https://acme.wd5.myworkdayjobs.com/en-US/External/job/Platform-Engineer_R322/apply/applyManually";

  let phase: "experience" | "pending_save" | "review_rejected" = "experience";
  const resumeControl: RawApplyControl = {
    ...nameControl(),
    id: "workday-resume-reject",
    name: "resume",
    inputType: "file",
    label: "Resume",
    value: "",
  };

  const buildCurrentPage = (): RawApplyPage => {
    if (phase === "review_rejected") {
      return {
        ...page({
          url: baseUrl,
          title: "Review - Workday",
          bodyText: "Review your application and submit.",
          stepLabel: "Review, step 5 of 5",
          controls: [],
          actions: [
            {
              index: 0,
              label: "Submit",
              visible: true,
              disabled: false,
              submitsForm: true,
            },
          ],
        }),
        uploads: [
          { fileName, network: "accepted" },
          { fileName, network: "rejected" },
        ],
      };
    }
    return {
      ...page({
        url: baseUrl,
        title: "My Experience - Workday",
        bodyText: "Upload your resume and click Save and Continue.",
        stepLabel: "My Experience, step 2 of 5",
        controls: [resumeControl],
        actions: [
          {
            index: 0,
            label: "Save and Continue",
            visible: true,
            disabled: false,
          },
        ],
      }),
      ...(phase === "pending_save"
        ? {
            uploads: [
              { fileName, network: "accepted" },
              { fileName, network: "pending" },
            ],
          }
        : {}),
    };
  };

  const savedProgress: ApplicationAttemptProgress[] = [];
  const input = config(buildCurrentPage(), {
    saveAttemptProgress: (progress) => {
      savedProgress.push(progress);
    },
  });
  input.sources.documents = [
    {
      id: "document_resume_322",
      fileName,
      label: "Tailored resume",
      kind: "resume",
      mimeType: "application/pdf",
      loadBytes: () => Promise.resolve(pdfBytes),
    },
  ];
  input.hands.observe = () =>
    Promise.resolve(
      buildApplyFormObservation(buildCurrentPage(), input.now!().toISOString()),
    );
  input.hands.uploadFile = () => {
    resumeControl.value = `C:\\fakepath\\${fileName}`;
    resumeControl.upload = {
      fileName,
      selectedFileName: fileName,
      described: "",
      nearby: `${fileName} Successfully Uploaded`,
      shown: true,
      network: "accepted",
      inputFiles: [{ name: fileName, size: pdfBytes.length }],
    };
    return Promise.resolve({ ok: true, observedValue: fileName });
  };
  input.hands.clickElement = () => {
    phase = "pending_save";
    resumeControl.upload = {
      ...resumeControl.upload!,
      network: "pending",
    };
    return Promise.resolve({ ok: true, observedValue: "clicked" });
  };
  const submitApplication = vi
    .fn<NonNullable<ApplyAgentConfig["submitApplication"]>>()
    .mockResolvedValue({
      sendCallId: "send-wd-rejected",
      outcome: "submitted",
      content: "Send ledger: sendCallId=send-wd-rejected, submitted.",
    });
  input.submitApplication = submitApplication;
  input.recordSendOutcome = vi.fn().mockResolvedValue({
    recorded: true,
    sendCallId: "send-wd-rejected",
    content: "Recorded confirmed.",
  });

  let turn = 0;
  const result = await runApplyAgent(input, {
    chatWithTools: vi.fn(() => {
      turn += 1;
      if (turn === 1) {
        return Promise.resolve({
          content: "",
          toolCalls: [
            {
              id: "u1",
              type: "function" as const,
              function: {
                name: "upload",
                arguments: JSON.stringify({
                  ref: "c0",
                  documentId: "document_resume_322",
                }),
              },
            },
          ],
        });
      }
      if (turn === 2) {
        return Promise.resolve({
          content: "",
          toolCalls: [
            {
              id: "c1",
              type: "function" as const,
              function: {
                name: "click",
                arguments: JSON.stringify({ ref: "a0" }),
              },
            },
          ],
        });
      }
      if (turn === 3) {
        phase = "review_rejected";
        return Promise.resolve({
          content: "",
          toolCalls: [
            {
              id: "o1",
              type: "function" as const,
              function: { name: "observe", arguments: "{}" },
            },
          ],
        });
      }
      if (turn === 4) {
        return Promise.resolve({
          content: "",
          toolCalls: [
            {
              id: "s1",
              type: "function" as const,
              function: {
                name: "submit_application",
                arguments: JSON.stringify({ ref: "a0" }),
              },
            },
          ],
        });
      }
      if (turn === 5) {
        return Promise.resolve({
          content: "",
          toolCalls: [
            {
              id: "r1",
              type: "function" as const,
              function: {
                name: "record_send_outcome",
                arguments: JSON.stringify({
                  sendCallId: "send-wd-rejected",
                  outcome: "confirmed",
                  evidence: "Submitted.",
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
            id: "f1",
            type: "function" as const,
            function: {
              name: "finish",
              arguments: JSON.stringify({ reason: "Done." }),
            },
          },
        ],
      });
    }),
  });

  expect(
    submitApplication.mock.calls[0]?.[1]?.review.reviewAttachments,
  ).toEqual([]);
  expect(result.reviewAttachments).toEqual([]);
  expect(savedProgress.at(-1)?.invalidatedUploadReceipts).toEqual([
    expect.objectContaining({
      origin: "https://acme.wd5.myworkdayjobs.com",
      fileName,
      reason: "rejected",
    }),
  ]);
});

test("scopes cross-attempt receipts to the same posting path on shared ATS origins, rejects error text and origin-less receipts, uses 4-part fieldKeys, and preserves upload origin across cross-origin navigation", async () => {
  const fileName = "ebrar-jobscore-319.pdf";
  const digest = createHash("sha256").update("tailored-319").digest("hex");
  const scopedReceipt = {
    origin: "https://careers.jobscore.com",
    pageUrl: "https://careers.jobscore.com/careers/acme/jobs/319/apply",
    field: "Resume",
    label: "Tailored resume",
    fileName,
    documentId: "document_resume_319",
    savedSha256: digest,
  };

  // 1. Different posting on the same shared ATS origin MUST NOT seed receipt.
  const otherPosting = await runApplyAgent(
    config(
      page({
        url: "https://careers.jobscore.com/careers/acme/jobs/999/apply",
        bodyText: `Attached resume: ${fileName}`,
        controls: [],
      }),
      { earlierAttachments: [], priorUploadReceipts: [scopedReceipt] },
    ),
    model([done]),
  );
  expect(otherPosting.reviewAttachments).toEqual([]);

  // 2. Same posting's sibling step (/review) DOES seed and emits a 4-part synthetic fieldKey.
  const samePostingReview = await runApplyAgent(
    config(
      page({
        url: "https://careers.jobscore.com/careers/acme/jobs/319/review",
        bodyText: `Attached resume: ${fileName} [Remove]`,
        controls: [],
      }),
      { earlierAttachments: [], priorUploadReceipts: [scopedReceipt] },
    ),
    model([done]),
  );
  expect(samePostingReview.reviewAttachments).toHaveLength(1);
  expect(
    samePostingReview.reviewAttachments?.[0]?.fieldKey?.split("|").length,
  ).toBe(4);

  // 3. Error-message text mentioning the filename MUST NOT seed as retained.
  const errorTextResult = await runApplyAgent(
    config(
      page({
        url: "https://careers.jobscore.com/careers/acme/jobs/319/apply",
        bodyText: `${fileName} failed to upload. Please choose a different file.`,
        controls: [],
      }),
      { earlierAttachments: [], priorUploadReceipts: [scopedReceipt] },
    ),
    model([done]),
  );
  expect(errorTextResult.reviewAttachments).toEqual([]);

  // 4. Origin-less receipt fails closed even when filename is visibly present.
  const originlessReceipt = {
    field: "Resume",
    label: "Tailored resume",
    fileName,
    documentId: "document_resume_319",
    savedSha256: digest,
  };
  const originlessResult = await runApplyAgent(
    config(
      page({
        url: "https://careers.jobscore.com/careers/acme/jobs/319/apply",
        bodyText: `Attached resume: ${fileName}`,
        controls: [],
      }),
      { earlierAttachments: [], priorUploadReceipts: [originlessReceipt] },
    ),
    model([done]),
  );
  expect(originlessResult.reviewAttachments).toEqual([]);

  // 5. Cross-origin navigation after upload preserves Origin A in saveAttemptProgress.
  const originAUrl = "https://origin-a.example.test/jobs/319/apply";
  const originBUrl = "https://origin-b.example.test/external/step";
  const uploadControl: RawApplyControl = {
    ...nameControl(),
    id: "resume-a",
    name: "resume",
    inputType: "file",
    label: "Resume",
    value: "",
  };
  let onOriginB = false;
  const saved: ApplicationAttemptProgress[] = [];
  const crossOriginInput = config(
    page({ url: originAUrl, controls: [uploadControl] }),
    {
      saveAttemptProgress: (progress) => {
        saved.push(progress);
      },
    },
  );
  crossOriginInput.sources.documents = [
    {
      id: "document_resume_319",
      fileName,
      label: "Tailored resume",
      kind: "resume",
      mimeType: "application/pdf",
      loadBytes: () => Promise.resolve(new Uint8Array([1, 2, 3])),
    },
  ];
  crossOriginInput.hands.observe = () =>
    Promise.resolve(
      buildApplyFormObservation(
        onOriginB
          ? page({ url: originBUrl, controls: [] })
          : page({ url: originAUrl, controls: [uploadControl] }),
        crossOriginInput.now!().toISOString(),
      ),
    );
  crossOriginInput.hands.uploadFile = () => {
    uploadControl.upload = {
      fileName,
      selectedFileName: fileName,
      described: "",
      nearby: `${fileName} uploaded`,
      shown: true,
      network: "accepted",
      inputFiles: [{ name: fileName, size: 3 }],
    };
    return Promise.resolve({ ok: true, observedValue: fileName });
  };
  crossOriginInput.hands.clickElement = () => {
    onOriginB = true;
    return Promise.resolve({ ok: true, observedValue: "clicked" });
  };
  await runApplyAgent(
    crossOriginInput,
    model([
      {
        name: "upload",
        args: { ref: "c0", documentId: "document_resume_319" },
      },
      { name: "click", args: { ref: "a0" } },
      done,
    ]),
  );
  const progressOnOriginB = saved.find((entry) => entry.pageUrl === originBUrl);
  expect(progressOnOriginB?.uploadedFiles).toEqual([
    expect.objectContaining({
      field: "Resume",
      fileName,
      documentId: "document_resume_319",
      origin: "https://origin-a.example.test",
      pageUrl: originAUrl,
    }),
  ]);
});

test("keeps a prior upload receipt intact when a replacement upload is rejected and ignores failure text in a matched file control's nearby text", async () => {
  const jobUrl = "https://careers.jobscore.com/careers/acme/jobs/319/apply";
  const oldFileName = "ebrar-original-319.pdf";
  const badFileName = "ebrar-replacement-bad.pdf";
  const oldDigest = createHash("sha256").update("original-319").digest("hex");
  const priorReceipt = {
    origin: "https://careers.jobscore.com",
    pageUrl: jobUrl,
    field: "Resume",
    label: "Tailored resume",
    fileName: oldFileName,
    documentId: "document_resume_old_319",
    savedSha256: oldDigest,
  };

  // 1. Error text in upload.nearby next to a matched file control MUST NOT seed retention.
  const errorNearbyControl: RawApplyControl = {
    ...nameControl(),
    id: "resume-upload",
    name: "resume",
    inputType: "file",
    label: "Resume",
    value: "",
    upload: {
      fileName: "",
      described: "",
      nearby: `${oldFileName} failed to upload`,
      shown: false,
      inputFiles: [],
    },
  };
  const errorNearbyResult = await runApplyAgent(
    config(page({ url: jobUrl, controls: [errorNearbyControl] }), {
      earlierAttachments: [],
      priorUploadReceipts: [priorReceipt],
    }),
    model([done]),
  );
  expect(errorNearbyResult.reviewAttachments).toEqual([]);

  // 2. Rejected replacement on a matched control keeps the original receipt intact and records no "replaced" invalidation.
  const replacementControl: RawApplyControl = {
    ...nameControl(),
    id: "resume-upload",
    name: "resume",
    inputType: "file",
    label: "Resume",
    value: "",
    upload: {
      fileName: oldFileName,
      selectedFileName: oldFileName,
      described: "",
      nearby: `Current file: ${oldFileName}`,
      shown: true,
      network: "accepted",
      inputFiles: [{ name: oldFileName, size: 128 }],
    },
  };
  let replacementRejected = false;
  const saved: ApplicationAttemptProgress[] = [];
  const replaceInput = config(
    page({ url: jobUrl, controls: [replacementControl] }),
    {
      earlierAttachments: [],
      priorUploadReceipts: [priorReceipt],
      saveAttemptProgress: (progress) => {
        saved.push(progress);
      },
    },
  );
  replaceInput.sources.documents = [
    {
      id: "document_resume_bad_319",
      fileName: badFileName,
      label: "Tailored resume",
      kind: "resume",
      mimeType: "application/pdf",
      loadBytes: () => Promise.resolve(new Uint8Array([9, 8, 7])),
    },
  ];
  replaceInput.hands.observe = () =>
    Promise.resolve(
      buildApplyFormObservation(
        page({
          url: jobUrl,
          bodyText: `Current file: ${oldFileName}`,
          controls: [replacementControl],
          uploads: replacementRejected
            ? [{ fileName: badFileName, network: "rejected" as const }]
            : [],
        }),
        replaceInput.now!().toISOString(),
      ),
    );
  replaceInput.hands.uploadFile = () => {
    replacementRejected = true;
    // Server rejects the replacement while keeping the original file attached.
    replacementControl.upload = {
      fileName: oldFileName,
      selectedFileName: oldFileName,
      described: "",
      nearby: `Current file: ${oldFileName}\n${badFileName} failed to upload`,
      shown: true,
      network: "accepted",
      inputFiles: [{ name: oldFileName, size: 128 }],
    };
    return Promise.resolve({ ok: true, observedValue: badFileName });
  };

  const replaceClient = model([
    {
      name: "upload",
      args: { ref: "c0", documentId: "document_resume_bad_319" },
    },
    done,
  ]);
  const replaceResult = await runApplyAgent(replaceInput, replaceClient);

  const secondTurnMessages =
    vi.mocked(replaceClient.chatWithTools).mock.calls[1]?.[0] ?? [];
  const uploadToolMessage = secondTurnMessages.find(
    (message) => message.role === "tool",
  );
  expect(uploadToolMessage?.content).toBeDefined();
  expect(String(uploadToolMessage?.content)).not.toContain(
    `Attached ${badFileName}`,
  );
  expect(String(uploadToolMessage?.content)).toContain(
    "The page has not confirmed it is attached",
  );

  expect(replaceResult.reviewAttachments).toEqual([
    expect.objectContaining({
      fileName: oldFileName,
      documentId: "document_resume_old_319",
      savedSha256: oldDigest,
      retained: true,
    }),
  ]);
  const allInvalidations = saved.flatMap(
    (progress) => progress.invalidatedUploadReceipts ?? [],
  );
  expect(
    allInvalidations.some(
      (inv) => inv.fileName === oldFileName && inv.reason === "replaced",
    ),
  ).toBe(false);
  expect(allInvalidations).toContainEqual(
    expect.objectContaining({
      origin: "https://careers.jobscore.com",
      fileName: badFileName,
      reason: "rejected",
    }),
  );
});

test("review counts each wizard step once when the other panels remain mounted", async () => {
  const inactive = (control: RawApplyControl): RawApplyControl => ({
    ...control,
    visible: false,
    visibility: {
      x: 0,
      y: 0,
      width: 0,
      height: 0,
      viewportWidth: 1280,
      viewportHeight: 800,
      inViewport: false,
      offCanvas: true,
      zeroSize: true,
      ariaHidden: false,
      cssHidden: true,
    },
  });
  const contact = { ...nameControl(), groupLabel: "Contact" };
  // A different step can show a distinct question with the same label and value.
  const sign = {
    ...nameControl(),
    index: 1,
    id: "sig",
    name: "sig",
    groupLabel: "Signature",
  };
  const source = page({
    stepLabel: "Step 1 of 2",
    controls: [contact, inactive(sign)],
    actions: [{ index: 0, label: "Continue", visible: true, disabled: false }],
  });
  const input = config(source);
  input.hands.clickElement = () => {
    source.stepLabel = "Step 2 of 2";
    source.controls = [inactive({ ...contact, groupLabel: "" }), sign];
    return Promise.resolve({ ok: true, observedValue: "Continue" });
  };
  const result = await runApplyAgent(
    input,
    model([{ name: "click", args: { ref: "a0" } }, done]),
  );
  expect(
    result.reviewFilled?.map(({ label, answer }) => [label, answer.value]),
  ).toEqual([
    ["Contact — Full name", "Robin Ashford"],
    ["Signature — Full name", "Robin Ashford"],
  ]);
});

test("an early write follows the same mounted control into its own step with its provenance", async () => {
  const notice = {
    ...nameControl(),
    id: "notice",
    name: "notice",
    label: "Notice period",
    value: "",
    scopeKey: "same-form",
  };
  const source = page({
    stepLabel: "Step 1 of 2",
    controls: [
      {
        ...notice,
        visible: false,
        visibility: {
          x: 0,
          y: 0,
          width: 0,
          height: 0,
          viewportWidth: 1280,
          viewportHeight: 800,
          inViewport: false,
          offCanvas: true,
          zeroSize: true,
          ariaHidden: false,
          cssHidden: true,
        },
      },
    ],
    actions: [{ index: 0, label: "Continue", visible: true, disabled: false }],
  });
  const input = config(source);
  input.hands.clickElement = () => {
    source.stepLabel = "Step 2 of 2";
    source.controls = [
      { ...notice, value: source.controls[0].value, groupLabel: "Availability" },
    ];
    return Promise.resolve({ ok: true, observedValue: "Continue" });
  };
  const result = await runApplyAgent(
    input,
    model([
      { name: "type", args: { ref: "c0", text: "One month" } },
      { name: "click", args: { ref: "a0" } },
      done,
    ]),
  );
  expect(result.reviewFilled).toHaveLength(1);
  expect(result.reviewFilled![0]).toMatchObject({
    label: "Availability — Notice period",
    answer: { value: "One month", sourceId: "chosen.c0" },
  });
  expect(result.reviewFilled![0].fieldKey).toContain("Step 2 of 2");
});

test("multi-step submit across routes retains Step 1 contact answers while excluding co-located sibling widgets on Step 2", async () => {
  const step1Url = "https://jobs.example.test/oneclick/company/pub-1";
  const step2Url = "https://jobs.example.test/oneclick/company/pub-1/screening";
  const source = page({
    url: step1Url,
    controls: [
      {
        ...nameControl(),
        index: 0,
        id: "first_name",
        name: "first_name",
        label: "First name",
        value: "",
        formIndex: 0,
      },
      {
        ...nameControl(),
        index: 1,
        id: "email",
        name: "email",
        label: "Email",
        value: "",
        formIndex: 0,
      },
      {
        ...nameControl(),
        index: 2,
        id: "phone",
        name: "phone",
        label: "Phone number",
        value: "",
        formIndex: 0,
      },
    ],
    actions: [
      { index: 0, formIndex: 0, label: "Next", visible: true, disabled: false },
    ],
  });
  const submitApplication = vi.fn<
    NonNullable<ApplyAgentConfig["submitApplication"]>
  >(() =>
    Promise.resolve({
      sendCallId: "send-multistep-route",
      outcome: "outcome_uncertain",
      content: "Pressed Submit.",
    }),
  );
  const recordSendOutcome = vi.fn<
    NonNullable<ApplyAgentConfig["recordSendOutcome"]>
  >(({ sendCallId }) =>
    Promise.resolve({
      recorded: true,
      sendCallId,
      content: "Recorded confirmed.",
    }),
  );
  const input = config(source, { submitApplication, recordSendOutcome });
  input.authority.mode = "autonomous_submit";
  input.hands.clickElement = () => {
    source.url = step2Url;
    source.controls = [
      {
        ...nameControl(),
        index: 0,
        id: "site_search",
        name: "site_search",
        label: "Site search",
        value: "Unrelated query",
        formIndex: 0,
      },
      {
        ...nameControl(),
        index: 1,
        id: "availability",
        name: "availability",
        label: "Availability",
        value: "",
        formIndex: 1,
      },
    ];
    source.actions = [
      {
        index: 0,
        formIndex: 1,
        label: "Submit application",
        visible: true,
        disabled: false,
      },
    ];
    return Promise.resolve({ ok: true, observedValue: "clicked Next" });
  };

  const result = await runApplyAgent(
    input,
    model([
      {
        name: "fill_fields",
        args: {
          fields: [
            { tool: "type", ref: "c0", text: "Robin" },
            { tool: "type", ref: "c1", text: "robin@example.test" },
            { tool: "type", ref: "c2", text: "+1 555 0100" },
          ],
          thenContinue: "a0",
        },
      },
      {
        name: "fill_fields",
        args: {
          fields: [{ tool: "type", ref: "c1", text: "Immediate" }],
        },
      },
      {
        id: "send-multistep-route",
        name: "submit_application",
        args: { ref: "a0" },
      },
      {
        name: "record_send_outcome",
        args: {
          sendCallId: "send-multistep-route",
          outcome: "confirmed",
          evidence: "Application submitted banner observed.",
        },
      },
      done,
    ]),
  );

  expect(result.outcome).toBe("submitted");
  const expectedPairs = [
    ["First name", "Robin"],
    ["Email", "robin@example.test"],
    ["Phone number", "+1 555 0100"],
    ["Availability", "Immediate"],
  ];
  expect(
    submitApplication.mock.calls[0]?.[1]?.review.reviewFilled?.map(
      ({ label, answer }) => [label, answer.value],
    ),
  ).toEqual(expectedPairs);
  expect(
    result.reviewFilled?.map(({ label, answer }) => [label, answer.value]),
  ).toEqual(expectedPairs);
  expect(
    result.reviewObservedFieldKeys?.some((key) =>
      key.startsWith(`${step1Url}|`),
    ),
  ).toBe(true);
  expect(
    result.reviewObservedFieldKeys?.some((key) => key.includes("Site search")),
  ).toBe(false);
});

test.each(["https://ats.example.test/", "https://board.example.test/jobs"])("multi-step submit keeps re-edited answers and excludes browsing controls from %s", async (boardUrl) => {
  const applyUrl = "https://ats.example.test/experts/apply/senior-engineer";
  const source = page({
    url: boardUrl,
    controls: [
      {
        ...nameControl(),
        index: 0,
        id: "board_filter",
        name: "board_filter",
        label: "All departments",
        tagName: "select",
        inputType: "",
        selectedOptionLabel: "All departments",
        options: ["All departments", "Engineering"],
        value: "All departments",
        formIndex: 0,
      },
      {
        ...nameControl(),
        index: 1,
        label: "Preferred location",
        value: "",
        formIndex: 0,
      },
    ],
    links: [
      {
        index: 0,
        label: "Apply on employer site",
        href: applyUrl,
        visible: true,
        target: "",
        topOffset: 0,
      },
    ],
    actions: [],
  });
  const submitApplication = vi.fn<
    NonNullable<ApplyAgentConfig["submitApplication"]>
  >(() =>
    Promise.resolve({
      sendCallId: "send-spa-final",
      outcome: "outcome_uncertain",
      content: "Pressed Submit.",
    }),
  );
  const recordSendOutcome = vi.fn<
    NonNullable<ApplyAgentConfig["recordSendOutcome"]>
  >(({ sendCallId }) =>
    Promise.resolve({
      recorded: true,
      sendCallId,
      content: "Recorded confirmed.",
    }),
  );
  const input = config(source, { submitApplication, recordSendOutcome });
  input.authority.mode = "autonomous_submit";
  input.hands.followLink = () => {
    source.url = applyUrl;
    source.links = [];
    source.controls = [
      {
        ...nameControl(),
        index: 0,
        id: "full_name",
        name: "full_name",
        label: "Name",
        value: "",
        scopeKey: "step-contact",
        formIndex: 0,
      },
      {
        ...nameControl(),
        index: 1,
        id: "email",
        name: "email",
        label: "Email",
        value: "",
        scopeKey: "step-contact",
        formIndex: 0,
      },
    ];
    source.actions = [
      {
        index: 0,
        scopeKey: "step-contact",
        formIndex: 0,
        label: "Continue",
        visible: true,
        disabled: false,
      },
    ];
    return Promise.resolve({ ok: true, url: applyUrl });
  };
  input.hands.clickElement = () => {
    // Same URL, Step 1 form unmounts and Step 2 form mounts with a different scopeKey/formIndex.
    source.controls = [
      {
        ...nameControl(),
        index: 0,
        id: "github",
        name: "github",
        label: "GitHub username",
        value: "",
        scopeKey: "step-profiles",
        formIndex: 1,
      },
    ];
    source.actions = [
      {
        index: 0,
        scopeKey: "step-profiles",
        formIndex: 1,
        label: "Submit application",
        visible: true,
        disabled: false,
      },
    ];
    return Promise.resolve({ ok: true, observedValue: "clicked Continue" });
  };

  const result = await runApplyAgent(
    input,
    model([
      { name: "type", args: { ref: "c1", text: "Remote" } },
      { name: "follow_link", args: { ref: "l0" } },
      {
        name: "fill_fields",
        args: {
          fields: [
            { tool: "type", ref: "c0", text: "Alex Rivera" },
            { tool: "type", ref: "c1", text: "old@example.test" },
          ],
        },
      },
      {
        name: "fill_fields",
        args: {
          fields: [
            { tool: "type", ref: "c1", text: "alex.rivera@example.test" },
          ],
          thenContinue: "a0",
        },
      },
      {
        name: "fill_fields",
        args: {
          fields: [{ tool: "type", ref: "c0", text: "alexrivera" }],
        },
      },
      {
        id: "send-spa-final",
        name: "submit_application",
        args: { ref: "a0" },
      },
      {
        name: "record_send_outcome",
        args: {
          sendCallId: "send-spa-final",
          outcome: "confirmed",
          evidence: "Application complete.",
        },
      },
      done,
    ]),
  );

  expect(result.outcome).toBe("submitted");
  const expectedPairs = [
    ["Name", "Alex Rivera"],
    ["Email", "alex.rivera@example.test"],
    ["GitHub username", "alexrivera"],
  ];
  expect(
    submitApplication.mock.calls[0]?.[1]?.review.reviewFilled?.map(
      ({ label, answer }) => [label, answer.value],
    ),
  ).toEqual(expectedPairs);
  expect(
    result.reviewFilled?.map(({ label, answer }) => [label, answer.value]),
  ).toEqual(expectedPairs);
  expect(result.reviewObservedFieldKeys?.some((key) => key.startsWith(boardUrl + "|"))).toBe(false);
  expect(result.stepReceipts?.some((receipt) => receipt.url === boardUrl)).toBe(false);
});

test("multi-step submit excludes a persistent sibling widget across step labels and excludes removed cross-origin iframe fields", async () => {
  const applyUrl = "https://jobs.example.test/apply/wizard";
  const source = page({
    url: applyUrl,
    stepLabel: "Step 1 of 2",
    controls: [
      {
        ...nameControl(),
        index: 0,
        id: "email",
        name: "email",
        label: "Email",
        value: "",
        formIndex: 0,
      },
      {
        ...nameControl(),
        index: 1,
        id: "site-search",
        name: "q",
        label: "Site search",
        value: "backend",
        formIndex: 1,
      },
      {
        ...nameControl(),
        index: 2,
        id: "chat-note",
        name: "chat_note",
        label: "Widget feedback",
        value: "hello",
        formIndex: 0,
        frame: {
          origin: "https://widget.other.test",
          pathname: "/chat-widget",
        },
      },
    ],
    actions: [
      {
        index: 0,
        formIndex: 0,
        label: "Next",
        visible: true,
        disabled: false,
      },
    ],
  });
  const submitApplication = vi.fn<
    NonNullable<ApplyAgentConfig["submitApplication"]>
  >(() =>
    Promise.resolve({
      sendCallId: "send-wizard-final",
      outcome: "outcome_uncertain",
      content: "Pressed Submit.",
    }),
  );
  const recordSendOutcome = vi.fn<
    NonNullable<ApplyAgentConfig["recordSendOutcome"]>
  >(({ sendCallId }) =>
    Promise.resolve({
      recorded: true,
      sendCallId,
      content: "Recorded confirmed.",
    }),
  );
  const input = config(source, { submitApplication, recordSendOutcome });
  input.authority.mode = "autonomous_submit";
  input.hands.clickElement = () => {
    source.stepLabel = "Step 2 of 2";
    source.controls = [
      {
        ...nameControl(),
        index: 0,
        id: "availability",
        name: "availability",
        label: "Availability",
        value: "",
        formIndex: 0,
      },
      {
        ...nameControl(),
        index: 1,
        id: "site-search",
        name: "q",
        label: "Site search",
        value: "backend",
        formIndex: 1,
      },
    ];
    source.actions = [
      {
        index: 0,
        formIndex: 0,
        label: "Submit application",
        visible: true,
        disabled: false,
      },
    ];
    return Promise.resolve({ ok: true, observedValue: "clicked Next" });
  };

  const result = await runApplyAgent(
    input,
    model([
      {
        name: "fill_fields",
        args: {
          fields: [{ tool: "type", ref: "c0", text: "alex@example.test" }],
          thenContinue: "a0",
        },
      },
      {
        name: "fill_fields",
        args: {
          fields: [{ tool: "type", ref: "c0", text: "Immediate" }],
        },
      },
      {
        id: "send-wizard-final",
        name: "submit_application",
        args: { ref: "a0" },
      },
      {
        name: "record_send_outcome",
        args: {
          sendCallId: "send-wizard-final",
          outcome: "confirmed",
          evidence: "Application received.",
        },
      },
      done,
    ]),
  );

  expect(result.outcome).toBe("submitted");
  const expectedPairs = [
    ["Email", "alex@example.test"],
    ["Availability", "Immediate"],
  ];
  expect(
    submitApplication.mock.calls[0]?.[1]?.review.reviewFilled?.map(
      ({ label, answer }) => [label, answer.value],
    ),
  ).toEqual(expectedPairs);
  expect(
    result.reviewFilled?.map(({ label, answer }) => [label, answer.value]),
  ).toEqual(expectedPairs);
});

test.each([
  {
    onPage: "own_browser" as const,
    expectedBlocker: "browser_blocked" as const,
  },
  {
    onPage: "captcha" as const,
    expectedBlocker: "security_challenge" as const,
  },
])(
  "pre-form Cloudflare Turnstile anti-bot handoff with onPage=$onPage settles as paused ($expectedBlocker), never declined",
  async ({ onPage, expectedBlocker }) => {
    const blockedUrl =
      "https://board.example.test/remote-jobs/acme-data-engineer";
    const source = page({
      url: blockedUrl,
      title: "Just a moment...",
      bodyText: "Performing security verification. Verify you are human.",
      controls: [],
      actions: [],
    });
    const input = config(source);
    input.authority.mode = "autonomous_submit";
    const result = await runApplyAgent(
      input,
      model([
        {
          name: "finish",
          args: {
            reason:
              "Cloudflare Turnstile repeatedly reset after genuine checkbox attempts so the posting never loaded.",
            needsPerson: true,
            forPerson: [
              {
                onPage,
                instructions:
                  onPage === "own_browser"
                    ? `Open ${blockedUrl} in your own browser to pass Cloudflare Turnstile and apply; your selected resume path is on this card.`
                    : "Pass the Cloudflare Turnstile check on the open page and press Check again.",
              },
            ],
          },
        },
      ]),
    );

    expect(result.outcome).toBe("paused");
    expect(result.finalUrl).toBe(blockedUrl);
    expect(result.pauses).toHaveLength(1);
    expect(result.pauses[0]?.code).toBe("page_blocked");
    expect(result.pauses[0]?.blocker).toMatchObject({
      code: expectedBlocker,
      requiresPerson: true,
    });
  },
);

test("auxiliary mailbox PDF upload is retained in pre-send snapshot, progress, and reviewAttachments after compose closes without leaking mailbox URLs or text", async () => {
  const employerUrl = "https://employer.example.test/jobs/qa-engineer";
  const mailUrl = "https://mail.google.com/mail/u/0/#inbox?compose=new";
  const secretBody = "Private mailbox subject and draft body should never leak";
  const resumeBytes = new TextEncoder().encode("%PDF-1.4\nsynthetic-cv-bytes");
  const resumeSha256 = createHash("sha256").update(resumeBytes).digest("hex");
  const fileName = "alex-example-resume.pdf";
  const documentId = "document_resume_synth_402";

  const hiddenMailFileInput: RawApplyControl = {
    ...nameControl(),
    id: "mail-file-input",
    name: "Filedata",
    inputType: "file",
    label: `Attach files — ${secretBody}`,
    value: "",
    visible: false,
    upload: { described: "", nearby: "", shown: false, inputFiles: [] },
  };
  const employer = page({
    url: employerUrl,
    title: "QA Engineer",
    bodyText: "Send your CV by email to hiring@employer.example.test",
    controls: [],
    actions: [],
  });
  const formTab = {
    id: "form",
    url: employerUrl,
    title: "QA Engineer",
    active: true,
    primary: true,
  };
  const source = { ...employer, tabs: [formTab] };
  const savedProgress: ApplicationAttemptProgress[] = [];
  const submitApplication = vi.fn<
    NonNullable<ApplyAgentConfig["submitApplication"]>
  >(() => {
    // Webmail removes the compose dialog and attachment chip after Send while
    // keeping its body-level hidden <input type="file"> empty.
    source.bodyText = "Message sent";
    source.actions = [];
    hiddenMailFileInput.upload = {
      described: "",
      nearby: "",
      shown: false,
      inputFiles: [],
    };
    return Promise.resolve({
      outcome: "outcome_uncertain" as const,
      sendCallId: "mail-send-402",
      content: "Send ledger: sendCallId=mail-send-402, outcome_uncertain.",
    });
  });
  const recordSendOutcome = vi.fn<
    NonNullable<ApplyAgentConfig["recordSendOutcome"]>
  >(() => Promise.resolve({ recorded: true, content: "Recorded confirmed." }));

  const input = config(source, {
    submitApplication,
    recordSendOutcome,
    saveAttemptProgress: (progress) => savedProgress.push(progress),
  });
  input.authority.mode = "autonomous_submit";
  input.application.startingUrl = employerUrl;
  input.sources.documents = [
    {
      id: documentId,
      fileName,
      label: "Tailored CV",
      kind: "resume",
      mimeType: "application/pdf",
      loadBytes: () => Promise.resolve(resumeBytes),
    },
  ];
  input.hands.openTab = (url) => {
    Object.assign(source, {
      url,
      title: `Compose — ${secretBody}`,
      bodyText: `New Message\n${secretBody}`,
      controls: [hiddenMailFileInput],
      actions: [{ index: 0, label: "Send", visible: true, disabled: false }],
      tabs: [
        { ...formTab, active: false },
        { id: "tab1", url, title: "Compose", active: true, primary: false },
      ],
    });
    return Promise.resolve({ ok: true as const, url });
  };
  input.hands.uploadFile = (_ref, uploaded) => {
    // Webmail empties the hidden file input immediately and renders the
    // confirmed attachment chip inside the compose dialog body (resumable
    // upload where network carrier is undefined).
    hiddenMailFileInput.upload = {
      described: "",
      nearby: "",
      shown: false,
      inputFiles: [],
    };
    source.bodyText = `New Message\n${secretBody}\n${uploaded.name} (24K)`;
    return Promise.resolve({ ok: true, observedValue: uploaded.name });
  };
  input.hands.closeAuxiliaryTabs = () => {
    Object.assign(source, employer, { tabs: [formTab] });
    return Promise.resolve();
  };

  const dir = mkdtempSync(join(tmpdir(), "nestor-aux-pdf-receipt-"));
  const previousTraceDir = process.env.NESTOR_RUN_TRACE_DIR;
  process.env.NESTOR_RUN_TRACE_DIR = dir;
  let result: Awaited<ReturnType<typeof runApplyAgent>>;
  let trace = "";
  try {
    result = await runApplyAgent(
      input,
      model([
        { name: "open_tab", args: { url: mailUrl } },
        { name: "upload", args: { ref: "c0", documentId } },
        {
          name: "submit_application",
          id: "mail-send-402",
          args: { ref: "a0" },
        },
        {
          name: "record_send_outcome",
          args: {
            sendCallId: "mail-send-402",
            outcome: "confirmed",
            evidence: "Webmail showed Message sent.",
          },
        },
        { name: "finish", args: { reason: "Sent application email with CV." } },
      ]),
    );
    trace = readdirSync(dir)
      .filter((name) => name.endsWith(".jsonl"))
      .map((name) => readFileSync(join(dir, name), "utf8"))
      .join("");
  } finally {
    if (previousTraceDir === undefined) delete process.env.NESTOR_RUN_TRACE_DIR;
    else process.env.NESTOR_RUN_TRACE_DIR = previousTraceDir;
    rmSync(dir, { recursive: true, force: true });
  }

  expect(result.outcome).toBe("submitted");
  expect(submitApplication).toHaveBeenCalledOnce();
  const prePressArg = submitApplication.mock.calls[0]?.[1];
  expect(prePressArg).toMatchObject({
    observation: { pageUrl: employerUrl, headings: [] },
    review: {
      reviewFilled: [],
      reviewAttachments: [
        {
          fileName,
          documentId,
          savedSha256: resumeSha256,
          controlLabel: "Email attachment",
        },
      ],
    },
  });
  expect(result.reviewAttachments).toMatchObject([
    {
      fileName,
      documentId,
      savedSha256: resumeSha256,
      controlLabel: "Email attachment",
    },
  ]);
  expect(savedProgress.at(-1)?.uploadedFiles).toEqual([
    {
      field: "Email attachment",
      fileName,
      documentId,
    },
  ]);
  const durable = JSON.stringify({
    reviewAttachments: result.reviewAttachments,
    attachments: result.attachments,
    prePressArg,
    savedProgress,
  });
  for (const forbidden of [
    "mail.google.com",
    "#inbox?compose=new",
    secretBody,
  ]) {
    expect(durable).not.toContain(forbidden);
    expect(trace).not.toContain(forbidden);
  }
});

test("auxiliary mailbox upload removed before send or abandoned before primary-tab submit is not retained", async () => {
  const employerUrl = "https://employer.example.test/jobs/backend";
  const mailUrl = "https://mail.google.com/mail/u/0/#inbox?compose=new";
  const resumeBytes = new TextEncoder().encode("%PDF-1.4\nsynthetic-cv");
  const fileName = "alex-example-resume.pdf";
  const documentId = "document_resume_synth_drop";

  const runScenario = async (
    scenario:
      | "removed_before_send"
      | "abandoned_for_primary"
      | "failed_send_wiped",
  ) => {
    const mailInput: RawApplyControl = {
      ...nameControl(),
      id: "mail-file",
      name: "Filedata",
      inputType: "file",
      label: "Attach files",
      value: "",
      visible: false,
      upload: { described: "", nearby: "", shown: false, inputFiles: [] },
    };
    const employer = page({
      url: employerUrl,
      controls: [],
      actions: [{ index: 0, label: "Submit", visible: true, disabled: false }],
    });
    const formTab = {
      id: "form",
      url: employerUrl,
      title: "Backend",
      active: true,
      primary: true,
    };
    const source = { ...employer, tabs: [formTab] };
    const submitApplication = vi.fn<
      NonNullable<ApplyAgentConfig["submitApplication"]>
    >(() => {
      if (scenario === "failed_send_wiped") {
        // Mail client rejected send and dropped the attachment chip.
        source.bodyText = "New Message\nSend failed: invalid recipient";
      }
      return Promise.resolve({
        outcome: "outcome_uncertain" as const,
        sendCallId: `send-${scenario}`,
        content: `Send ledger: sendCallId=send-${scenario}, outcome_uncertain.`,
      });
    });
    const recordSendOutcome = vi.fn<
      NonNullable<ApplyAgentConfig["recordSendOutcome"]>
    >(() => Promise.resolve({ recorded: true, content: "Recorded." }));
    const input = config(source, { submitApplication, recordSendOutcome });
    input.authority.mode = "autonomous_submit";
    input.application.startingUrl = employerUrl;
    input.sources.documents = [
      {
        id: documentId,
        fileName,
        label: "Tailored CV",
        kind: "resume",
        mimeType: "application/pdf",
        loadBytes: () => Promise.resolve(resumeBytes),
      },
    ];
    input.hands.openTab = (url) => {
      Object.assign(source, {
        url,
        bodyText: "New Message",
        controls: [mailInput],
        actions: [
          { index: 0, label: "Send", visible: true, disabled: false },
          {
            index: 1,
            label: "Remove attachment",
            visible: true,
            disabled: false,
          },
        ],
        tabs: [
          { ...formTab, active: false },
          { id: "tab1", url, title: "Compose", active: true, primary: false },
        ],
      });
      return Promise.resolve({ ok: true as const, url });
    };
    input.hands.switchTab = () => {
      Object.assign(source, employer, {
        tabs: [
          { ...formTab, active: true },
          {
            id: "tab1",
            url: mailUrl,
            title: "Compose",
            active: false,
            primary: false,
          },
        ],
      });
      return Promise.resolve({ ok: true as const, url: employerUrl });
    };
    input.hands.closeAuxiliaryTabs = () => {
      Object.assign(source, employer, { tabs: [formTab] });
      return Promise.resolve();
    };
    input.hands.uploadFile = (_ref, uploaded) => {
      source.bodyText = `New Message\n${uploaded.name} (24K)`;
      return Promise.resolve({ ok: true, observedValue: uploaded.name });
    };
    input.hands.clickElement = () => {
      source.bodyText = "New Message";
      return Promise.resolve({ ok: true, observedValue: "clicked" });
    };

    const steps =
      scenario === "removed_before_send"
        ? [
            { name: "open_tab", args: { url: mailUrl } },
            { name: "upload", args: { ref: "c0", documentId } },
            { name: "click", args: { ref: "a1" } },
            {
              name: "submit_application",
              id: `send-${scenario}`,
              args: { ref: "a0" },
            },
            {
              name: "record_send_outcome",
              args: {
                sendCallId: `send-${scenario}`,
                outcome: "confirmed",
                evidence: "Sent.",
              },
            },
            done,
          ]
        : scenario === "abandoned_for_primary"
          ? [
              { name: "open_tab", args: { url: mailUrl } },
              { name: "upload", args: { ref: "c0", documentId } },
              { name: "switch_tab", args: { tabId: "form" } },
              {
                name: "submit_application",
                id: `send-${scenario}`,
                args: { ref: "a0" },
              },
              {
                name: "record_send_outcome",
                args: {
                  sendCallId: `send-${scenario}`,
                  outcome: "confirmed",
                  evidence: "Submitted on primary.",
                },
              },
              done,
            ]
          : [
              { name: "open_tab", args: { url: mailUrl } },
              { name: "upload", args: { ref: "c0", documentId } },
              {
                name: "submit_application",
                id: `send-${scenario}`,
                args: { ref: "a0" },
              },
              {
                name: "record_send_outcome",
                args: {
                  sendCallId: `send-${scenario}`,
                  outcome: "failed",
                  evidence: "Send failed: invalid recipient",
                },
              },
              done,
            ];

    const result = await runApplyAgent(input, model(steps));
    return { result, submitApplication };
  };

  const removed = await runScenario("removed_before_send");
  expect(removed.submitApplication.mock.calls[0]?.[1]).toBeUndefined();
  expect(removed.result.reviewAttachments).toEqual([]);

  const abandoned = await runScenario("abandoned_for_primary");
  expect(
    abandoned.submitApplication.mock.calls[0]?.[1]?.review.reviewAttachments,
  ).toEqual([]);
  expect(abandoned.result.reviewAttachments).toEqual([]);

  const failedSend = await runScenario("failed_send_wiped");
  expect(failedSend.result.reviewAttachments).toEqual([]);
});

test("auxiliary attachment retention ignores message-body and pre-existing inbox mentions, retains unconfirmed-network chips, and evicts removed chips despite historical accepted network state", async () => {
  const employerUrl = "https://employer.example.test/jobs/frontend";
  const mailUrl = "https://mail.google.com/mail/u/0/#inbox?compose=new";
  const resumeBytes = new TextEncoder().encode("%PDF-1.4\nsynthetic-cv");
  const fileName = "alex-example-resume.pdf";
  const documentId = "document_resume_synth_evidence";

  const runEvidenceScenario = async (
    scenario:
      | "body_and_inbox_mention_only"
      | "unconfirmed_network_with_chip"
      | "historical_accepted_chip_removed",
  ) => {
    const mailInput: RawApplyControl = {
      ...nameControl(),
      id: "mail-file",
      name: "Filedata",
      inputType: "file",
      label: "Attach files",
      value: "",
      visible: false,
      upload: { described: "", nearby: "", shown: false, inputFiles: [] },
    };
    const messageBody: RawApplyControl = {
      ...nameControl(),
      index: 1,
      id: "mail-body",
      name: "body",
      tagName: "textarea",
      label: "Message Body",
      value:
        scenario === "body_and_inbox_mention_only"
          ? `Hello team,\nPlease review ${fileName} attached.`
          : "Hello team,",
      visible: true,
    };
    const formTab = {
      id: "form",
      url: employerUrl,
      title: "Frontend",
      active: true,
      primary: true,
    };
    const employer = page({ url: employerUrl, controls: [], actions: [] });
    const source = { ...employer, tabs: [formTab] };
    const submitApplication = vi.fn<
      NonNullable<ApplyAgentConfig["submitApplication"]>
    >(() =>
      Promise.resolve({
        outcome: "outcome_uncertain" as const,
        sendCallId: `send-${scenario}`,
        content: `Send ledger: sendCallId=send-${scenario}, outcome_uncertain.`,
      }),
    );
    const recordSendOutcome = vi.fn<
      NonNullable<ApplyAgentConfig["recordSendOutcome"]>
    >(() => Promise.resolve({ recorded: true, content: "Recorded." }));
    const input = config(source, { submitApplication, recordSendOutcome });
    input.authority.mode = "autonomous_submit";
    input.application.startingUrl = employerUrl;
    input.sources.documents = [
      {
        id: documentId,
        fileName,
        label: "Tailored CV",
        kind: "resume",
        mimeType: "application/pdf",
        loadBytes: () => Promise.resolve(resumeBytes),
      },
    ];
    input.hands.openTab = (url) => {
      Object.assign(source, {
        url,
        bodyText:
          scenario === "body_and_inbox_mention_only"
            ? `Inbox row: Previous mail mentioning ${fileName}\nNew Message\n${messageBody.value}`
            : `New Message\n${messageBody.value}`,
        controls: [mailInput, messageBody],
        actions: [
          { index: 0, label: "Send", visible: true, disabled: false },
          {
            index: 1,
            label: "Remove attachment",
            visible: true,
            disabled: false,
          },
        ],
        tabs: [
          { ...formTab, active: false },
          { id: "tab1", url, title: "Compose", active: true, primary: false },
        ],
      });
      return Promise.resolve({ ok: true as const, url });
    };
    input.hands.uploadFile = (_ref, uploaded) => {
      if (scenario === "body_and_inbox_mention_only") {
        // Silent upload drop: input stays empty, no chip added, only inbox row + body text mention fileName.
        mailInput.upload = {
          described: "",
          nearby: "",
          shown: false,
          inputFiles: [],
        };
      } else if (scenario === "unconfirmed_network_with_chip") {
        mailInput.upload = {
          described: "",
          nearby: "",
          shown: false,
          inputFiles: [],
          network: "unconfirmed",
          selectedFileName: uploaded.name,
        };
        source.uploads = [{ fileName: uploaded.name, network: "unconfirmed" }];
        source.bodyText = `New Message\n${messageBody.value}\n${uploaded.name} (24K)`;
      } else {
        mailInput.upload = {
          described: "",
          nearby: "",
          shown: false,
          inputFiles: [],
          network: "accepted",
          selectedFileName: uploaded.name,
        };
        source.uploads = [{ fileName: uploaded.name, network: "accepted" }];
        source.bodyText = `New Message\n${messageBody.value}\n${uploaded.name} (24K)`;
      }
      return Promise.resolve({ ok: true, observedValue: uploaded.name });
    };
    input.hands.clickElement = () => {
      // Chip disappears, but historical observation.uploads still reports accepted.
      source.bodyText = `New Message\n${messageBody.value}`;
      return Promise.resolve({ ok: true, observedValue: "clicked" });
    };
    input.hands.closeAuxiliaryTabs = () => {
      Object.assign(source, employer, { tabs: [formTab] });
      return Promise.resolve();
    };

    const steps =
      scenario === "historical_accepted_chip_removed"
        ? [
            { name: "open_tab", args: { url: mailUrl } },
            { name: "upload", args: { ref: "c0", documentId } },
            { name: "click", args: { ref: "a1" } },
            {
              name: "submit_application",
              id: `send-${scenario}`,
              args: { ref: "a0" },
            },
            {
              name: "record_send_outcome",
              args: {
                sendCallId: `send-${scenario}`,
                outcome: "confirmed",
                evidence: "Sent.",
              },
            },
            done,
          ]
        : [
            { name: "open_tab", args: { url: mailUrl } },
            { name: "upload", args: { ref: "c0", documentId } },
            {
              name: "submit_application",
              id: `send-${scenario}`,
              args: { ref: "a0" },
            },
            {
              name: "record_send_outcome",
              args: {
                sendCallId: `send-${scenario}`,
                outcome: "confirmed",
                evidence: "Sent.",
              },
            },
            done,
          ];
    const result = await runApplyAgent(input, model(steps));
    return { result, submitApplication };
  };

  const mentionOnly = await runEvidenceScenario("body_and_inbox_mention_only");
  expect(mentionOnly.submitApplication.mock.calls[0]?.[1]).toBeUndefined();
  expect(mentionOnly.result.reviewAttachments).toEqual([]);

  const unconfirmedChip = await runEvidenceScenario(
    "unconfirmed_network_with_chip",
  );
  expect(
    unconfirmedChip.submitApplication.mock.calls[0]?.[1]?.review
      .reviewAttachments,
  ).toMatchObject([{ fileName, documentId, controlLabel: "Email attachment" }]);
  expect(unconfirmedChip.result.reviewAttachments).toMatchObject([
    { fileName, documentId, controlLabel: "Email attachment" },
  ]);

  const removedAccepted = await runEvidenceScenario(
    "historical_accepted_chip_removed",
  );
  expect(removedAccepted.submitApplication.mock.calls[0]?.[1]).toBeUndefined();
  expect(removedAccepted.result.reviewAttachments).toEqual([]);
});

test("abandoned auxiliary drafts on origin change, tab close, or failed send reported from primary tab never leak into later sends or progress", async () => {
  const employerUrl = "https://employer.example.test/jobs/platform";
  const mailUrl = "https://mail.google.com/mail/u/0/#inbox?compose=new";
  const secondHostUrl = "https://other-webmail.example.test/compose";
  const resumeBytes = new TextEncoder().encode("%PDF-1.4\nsynthetic-cv");
  const fileName = "alex-example-resume.pdf";
  const documentId = "document_resume_synth_abandon";

  const runAbandonScenario = async (
    scenario:
      | "origin_change_then_send"
      | "close_unsent_tab"
      | "failed_send_reported_from_primary",
  ) => {
    const mailInput: RawApplyControl = {
      ...nameControl(),
      id: "mail-file",
      name: "Filedata",
      inputType: "file",
      label: "Attach files",
      value: "",
      visible: false,
      upload: { described: "", nearby: "", shown: false, inputFiles: [] },
    };
    const employer = page({ url: employerUrl, controls: [], actions: [] });
    const formTab = {
      id: "form",
      url: employerUrl,
      title: "Platform",
      active: true,
      primary: true,
    };
    const source = { ...employer, tabs: [formTab] };
    const savedProgress: ApplicationAttemptProgress[] = [];
    const submitApplication = vi.fn<
      NonNullable<ApplyAgentConfig["submitApplication"]>
    >(() =>
      Promise.resolve({
        outcome: "outcome_uncertain" as const,
        sendCallId: `send-${scenario}`,
        content: `Send ledger: sendCallId=send-${scenario}, outcome_uncertain.`,
      }),
    );
    const recordSendOutcome = vi.fn<
      NonNullable<ApplyAgentConfig["recordSendOutcome"]>
    >(() => Promise.resolve({ recorded: true, content: "Recorded." }));
    const input = config(source, {
      submitApplication,
      recordSendOutcome,
      saveAttemptProgress: (progress) => savedProgress.push(progress),
    });
    input.authority.mode = "autonomous_submit";
    input.application.startingUrl = employerUrl;
    input.sources.documents = [
      {
        id: documentId,
        fileName,
        label: "Tailored CV",
        kind: "resume",
        mimeType: "application/pdf",
        loadBytes: () => Promise.resolve(resumeBytes),
      },
    ];
    input.hands.openTab = (url) => {
      Object.assign(source, {
        url,
        bodyText: "New Message",
        controls: [mailInput],
        actions: [{ index: 0, label: "Send", visible: true, disabled: false }],
        tabs: [
          { ...formTab, active: false },
          { id: "tab1", url, title: "Compose", active: true, primary: false },
        ],
      });
      return Promise.resolve({ ok: true as const, url });
    };
    input.hands.navigate = (url) => {
      Object.assign(source, {
        url,
        bodyText: "Fresh compose on another origin",
        controls: [],
        actions: [{ index: 0, label: "Send", visible: true, disabled: false }],
        tabs: [
          { ...formTab, active: false },
          {
            id: "tab1",
            url,
            title: "Other Mail",
            active: true,
            primary: false,
          },
        ],
      });
      return Promise.resolve({ ok: true as const, url });
    };
    input.hands.switchTab = () => {
      Object.assign(source, employer, {
        tabs: [
          { ...formTab, active: true },
          {
            id: "tab1",
            url: mailUrl,
            title: "Compose",
            active: false,
            primary: false,
          },
        ],
      });
      return Promise.resolve({ ok: true as const, url: employerUrl });
    };
    input.hands.closeTab = () => {
      Object.assign(source, employer, { tabs: [formTab] });
      return Promise.resolve({ ok: true as const, url: employerUrl });
    };
    input.hands.closeAuxiliaryTabs = () => {
      Object.assign(source, employer, { tabs: [formTab] });
      return Promise.resolve();
    };
    input.hands.uploadFile = (_ref, uploaded) => {
      source.bodyText = `New Message\n${uploaded.name} (24K)`;
      return Promise.resolve({ ok: true, observedValue: uploaded.name });
    };

    const steps =
      scenario === "origin_change_then_send"
        ? [
            { name: "open_tab", args: { url: mailUrl } },
            { name: "upload", args: { ref: "c0", documentId } },
            { name: "navigate", args: { url: secondHostUrl } },
            {
              name: "submit_application",
              id: `send-${scenario}`,
              args: { ref: "a0" },
            },
            {
              name: "record_send_outcome",
              args: {
                sendCallId: `send-${scenario}`,
                outcome: "confirmed",
                evidence: "Sent on second host.",
              },
            },
            done,
          ]
        : scenario === "close_unsent_tab"
          ? [
              { name: "open_tab", args: { url: mailUrl } },
              { name: "upload", args: { ref: "c0", documentId } },
              { name: "close_tab", args: { tabId: "tab1" } },
              done,
            ]
          : [
              { name: "open_tab", args: { url: mailUrl } },
              { name: "upload", args: { ref: "c0", documentId } },
              {
                name: "submit_application",
                id: `send-${scenario}`,
                args: { ref: "a0" },
              },
              { name: "switch_tab", args: { tabId: "form" } },
              {
                name: "record_send_outcome",
                args: {
                  sendCallId: `send-${scenario}`,
                  outcome: "failed",
                  evidence: "Send bounced.",
                },
              },
              done,
            ];

    const result = await runApplyAgent(input, model(steps));
    return { result, submitApplication, savedProgress };
  };

  const originChange = await runAbandonScenario("origin_change_then_send");
  expect(originChange.submitApplication.mock.calls[0]?.[1]).toBeUndefined();
  expect(originChange.result.reviewAttachments).toEqual([]);
  expect(originChange.savedProgress.at(-1)?.uploadedFiles).toEqual([]);

  const closedDraft = await runAbandonScenario("close_unsent_tab");
  expect(closedDraft.savedProgress.at(-1)?.uploadedFiles).toEqual([]);
  expect(closedDraft.result.reviewAttachments).toEqual([]);

  const failedAfterSwitch = await runAbandonScenario(
    "failed_send_reported_from_primary",
  );
  expect(failedAfterSwitch.savedProgress.at(-1)?.uploadedFiles).toEqual([]);
  expect(failedAfterSwitch.result.reviewAttachments).toEqual([]);
});

test("custom-domain webmail and redirected private mailbox tabs isolate durable PDF receipts to the primary URL and generic labels", async () => {
  const employerUrl = "https://employer.example.test/jobs/security";
  const resumeBytes = new TextEncoder().encode("%PDF-1.4\nsynthetic-cv");
  const fileName = "alex-example-resume.pdf";
  const documentId = "document_resume_synth_privacy";

  const runPrivacyCase = async (mode: "custom_host" | "redirected_mailbox") => {
    const openUrl =
      mode === "custom_host"
        ? "https://correspondence.custom-corp.test/compose"
        : "https://mail.google.com/mail/u/0/#inbox";
    const landedUrl =
      mode === "custom_host"
        ? "https://correspondence.custom-corp.test/compose"
        : "https://redirect.custom-host.test/compose";
    const secretLabel = `Private Webmail Dropzone ${mode}`;
    const secretBody = `Confidential draft body ${mode}`;
    const mailInput: RawApplyControl = {
      ...nameControl(),
      id: "mail-file",
      name: "Filedata",
      inputType: "file",
      label: secretLabel,
      value: "",
      visible: false,
      upload: { described: "", nearby: "", shown: false, inputFiles: [] },
    };
    const employer = page({ url: employerUrl, controls: [], actions: [] });
    const formTab = {
      id: "form",
      url: employerUrl,
      title: "Security",
      active: true,
      primary: true,
    };
    const source = { ...employer, tabs: [formTab] };
    const savedProgress: ApplicationAttemptProgress[] = [];
    const submitApplication = vi.fn<
      NonNullable<ApplyAgentConfig["submitApplication"]>
    >(() => {
      source.bodyText = "Message sent";
      return Promise.resolve({
        outcome: "outcome_uncertain" as const,
        sendCallId: `send-${mode}`,
        content: `Send ledger: sendCallId=send-${mode}, outcome_uncertain.`,
      });
    });
    const recordSendOutcome = vi.fn<
      NonNullable<ApplyAgentConfig["recordSendOutcome"]>
    >(() => Promise.resolve({ recorded: true, content: "Recorded." }));
    const input = config(source, {
      submitApplication,
      recordSendOutcome,
      saveAttemptProgress: (progress) => savedProgress.push(progress),
    });
    input.authority.mode = "autonomous_submit";
    input.application.startingUrl = employerUrl;
    input.sources.documents = [
      {
        id: documentId,
        fileName,
        label: "Tailored CV",
        kind: "resume",
        mimeType: "application/pdf",
        loadBytes: () => Promise.resolve(resumeBytes),
      },
    ];
    input.hands.openTab = () => {
      Object.assign(source, {
        url: landedUrl,
        title: `Compose — ${secretBody}`,
        bodyText: `New Message\n${secretBody}`,
        controls: [mailInput],
        actions: [{ index: 0, label: "Send", visible: true, disabled: false }],
        tabs: [
          { ...formTab, active: false },
          {
            id: "tab1",
            url: landedUrl,
            title: "Compose",
            active: true,
            primary: false,
          },
        ],
      });
      return Promise.resolve({ ok: true as const, url: landedUrl });
    };
    input.hands.uploadFile = (_ref, uploaded) => {
      source.bodyText = `New Message\n${secretBody}\n${uploaded.name} (24K)`;
      return Promise.resolve({ ok: true, observedValue: uploaded.name });
    };
    input.hands.closeAuxiliaryTabs = () => {
      Object.assign(source, employer, { tabs: [formTab] });
      return Promise.resolve();
    };

    const dir = mkdtempSync(join(tmpdir(), `nestor-aux-privacy-${mode}-`));
    const previousTraceDir = process.env.NESTOR_RUN_TRACE_DIR;
    process.env.NESTOR_RUN_TRACE_DIR = dir;
    let result: Awaited<ReturnType<typeof runApplyAgent>>;
    let trace = "";
    try {
      result = await runApplyAgent(
        input,
        model([
          { name: "open_tab", args: { url: openUrl } },
          { name: "upload", args: { ref: "c0", documentId } },
          {
            name: "submit_application",
            id: `send-${mode}`,
            args: { ref: "a0" },
          },
          {
            name: "record_send_outcome",
            args: {
              sendCallId: `send-${mode}`,
              outcome: "confirmed",
              evidence: "Sent.",
            },
          },
          done,
        ]),
      );
      trace = readdirSync(dir)
        .filter((name) => name.endsWith(".jsonl"))
        .map((name) => readFileSync(join(dir, name), "utf8"))
        .join("");
    } finally {
      if (previousTraceDir === undefined)
        delete process.env.NESTOR_RUN_TRACE_DIR;
      else process.env.NESTOR_RUN_TRACE_DIR = previousTraceDir;
      rmSync(dir, { recursive: true, force: true });
    }

    const expectedLabel =
      mode === "redirected_mailbox"
        ? "Email attachment"
        : "Auxiliary tab attachment";
    const prePressArg = submitApplication.mock.calls[0]?.[1];
    expect(prePressArg).toMatchObject({
      observation: { pageUrl: employerUrl, headings: [] },
      review: {
        reviewAttachments: [
          { fileName, documentId, controlLabel: expectedLabel },
        ],
      },
    });
    expect(result.reviewAttachments).toMatchObject([
      { fileName, documentId, controlLabel: expectedLabel },
    ]);
    const durable = JSON.stringify({
      reviewAttachments: result.reviewAttachments,
      attachments: result.attachments,
      prePressArg,
      savedProgress,
    });
    for (const forbidden of [
      "correspondence.custom-corp.test",
      "redirect.custom-host.test",
      "mail.google.com",
      "/compose",
      secretLabel,
      secretBody,
    ]) {
      expect(durable).not.toContain(forbidden);
      if (mode === "redirected_mailbox") {
        expect(trace).not.toContain(forbidden);
      }
    }
  };

  await runPrivacyCase("custom_host");
  await runPrivacyCase("redirected_mailbox");
});

test("sequential uploads on a single auxiliary file chooser track chips independently and keep the surviving file when one chip is removed", async () => {
  const employerUrl = "https://employer.example.test/jobs/systems";
  const mailUrl = "https://mail.google.com/mail/u/0/#inbox?compose=new";
  const resumeBytes = new TextEncoder().encode("%PDF-1.4\nsynthetic-resume");
  const coverBytes = new TextEncoder().encode("%PDF-1.4\nsynthetic-cover");
  const resumeFile = "alex-example-resume.pdf";
  const coverFile = "alex-example-cover-letter.pdf";
  const resumeDocId = "document_resume_synth_multi";
  const coverDocId = "document_cover_synth_multi";

  const singleFileChooser: RawApplyControl = {
    ...nameControl(),
    id: "mail-single-file",
    name: "Filedata",
    inputType: "file",
    label: "Attach files",
    value: "",
    visible: false,
    upload: { described: "", nearby: "", shown: false, inputFiles: [] },
  };
  const employer = page({ url: employerUrl, controls: [], actions: [] });
  const formTab = {
    id: "form",
    url: employerUrl,
    title: "Systems",
    active: true,
    primary: true,
  };
  const source = { ...employer, tabs: [formTab] };
  const attachedChips: string[] = [];
  const submitApplication = vi.fn<
    NonNullable<ApplyAgentConfig["submitApplication"]>
  >(() => {
    source.bodyText = "Message sent";
    return Promise.resolve({
      outcome: "outcome_uncertain" as const,
      sendCallId: "send-multi-aux",
      content: "Send ledger: sendCallId=send-multi-aux, outcome_uncertain.",
    });
  });
  const recordSendOutcome = vi.fn<
    NonNullable<ApplyAgentConfig["recordSendOutcome"]>
  >(() => Promise.resolve({ recorded: true, content: "Recorded." }));
  const input = config(source, { submitApplication, recordSendOutcome });
  input.authority.mode = "autonomous_submit";
  input.application.startingUrl = employerUrl;
  input.sources.documents = [
    {
      id: resumeDocId,
      fileName: resumeFile,
      label: "Tailored CV",
      kind: "resume",
      mimeType: "application/pdf",
      loadBytes: () => Promise.resolve(resumeBytes),
    },
    {
      id: coverDocId,
      fileName: coverFile,
      label: "Cover Letter",
      kind: "cover_letter",
      mimeType: "application/pdf",
      loadBytes: () => Promise.resolve(coverBytes),
    },
  ];
  const syncComposeBody = () => {
    source.bodyText = [
      "New Message",
      ...attachedChips.map((name) => `${name} (24K)`),
    ].join("\n");
  };
  input.hands.openTab = (url) => {
    Object.assign(source, {
      url,
      bodyText: "New Message",
      controls: [singleFileChooser],
      actions: [
        { index: 0, label: "Send", visible: true, disabled: false },
        {
          index: 1,
          label: "Remove cover letter",
          visible: true,
          disabled: false,
        },
      ],
      tabs: [
        { ...formTab, active: false },
        { id: "tab1", url, title: "Compose", active: true, primary: false },
      ],
    });
    return Promise.resolve({ ok: true as const, url });
  };
  input.hands.uploadFile = (_ref, uploaded) => {
    // Reused single-file chooser holds only the latest file while appending chips.
    singleFileChooser.upload = {
      described: "",
      nearby: "",
      shown: true,
      fileName: uploaded.name,
      inputFiles: [{ name: uploaded.name, size: uploaded.bytes.length }],
    };
    attachedChips.push(uploaded.name);
    syncComposeBody();
    return Promise.resolve({ ok: true, observedValue: uploaded.name });
  };
  input.hands.clickElement = () => {
    // Remove cover-letter chip and clear single-file input; resume chip stays.
    const idx = attachedChips.indexOf(coverFile);
    if (idx !== -1) attachedChips.splice(idx, 1);
    singleFileChooser.upload = {
      described: "",
      nearby: "",
      shown: false,
      inputFiles: [],
    };
    syncComposeBody();
    return Promise.resolve({ ok: true, observedValue: "removed cover" });
  };
  input.hands.closeAuxiliaryTabs = () => {
    Object.assign(source, employer, { tabs: [formTab] });
    return Promise.resolve();
  };

  const result = await runApplyAgent(
    input,
    model([
      { name: "open_tab", args: { url: mailUrl } },
      { name: "upload", args: { ref: "c0", documentId: resumeDocId } },
      { name: "upload", args: { ref: "c0", documentId: coverDocId } },
      { name: "click", args: { ref: "a1" } },
      { name: "submit_application", id: "send-multi-aux", args: { ref: "a0" } },
      {
        name: "record_send_outcome",
        args: {
          sendCallId: "send-multi-aux",
          outcome: "confirmed",
          evidence: "Sent.",
        },
      },
      done,
    ]),
  );

  expect(result.outcome).toBe("submitted");
  expect(
    submitApplication.mock.calls[0]?.[1]?.review.reviewAttachments,
  ).toMatchObject([
    {
      fileName: resumeFile,
      documentId: resumeDocId,
      controlLabel: "Email attachment",
    },
  ]);
  expect(result.reviewAttachments).toMatchObject([
    {
      fileName: resumeFile,
      documentId: resumeDocId,
      controlLabel: "Email attachment",
    },
  ]);
});

test("retains a deferred custom-dropzone upload that unmounts its file input, preserves it through OTP verification, and evicts it on explicit removal", async () => {
  const fileName = "alex-vanguard-resume.pdf";
  const pdfBytes = new Uint8Array([37, 80, 68, 70, 45, 49, 46, 52]);
  const expectedSha = createHash("sha256").update(pdfBytes).digest("hex");
  const formUrl = "https://careers.example.test/apply/section/1";

  const makeUploadControl = (
    index: number,
    label: string,
  ): RawApplyControl => ({
    ...nameControl(),
    index,
    id: `file-${index}`,
    name: `file_${index}`,
    inputType: "file",
    label,
    value: "",
    visible: true,
    upload: {
      described: "",
      ariaInvalid: false,
      nearby: `Drop ${label} Here\nOr\n${label}`,
      shown: false,
      inputFiles: [],
    },
  });

  const source = page({
    url: formUrl,
    stepLabel: "Step 1 of 4",
    bodyText: "Drop Resume Here\nOr\nUpload Resume\nDrop Cover Letter Here",
    controls: [
      makeUploadControl(0, "Upload Resume"),
      makeUploadControl(1, "Upload Cover Letter"),
    ],
    actions: [
      {
        index: 0,
        label: "Submit",
        visible: true,
        disabled: false,
        submitsForm: true,
        formIndex: 0,
        scopeKey: "scope:main-form",
      },
    ],
  });

  const savedProgress: ApplicationAttemptProgress[] = [];
  const submitApplication = vi
    .fn<NonNullable<ApplyAgentConfig["submitApplication"]>>()
    .mockImplementation((decision) => {
      if (decision.callId === "send-submit-1") {
        // Replace the form at the same URL with a 6-digit OTP verification modal
        // whose Verify control continues the original send intent (ADR 0079).
        source.bodyText =
          "You're almost done — Enter the 6-digit verification code sent to your email.";
        source.controls = [
          {
            ...nameControl(),
            index: 0,
            id: "otp-code",
            name: "otp_code",
            label: "Verification code",
            autocomplete: "one-time-code",
            verificationCodeBox: true,
            formIndex: 2,
            scopeKey: "scope:otp-modal",
            value: "",
          },
        ];
        source.actions = [
          {
            index: 0,
            label: "Verify",
            visible: true,
            disabled: false,
            submitsForm: true,
            formIndex: 2,
            scopeKey: "scope:otp-modal",
          },
        ];
        return Promise.resolve({
          sendCallId: "send-submit-1",
          outcome: "outcome_uncertain" as const,
          content: "Send ledger: sendCallId=send-submit-1, outcome_uncertain.",
        });
      }
      throw new Error(
        `Unexpected second send intent ${decision.callId}; Verify must continue send-submit-1.`,
      );
    });

  const input = config(source, {
    submitApplication,
    saveAttemptProgress: (progress) => {
      savedProgress.push(progress);
    },
    recordSendOutcome: vi.fn<
      NonNullable<ApplyAgentConfig["recordSendOutcome"]>
    >((args) =>
      Promise.resolve({
        recorded: true,
        sendCallId: args.sendCallId ?? "send-submit-1",
        content: `Recorded ${args.outcome}.`,
      }),
    ),
  });
  input.sources.documents = [
    {
      id: "doc_resume_deferred",
      fileName,
      label: "Tailored resume",
      kind: "resume",
      mimeType: "application/pdf",
      loadBytes: () => Promise.resolve(pdfBytes),
    },
  ];
  input.hands.uploadFile = () => {
    // Custom dropzone unmounts "Upload Resume" input and shows the attached file card,
    // deferring the actual attachment HTTP POST until final Submit.
    source.controls = [makeUploadControl(1, "Upload Cover Letter")];
    source.bodyText = `Attached Resume\n${fileName}\nRemove\nDrop Cover Letter Here`;
    return Promise.resolve({ ok: true, observedValue: fileName });
  };
  input.hands.clickElement = (ref) => {
    if (ref === "a0") {
      source.url = "https://careers.example.test/my-profile";
      source.bodyText = "My Applications — Under Consideration";
      source.controls = [];
      source.actions = [];
    }
    return Promise.resolve({ ok: true, observedValue: "clicked" });
  };

  const client = model([
    { name: "upload", args: { ref: "c0", documentId: "doc_resume_deferred" } },
    { name: "submit_application", id: "send-submit-1", args: { ref: "a0" } },
    {
      name: "record_send_outcome",
      args: {
        sendCallId: "send-submit-1",
        outcome: "waiting",
        evidence: "Verification code prompt displayed.",
      },
    },
    {
      name: "submit_application",
      id: "send-verify-continue",
      args: { ref: "a0" },
    },
    {
      name: "record_send_outcome",
      args: {
        sendCallId: "send-submit-1",
        outcome: "confirmed",
        evidence: "My Applications shows Under Consideration.",
      },
    },
    done,
  ]);

  const result = await runApplyAgent(input, client);
  const firstPrompt = JSON.stringify(
    vi.mocked(client.chatWithTools).mock.calls[0]?.[0] ?? [],
  );
  expect(firstPrompt).toContain("Uploaded files recorded: none.");
  expect(firstPrompt).toContain("c0 (Upload Resume)");

  const afterUploadTurn = JSON.stringify(
    vi.mocked(client.chatWithTools).mock.calls[1]?.[0] ?? [],
  );
  expect(afterUploadTurn).toContain(`Attached ${fileName} to Upload Resume.`);
  expect(afterUploadTurn).toContain(
    `Uploaded files recorded: ${fileName} (Upload Resume).`,
  );

  expect(result.outcome).toBe("submitted");
  // ADR 0079: Verify continued the original send intent without opening a second send.
  expect(submitApplication).toHaveBeenCalledTimes(1);
  expect(
    submitApplication.mock.calls[0]?.[1]?.review.reviewAttachments,
  ).toMatchObject([
    {
      fileName,
      controlLabel: "Upload Resume",
      documentId: "doc_resume_deferred",
      savedSha256: expectedSha,
    },
  ]);
  expect(result.reviewAttachments).toMatchObject([
    {
      fileName,
      controlLabel: "Upload Resume",
      documentId: "doc_resume_deferred",
      savedSha256: expectedSha,
    },
  ]);
  expect(savedProgress.at(-1)?.uploadedFiles).toContainEqual(
    expect.objectContaining({
      field: "Upload Resume",
      fileName,
      documentId: "doc_resume_deferred",
    }),
  );

  // Explicit removal before submit evicts the unmounted attachment.
  const removalSource = page({
    url: formUrl,
    stepLabel: "Step 1 of 4",
    bodyText: "Drop Resume Here",
    controls: [makeUploadControl(0, "Upload Resume")],
    actions: [
      { index: 0, label: "Remove Resume", visible: true, disabled: false },
    ],
  });
  const removalInput = config(removalSource);
  removalInput.sources.documents = input.sources.documents;
  removalInput.hands.uploadFile = () => {
    removalSource.controls = [];
    removalSource.bodyText = `Attached Resume\n${fileName}\nRemove`;
    return Promise.resolve({ ok: true, observedValue: fileName });
  };
  removalInput.hands.clickElement = () => {
    removalSource.bodyText = "Drop Resume Here";
    return Promise.resolve({ ok: true, observedValue: "clicked" });
  };
  const removedResult = await runApplyAgent(
    removalInput,
    model([
      {
        name: "upload",
        args: { ref: "c0", documentId: "doc_resume_deferred" },
      },
      { name: "click", args: { ref: "a0" } },
      done,
    ]),
  );
  expect(removedResult.reviewAttachments).toEqual([]);
});

test("recognizes ellipsis-truncated filenames in dropzone chips while rejecting truncated error notices and surfacing unconfirmed pre-send facts without blocking submit", async () => {
  const fileName = "alex-vanguard-resume.pdf";
  const pdfBytes = new Uint8Array([37, 80, 68, 70, 45, 49, 46, 52]);

  const truncatedControl: RawApplyControl = {
    ...nameControl(),
    index: 0,
    id: "resume-drop",
    name: "resume",
    inputType: "file",
    label: "Drop or select (.pdf)",
    value: "",
    upload: {
      described: "",
      ariaInvalid: false,
      nearby: "Resume *\nTotal 0 file selected\nDrop or select (.pdf)",
      shown: false,
      inputFiles: [],
    },
  };
  const truncatedSource = page({
    url: "https://ats.example.test/jobs/1/apply",
    bodyText: "Resume *\nTotal 0 file selected",
    controls: [truncatedControl],
  });
  const truncatedInput = config(truncatedSource);
  truncatedInput.sources.documents = [
    {
      id: "doc_trunc",
      fileName,
      label: "Tailored resume",
      kind: "resume",
      mimeType: "application/pdf",
      loadBytes: () => Promise.resolve(pdfBytes),
    },
  ];
  truncatedInput.hands.uploadFile = () => {
    truncatedControl.upload = {
      described: "",
      ariaInvalid: false,
      nearby: "Resume *\nTotal 1 file selected\nalex-vanguar...pdf\nremove",
      shown: false,
      inputFiles: [],
      selectedFileName: fileName,
      selectedFileSize: pdfBytes.length,
    };
    truncatedSource.bodyText =
      "Resume *\nTotal 1 file selected\nalex-vanguar...pdf\nremove";
    return Promise.resolve({ ok: true, observedValue: fileName });
  };
  const truncatedResult = await runApplyAgent(
    truncatedInput,
    model([
      {
        name: "upload",
        args: { ref: "c0", documentId: "doc_trunc", method: "drop" },
      },
      done,
    ]),
  );
  expect(truncatedResult.reviewAttachments).toMatchObject([
    { fileName, documentId: "doc_trunc" },
  ]);

  // Truncated failure notice is NOT retained, unconfirmed facts are surfaced, and
  // submit_application is still allowed without any code-level veto (ADR 0079).
  const failedControl: RawApplyControl = {
    ...nameControl(),
    index: 0,
    id: "resume-fail",
    name: "resume",
    inputType: "file",
    label: "Upload Resume",
    value: "",
    upload: {
      described: "",
      ariaInvalid: false,
      nearby: "Upload Resume",
      shown: false,
      inputFiles: [],
    },
  };
  const failedSource = page({
    url: "https://ats.example.test/jobs/2/apply",
    bodyText: "Upload Resume",
    controls: [failedControl],
    actions: [
      {
        index: 0,
        label: "Submit Application",
        visible: true,
        disabled: false,
        submitsForm: true,
      },
    ],
  });
  const submitWithoutPdf = vi
    .fn<NonNullable<ApplyAgentConfig["submitApplication"]>>()
    .mockResolvedValue({
      sendCallId: "send-no-pdf",
      outcome: "submitted",
      content: "Send ledger: sendCallId=send-no-pdf, submitted.",
    });
  const failedInput = config(failedSource, {
    submitApplication: submitWithoutPdf,
    recordSendOutcome: vi.fn().mockResolvedValue({
      recorded: true,
      sendCallId: "send-no-pdf",
      content: "Recorded confirmed.",
    }),
  });
  failedInput.sources.documents = truncatedInput.sources.documents;
  failedInput.hands.uploadFile = () => {
    failedControl.upload = {
      described: "",
      ariaInvalid: false,
      nearby: "Upload Resume\nalex-vanguar...pdf failed to upload",
      shown: false,
      inputFiles: [],
    };
    failedSource.bodyText =
      "Upload Resume\nalex-vanguar...pdf failed to upload";
    return Promise.resolve({ ok: true, observedValue: fileName });
  };
  const failedClient = model([
    { name: "upload", args: { ref: "c0", documentId: "doc_trunc" } },
    { name: "submit_application", id: "send-no-pdf", args: { ref: "a0" } },
    {
      name: "record_send_outcome",
      args: {
        sendCallId: "send-no-pdf",
        outcome: "confirmed",
        evidence: "Submitted.",
      },
    },
    done,
  ]);
  const failedResult = await runApplyAgent(failedInput, failedClient);
  const preSendTurn = JSON.stringify(
    vi.mocked(failedClient.chatWithTools).mock.calls[1]?.[0] ?? [],
  );
  expect(preSendTurn).toContain("The page has not confirmed it is attached");
  expect(preSendTurn).toContain("Uploaded files recorded: none.");
  expect(preSendTurn).toContain("c0 (Upload Resume)");
  // ADR 0079: submit_application was NOT blocked by code; model still decides.
  expect(submitWithoutPdf).toHaveBeenCalledTimes(1);
  expect(failedResult.outcome).toBe("submitted");
  expect(failedResult.reviewAttachments).toEqual([]);
});

test("rejects ambiguous single chips across slots, cross-line failure or uploading notices, unchanged same-name replacements, and unrelated OTP eviction suppression", async () => {
  const fileName = "alex-vanguard-resume.pdf";
  const pdfV1 = new Uint8Array([37, 80, 68, 70, 45, 49, 46, 52, 49]);
  const pdfV2 = new Uint8Array([37, 80, 68, 70, 45, 49, 46, 52, 50, 51]);
  const shaV1 = createHash("sha256").update(pdfV1).digest("hex");

  const makeSlot = (index: number, label: string): RawApplyControl => ({
    ...nameControl(),
    index,
    id: `slot-${index}`,
    name: `slot_${index}`,
    inputType: "file",
    label,
    value: "",
    upload: {
      described: "",
      ariaInvalid: false,
      nearby: label,
      shown: false,
      inputFiles: [],
    },
  });

  // 1. Two initially unconfirmed attempts + one truncated chip -> neither confirmed.
  const multiSource = page({
    url: "https://ats.example.test/jobs/ambiguous/apply",
    bodyText: "Resume\nCover Letter",
    controls: [makeSlot(0, "Resume"), makeSlot(1, "Cover Letter")],
  });
  const multiInput = config(multiSource);
  multiInput.sources.documents = [
    {
      id: "doc_v1",
      fileName,
      label: "Resume v1",
      kind: "resume",
      mimeType: "application/pdf",
      loadBytes: () => Promise.resolve(pdfV1),
    },
    {
      id: "doc_v2",
      fileName,
      label: "Resume v2",
      kind: "resume",
      mimeType: "application/pdf",
      loadBytes: () => Promise.resolve(pdfV2),
    },
  ];
  let uploadStep = 0;
  multiInput.hands.uploadFile = () => {
    uploadStep += 1;
    if (uploadStep === 2) {
      // One ambiguous truncated chip appears after both unconfirmed attempts.
      multiSource.bodyText = "Resume\nCover Letter\nalex-vanguar...pdf";
    }
    return Promise.resolve({ ok: true, observedValue: fileName });
  };
  const multiResult = await runApplyAgent(
    multiInput,
    model([
      { name: "upload", args: { ref: "c0", documentId: "doc_v1" } },
      { name: "upload", args: { ref: "c1", documentId: "doc_v1" } },
      done,
    ]),
  );
  expect(multiResult.reviewAttachments).toEqual([]);

  // 2. Cross-line failure ("Failed to upload:\nfile.pdf") and in-progress ("Uploading file.pdf")
  //    beside an input must never be confirmed as retained.
  const negSlot = makeSlot(0, "Upload Resume");
  const negSource = page({
    url: "https://ats.example.test/jobs/neg/apply",
    bodyText: "Upload Resume",
    controls: [negSlot],
  });
  const negInput = config(negSource);
  negInput.sources.documents = multiInput.sources.documents;
  let negStep = 0;
  negInput.hands.uploadFile = () => {
    negStep += 1;
    if (negStep === 1) {
      negSlot.upload = {
        described: "",
        ariaInvalid: false,
        nearby: `Failed to upload:\n${fileName}`,
        shown: false,
        inputFiles: [],
      };
      negSource.bodyText = `Failed to upload:\n${fileName}`;
    } else {
      negSlot.upload = {
        described: "",
        ariaInvalid: false,
        nearby: `Uploading ${fileName}`,
        shown: false,
        inputFiles: [],
      };
      negSource.bodyText = `Uploading ${fileName}`;
    }
    return Promise.resolve({ ok: true, observedValue: fileName });
  };
  const negClient = model([
    { name: "upload", args: { ref: "c0", documentId: "doc_v1" } },
    { name: "upload", args: { ref: "c0", documentId: "doc_v1" } },
    done,
  ]);
  const negResult = await runApplyAgent(negInput, negClient);
  expect(negResult.reviewAttachments).toEqual([]);
  const afterUploadingTurn = JSON.stringify(
    vi.mocked(negClient.chatWithTools).mock.calls[2]?.[0] ?? [],
  );
  expect(afterUploadingTurn).toContain("still pending");

  // 3. Same-name replacement inheriting an unchanged nearby chip must NOT record doc_v2's hash.
  const replaceSlot = makeSlot(0, "Upload Resume");
  const replaceSource = page({
    url: "https://ats.example.test/jobs/replace/apply",
    bodyText: "Upload Resume",
    controls: [replaceSlot],
  });
  const replaceInput = config(replaceSource);
  replaceInput.sources.documents = multiInput.sources.documents;
  let replaceStep = 0;
  replaceInput.hands.uploadFile = () => {
    replaceStep += 1;
    if (replaceStep === 1) {
      replaceSlot.upload = {
        described: "",
        ariaInvalid: false,
        nearby: `Upload Resume\n${fileName}`,
        shown: false,
        inputFiles: [],
      };
      replaceSource.bodyText = `Upload Resume\n${fileName}`;
    }
    // Second upload (doc_v2) silently leaves the old chip untouched.
    return Promise.resolve({ ok: true, observedValue: fileName });
  };
  const replaceResult = await runApplyAgent(
    replaceInput,
    model([
      { name: "upload", args: { ref: "c0", documentId: "doc_v1" } },
      { name: "upload", args: { ref: "c0", documentId: "doc_v2" } },
      done,
    ]),
  );
  expect(replaceResult.reviewAttachments).toEqual([]);
  expect(
    (replaceResult.reviewAttachments ?? []).some(
      (a) => a.documentId === "doc_v2",
    ),
  ).toBe(false);
  expect(shaV1).not.toBe(createHash("sha256").update(pdfV2).digest("hex"));

  // 4. Unrelated verification prompt appearing while a file is removed on a different form
  //    must NOT suppress eviction or carry the removed file into a second send.
  const otpSource = page({
    url: "https://ats.example.test/jobs/unrelated-otp/apply",
    bodyText: "Drop Resume Here",
    controls: [makeSlot(0, "Upload Resume")],
    actions: [
      {
        index: 0,
        label: "Submit",
        visible: true,
        disabled: false,
        submitsForm: true,
        formIndex: 0,
        scopeKey: "scope:form-a",
      },
      {
        index: 1,
        label: "Remove Resume",
        visible: true,
        disabled: false,
        formIndex: 0,
        scopeKey: "scope:form-a",
      },
    ],
  });
  const otpSubmit = vi
    .fn<NonNullable<ApplyAgentConfig["submitApplication"]>>()
    .mockImplementation((decision) => {
      if (decision.callId === "send-a") {
        // Waiting intent bound to form-a (no verification form bound to form-b).
        return Promise.resolve({
          sendCallId: "send-a",
          outcome: "outcome_uncertain" as const,
          content: "Send ledger: sendCallId=send-a, outcome_uncertain.",
        });
      }
      return Promise.resolve({
        sendCallId: "send-b",
        outcome: "submitted" as const,
        content: "Send ledger: sendCallId=send-b, submitted.",
      });
    });
  const otpInput = config(otpSource, {
    submitApplication: otpSubmit,
    recordSendOutcome: vi.fn<
      NonNullable<ApplyAgentConfig["recordSendOutcome"]>
    >((args) =>
      Promise.resolve({
        recorded: true,
        sendCallId: args.sendCallId ?? "send-a",
        content: `Recorded ${args.outcome}.`,
      }),
    ),
  });
  otpInput.sources.documents = multiInput.sources.documents;
  otpInput.hands.uploadFile = () => {
    otpSource.controls = [];
    otpSource.bodyText = `Attached Resume\n${fileName}\nRemove Resume`;
    return Promise.resolve({ ok: true, observedValue: fileName });
  };
  otpInput.hands.clickElement = () => {
    // Removing the file while an unrelated verification prompt appears on another scope.
    otpSource.bodyText = "Drop Resume Here\nOptional phone security code";
    otpSource.controls = [
      {
        ...nameControl(),
        index: 0,
        id: "unrelated-otp",
        name: "otp",
        label: "Verification code",
        autocomplete: "one-time-code",
        verificationCodeBox: true,
        formIndex: 9,
        scopeKey: "scope:unrelated-prompt",
        value: "",
      },
    ];
    otpSource.actions = [
      {
        index: 0,
        label: "Submit Application",
        visible: true,
        disabled: false,
        submitsForm: true,
        formIndex: 5,
        scopeKey: "scope:form-b",
      },
    ];
    return Promise.resolve({ ok: true, observedValue: "clicked" });
  };
  const otpResult = await runApplyAgent(
    otpInput,
    model([
      { name: "upload", args: { ref: "c0", documentId: "doc_v1" } },
      { name: "submit_application", id: "send-a", args: { ref: "a0" } },
      {
        name: "record_send_outcome",
        args: {
          sendCallId: "send-a",
          outcome: "waiting",
          evidence: "Waiting on first send.",
        },
      },
      { name: "click", args: { ref: "a1" } },
      { name: "submit_application", id: "send-b", args: { ref: "a0" } },
      {
        name: "record_send_outcome",
        args: {
          sendCallId: "send-b",
          outcome: "confirmed",
          evidence: "Second send confirmed.",
        },
      },
      done,
    ]),
  );
  expect(otpSubmit).toHaveBeenCalledTimes(2);
  expect(otpSubmit.mock.calls[1]?.[1]?.review.reviewAttachments).toEqual([]);
  expect(otpResult.reviewAttachments).toEqual([]);
});

test("auxiliary webmail PDF upload confirms retained across progressbar flicker, pre-existing inbox mention, action button chip with trailing period, and same-file re-upload", async () => {
  const employerUrl = "https://employer.example.test/jobs/backend";
  const mailUrl = "https://mail.google.com/mail/u/0/#inbox?compose=new";
  const resumeBytes = new TextEncoder().encode("%PDF-1.4\nsynthetic-gmail-cv");
  const resumeSha256 = createHash("sha256").update(resumeBytes).digest("hex");
  const fileName = "alex-synthetic-resume.pdf";
  const documentId = "document_resume_synth_gmail_chip";
  const formTab = {
    id: "form",
    url: employerUrl,
    title: "Backend Role",
    active: true,
    primary: true,
  };
  const mailTab = {
    id: "tab1",
    url: mailUrl,
    title: "Compose",
    active: true,
    primary: false,
  };
  const employer = page({ url: employerUrl, controls: [], actions: [] });
  const source = { ...employer, tabs: [formTab] };
  const mailInput: RawApplyControl = {
    ...nameControl(),
    id: "mail-file",
    name: "Filedata",
    inputType: "file",
    label: "Attach files",
    value: "",
    visible: false,
    upload: {
      described: "",
      nearby: "",
      shown: false,
      inputFiles: [],
    },
  };
  const savedProgress: ApplicationAttemptProgress[] = [];
  const submitApplication = vi.fn<
    NonNullable<ApplyAgentConfig["submitApplication"]>
  >(() => {
    source.bodyText = "Message sent";
    return Promise.resolve({
      outcome: "outcome_uncertain" as const,
      sendCallId: "send-gmail-chip",
      content: "Send ledger: sendCallId=send-gmail-chip, outcome_uncertain.",
    });
  });
  const recordSendOutcome = vi.fn<
    NonNullable<ApplyAgentConfig["recordSendOutcome"]>
  >(() => Promise.resolve({ recorded: true, content: "Recorded." }));
  const input = config(source, {
    submitApplication,
    recordSendOutcome,
    saveAttemptProgress: (progress) => savedProgress.push(progress),
  });
  input.authority.mode = "autonomous_submit";
  input.application.startingUrl = employerUrl;
  input.sources.documents = [
    {
      id: documentId,
      fileName,
      label: "Your CV",
      kind: "resume",
      mimeType: "application/pdf",
      loadBytes: () => Promise.resolve(resumeBytes),
    },
  ];
  let uploadCount = 0;
  input.hands.openTab = () => {
    Object.assign(source, {
      url: mailUrl,
      title: "Compose - Mail",
      // Background inbox row already contains the same resume filename once.
      bodyText: `Inbox\nSent yesterday: ${fileName}\nNew Message`,
      controls: [mailInput],
      actions: [{ index: 0, label: "Send", visible: true, disabled: false }],
      tabs: [{ ...formTab, active: false }, mailTab],
    });
    return Promise.resolve({ ok: true as const, url: mailUrl });
  };
  input.hands.uploadFile = (_ref, uploaded) => {
    uploadCount += 1;
    if (uploadCount === 1) {
      // First read immediately after upload: async upload pending + progressbar
      // flickers step.label while no attachment chip is rendered yet.
      source.stepLabel = "Uploading";
      source.controls = [
        {
          ...mailInput,
          upload: {
            described: "",
            nearby: "",
            shown: false,
            inputFiles: [],
            selectedFileName: uploaded.name,
            network: "pending",
          },
        },
      ];
    } else {
      // Second upload of the exact same document while the chip is already visible.
      source.stepLabel = null;
      source.controls = [
        {
          ...mailInput,
          upload: {
            described: "",
            nearby: "",
            shown: false,
            inputFiles: [],
            selectedFileName: uploaded.name,
            network: "unconfirmed",
          },
        },
      ];
    }
    return Promise.resolve({ ok: true, observedValue: uploaded.name });
  };
  input.hands.closeAuxiliaryTabs = () => {
    Object.assign(source, employer, { tabs: [formTab] });
    return Promise.resolve();
  };

  let observeCount = 0;
  const baseObserve = input.hands.observe;
  input.hands.observe = async () => {
    observeCount += 1;
    // After the first upload settles (on the explicit observe turn), progressbar
    // clears, upload network settles to "unconfirmed" (Scotty), and Gmail renders
    // the chip as an action button with a sentence-final period after the filename.
    if (uploadCount === 1 && observeCount >= 4) {
      source.stepLabel = null;
      source.controls = [
        {
          ...mailInput,
          upload: {
            described: "",
            nearby: "",
            shown: false,
            inputFiles: [],
            selectedFileName: fileName,
            network: "unconfirmed",
          },
        },
      ];
      source.actions = [
        { index: 0, label: "Send", visible: true, disabled: false },
        {
          index: 1,
          label: `Attachment: ${fileName}. Press enter to view the attachment and delete to remove it`,
          visible: true,
          disabled: false,
        },
      ];
    }
    return baseObserve();
  };

  const client = model([
    { name: "open_tab", args: { url: mailUrl } },
    { name: "upload", args: { ref: "c0", documentId } },
    { name: "observe", args: {} },
    { name: "upload", args: { ref: "c0", documentId } },
    { name: "submit_application", id: "send-gmail-chip", args: { ref: "a0" } },
    {
      name: "record_send_outcome",
      args: {
        sendCallId: "send-gmail-chip",
        outcome: "confirmed",
        evidence: "Message sent.",
      },
    },
    done,
  ]);

  const result = await runApplyAgent(input, client);

  // Model received truthful recorded-upload fact on the auxiliary mailbox tab.
  const allPrompts = JSON.stringify(vi.mocked(client.chatWithTools).mock.calls);
  expect(allPrompts).toContain(
    `Uploaded files recorded: ${fileName} (Email attachment).`,
  );

  const prePressArg = submitApplication.mock.calls[0]?.[1];
  expect(prePressArg).toMatchObject({
    observation: { pageUrl: employerUrl, headings: [] },
    review: {
      reviewAttachments: [
        {
          fileName,
          documentId,
          savedSha256: resumeSha256,
          controlLabel: "Email attachment",
        },
      ],
    },
  });
  expect(result.reviewAttachments).toMatchObject([
    {
      fileName,
      documentId,
      savedSha256: resumeSha256,
      controlLabel: "Email attachment",
    },
  ]);
  expect(
    savedProgress.some((entry) =>
      entry.uploadedFiles.some(
        (file) =>
          file.field === "Email attachment" &&
          file.fileName === fileName &&
          file.documentId === documentId,
      ),
    ),
  ).toBe(true);
  const durable = JSON.stringify({
    reviewAttachments: result.reviewAttachments,
    prePressArg,
    savedProgress,
  });
  expect(durable).not.toContain("mail.google.com");
  expect(durable).not.toContain("#inbox?compose=");
});

test("Companion preserves the employer popup, answer and consent step through cleanup", async () => {
  const url = "https://careers.example.test/jobs/1234/apply";
  const source = page({
    url,
    tabs: [
      { id: "1", primary: true, active: false, title: "Board", url: "https://board.example.test/job" },
      { id: "2", primary: false, active: true, title: "Application", url },
    ],
  });
  const input = config(source, { companion: { state: "active" } });
  const cleanup = vi.fn<(keepTabId?: string) => Promise<void>>().mockResolvedValue(undefined);
  input.hands.closeAuxiliaryTabs = cleanup;
  const result = await runApplyAgent(input, model([
    { name: "type", args: { ref: "c0", text: "Robin Ashford" } },
    { name: "finish", args: {
      reason: "The site requires a consent step.",
      needsPerson: true,
      forPerson: [{ onPage: "other", instructions: "Complete this step on the form." }],
    } },
  ]));
  expect(result.outcome).toBe("paused");
  expect(result.finalUrl).toBe(url);
  expect(result.reviewFilled).toContainEqual(
    expect.objectContaining({ answer: expect.objectContaining({ value: "Robin Ashford" }) as unknown }),
  );
  expect(cleanup).toHaveBeenCalledExactlyOnceWith("2");
});

test("own_browser handoff from an auxiliary employer ATS tab preserves employer URL, answers, and CV without aggregator rows", async () => {
  const aggregatorUrl = "https://board.example.test/jobs/999";
  const interimEmployerUrl = "https://employer.test/careers";
  const atsUrlWithChallenge =
    "https://careers.employer.test/job?gh_jid=4965522101&__cf_chl_tk=secret-cf-token";
  const expectedAtsUrl = "https://careers.employer.test/job?gh_jid=4965522101";
  const resumeBytes = new TextEncoder().encode("%PDF-1.4\nsynthetic-ats-cv");
  const resumeSha256 = createHash("sha256").update(resumeBytes).digest("hex");
  const fileName = "alex-synthetic-resume.pdf";
  const documentId = "document_resume_synth_aux_ats";

  const makeAggregator = (applyHref: string = interimEmployerUrl) =>
    page({
      url: aggregatorUrl,
      summaryRows: [
        { label: "Company size", value: "51-200" },
        { label: "Location", value: "Amsterdam" },
      ],
      controls: [
        {
          ...nameControl(),
          id: "salary-filter",
          name: "salaryFilter",
          label: "Salary filter",
          value: "100k",
        },
      ],
      links: [
        {
          index: 0,
          label: "Apply on employer site",
          href: applyHref,
          target: "",
          topOffset: 0,
          visible: true,
        },
      ],
      actions: [],
    });

  // Case 1: Active on auxiliary ATS tab after filling answers & uploading CV.
  {
    const formTab = {
      id: "form",
      url: aggregatorUrl,
      title: "Board Listing",
      active: true,
      primary: true,
    };
    const aggregator = makeAggregator();
    const source = { ...aggregator, tabs: [formTab] };
    const savedProgress: ApplicationAttemptProgress[] = [];
    const input = config(source, {
      saveAttemptProgress: (progress) => savedProgress.push(progress),
    });
    input.application.startingUrl = aggregatorUrl;
    input.sources.documents = [
      {
        id: documentId,
        fileName,
        label: "Your CV",
        kind: "resume",
        mimeType: "application/pdf",
        loadBytes: () => Promise.resolve(resumeBytes),
      },
    ];
    input.hands.openTab = () => {
      Object.assign(source, {
        url: interimEmployerUrl,
        title: "Employer Careers",
        summaryRows: [{ label: "Careers nav", value: "All roles" }],
        controls: [],
        actions: [
          { index: 0, label: "Apply now", visible: true, disabled: false },
        ],
        tabs: [
          { ...formTab, active: false },
          {
            id: "tab1",
            url: interimEmployerUrl,
            title: "Employer Careers",
            active: true,
            primary: false,
          },
        ],
      });
      return Promise.resolve({ ok: true as const, url: interimEmployerUrl });
    };
    input.hands.clickElement = () => {
      Object.assign(source, {
        url: atsUrlWithChallenge,
        title: "Senior Engineer — Employer",
        summaryRows: [],
        controls: [
          {
            ...nameControl(),
            index: 0,
            id: "full-name",
            name: "name",
            label: "Full name",
            value: "",
          },
          {
            ...nameControl(),
            index: 1,
            id: "linkedin",
            name: "linkedin",
            label: "LinkedIn",
            value: "",
          },
          {
            ...nameControl(),
            index: 2,
            id: "resume",
            name: "resume",
            inputType: "file",
            label: "Resume/CV",
            value: "",
            upload: { described: "", nearby: "", shown: false, inputFiles: [] },
          },
        ],
        actions: [
          {
            index: 0,
            label: "Submit application",
            visible: true,
            disabled: false,
          },
        ],
        tabs: [
          { ...formTab, active: false },
          {
            id: "tab1",
            url: atsUrlWithChallenge,
            title: "Senior Engineer — Employer",
            active: true,
            primary: false,
          },
        ],
      });
      return Promise.resolve({ ok: true, observedValue: "clicked" });
    };
    input.hands.uploadFile = (_ref, uploaded) => {
      const fileControl = source.controls.find((c) => c.inputType === "file");
      if (fileControl) {
        fileControl.value = uploaded.name;
        fileControl.upload = {
          described: uploaded.name,
          nearby: uploaded.name,
          shown: true,
          fileName: uploaded.name,
          inputFiles: [{ name: uploaded.name, size: uploaded.bytes.length }],
          network: "accepted",
        };
      }
      return Promise.resolve({ ok: true, observedValue: uploaded.name });
    };
    input.hands.closeAuxiliaryTabs = () => {
      Object.assign(source, aggregator, { tabs: [formTab] });
      return Promise.resolve();
    };

    const result = await runApplyAgent(
      input,
      model([
        { name: "open_tab", args: { url: interimEmployerUrl } },
        { name: "click", args: { ref: "a0" } },
        { name: "type", args: { ref: "c0", text: "Alex Synthetic" } },
        {
          name: "type",
          args: { ref: "c1", text: "https://linkedin.example/in/alex" },
        },
        { name: "upload", args: { ref: "c2", documentId } },
        {
          name: "finish",
          args: {
            reason: "Turnstile verification requires your own browser.",
            needsPerson: true,
            forPerson: [
              {
                onPage: "own_browser",
                instructions:
                  "Complete verification and submit on the employer form in your browser.",
              },
            ],
          },
        },
      ]),
    );

    expect(result.finalUrl).toBe(expectedAtsUrl);
    expect(
      result.reviewFilled?.map(({ label, answer }) => [label, answer.value]),
    ).toEqual([
      ["Full name", "Alex Synthetic"],
      ["LinkedIn", "https://linkedin.example/in/alex"],
    ]);
    expect(result.reviewAttachments).toMatchObject([
      {
        fileName,
        documentId,
        savedSha256: resumeSha256,
        controlLabel: "Resume/CV",
      },
    ]);
    expect(result.reviewAttachments?.[0]?.fieldKey).toContain(
      "https://careers.employer.test/job",
    );
    expect(savedProgress.at(-1)).toMatchObject({
      pageUrl: "https://careers.employer.test/job",
      uploadedFiles: [{ field: "Resume/CV", fileName, documentId }],
    });
    expect(
      savedProgress
        .at(-1)
        ?.filledValues?.map(({ field, value }) => [field, value]),
    ).toEqual([
      ["Full name", "Alex Synthetic"],
      ["LinkedIn", "https://linkedin.example/in/alex"],
    ]);
  }

  // Case 2: Blocked on the auxiliary tab, either immediately or after a
  // keyboard-only edit and a switch back to the board.
  for (const keyboardEdit of [false, true]) {
    const atsNewUrl = "https://ats.employer.test/o/senior-engineer/c/new";
    const formTab = {
      id: "form",
      url: aggregatorUrl,
      title: "Board Listing",
      active: true,
      primary: true,
    };
    const aggregator = makeAggregator(atsNewUrl);
    const source = { ...aggregator, tabs: [formTab] };
    const input = config(source);
    input.application.startingUrl = aggregatorUrl;
    input.hands.openTab = () => {
      Object.assign(source, {
        url: atsNewUrl,
        title: "Apply — Employer",
        summaryRows: [],
        controls: [
          {
            ...nameControl(),
            index: 0,
            id: "full-name",
            name: "name",
            label: "Full name",
            value: "",
          },
        ],
        actions: [],
        tabs: [
          { ...formTab, active: false },
          {
            id: "tab1",
            url: atsNewUrl,
            title: "Apply — Employer",
            active: true,
            primary: false,
          },
        ],
      });
      return Promise.resolve({ ok: true as const, url: atsNewUrl });
    };
    input.hands.closeAuxiliaryTabs = () => {
      Object.assign(source, aggregator, { tabs: [formTab] });
      return Promise.resolve();
    };

    input.hands.typeKeys = input.hands.fillText;
    input.hands.switchTab = () => {
      Object.assign(source, aggregator, {
        tabs: [formTab, { ...source.tabs[1], active: false }],
      });
      return Promise.resolve({ ok: true, url: aggregatorUrl });
    };
    const result = await runApplyAgent(
      input,
      model([
        { name: "open_tab", args: { url: atsNewUrl } },
        ...(keyboardEdit
          ? [
              {
                name: "type_keys",
                args: { ref: "c0", text: "Alex Synthetic" },
              },
              { name: "switch_tab", args: { tabId: "form" } },
            ]
          : []),
        {
          name: "finish",
          args: {
            reason: "Captcha blocked the employer ATS form.",
            needsPerson: true,
            forPerson: [
              {
                onPage: "own_browser",
                instructions: "Finish this employer form in your browser.",
              },
            ],
          },
        },
      ]),
    );

    expect(result.finalUrl).toBe(atsNewUrl);
    expect(result.reviewFilled?.map((entry) => entry.answer.value)).toEqual(
      keyboardEdit ? ["Alex Synthetic"] : [],
    );
    expect(result.filled.map((entry) => entry.answer.value)).toEqual(
      keyboardEdit ? ["Alex Synthetic"] : [],
    );
    expect(result.reviewAttachments).toEqual([]);
  }

  // Case 3: Failed auxiliary submit wipes the ATS form, agent switches back to
  // aggregator tab, then hands off via own_browser — ATS URL, answers, and CV survive.
  {
    const formTab = {
      id: "form",
      url: aggregatorUrl,
      title: "Board Listing",
      active: true,
      primary: true,
    };
    const atsTab = {
      id: "tab1",
      url: expectedAtsUrl,
      title: "Senior Engineer — Employer",
      active: true,
      primary: false,
    };
    const aggregator = makeAggregator(expectedAtsUrl);
    const source = { ...aggregator, tabs: [formTab] };
    const submitApplication = vi.fn<
      NonNullable<ApplyAgentConfig["submitApplication"]>
    >(() => {
      // Simulate site wiping controls and file after failed submit.
      for (const c of source.controls) {
        c.value = "";
        if (c.upload) {
          c.upload = {
            described: "",
            nearby: "",
            shown: false,
            inputFiles: [],
          };
        }
      }
      return Promise.resolve({
        outcome: "not_submitted" as const,
        sendCallId: "send-aux-failed",
        content: "Send ledger: sendCallId=send-aux-failed, not_submitted.",
      });
    });
    const input = config(source, { submitApplication });
    input.authority.mode = "autonomous_submit";
    input.application.startingUrl = aggregatorUrl;
    input.sources.documents = [
      {
        id: documentId,
        fileName,
        label: "Your CV",
        kind: "resume",
        mimeType: "application/pdf",
        loadBytes: () => Promise.resolve(resumeBytes),
      },
    ];
    input.hands.openTab = () => {
      Object.assign(source, {
        url: expectedAtsUrl,
        title: "Senior Engineer — Employer",
        summaryRows: [],
        controls: [
          {
            ...nameControl(),
            index: 0,
            id: "full-name",
            name: "name",
            label: "Full name",
            value: "",
          },
          {
            ...nameControl(),
            index: 1,
            id: "resume",
            name: "resume",
            inputType: "file",
            label: "Resume/CV",
            value: "",
            upload: { described: "", nearby: "", shown: false, inputFiles: [] },
          },
        ],
        actions: [
          {
            index: 0,
            label: "Submit application",
            visible: true,
            disabled: false,
          },
        ],
        tabs: [{ ...formTab, active: false }, atsTab],
      });
      return Promise.resolve({ ok: true as const, url: expectedAtsUrl });
    };
    input.hands.uploadFile = (_ref, uploaded) => {
      const fileControl = source.controls.find((c) => c.inputType === "file");
      if (fileControl) {
        fileControl.value = uploaded.name;
        fileControl.upload = {
          described: uploaded.name,
          nearby: uploaded.name,
          shown: true,
          fileName: uploaded.name,
          inputFiles: [{ name: uploaded.name, size: uploaded.bytes.length }],
          network: "accepted",
        };
      }
      return Promise.resolve({ ok: true, observedValue: uploaded.name });
    };
    input.hands.switchTab = () => {
      Object.assign(source, aggregator, {
        tabs: [formTab, { ...atsTab, active: false }],
      });
      return Promise.resolve({ ok: true as const, url: aggregatorUrl });
    };
    input.hands.closeAuxiliaryTabs = () => {
      Object.assign(source, aggregator, { tabs: [formTab] });
      return Promise.resolve();
    };

    const result = await runApplyAgent(
      input,
      model([
        { name: "open_tab", args: { url: expectedAtsUrl } },
        { name: "type", args: { ref: "c0", text: "Alex Synthetic" } },
        { name: "upload", args: { ref: "c1", documentId } },
        {
          name: "submit_application",
          id: "send-aux-failed",
          args: { ref: "a0" },
        },
        { name: "switch_tab", args: { tabId: "form" } },
        {
          name: "finish",
          args: {
            reason: "Bot protection rejected submit on the employer form.",
            needsPerson: true,
            forPerson: [
              {
                onPage: "own_browser",
                instructions: "Open the employer form in your own browser.",
              },
            ],
          },
        },
      ]),
    );

    expect(result.finalUrl).toBe(expectedAtsUrl);
    expect(
      result.reviewFilled?.map(({ label, answer }) => [label, answer.value]),
    ).toEqual([["Full name", "Alex Synthetic"]]);
    expect(result.reviewAttachments).toMatchObject([
      {
        fileName,
        documentId,
        savedSha256: resumeSha256,
        controlLabel: "Resume/CV",
      },
    ]);
  }
});

test("unbound custom-domain webmail does not leak URL, draft fields, or native dropzone label on own_browser handoff", async () => {
  const employerUrl = "https://employer.example.test/jobs/security";
  const webmailUrl = "https://correspondence.custom-corp.test/compose";
  const secretLabel = "Private Webmail Dropzone Custom";
  const secretBody = "Confidential email draft body";
  const resumeBytes = new TextEncoder().encode("%PDF-1.4\nsynthetic-cv");
  const fileName = "alex-synthetic-resume.pdf";
  const documentId = "document_resume_synth_custom_webmail";
  const formTab = {
    id: "form",
    url: employerUrl,
    title: "Security Role",
    active: true,
    primary: true,
  };
  const employer = page({ url: employerUrl, controls: [], actions: [] });
  const source = { ...employer, tabs: [formTab] };
  const savedProgress: ApplicationAttemptProgress[] = [];
  const input = config(source, {
    saveAttemptProgress: (progress) => savedProgress.push(progress),
  });
  input.application.startingUrl = employerUrl;
  input.sources.documents = [
    {
      id: documentId,
      fileName,
      label: "Your CV",
      kind: "resume",
      mimeType: "application/pdf",
      loadBytes: () => Promise.resolve(resumeBytes),
    },
  ];
  input.hands.openTab = () => {
    Object.assign(source, {
      url: webmailUrl,
      title: "Compose",
      bodyText: `New Message\n${secretBody}`,
      controls: [
        {
          ...nameControl(),
          index: 0,
          id: "body",
          name: "body",
          label: "Message Body",
          value: "",
        },
        {
          ...nameControl(),
          index: 1,
          id: "mail-file",
          name: "Filedata",
          inputType: "file",
          label: secretLabel,
          value: "",
          visible: false,
          upload: { described: "", nearby: "", shown: false, inputFiles: [] },
        },
      ],
      actions: [],
      tabs: [
        { ...formTab, active: false },
        {
          id: "tab1",
          url: webmailUrl,
          title: "Compose",
          active: true,
          primary: false,
        },
      ],
    });
    return Promise.resolve({ ok: true as const, url: webmailUrl });
  };
  input.hands.uploadFile = (_ref, uploaded) => {
    source.bodyText = `New Message\n${secretBody}\n${uploaded.name} (24K)`;
    return Promise.resolve({ ok: true, observedValue: uploaded.name });
  };
  input.hands.closeAuxiliaryTabs = () => {
    Object.assign(source, employer, { tabs: [formTab] });
    return Promise.resolve();
  };

  const result = await runApplyAgent(
    input,
    model([
      { name: "open_tab", args: { url: webmailUrl } },
      { name: "type", args: { ref: "c0", text: secretBody } },
      { name: "upload", args: { ref: "c1", documentId } },
      {
        name: "finish",
        args: {
          reason: "Webmail blocked send; finish in your browser.",
          needsPerson: true,
          forPerson: [
            {
              onPage: "own_browser",
              instructions: "Apply on the employer page in your browser.",
            },
          ],
        },
      },
    ]),
  );

  expect(result.finalUrl).toBe(employerUrl);
  expect(result.reviewFilled).toEqual([]);
  expect(result.reviewAttachments).toEqual([]);
  const durable = JSON.stringify({ result, savedProgress });
  for (const forbidden of [
    "correspondence.custom-corp.test",
    "/compose",
    secretLabel,
    secretBody,
  ]) {
    expect(durable).not.toContain(forbidden);
  }
});

test("auxiliary ATS retention handles same-URL wizard steps, evicts across different postings, avoids superseded CV resurrection, isolates same-name slots, records handoffEntryUrl, and drops cross-origin single-tab fills", async () => {
  const aggregatorUrl = "https://board.example.test/jobs/111";
  const postingAUrl = "https://careers.employer.test/jobs/111/apply";
  const postingAReviewUrl =
    "https://careers.employer.test/jobs/111/apply/review";
  const postingBUrl = "https://careers.employer.test/jobs/222/apply";
  const cvABytes = new TextEncoder().encode("%PDF-1.4\nsynthetic-cv-a");
  const cvBBytes = new TextEncoder().encode("%PDF-1.4\nsynthetic-cv-b");
  const cvBSha = createHash("sha256").update(cvBBytes).digest("hex");

  // Subcase A: SPA same-URL wizard step retains CV, moving to different posting B evicts CV.
  {
    const formTab = {
      id: "form",
      url: aggregatorUrl,
      title: "Board",
      active: true,
      primary: true,
    };
    const source = {
      ...page({
        url: aggregatorUrl,
        links: [
          {
            index: 0,
            label: "Apply",
            href: postingAUrl,
            target: "",
            topOffset: 0,
            visible: true,
          },
        ],
      }),
      tabs: [formTab],
    };
    const submitApplication = vi.fn<
      NonNullable<ApplyAgentConfig["submitApplication"]>
    >(() =>
      Promise.resolve({
        outcome: "outcome_uncertain" as const,
        sendCallId: "send-posting-b",
        content: "Send ledger: sendCallId=send-posting-b, outcome_uncertain.",
      }),
    );
    const input = config(source, {
      submitApplication,
      recordSendOutcome: vi.fn<
        NonNullable<ApplyAgentConfig["recordSendOutcome"]>
      >(() => Promise.resolve({ recorded: true, content: "Recorded." })),
    });
    input.authority.mode = "autonomous_submit";
    input.application.startingUrl = aggregatorUrl;
    input.sources.documents = [
      {
        id: "doc_cv_a",
        fileName: "resume-a.pdf",
        label: "CV A",
        kind: "resume",
        mimeType: "application/pdf",
        loadBytes: () => Promise.resolve(cvABytes),
      },
    ];
    let step = 0;
    input.hands.openTab = () => {
      Object.assign(source, {
        url: postingAUrl,
        stepLabel: "Step 1: Resume",
        controls: [
          {
            ...nameControl(),
            index: 0,
            id: "cv",
            name: "cv",
            inputType: "file",
            fileControlKey: "slot-cv",
            label: "Resume/CV",
            value: "",
            upload: { described: "", nearby: "", shown: false, inputFiles: [] },
          },
        ],
        actions: [{ index: 0, label: "Next", visible: true, disabled: false }],
        tabs: [
          { ...formTab, active: false },
          {
            id: "tab1",
            url: postingAUrl,
            title: "Posting A",
            active: true,
            primary: false,
          },
        ],
      });
      return Promise.resolve({ ok: true as const, url: postingAUrl });
    };
    input.hands.uploadFile = (_ref, uploaded) => {
      const c = source.controls[0];
      c.value = uploaded.name;
      c.upload = {
        described: uploaded.name,
        nearby: uploaded.name,
        shown: true,
        fileName: uploaded.name,
        inputFiles: [{ name: uploaded.name, size: uploaded.bytes.length }],
        network: "accepted",
      };
      return Promise.resolve({ ok: true, observedValue: uploaded.name });
    };
    input.hands.clickElement = () => {
      step += 1;
      if (step === 1) {
        // SPA wizard step 2 at the SAME URL with the file input unmounted.
        Object.assign(source, {
          url: postingAUrl,
          stepLabel: "Step 2: Questions",
          controls: [],
          actions: [
            {
              index: 0,
              label: "Other posting",
              visible: true,
              disabled: false,
            },
          ],
        });
      } else {
        // Navigate to Posting B on the same ATS origin.
        Object.assign(source, {
          url: postingBUrl,
          stepLabel: null,
          controls: [],
          actions: [
            { index: 0, label: "Submit", visible: true, disabled: false },
          ],
        });
      }
      return Promise.resolve({ ok: true, observedValue: "clicked" });
    };
    const savedProgress: ApplicationAttemptProgress[] = [];
    input.saveAttemptProgress = (progress) => savedProgress.push(progress);
    await runApplyAgent(
      input,
      model([
        { name: "open_tab", args: { url: postingAUrl } },
        { name: "upload", args: { ref: "c0", documentId: "doc_cv_a" } },
        { name: "click", args: { ref: "a0" } },
        { name: "click", args: { ref: "a0" } },
        {
          name: "submit_application",
          id: "send-posting-b",
          args: { ref: "a0" },
        },
        {
          name: "record_send_outcome",
          args: {
            sendCallId: "send-posting-b",
            outcome: "confirmed",
            evidence: "Sent.",
          },
        },
        done,
      ]),
    );
    // Step 2 kept CV A; moving to Posting B evicted CV A before submit_application.
    expect(
      savedProgress.some((entry) =>
        entry.uploadedFiles.some((f) => f.fileName === "resume-a.pdf"),
      ),
    ).toBe(true);
    expect(submitApplication.mock.calls[0]?.[1]).toMatchObject({
      observation: { pageUrl: postingBUrl },
      review: {
        reviewFilled: [],
        reviewAttachments: [],
      },
    });
  }

  // Subcase B: Failed press with CV A -> replace with CV B -> advance to /apply/review -> own_browser.
  {
    const formTab = {
      id: "form",
      url: aggregatorUrl,
      title: "Board",
      active: true,
      primary: true,
    };
    const source = {
      ...page({
        url: aggregatorUrl,
        links: [
          {
            index: 0,
            label: "Apply",
            href: postingAUrl,
            target: "",
            topOffset: 0,
            visible: true,
          },
        ],
      }),
      tabs: [formTab],
    };
    const submitApplication = vi.fn<
      NonNullable<ApplyAgentConfig["submitApplication"]>
    >(() =>
      Promise.resolve({
        outcome: "not_submitted" as const,
        sendCallId: "send-cv-a-failed",
        content: "Send ledger: sendCallId=send-cv-a-failed, not_submitted.",
      }),
    );
    const input = config(source, { submitApplication });
    input.authority.mode = "autonomous_submit";
    input.application.startingUrl = aggregatorUrl;
    input.sources.documents = [
      {
        id: "doc_cv_a",
        fileName: "resume-a.pdf",
        label: "CV A",
        kind: "resume",
        mimeType: "application/pdf",
        loadBytes: () => Promise.resolve(cvABytes),
      },
      {
        id: "doc_cv_b",
        fileName: "resume-b.pdf",
        label: "CV B",
        kind: "resume",
        mimeType: "application/pdf",
        loadBytes: () => Promise.resolve(cvBBytes),
      },
    ];
    input.hands.openTab = () => {
      Object.assign(source, {
        url: postingAUrl,
        controls: [
          {
            ...nameControl(),
            index: 0,
            id: "cv",
            name: "cv",
            inputType: "file",
            fileControlKey: "slot-cv",
            label: "Resume/CV",
            value: "",
            upload: { described: "", nearby: "", shown: false, inputFiles: [] },
          },
        ],
        actions: [
          { index: 0, label: "Submit", visible: true, disabled: false },
          { index: 1, label: "Review", visible: true, disabled: false },
        ],
        tabs: [
          { ...formTab, active: false },
          {
            id: "tab1",
            url: postingAUrl,
            title: "Posting A",
            active: true,
            primary: false,
          },
        ],
      });
      return Promise.resolve({ ok: true as const, url: postingAUrl });
    };
    input.hands.uploadFile = (_ref, uploaded) => {
      const c = source.controls[0];
      c.value = uploaded.name;
      c.upload = {
        described: uploaded.name,
        nearby: uploaded.name,
        shown: true,
        fileName: uploaded.name,
        inputFiles: [{ name: uploaded.name, size: uploaded.bytes.length }],
        network: "accepted",
      };
      return Promise.resolve({ ok: true, observedValue: uploaded.name });
    };
    input.hands.clickElement = () => {
      Object.assign(source, {
        url: postingAReviewUrl,
        controls: [],
      });
      return Promise.resolve({ ok: true, observedValue: "clicked" });
    };
    input.hands.closeAuxiliaryTabs = () => {
      Object.assign(source, {
        url: aggregatorUrl,
        controls: [],
        tabs: [formTab],
      });
      return Promise.resolve();
    };

    const result = await runApplyAgent(
      input,
      model([
        { name: "open_tab", args: { url: postingAUrl } },
        { name: "upload", args: { ref: "c0", documentId: "doc_cv_a" } },
        {
          name: "submit_application",
          id: "send-cv-a-failed",
          args: { ref: "a0" },
        },
        { name: "upload", args: { ref: "c0", documentId: "doc_cv_b" } },
        { name: "click", args: { ref: "a1" } },
        {
          name: "finish",
          args: {
            reason: "Blocked at review step.",
            needsPerson: true,
            forPerson: [
              {
                onPage: "own_browser",
                instructions: "Finish in your browser.",
              },
            ],
          },
        },
      ]),
    );

    expect(result.finalUrl).toBe(postingAReviewUrl);
    expect(result.handoffEntryUrl).toBe(postingAUrl);
    expect(result.reviewAttachments).toMatchObject([
      {
        fileName: "resume-b.pdf",
        documentId: "doc_cv_b",
        savedSha256: cvBSha,
        controlLabel: "Resume/CV",
      },
    ]);
    expect(result.reviewAttachments).toHaveLength(1);
  }

  // Subcase C (P2 #1): Unmounted auxiliary slot-1 does not borrow accepted same-name upload from slot-2.
  {
    const formTab = {
      id: "form",
      url: aggregatorUrl,
      title: "Board",
      active: true,
      primary: true,
    };
    const source = {
      ...page({
        url: aggregatorUrl,
        links: [
          {
            index: 0,
            label: "Apply",
            href: postingAUrl,
            target: "",
            topOffset: 0,
            visible: true,
          },
        ],
      }),
      tabs: [formTab],
    };
    const input = config(source);
    input.application.startingUrl = aggregatorUrl;
    input.sources.documents = [
      {
        id: "doc_same_name_1",
        fileName: "resume.pdf",
        label: "Resume 1",
        kind: "resume",
        mimeType: "application/pdf",
        loadBytes: () => Promise.resolve(cvABytes),
      },
      {
        id: "doc_same_name_2",
        fileName: "resume.pdf",
        label: "Resume 2",
        kind: "portfolio",
        mimeType: "application/pdf",
        loadBytes: () => Promise.resolve(cvBBytes),
      },
    ];
    input.hands.openTab = () => {
      Object.assign(source, {
        url: postingAUrl,
        controls: [
          {
            ...nameControl(),
            index: 0,
            id: "slot-1",
            name: "slot1",
            inputType: "file",
            fileControlKey: "slot-1",
            label: "Primary Resume",
            value: "",
            upload: { described: "", nearby: "", shown: false, inputFiles: [] },
          },
          {
            ...nameControl(),
            index: 1,
            id: "slot-2",
            name: "slot2",
            inputType: "file",
            fileControlKey: "slot-2",
            label: "Extra File",
            value: "",
            upload: { described: "", nearby: "", shown: false, inputFiles: [] },
          },
        ],
        tabs: [
          { ...formTab, active: false },
          {
            id: "tab1",
            url: postingAUrl,
            title: "Posting A",
            active: true,
            primary: false,
          },
        ],
      });
      return Promise.resolve({ ok: true as const, url: postingAUrl });
    };
    input.hands.uploadFile = (ref, uploaded) => {
      if (ref === "c1") {
        // Slot 2 succeeds cleanly.
        const c = source.controls[1];
        c.value = uploaded.name;
        c.upload = {
          described: uploaded.name,
          nearby: uploaded.name,
          shown: true,
          fileName: uploaded.name,
          selectedFileName: uploaded.name,
          inputFiles: [{ name: uploaded.name, size: uploaded.bytes.length }],
          network: "accepted",
        };
      } else {
        // Slot 1 unmounts without confirming; page-wide uploads only has slot-2's accepted resume.pdf.
        source.controls = [source.controls[1]];
        source.uploads = [{ fileName: "resume.pdf", network: "accepted" }];
      }
      return Promise.resolve({ ok: true, observedValue: uploaded.name });
    };
    input.hands.closeAuxiliaryTabs = () => {
      Object.assign(source, {
        url: aggregatorUrl,
        controls: [],
        tabs: [formTab],
      });
      return Promise.resolve();
    };
    const result = await runApplyAgent(
      input,
      model([
        { name: "open_tab", args: { url: postingAUrl } },
        { name: "upload", args: { ref: "c1", documentId: "doc_same_name_2" } },
        { name: "upload", args: { ref: "c0", documentId: "doc_same_name_1" } },
        {
          name: "finish",
          args: {
            reason: "Handing off.",
            needsPerson: true,
            forPerson: [
              {
                onPage: "own_browser",
                instructions: "Finish in your browser.",
              },
            ],
          },
        },
      ]),
    );
    expect(result.reviewAttachments?.map((a) => a.documentId)).toEqual([
      "doc_same_name_2",
    ]);
  }

  // Subcase D (P2 #2): Single-tab model-entered aggregator fill is dropped after navigating to employer ATS.
  {
    const source = page({
      url: aggregatorUrl,
      controls: [
        {
          ...nameControl(),
          index: 0,
          id: "agg-note",
          name: "aggNote",
          label: "Aggregator Note",
          value: "",
        },
      ],
      links: [
        {
          index: 0,
          label: "Apply",
          href: postingAUrl,
          target: "",
          topOffset: 0,
          visible: true,
        },
      ],
    });
    const input = config(source);
    input.application.startingUrl = aggregatorUrl;
    input.hands.followLink = () => {
      Object.assign(source, {
        url: postingAUrl,
        controls: [
          {
            ...nameControl(),
            index: 0,
            id: "full-name",
            name: "fullName",
            label: "Full name",
            value: "",
          },
        ],
      });
      return Promise.resolve({ ok: true as const, url: postingAUrl });
    };
    const result = await runApplyAgent(
      input,
      model([
        { name: "type", args: { ref: "c0", text: "Board filter text" } },
        { name: "follow_link", args: { ref: "l0" } },
        { name: "type", args: { ref: "c0", text: "Alex Synthetic" } },
        {
          name: "finish",
          args: {
            reason: "Turnstile blocked.",
            needsPerson: true,
            forPerson: [
              {
                onPage: "own_browser",
                instructions: "Finish in your browser.",
              },
            ],
          },
        },
      ]),
    );
    expect(
      result.reviewFilled?.map(({ label, answer }) => [label, answer.value]),
    ).toEqual([["Full name", "Alex Synthetic"]]);
  }
});

test("auxiliary-tab post-submit finish completes on the first turn even when closing tabs or re-reading the primary tab throws, and preserves employer URL, answers, and verified CV", async () => {
  const boardUrl = "https://board.example.test/remote-jobs/acme-engineer";
  const atsUrl = "https://apply.employer.test/acme/engineer";
  const cvBytes = new TextEncoder().encode("%PDF-1.4 synthetic cv");
  const cvSha256 = createHash("sha256").update(cvBytes).digest("hex");

  for (const failureMode of [
    "read_primary_throws",
    "close_tabs_throws",
  ] as const) {
    const formTab = {
      id: "form",
      url: boardUrl,
      title: "Job Board Listing",
      active: true,
      primary: true,
    };
    const source = {
      ...page({
        url: boardUrl,
        links: [
          {
            index: 0,
            label: "Apply for position",
            href: atsUrl,
            target: "_blank",
            topOffset: 0,
            visible: true,
          },
        ],
      }),
      tabs: [formTab],
    };
    const submitApplication = vi.fn<
      NonNullable<ApplyAgentConfig["submitApplication"]>
    >(() =>
      Promise.resolve({
        outcome: "outcome_uncertain" as const,
        sendCallId: `send-${failureMode}`,
        content: `Send ledger: sendCallId=send-${failureMode}, outcome_uncertain.`,
      }),
    );
    const recordSendOutcome = vi.fn<
      NonNullable<ApplyAgentConfig["recordSendOutcome"]>
    >(() =>
      Promise.resolve({
        recorded: true,
        sendCallId: `send-${failureMode}`,
        content: "Recorded confirmed for send.",
      }),
    );
    const input = config(source, { submitApplication, recordSendOutcome });
    input.authority.mode = "autonomous_submit";
    input.application.startingUrl = boardUrl;
    input.sources.documents = [
      {
        id: "doc_cv",
        fileName: "alex-resume.pdf",
        label: "Tailored CV",
        kind: "resume",
        mimeType: "application/pdf",
        loadBytes: () => Promise.resolve(cvBytes),
      },
    ];
    let closedAuxTabs = false;
    input.hands.openTab = () => {
      Object.assign(source, {
        url: atsUrl,
        headings: [{ level: 1, text: "Apply for Engineer" }],
        controls: [
          {
            ...nameControl(),
            index: 0,
            id: "full-name",
            name: "fullName",
            label: "Full Name",
            value: "",
          },
          {
            ...nameControl(),
            index: 1,
            id: "resume",
            name: "resume",
            inputType: "file",
            fileControlKey: "slot-resume",
            label: "Resume / CV",
            value: "",
            upload: { described: "", nearby: "", shown: false, inputFiles: [] },
          },
        ],
        actions: [
          {
            index: 0,
            label: "Submit Application",
            visible: true,
            disabled: false,
          },
        ],
        tabs: [
          { ...formTab, active: false },
          {
            id: "tab1",
            url: atsUrl,
            title: "Acme Application",
            active: true,
            primary: false,
          },
        ],
      });
      return Promise.resolve({ ok: true as const, url: atsUrl });
    };
    input.hands.uploadFile = (_ref, uploaded) => {
      const c = source.controls[1];
      c.value = uploaded.name;
      c.upload = {
        described: uploaded.name,
        nearby: uploaded.name,
        shown: true,
        fileName: uploaded.name,
        selectedFileName: uploaded.name,
        inputFiles: [{ name: uploaded.name, size: uploaded.bytes.length }],
        network: "accepted",
      };
      return Promise.resolve({ ok: true, observedValue: uploaded.name });
    };
    const originalObserve = input.hands.observe.bind(input.hands);
    input.hands.observe = async () => {
      if (closedAuxTabs && failureMode === "read_primary_throws") {
        throw new TypeError(
          "Array.from.entries is not a function or its return value is not iterable",
        );
      }
      return originalObserve();
    };
    input.hands.closeAuxiliaryTabs = () => {
      closedAuxTabs = true;
      if (failureMode === "close_tabs_throws") {
        return Promise.reject(
          new Error("Target page, context or browser has been closed"),
        );
      }
      Object.assign(source, { url: boardUrl, controls: [], tabs: [formTab] });
      return Promise.resolve();
    };

    const client = model([
      { name: "open_tab", args: { url: atsUrl } },
      { name: "type", args: { ref: "c0", text: "Alex Synthetic" } },
      { name: "upload", args: { ref: "c1", documentId: "doc_cv" } },
      {
        name: "submit_application",
        id: `send-${failureMode}`,
        args: { ref: "a0" },
      },
      {
        name: "record_send_outcome",
        args: {
          sendCallId: `send-${failureMode}`,
          outcome: "confirmed",
          evidence: "Confirmation banner displayed.",
        },
      },
      {
        name: "finish",
        args: { reason: "Application submitted and confirmed." },
      },
    ]);
    const result = await runApplyAgent(input, client);

    // Finished on the very first finish call — zero retry loop!
    expect(vi.mocked(client.chatWithTools)).toHaveBeenCalledTimes(6);
    expect(result.outcome).toBe("submitted");
    expect(result.finalUrl).toBe(atsUrl);
    expect(
      result.reviewFilled?.map(({ label, answer }) => [label, answer.value]),
    ).toEqual([["Full Name", "Alex Synthetic"]]);
    expect(result.reviewAttachments).toEqual([
      expect.objectContaining({
        controlLabel: "Resume / CV",
        fileName: "alex-resume.pdf",
        documentId: "doc_cv",
        savedSha256: cvSha256,
      }),
    ]);

    // Pre-press snapshot recorded the employer ATS URL, answer, and promoted CV.
    const prePressArg = submitApplication.mock.calls[0]?.[1];
    expect(prePressArg).toMatchObject({
      observation: { pageUrl: atsUrl, headings: ["Apply for Engineer"] },
      review: {
        reviewAttachments: [
          expect.objectContaining({
            controlLabel: "Resume / CV",
            fileName: "alex-resume.pdf",
            savedSha256: cvSha256,
          }),
        ],
      },
    });
    expect(
      prePressArg?.review.reviewFilled?.map(({ label, answer }) => [
        label,
        answer.value,
      ]),
    ).toEqual([["Full Name", "Alex Synthetic"]]);

    // Harness told the model clearly to call finish right after confirmation.
    const promptsJson = JSON.stringify(
      vi.mocked(client.chatWithTools).mock.calls,
    );
    expect(promptsJson).toContain(
      "This submission is confirmed in the send ledger. Call finish now to complete the application and release the browser tab.",
    );
  }
});

test("finish completes cleanly when initial readPage fails and when confirming an out-of-band auxiliary employer send via finish.sendOutcome", async () => {
  // Case 1: Initial observe throws so page === null when finish runs.
  {
    const source = page({ url: "https://broken.example.test/job" });
    const input = config(source);
    input.hands.observe = () => Promise.reject(new Error("Page read crashed"));
    const client = model([
      {
        name: "finish",
        args: {
          reason: "Could not read broken page.",
          stuck: true,
        },
      },
    ]);
    const result = await runApplyAgent(input, client);
    expect(vi.mocked(client.chatWithTools)).toHaveBeenCalledTimes(1);
    expect(result.outcome).toBe("stuck");
  }

  // Case 2: Out-of-band send on a bound employer auxiliary tab confirmed via finish.sendOutcome.
  {
    const boardUrl = "https://board.example.test/jobs/99";
    const atsUrl = "https://jobs.employer.test/role-99";
    const formTab = {
      id: "form",
      url: boardUrl,
      title: "Board",
      active: true,
      primary: true,
    };
    const source = {
      ...page({
        url: boardUrl,
        links: [
          {
            index: 0,
            label: "Apply",
            href: atsUrl,
            target: "_blank",
            topOffset: 0,
            visible: true,
          },
        ],
      }),
      tabs: [formTab],
    };
    const recordSendOutcome = vi.fn<
      NonNullable<ApplyAgentConfig["recordSendOutcome"]>
    >(() =>
      Promise.resolve({
        recorded: true,
        sendCallId: "out-of-band-1",
        content: "Recorded confirmed.",
      }),
    );
    const input = config(source, { recordSendOutcome });
    input.authority.mode = "autonomous_submit";
    input.application.startingUrl = boardUrl;
    input.hands.openTab = () => {
      Object.assign(source, {
        url: atsUrl,
        controls: [
          {
            ...nameControl(),
            index: 0,
            id: "candidate-name",
            name: "candidateName",
            label: "Candidate Name",
            value: "",
          },
        ],
        tabs: [
          { ...formTab, active: false },
          {
            id: "tab1",
            url: atsUrl,
            title: "Employer ATS",
            active: true,
            primary: false,
          },
        ],
      });
      return Promise.resolve({ ok: true as const, url: atsUrl });
    };
    input.hands.closeAuxiliaryTabs = () => {
      Object.assign(source, { url: boardUrl, controls: [], tabs: [formTab] });
      return Promise.resolve();
    };
    const client = model([
      { name: "open_tab", args: { url: atsUrl } },
      { name: "type", args: { ref: "c0", text: "Alex Synthetic" } },
      {
        name: "finish",
        args: {
          reason: "Confirmed submitted on employer page.",
          sendOutcome: {
            outcome: "confirmed",
            evidence: "Application received banner shown.",
          },
        },
      },
    ]);
    const result = await runApplyAgent(input, client);
    expect(result.outcome).toBe("submitted");
    expect(result.finalUrl).toBe(atsUrl);
    expect(
      result.reviewFilled?.map(({ label, answer }) => [label, answer.value]),
    ).toEqual([["Candidate Name", "Alex Synthetic"]]);
    expect(recordSendOutcome).toHaveBeenCalledWith(
      expect.objectContaining({
        outcome: "confirmed",
        pageUrl: atsUrl,
      }),
    );
  }
});

test("finish.sendOutcome and record_send_outcome never leak private mailbox or unbound webmail URLs when no local press exists", async () => {
  const employerUrl = "https://careers.employer.test/roles/backend";
  const privateMailUrls = [
    "https://mail.google.com/mail/u/0/#inbox/FMfcgzSecret",
    "https://webmail.private.test/inbox/thread-42",
  ] as const;

  for (const mailUrl of privateMailUrls) {
    const formTab = {
      id: "form",
      url: employerUrl,
      title: "Employer Role",
      active: true,
      primary: true,
    };
    const source = {
      ...page({ url: employerUrl }),
      tabs: [formTab],
    };
    const recordSendOutcome = vi.fn<
      NonNullable<ApplyAgentConfig["recordSendOutcome"]>
    >(() =>
      Promise.resolve({
        recorded: true,
        sendCallId: "mail-check-1",
        content: "Recorded confirmed.",
      }),
    );
    const input = config(source, { recordSendOutcome });
    input.authority.mode = "autonomous_submit";
    input.application.startingUrl = employerUrl;
    input.hands.openTab = () => {
      Object.assign(source, {
        url: mailUrl,
        controls: [],
        tabs: [
          { ...formTab, active: false },
          {
            id: "tab1",
            url: mailUrl,
            title: "Inbox",
            active: true,
            primary: false,
          },
        ],
      });
      return Promise.resolve({ ok: true as const, url: mailUrl });
    };
    input.hands.closeAuxiliaryTabs = () => {
      Object.assign(source, {
        url: employerUrl,
        controls: [],
        tabs: [formTab],
      });
      return Promise.resolve();
    };
    await runApplyAgent(
      input,
      model([
        { name: "open_tab", args: { url: mailUrl } },
        {
          name: "finish",
          args: {
            reason: "Confirmation email verified.",
            sendOutcome: {
              outcome: "confirmed",
              evidence: "Employer confirmed application receipt.",
            },
          },
        },
      ]),
    );
    expect(recordSendOutcome).toHaveBeenCalledWith(
      expect.objectContaining({
        outcome: "confirmed",
        pageUrl: employerUrl,
      }),
    );
  }
});

test("single winning send selects finalUrl, answers, and attachments cohesively, auxiliary pre-press scopes out sibling forms, and late send-watch failures never derail finish", async () => {
  // Subcase 1: Primary-tab send wins over an earlier auxiliary employer send —
  // never pairs the older auxiliary URL/answers with the primary send's CV,
  // and never binds an active aux tab to a prior-attempt sendCallId.
  {
    const primaryUrl = "https://apply.primary.test/role-1";
    const auxUrl = "https://other.employer.test/role-old";
    const cvPrimary = new TextEncoder().encode("%PDF-1.4 primary cv");
    const cvAux = new TextEncoder().encode("%PDF-1.4 aux cv");
    const formTab = {
      id: "form",
      url: primaryUrl,
      title: "Primary Form",
      active: true,
      primary: true,
    };
    const source = {
      ...page({
        url: primaryUrl,
        links: [
          {
            index: 0,
            label: "Other link",
            href: auxUrl,
            target: "_blank",
            topOffset: 0,
            visible: true,
          },
        ],
        controls: [
          {
            ...nameControl(),
            index: 0,
            id: "primary-name",
            name: "primaryName",
            label: "Primary Name",
            value: "",
          },
          {
            ...nameControl(),
            index: 1,
            id: "primary-cv",
            name: "primaryCv",
            inputType: "file",
            label: "Primary CV",
            value: "",
            upload: { described: "", nearby: "", shown: false, inputFiles: [] },
          },
        ],
        actions: [
          { index: 0, label: "Submit Primary", visible: true, disabled: false },
        ],
      }),
      tabs: [formTab],
    };
    let sendCount = 0;
    const submitApplication = vi.fn<
      NonNullable<ApplyAgentConfig["submitApplication"]>
    >((decision) => {
      sendCount += 1;
      return Promise.resolve({
        outcome: "outcome_uncertain" as const,
        sendCallId: decision.callId ?? `send-${sendCount}`,
        content: `Send ledger: sendCallId=${decision.callId ?? `send-${sendCount}`}, outcome_uncertain.`,
      });
    });
    const recordSendOutcome = vi.fn<
      NonNullable<ApplyAgentConfig["recordSendOutcome"]>
    >((decision) =>
      Promise.resolve({
        recorded: true,
        sendCallId: decision.sendCallId,
        content: "Recorded confirmed.",
      }),
    );
    const input = config(source, { submitApplication, recordSendOutcome });
    input.authority.mode = "autonomous_submit";
    input.application.startingUrl = primaryUrl;
    input.sources.documents = [
      {
        id: "doc_primary",
        fileName: "primary.pdf",
        label: "Primary CV",
        kind: "resume",
        mimeType: "application/pdf",
        loadBytes: () => Promise.resolve(cvPrimary),
      },
      {
        id: "doc_aux",
        fileName: "aux.pdf",
        label: "Aux CV",
        kind: "resume",
        mimeType: "application/pdf",
        loadBytes: () => Promise.resolve(cvAux),
      },
    ];
    const primarySnapshot = {
      url: primaryUrl,
      controls: source.controls,
      actions: source.actions,
      links: source.links,
    };
    const auxControls = [
      {
        ...nameControl(),
        index: 0,
        id: "aux-name",
        name: "auxName",
        label: "Aux Name",
        value: "",
      },
      {
        ...nameControl(),
        index: 1,
        id: "aux-cv",
        name: "auxCv",
        inputType: "file",
        label: "Aux CV",
        value: "",
        upload: { described: "", nearby: "", shown: false, inputFiles: [] },
      },
    ];
    const auxActions = [
      { index: 0, label: "Submit Aux", visible: true, disabled: false },
    ];
    input.hands.openTab = () => {
      Object.assign(source, {
        url: auxUrl,
        controls: auxControls,
        actions: auxActions,
        tabs: [
          { ...formTab, active: false },
          {
            id: "tab1",
            url: auxUrl,
            title: "Aux Form",
            active: true,
            primary: false,
          },
        ],
      });
      return Promise.resolve({ ok: true as const, url: auxUrl });
    };
    input.hands.switchTab = (tabId) => {
      if (tabId === "form") {
        Object.assign(source, {
          ...primarySnapshot,
          tabs: [
            { ...formTab, active: true },
            {
              id: "tab1",
              url: auxUrl,
              title: "Aux Form",
              active: false,
              primary: false,
            },
          ],
        });
      }
      return Promise.resolve({
        ok: true as const,
        url: source.url ?? primaryUrl,
      });
    };
    input.hands.uploadFile = (_ref, uploaded) => {
      const fileControl = source.controls.find((c) => c.inputType === "file")!;
      fileControl.value = uploaded.name;
      fileControl.upload = {
        described: uploaded.name,
        nearby: uploaded.name,
        shown: true,
        fileName: uploaded.name,
        selectedFileName: uploaded.name,
        inputFiles: [{ name: uploaded.name, size: uploaded.bytes.length }],
        network: "accepted",
      };
      return Promise.resolve({ ok: true, observedValue: uploaded.name });
    };
    input.hands.closeAuxiliaryTabs = () => {
      Object.assign(source, { ...primarySnapshot, tabs: [formTab] });
      return Promise.resolve();
    };
    const result = await runApplyAgent(
      input,
      model([
        { name: "open_tab", args: { url: auxUrl } },
        { name: "type", args: { ref: "c0", text: "Aux Person" } },
        { name: "upload", args: { ref: "c1", documentId: "doc_aux" } },
        { name: "submit_application", id: "send-aux", args: { ref: "a0" } },
        {
          name: "record_send_outcome",
          args: {
            sendCallId: "send-aux",
            outcome: "confirmed",
            evidence: "Aux ok.",
          },
        },
        { name: "switch_tab", args: { tabId: "form" } },
        { name: "type", args: { ref: "c0", text: "Primary Person" } },
        { name: "upload", args: { ref: "c1", documentId: "doc_primary" } },
        { name: "submit_application", id: "send-primary", args: { ref: "a0" } },
        {
          name: "record_send_outcome",
          args: {
            sendCallId: "send-primary",
            outcome: "confirmed",
            evidence: "Primary ok.",
          },
        },
        { name: "finish", args: { reason: "Done." } },
      ]),
    );
    expect(result.outcome).toBe("submitted");
    expect(result.finalUrl).toBe(primaryUrl);
    expect(
      result.reviewFilled?.map(({ label, answer }) => [label, answer.value]),
    ).toEqual([["Primary Name", "Primary Person"]]);
    expect(result.reviewAttachments?.map((a) => a.fileName)).toEqual([
      "primary.pdf",
    ]);
  }

  // Subcase 2: Auxiliary employer tab with a sibling newsletter form excludes
  // the sibling form's text answer and file from prePressSnapshot and final result.
  {
    const boardUrl = "https://board.example.test/jobs/200";
    const atsUrl = "https://ats.employer.test/jobs/200";
    const cvBytes = new TextEncoder().encode("%PDF-1.4 ats cv");
    const siblingBytes = new TextEncoder().encode("%PDF-1.4 sibling file");
    const formTab = {
      id: "form",
      url: boardUrl,
      title: "Board",
      active: true,
      primary: true,
    };
    const source = {
      ...page({
        url: boardUrl,
        links: [
          {
            index: 0,
            label: "Apply",
            href: atsUrl,
            target: "_blank",
            topOffset: 0,
            visible: true,
          },
        ],
      }),
      tabs: [formTab],
    };
    const submitApplication = vi.fn<
      NonNullable<ApplyAgentConfig["submitApplication"]>
    >(() =>
      Promise.resolve({
        outcome: "outcome_uncertain" as const,
        sendCallId: "send-ats-form0",
        content: "Send ledger: sendCallId=send-ats-form0, outcome_uncertain.",
      }),
    );
    const input = config(source, {
      submitApplication,
      recordSendOutcome: vi.fn<
        NonNullable<ApplyAgentConfig["recordSendOutcome"]>
      >(() => Promise.resolve({ recorded: true, content: "Recorded." })),
    });
    input.authority.mode = "autonomous_submit";
    input.application.startingUrl = boardUrl;
    input.sources.documents = [
      {
        id: "doc_ats",
        fileName: "ats-resume.pdf",
        label: "ATS CV",
        kind: "resume",
        mimeType: "application/pdf",
        loadBytes: () => Promise.resolve(cvBytes),
      },
      {
        id: "doc_sibling",
        fileName: "sibling.pdf",
        label: "Sibling File",
        kind: "other",
        mimeType: "application/pdf",
        loadBytes: () => Promise.resolve(siblingBytes),
      },
    ];
    input.hands.openTab = () => {
      Object.assign(source, {
        url: atsUrl,
        controls: [
          {
            ...nameControl(),
            index: 0,
            id: "applicant-name",
            name: "applicantName",
            label: "Applicant Name",
            formIndex: 0,
            value: "",
          },
          {
            ...nameControl(),
            index: 1,
            id: "ats-cv",
            name: "atsCv",
            inputType: "file",
            label: "Resume",
            formIndex: 0,
            value: "",
            upload: { described: "", nearby: "", shown: false, inputFiles: [] },
          },
          {
            ...nameControl(),
            index: 2,
            id: "newsletter-email",
            name: "newsletterEmail",
            label: "Newsletter Email",
            formIndex: 1,
            value: "",
          },
          {
            ...nameControl(),
            index: 3,
            id: "sibling-upload",
            name: "siblingUpload",
            inputType: "file",
            label: "Sibling Upload",
            formIndex: 1,
            value: "",
            upload: { described: "", nearby: "", shown: false, inputFiles: [] },
          },
        ],
        actions: [
          {
            index: 0,
            label: "Submit Application",
            formIndex: 0,
            visible: true,
            disabled: false,
          },
        ],
        tabs: [
          { ...formTab, active: false },
          {
            id: "tab1",
            url: atsUrl,
            title: "ATS",
            active: true,
            primary: false,
          },
        ],
      });
      return Promise.resolve({ ok: true as const, url: atsUrl });
    };
    input.hands.uploadFile = (ref, uploaded) => {
      const idx = ref === "c1" ? 1 : 3;
      const c = source.controls[idx];
      c.value = uploaded.name;
      c.upload = {
        described: uploaded.name,
        nearby: uploaded.name,
        shown: true,
        fileName: uploaded.name,
        selectedFileName: uploaded.name,
        inputFiles: [{ name: uploaded.name, size: uploaded.bytes.length }],
        network: "accepted",
      };
      return Promise.resolve({ ok: true, observedValue: uploaded.name });
    };
    input.hands.closeAuxiliaryTabs = () => {
      Object.assign(source, { url: boardUrl, controls: [], tabs: [formTab] });
      return Promise.resolve();
    };
    const result = await runApplyAgent(
      input,
      model([
        { name: "open_tab", args: { url: atsUrl } },
        { name: "type", args: { ref: "c0", text: "Alex Applicant" } },
        { name: "upload", args: { ref: "c1", documentId: "doc_ats" } },
        { name: "type", args: { ref: "c2", text: "newsletter@sibling.test" } },
        { name: "upload", args: { ref: "c3", documentId: "doc_sibling" } },
        {
          name: "submit_application",
          id: "send-ats-form0",
          args: { ref: "a0" },
        },
        {
          name: "record_send_outcome",
          args: {
            sendCallId: "send-ats-form0",
            outcome: "confirmed",
            evidence: "Submitted.",
          },
        },
        { name: "finish", args: { reason: "Done." } },
      ]),
    );
    expect(result.outcome).toBe("submitted");
    expect(
      result.reviewFilled?.map(({ label, answer }) => [label, answer.value]),
    ).toEqual([["Applicant Name", "Alex Applicant"]]);
    expect(result.reviewAttachments?.map((a) => a.fileName)).toEqual([
      "ats-resume.pdf",
    ]);
    const prePress = submitApplication.mock.calls[0]?.[1];
    expect(prePress?.review.reviewFilled?.map(({ label }) => label)).toEqual([
      "Applicant Name",
    ]);
    expect(prePress?.review.reviewAttachments?.map((a) => a.fileName)).toEqual([
      "ats-resume.pdf",
    ]);
  }

  // Subcase 3: A failing late send-watch flush or saveSendObservation never
  // derails finish, skips closeAuxiliaryTabs, or discards ApplyAgentResult.
  {
    const primaryUrl = "https://apply.watchfail.test/role";
    const source = page({
      url: primaryUrl,
      actions: [{ index: 0, label: "Submit", visible: true, disabled: false }],
    });
    const closeAux = vi.fn(() => Promise.resolve());
    const input = config(source, {
      submitApplication: vi.fn<
        NonNullable<ApplyAgentConfig["submitApplication"]>
      >(() =>
        Promise.resolve({
          outcome: "outcome_uncertain" as const,
          sendCallId: "send-watch-fail",
          content:
            "Send ledger: sendCallId=send-watch-fail, outcome_uncertain.",
        }),
      ),
      recordSendOutcome: vi.fn<
        NonNullable<ApplyAgentConfig["recordSendOutcome"]>
      >(() =>
        Promise.resolve({
          recorded: true,
          sendCallId: "send-watch-fail",
          content: "Recorded confirmed.",
        }),
      ),
      saveSendObservation: () => {
        throw new Error("DB busy writing late observation");
      },
    });
    input.authority.mode = "autonomous_submit";
    input.application.startingUrl = primaryUrl;
    input.hands.closeAuxiliaryTabs = closeAux;
    input.hands.watchFormMutations = () => ({
      stop: () => undefined,
      flush: () => Promise.reject(new Error("Watch flush failed")),
    });
    const client = model([
      {
        name: "submit_application",
        id: "send-watch-fail",
        args: { ref: "a0" },
      },
      {
        name: "finish",
        args: {
          reason: "Confirmed submitted.",
          sendOutcome: {
            sendCallId: "send-watch-fail",
            outcome: "confirmed",
            evidence: "Thanks banner.",
          },
        },
      },
    ]);
    const result = await runApplyAgent(input, client);
    expect(vi.mocked(client.chatWithTools)).toHaveBeenCalledTimes(2);
    expect(result.outcome).toBe("submitted");
    expect(closeAux).toHaveBeenCalled();
  }
});

test("out-of-band auxiliary confirmation passes prePressSnapshot, respects priorAttempt, excludes cross-origin iframe uploads on button-only steps, and shields redirected private tabs", async () => {
  // 1) Out-of-band record_send_outcome passes prePressSnapshot before returning
  // and refuses to bind aux snapshot when recordSendOutcome reports priorAttempt: true.
  {
    const boardUrl = "https://board.example.test/jobs/701";
    const atsUrl = "https://ats.outofband.test/roles/701";
    const formTab = {
      id: "form",
      url: boardUrl,
      title: "Board",
      active: true,
      primary: true,
    };
    const source = {
      ...page({
        url: boardUrl,
        controls: [],
        links: [
          {
            index: 0,
            label: "Apply",
            href: atsUrl,
            target: "_blank",
            topOffset: 0,
            visible: true,
          },
        ],
      }),
      tabs: [formTab],
    };
    const cvBytes = Buffer.from("%PDF-1.4 out-of-band cv");
    const recordSendOutcome = vi.fn<
      NonNullable<ApplyAgentConfig["recordSendOutcome"]>
    >((decision) =>
      Promise.resolve({
        recorded: true,
        sendCallId: decision.sendCallId,
        ...(decision.sendCallId === "prior_out_of_band"
          ? { priorAttempt: true }
          : {}),
        content: "Recorded confirmed.",
      }),
    );
    const input = config(source, { recordSendOutcome });
    input.authority.mode = "autonomous_submit";
    input.application.startingUrl = boardUrl;
    input.sources.documents = [
      {
        id: "doc_oob",
        fileName: "oob-cv.pdf",
        label: "OOB CV",
        kind: "resume",
        mimeType: "application/pdf",
        loadBytes: () => Promise.resolve(cvBytes),
      },
    ];
    input.hands.openTab = () => {
      Object.assign(source, {
        url: atsUrl,
        controls: [
          {
            ...nameControl(),
            index: 0,
            id: "oob-name",
            name: "oobName",
            label: "Full Name",
            value: "",
          },
          {
            ...nameControl(),
            index: 1,
            id: "oob-cv",
            name: "oobCv",
            inputType: "file",
            label: "Resume",
            value: "",
            upload: { described: "", nearby: "", shown: false, inputFiles: [] },
          },
        ],
        tabs: [
          { ...formTab, active: false },
          {
            id: "tab1",
            url: atsUrl,
            title: "ATS",
            active: true,
            primary: false,
          },
        ],
      });
      return Promise.resolve({ ok: true as const, url: atsUrl });
    };
    input.hands.uploadFile = (_ref, uploaded) => {
      const fileControl = source.controls[1];
      fileControl.value = uploaded.name;
      fileControl.upload = {
        described: uploaded.name,
        nearby: uploaded.name,
        shown: true,
        fileName: uploaded.name,
        selectedFileName: uploaded.name,
        inputFiles: [{ name: uploaded.name, size: uploaded.bytes.length }],
        network: "accepted",
      };
      return Promise.resolve({ ok: true, observedValue: uploaded.name });
    };
    input.hands.closeAuxiliaryTabs = () => {
      Object.assign(source, { url: boardUrl, controls: [], tabs: [formTab] });
      return Promise.resolve();
    };
    const result = await runApplyAgent(
      input,
      model([
        { name: "open_tab", args: { url: atsUrl } },
        { name: "type", args: { ref: "c0", text: "Alex OOB" } },
        { name: "upload", args: { ref: "c1", documentId: "doc_oob" } },
        {
          name: "record_send_outcome",
          args: {
            sendCallId: "oob_live_send",
            outcome: "confirmed",
            evidence: "Thanks shown.",
          },
        },
        { name: "finish", args: { reason: "Done." } },
      ]),
    );
    expect(result.outcome).toBe("submitted");
    const oobCall = recordSendOutcome.mock.calls[0]?.[0];
    expect(oobCall?.sendCallId).toBe("oob_live_send");
    expect(oobCall?.prePressSnapshot?.observation.pageUrl).toBe(atsUrl);
    expect(
      oobCall?.prePressSnapshot?.review.reviewAttachments?.map(
        (entry) => entry.fileName,
      ),
    ).toEqual(["oob-cv.pdf"]);

    // Same setup but service responds priorAttempt: true -> active aux snapshot is NOT bound.
    Object.assign(source, {
      url: boardUrl,
      controls: [],
      links: [
        {
          index: 0,
          label: "Apply",
          href: atsUrl,
          target: "_blank",
          topOffset: 0,
          visible: true,
        },
      ],
      tabs: [formTab],
    });
    const priorResult = await runApplyAgent(
      input,
      model([
        { name: "open_tab", args: { url: atsUrl } },
        { name: "type", args: { ref: "c0", text: "Alex Draft" } },
        {
          name: "record_send_outcome",
          args: {
            sendCallId: "prior_out_of_band",
            outcome: "confirmed",
            evidence: "Older send confirmed.",
          },
        },
        { name: "finish", args: { reason: "Done." } },
      ]),
    );
    expect(priorResult.outcome).toBe("submitted");
    expect(priorResult.finalUrl).toBe(boardUrl);
    expect(priorResult.reviewFilled).toEqual([]);
  }

  // 2) Button-only review step (hasMatchingField=false) excludes cross-origin sibling iframe upload.
  {
    const formUrl = "https://ats.buttononly.test/apply/review";
    const iframeOrigin = "https://widget.other-origin.test";
    const cvBytes = Buffer.from("%PDF-1.4 iframe cv");
    const source = page({
      url: formUrl,
      controls: [
        {
          ...nameControl(),
          index: 0,
          id: "widget-file",
          name: "widgetFile",
          inputType: "file",
          label: "Widget Upload",
          value: "",
          frame: {
            origin: iframeOrigin,
            pathname: "/embed",
          },
          upload: { described: "", nearby: "", shown: false, inputFiles: [] },
        },
      ],
      actions: [
        {
          index: 0,
          label: "Final Submit",
          visible: true,
          disabled: false,
          formIndex: 0,
        },
      ],
    });
    const submitApplication = vi.fn<
      NonNullable<ApplyAgentConfig["submitApplication"]>
    >(() =>
      Promise.resolve({
        outcome: "submitted" as const,
        sendCallId: "btn-only-send",
        content: "Send ledger: submitted.",
      }),
    );
    const input = config(source, { submitApplication });
    input.authority.mode = "autonomous_submit";
    input.application.startingUrl = formUrl;
    input.sources.documents = [
      {
        id: "doc_widget",
        fileName: "widget.pdf",
        label: "Widget PDF",
        kind: "resume",
        mimeType: "application/pdf",
        loadBytes: () => Promise.resolve(cvBytes),
      },
    ];
    input.hands.uploadFile = (_ref, uploaded) => {
      const c = source.controls[0];
      c.value = uploaded.name;
      c.upload = {
        described: uploaded.name,
        nearby: uploaded.name,
        shown: true,
        fileName: uploaded.name,
        selectedFileName: uploaded.name,
        inputFiles: [{ name: uploaded.name, size: uploaded.bytes.length }],
        network: "accepted",
      };
      return Promise.resolve({ ok: true, observedValue: uploaded.name });
    };
    const result = await runApplyAgent(
      input,
      model([
        { name: "upload", args: { ref: "c0", documentId: "doc_widget" } },
        {
          name: "submit_application",
          id: "btn-only-send",
          args: { ref: "a0" },
        },
        { name: "finish", args: { reason: "Submitted." } },
      ]),
    );
    expect(result.outcome).toBe("submitted");
    expect(result.reviewAttachments).toEqual([]);
  }

  // 3) Private mailbox tab redirected to an unrecognized host never leaks that host via safeSendReportPageUrl.
  {
    const employerUrl = "https://careers.shield.test/role/9";
    const gmailUrl = "https://mail.google.com/mail/u/0/#inbox";
    const redirectedWebmail = "https://sso-mail.private.test/sent/secret-42";
    const formTab = {
      id: "form",
      url: employerUrl,
      title: "Employer",
      active: true,
      primary: true,
    };
    const source = {
      ...page({
        url: employerUrl,
        controls: [],
        actions: [],
      }),
      tabs: [formTab],
    };
    const submitApplication = vi.fn<
      NonNullable<ApplyAgentConfig["submitApplication"]>
    >(() =>
      Promise.resolve({
        outcome: "outcome_uncertain" as const,
        sendCallId: "redirected-mail-send",
        content: "Send ledger: outcome_uncertain.",
      }),
    );
    const recordSendOutcome = vi.fn<
      NonNullable<ApplyAgentConfig["recordSendOutcome"]>
    >(() =>
      Promise.resolve({
        recorded: true,
        sendCallId: "redirected-mail-send",
        content: "Recorded confirmed.",
      }),
    );
    const input = config(source, { submitApplication, recordSendOutcome });
    input.authority.mode = "autonomous_submit";
    input.application.startingUrl = employerUrl;
    input.hands.openTab = () => {
      Object.assign(source, {
        url: gmailUrl,
        controls: [],
        actions: [{ index: 0, label: "Send", visible: true, disabled: false }],
        tabs: [
          { ...formTab, active: false },
          {
            id: "tab1",
            url: gmailUrl,
            title: "Inbox",
            active: true,
            primary: false,
          },
        ],
      });
      return Promise.resolve({ ok: true as const, url: gmailUrl });
    };
    input.hands.navigate = () => {
      Object.assign(source, {
        url: redirectedWebmail,
        tabs: [
          { ...formTab, active: false },
          {
            id: "tab1",
            url: redirectedWebmail,
            title: "Sent",
            active: true,
            primary: false,
          },
        ],
      });
      return Promise.resolve({ ok: true as const, url: redirectedWebmail });
    };
    input.hands.closeAuxiliaryTabs = () => {
      Object.assign(source, {
        url: employerUrl,
        controls: [],
        tabs: [formTab],
      });
      return Promise.resolve();
    };
    const result = await runApplyAgent(
      input,
      model([
        { name: "open_tab", args: { url: gmailUrl } },
        { name: "navigate", args: { url: redirectedWebmail } },
        {
          name: "submit_application",
          id: "redirected-mail-send",
          args: { ref: "a0" },
        },
        {
          name: "finish",
          args: {
            reason: "Sent.",
            sendOutcome: {
              sendCallId: "redirected-mail-send",
              outcome: "confirmed",
              evidence: "Message sent.",
            },
          },
        },
      ]),
    );
    expect(result.outcome).toBe("submitted");
    expect(recordSendOutcome).toHaveBeenCalledWith(
      expect.objectContaining({
        sendCallId: "redirected-mail-send",
        pageUrl: employerUrl,
      }),
    );
  }
});

test("finish.sendOutcome confirmation runs before closeAuxiliaryTabs (surviving Stop during tab cleanup) and out-of-band aux confirmation excludes cross-origin iframe uploads", async () => {
  // 1) Confirmed finish.sendOutcome calls recordSendOutcome BEFORE closeAuxiliaryTabs,
  // so Stop/abort during auxiliary-tab cleanup cannot prevent confirmation persistence.
  {
    const boardUrl = "https://board.preclose.test/jobs/1";
    const atsUrl = "https://ats.preclose.test/roles/1";
    const formTab = {
      id: "form",
      url: boardUrl,
      title: "Board",
      active: true,
      primary: true,
    };
    const source = {
      ...page({
        url: boardUrl,
        controls: [],
        links: [
          {
            index: 0,
            label: "Apply",
            href: atsUrl,
            target: "_blank",
            topOffset: 0,
            visible: true,
          },
        ],
      }),
      tabs: [formTab],
    };
    const cvBytes = Buffer.from("%PDF-1.4 preclose cv");
    const events: string[] = [];
    const controller = new AbortController();
    const recordSendOutcome = vi.fn<
      NonNullable<ApplyAgentConfig["recordSendOutcome"]>
    >((decision) => {
      events.push("recordSendOutcome");
      return Promise.resolve({
        recorded: true,
        sendCallId: decision.sendCallId,
        content: "Recorded confirmed.",
      });
    });
    const input = config(source, { recordSendOutcome });
    input.authority.mode = "autonomous_submit";
    input.application.startingUrl = boardUrl;
    input.signal = controller.signal;
    input.sources.documents = [
      {
        id: "doc_preclose",
        fileName: "preclose-cv.pdf",
        label: "Preclose CV",
        kind: "resume",
        mimeType: "application/pdf",
        loadBytes: () => Promise.resolve(cvBytes),
      },
    ];
    input.hands.openTab = () => {
      Object.assign(source, {
        url: atsUrl,
        controls: [
          {
            ...nameControl(),
            index: 0,
            id: "preclose-name",
            name: "precloseName",
            label: "Full Name",
            value: "",
          },
          {
            ...nameControl(),
            index: 1,
            id: "preclose-cv",
            name: "precloseCv",
            inputType: "file",
            label: "Resume",
            value: "",
            upload: { described: "", nearby: "", shown: false, inputFiles: [] },
          },
        ],
        tabs: [
          { ...formTab, active: false },
          {
            id: "tab1",
            url: atsUrl,
            title: "ATS",
            active: true,
            primary: false,
          },
        ],
      });
      return Promise.resolve({ ok: true as const, url: atsUrl });
    };
    input.hands.uploadFile = (_ref, uploaded) => {
      const fileControl = source.controls[1];
      fileControl.value = uploaded.name;
      fileControl.upload = {
        described: uploaded.name,
        nearby: uploaded.name,
        shown: true,
        fileName: uploaded.name,
        selectedFileName: uploaded.name,
        inputFiles: [{ name: uploaded.name, size: uploaded.bytes.length }],
        network: "accepted",
      };
      return Promise.resolve({ ok: true, observedValue: uploaded.name });
    };
    input.hands.closeAuxiliaryTabs = () => {
      events.push("closeAuxiliaryTabs");
      const abortError = new DOMException(
        "Stopped during cleanup",
        "AbortError",
      );
      controller.abort(abortError);
      return Promise.reject(abortError);
    };

    const interrupted = await runApplyAgent(
      input,
      model([
        { name: "open_tab", args: { url: atsUrl } },
        { name: "type", args: { ref: "c0", text: "Alex Preclose" } },
        { name: "upload", args: { ref: "c1", documentId: "doc_preclose" } },
        {
          name: "finish",
          args: {
            reason: "Submitted on employer ATS.",
            sendOutcome: {
              sendCallId: "oob-finish-preclose",
              outcome: "confirmed",
              evidence: "Confirmation shown.",
            },
          },
        },
      ]),
    );
    expect(interrupted.outcome).toBe("interrupted");
    expect(events[0]).toBe("recordSendOutcome");
    expect(events.slice(1)).toContain("closeAuxiliaryTabs");
    const reportCall = recordSendOutcome.mock.calls[0]?.[0];
    expect(reportCall?.outcome).toBe("confirmed");
    expect(reportCall?.pageUrl).toBe(atsUrl);
    expect(
      reportCall?.prePressSnapshot?.review.reviewFilled?.map(
        ({ label, answer }) => [label, answer.value],
      ),
    ).toEqual([["Full Name", "Alex Preclose"]]);
    expect(
      reportCall?.prePressSnapshot?.review.reviewAttachments?.map(
        (entry) => entry.fileName,
      ),
    ).toEqual(["preclose-cv.pdf"]);
  }

  // 2) Out-of-band aux confirmation excludes cross-origin sibling iframe uploads
  // while retaining the main-frame employer ATS upload.
  {
    const boardUrl = "https://board.iframe-oob.test/jobs/2";
    const atsUrl = "https://ats.iframe-oob.test/roles/2";
    const iframeOrigin = "https://widget.thirdparty.test";
    const formTab = {
      id: "form",
      url: boardUrl,
      title: "Board",
      active: true,
      primary: true,
    };
    const source = {
      ...page({
        url: boardUrl,
        controls: [],
        links: [
          {
            index: 0,
            label: "Apply",
            href: atsUrl,
            target: "_blank",
            topOffset: 0,
            visible: true,
          },
        ],
      }),
      tabs: [formTab],
    };
    const mainBytes = Buffer.from("%PDF-1.4 main ats cv");
    const iframeBytes = Buffer.from("%PDF-1.4 cross-origin widget cv");
    const recordSendOutcome = vi.fn<
      NonNullable<ApplyAgentConfig["recordSendOutcome"]>
    >((decision) =>
      Promise.resolve({
        recorded: true,
        sendCallId: decision.sendCallId,
        content: "Recorded confirmed.",
      }),
    );
    const input = config(source, { recordSendOutcome });
    input.authority.mode = "autonomous_submit";
    input.application.startingUrl = boardUrl;
    input.sources.documents = [
      {
        id: "doc_main_ats",
        fileName: "main-ats.pdf",
        label: "Main ATS CV",
        kind: "resume",
        mimeType: "application/pdf",
        loadBytes: () => Promise.resolve(mainBytes),
      },
      {
        id: "doc_iframe_widget",
        fileName: "iframe-widget.pdf",
        label: "Iframe Widget File",
        kind: "resume",
        mimeType: "application/pdf",
        loadBytes: () => Promise.resolve(iframeBytes),
      },
      {
        id: "doc_iframe_dropzone",
        fileName: "iframe-dropzone.pdf",
        label: "Iframe Dropzone File",
        kind: "resume",
        mimeType: "application/pdf",
        loadBytes: () => Promise.resolve(iframeBytes),
      },
    ];
    input.hands.openTab = () => {
      Object.assign(source, {
        url: atsUrl,
        clickables: [
          {
            index: 0,
            label: "Dropzone Upload",
            role: "button",
            tagName: "div",
            visible: true,
            disabled: false,
            frame: {
              origin: iframeOrigin,
              pathname: "/dropzone",
            },
          },
        ],
        controls: [
          {
            ...nameControl(),
            index: 0,
            id: "main-name",
            name: "mainName",
            label: "Full Name",
            value: "",
          },
          {
            ...nameControl(),
            index: 1,
            id: "main-cv",
            name: "mainCv",
            inputType: "file",
            label: "Main Resume",
            value: "",
            upload: { described: "", nearby: "", shown: false, inputFiles: [] },
          },
          {
            ...nameControl(),
            index: 2,
            id: "iframe-cv",
            name: "iframeCv",
            inputType: "file",
            label: "Widget Upload",
            value: "",
            frame: {
              origin: iframeOrigin,
              pathname: "/widget",
            },
            visibility: {
              x: 0,
              y: 0,
              width: 10,
              height: 10,
              viewportWidth: 800,
              viewportHeight: 600,
              inViewport: true,
              offCanvas: false,
              zeroSize: false,
              ariaHidden: true,
              cssHidden: false,
            },
            upload: { described: "", nearby: "", shown: false, inputFiles: [] },
          },
        ],
        tabs: [
          { ...formTab, active: false },
          {
            id: "tab1",
            url: atsUrl,
            title: "ATS",
            active: true,
            primary: false,
          },
        ],
      });
      return Promise.resolve({ ok: true as const, url: atsUrl });
    };
    input.hands.uploadFile = (ref, uploaded) => {
      if (ref === "e0") {
        // Expose visible filename evidence on the page so the dropzone upload
        // enters reviewAttachments and genuinely exercises the iframe origin filter.
        source.bodyText = `${source.bodyText} Attached ${uploaded.name}`;
        if (source.clickables?.[0]) {
          source.clickables[0].label = `Dropzone Upload (${uploaded.name})`;
        }
        return Promise.resolve({ ok: true, observedValue: uploaded.name });
      }
      const idx = ref === "c1" ? 1 : 2;
      const c = source.controls[idx];
      c.value = uploaded.name;
      c.upload = {
        described: uploaded.name,
        nearby: uploaded.name,
        shown: true,
        fileName: uploaded.name,
        selectedFileName: uploaded.name,
        inputFiles: [{ name: uploaded.name, size: uploaded.bytes.length }],
        network: "accepted",
      };
      return Promise.resolve({ ok: true, observedValue: uploaded.name });
    };
    input.hands.closeAuxiliaryTabs = () => {
      Object.assign(source, {
        url: boardUrl,
        controls: [],
        clickables: [],
        tabs: [formTab],
      });
      return Promise.resolve();
    };
    const result = await runApplyAgent(
      input,
      model([
        { name: "open_tab", args: { url: atsUrl } },
        { name: "type", args: { ref: "c0", text: "Alex MainFrame" } },
        { name: "upload", args: { ref: "c1", documentId: "doc_main_ats" } },
        {
          name: "upload",
          args: { ref: "c2", documentId: "doc_iframe_widget" },
        },
        {
          name: "upload",
          args: { ref: "e0", documentId: "doc_iframe_dropzone" },
        },
        {
          name: "record_send_outcome",
          args: {
            sendCallId: "oob-iframe-filter",
            outcome: "confirmed",
            evidence: "Employer confirmation shown.",
          },
        },
        { name: "finish", args: { reason: "Done." } },
      ]),
    );
    expect(result.outcome).toBe("submitted");
    const oobCall = recordSendOutcome.mock.calls[0]?.[0];
    expect(
      oobCall?.prePressSnapshot?.review.reviewAttachments?.map(
        (entry) => entry.fileName,
      ),
    ).toEqual(["main-ats.pdf"]);
    expect(result.reviewAttachments?.map((entry) => entry.fileName)).toEqual([
      "main-ats.pdf",
    ]);
  }
});

test("surfaces failed visual CAPTCHA attempt history across screenshot and pointer turns so the model can hand off without looping or code vetoes", async () => {
  const formUrl =
    "https://careers.example.test/apply/abc123/fullstack-engineer?source=board";
  const checkboxFrame = {
    id: "frame1",
    name: "a-recaptcha",
    origin: "https://www.google.com",
    bounds: { x: 100, y: 480, width: 304, height: 78 },
  };
  const challengeFrame = {
    id: "frame2",
    name: "c-recaptcha",
    origin: "https://www.google.com",
    bounds: { x: 140, y: 120, width: 400, height: 580 },
  };
  let showChallengeGrid = false;
  let verifyAttempted = false;
  const source = page({
    url: formUrl,
    title: "Apply - Example Corp",
    bodyText: "Apply for Fullstack Engineer\nHuman Check",
    controls: [
      {
        ...nameControl(),
        index: 0,
        id: "first-name",
        name: "firstName",
        label: "First Name",
        value: "Alex",
      },
      {
        ...nameControl(),
        index: 1,
        tagName: "textarea",
        inputType: "textarea",
        id: "g-recaptcha-response",
        name: "g-recaptcha-response",
        label: "Site verification response",
        visible: false,
        required: false,
        value: "",
      },
    ],
  });
  const input = config(source);
  input.authority.mode = "autonomous_submit";
  input.application.startingUrl = formUrl;
  input.hands.screenshot = vi.fn((frame?: string) =>
    Promise.resolve({
      label: frame ? `Current frame ${frame}` : "Current page",
      dataUrl: "data:image/png;base64,AA==",
      bounds: { x: 0, y: 0, width: 1280, height: 800 },
      viewport: { width: 1280, height: 800 },
      frames: showChallengeGrid
        ? [checkboxFrame, challengeFrame]
        : [checkboxFrame],
    }),
  );
  input.hands.pointer = vi.fn<
    NonNullable<ApplyAgentConfig["hands"]["pointer"]>
  >((pointerInput) => {
    if (!showChallengeGrid) {
      showChallengeGrid = true;
      return Promise.resolve({
        ok: true as const,
        observedValue: pointerInput.action,
        clickFacts: {
          pageBefore: {
            origin: "https://careers.example.test",
            safePath: "/apply/abc123/fullstack-engineer",
          },
          pageAfter: {
            origin: "https://careers.example.test",
            safePath: "/apply/abc123/fullstack-engineer",
          },
          urlChanged: false,
          requestsAfterClick: [
            {
              method: "POST",
              host: "www.google.com",
              path: "/recaptcha/api2/reload",
              status: 200,
              failure: null,
              finalSubmit: false,
            },
            {
              method: "GET",
              host: "www.google.com",
              path: "/recaptcha/api2/payload",
              status: 200,
              failure: null,
              finalSubmit: false,
            },
          ],
        },
      });
    }
    verifyAttempted = true;
    source.validationErrors = [
      "Verification expired. Check the checkbox again.",
    ];
    return Promise.resolve({
      ok: true as const,
      observedValue: pointerInput.action,
      clickFacts: {
        pageBefore: {
          origin: "https://careers.example.test",
          safePath: "/apply/abc123/fullstack-engineer",
        },
        pageAfter: {
          origin: "https://careers.example.test",
          safePath: "/apply/abc123/fullstack-engineer",
        },
        urlChanged: false,
        requestsAfterClick: [
          {
            method: "POST",
            host: "www.google.com",
            path: "/recaptcha/api2/userverify",
            status: 200,
            failure: null,
            finalSubmit: false,
          },
          {
            method: "POST",
            host: "www.google.com",
            path: "/recaptcha/api2/reload",
            status: 200,
            failure: null,
            finalSubmit: false,
          },
          {
            method: "GET",
            host: "www.google.com",
            path: "/recaptcha/api2/payload",
            status: 200,
            failure: null,
            finalSubmit: false,
          },
        ],
      },
    });
  });

  const client = model([
    { name: "screenshot", args: {} },
    { name: "pointer", args: { action: "click", x: 130, y: 510 } },
    { name: "screenshot", args: { frame: "frame2" } },
    { name: "pointer", args: { action: "click", x: 460, y: 640 } },
    { name: "screenshot", args: { frame: "frame2" } },
    {
      name: "finish",
      args: {
        reason:
          "Filled the form; the visual reCAPTCHA reloaded and expired after a real attempt.",
        needsPerson: true,
        forPerson: [
          {
            onPage: "captcha",
            instructions:
              "Complete the reCAPTCHA on the open form in Nestor's browser, then press Check again.",
          },
        ],
      },
    },
  ]);

  const result = await runApplyAgent(input, client);
  expect(verifyAttempted).toBe(true);
  expect(result.finalUrl).toBe(formUrl);
  expect(result.pauses).toHaveLength(1);
  expect(result.pauses[0]?.blocker?.code).toBe("security_challenge");

  const finalTurnMessages = vi
    .mocked(client.chatWithTools)
    .mock.calls.at(-1)?.[0];
  const finalScreenshotMessage =
    [...(finalTurnMessages ?? [])]
      .reverse()
      .find((m) => m.role === "tool")
      ?.content?.toString() ?? "";
  expect(finalScreenshotMessage).toContain(
    "Challenge / CAPTCHA attempt history on this screen (data):",
  );
  const historyMatch = finalScreenshotMessage.match(
    /Challenge \/ CAPTCHA attempt history on this screen \(data\): (\{[^\n]+\})/u,
  );
  const historyJson = historyMatch?.[1];
  expect(historyJson).toBeTruthy();
  const history = JSON.parse(historyJson!) as Record<string, unknown>;
  expect(history).toMatchObject({
    url: formUrl,
    pointerActions: 2,
    verifySubmissions: 1,
    puzzlesLoaded: 2,
    challengeReloads: 1,
    screenshotsAfterAttempt: 2,
    challengeStillPresent: true,
    visibleChallengeFrames: [
      "frame1 (https://www.google.com, 304x78)",
      "frame2 (https://www.google.com, 400x580)",
    ],
    pageSignals: [
      "Verification expired. Check the checkbox again.",
      "Human Check",
    ],
  });
});

test("main-tab post-submit cleared/redirected forms retain verified reviewAttachments without bogus invalidations, and out-of-band main-tab click submits preserve pre-click attachments", async () => {
  const cvBytes = new TextEncoder().encode("%PDF-1.4\nmain-tab-cv");
  const cvSha = createHash("sha256").update(cvBytes).digest("hex");
  const portfolioBytes = new TextEncoder().encode("%PDF-1.4\nportfolio");

  // Subcase 1: Main-tab form clears BOTH file inputs in place on submit.
  {
    const formUrl = "https://careers.cleared-form.example/careers/";
    const cvControl: RawApplyControl = {
      ...nameControl(),
      index: 0,
      id: "cv-input",
      name: "cv",
      inputType: "file",
      label: "CV",
      value: "",
      upload: { described: "", nearby: "", shown: false, inputFiles: [] },
    };
    const portfolioControl: RawApplyControl = {
      ...nameControl(),
      index: 1,
      id: "portfolio-input",
      name: "supporting",
      inputType: "file",
      label: "Supporting documents (optional)",
      value: "",
      upload: { described: "", nearby: "", shown: false, inputFiles: [] },
    };
    const source = page({
      url: formUrl,
      controls: [cvControl, portfolioControl],
      actions: [{ index: 0, label: "Submit", visible: true, disabled: false }],
    });
    const savedProgress: ApplicationAttemptProgress[] = [];
    const submitApplication = vi.fn<
      NonNullable<ApplyAgentConfig["submitApplication"]>
    >(() => {
      // Simulate SPA clearing the form in-place on HTTP 201!
      cvControl.value = "";
      cvControl.upload = {
        described: "",
        nearby: "",
        shown: false,
        inputFiles: [],
      };
      portfolioControl.value = "";
      portfolioControl.upload = {
        described: "",
        nearby: "",
        shown: false,
        inputFiles: [],
      };
      source.bodyText = "Application received. Thank you!";
      return Promise.resolve({
        outcome: "outcome_uncertain" as const,
        sendCallId: "send-main-clear",
        content: "Send ledger: sendCallId=send-main-clear, outcome_uncertain.",
      });
    });
    const recordSendOutcome = vi.fn<
      NonNullable<ApplyAgentConfig["recordSendOutcome"]>
    >(() => Promise.resolve({ recorded: true, content: "Recorded." }));
    const input = config(source, {
      submitApplication,
      recordSendOutcome,
      saveAttemptProgress: (progress) => savedProgress.push(progress),
    });
    input.authority.mode = "autonomous_submit";
    input.application.startingUrl = formUrl;
    input.sources.documents = [
      {
        id: "document_resume_main_clear",
        fileName: "alex-resume.pdf",
        label: "Your CV",
        kind: "resume",
        mimeType: "application/pdf",
        loadBytes: () => Promise.resolve(cvBytes),
      },
      {
        id: "document_asset_portfolio",
        fileName: "alex-portfolio.pdf",
        label: "Portfolio",
        kind: "other",
        mimeType: "application/pdf",
        loadBytes: () => Promise.resolve(portfolioBytes),
      },
    ];
    input.hands.uploadFile = (ref, uploaded) => {
      const target = ref === "c0" ? cvControl : portfolioControl;
      target.value = uploaded.name;
      target.upload = {
        described: uploaded.name,
        nearby: uploaded.name,
        shown: true,
        fileName: uploaded.name,
        selectedFileName: uploaded.name,
        inputFiles: [{ name: uploaded.name, size: uploaded.bytes.length }],
        network: "accepted",
      };
      return Promise.resolve({ ok: true, observedValue: uploaded.name });
    };

    const result = await runApplyAgent(
      input,
      model([
        {
          name: "upload",
          args: { ref: "c0", documentId: "document_resume_main_clear" },
        },
        {
          name: "upload",
          args: { ref: "c1", documentId: "document_asset_portfolio" },
        },
        {
          name: "submit_application",
          id: "send-main-clear",
          args: { ref: "a0" },
        },
        {
          name: "record_send_outcome",
          args: {
            sendCallId: "send-main-clear",
            outcome: "confirmed",
            evidence: "Application received. Thank you!",
          },
        },
        done,
      ]),
    );

    expect(result.outcome).toBe("submitted");
    expect(result.reviewAttachments).toEqual([
      expect.objectContaining({
        documentId: "document_resume_main_clear",
        fileName: "alex-resume.pdf",
        savedSha256: cvSha,
        controlLabel: "CV",
      }),
      expect.objectContaining({
        documentId: "document_asset_portfolio",
        fileName: "alex-portfolio.pdf",
        controlLabel: "Supporting documents (optional)",
      }),
    ]);
    // Post-submit form clear must NOT record bogus `removed` invalidations.
    expect(
      savedProgress.flatMap((entry) => entry.invalidatedUploadReceipts ?? []),
    ).toEqual([]);
  }

  // Subcase 2: Main-tab submit redirects and post-redirect observation reports
  // `network: "rejected"` with unmounted file input (enterprise ATS pattern).
  {
    const formUrl = "https://careers.enterprise.example/careers";
    const confirmedUrl =
      "https://careers.enterprise.example/portalcareer?isRedirectToAppSent=true";
    const cvControl: RawApplyControl = {
      ...nameControl(),
      index: 0,
      id: "sf-cv",
      name: "resume",
      inputType: "file",
      label: "Upload from Device",
      value: "",
      visibility: {
        x: 0,
        y: 0,
        width: 100,
        height: 24,
        viewportWidth: 1280,
        viewportHeight: 800,
        inViewport: true,
        offCanvas: false,
        cssHidden: false,
        ariaHidden: true,
        zeroSize: false,
      },
      scopeKey: "apply-form",
      formIndex: 0,
      upload: { described: "", nearby: "", shown: false, inputFiles: [] },
    };
    const nameField: RawApplyControl = {
      ...nameControl(),
      index: 1,
      id: "sf-name",
      name: "firstName",
      label: "First Name",
      value: "",
      scopeKey: "apply-form",
      formIndex: 0,
    };
    const source = page({
      url: formUrl,
      controls: [cvControl, nameField],
      actions: [
        {
          index: 0,
          label: "Apply",
          visible: true,
          disabled: false,
          scopeKey: "apply-form",
          formIndex: 0,
        },
      ],
    });
    const savedProgress: ApplicationAttemptProgress[] = [];
    const submitApplication = vi.fn<
      NonNullable<ApplyAgentConfig["submitApplication"]>
    >(() => {
      source.url = confirmedUrl;
      source.controls = [];
      source.actions = [];
      source.uploads = [{ fileName: "alex-resume.pdf", network: "rejected" }];
      source.bodyText = "Your application has been submitted.";
      return Promise.resolve({
        outcome: "outcome_uncertain" as const,
        sendCallId: "send-sf-redirect",
        content: "Send ledger: sendCallId=send-sf-redirect, outcome_uncertain.",
      });
    });
    const recordSendOutcome = vi.fn<
      NonNullable<ApplyAgentConfig["recordSendOutcome"]>
    >(() => Promise.resolve({ recorded: true, content: "Recorded." }));
    const input = config(source, {
      submitApplication,
      recordSendOutcome,
      saveAttemptProgress: (progress) => savedProgress.push(progress),
    });
    input.authority.mode = "autonomous_submit";
    input.application.startingUrl = formUrl;
    input.sources.documents = [
      {
        id: "document_resume_sf",
        fileName: "alex-resume.pdf",
        label: "Your CV",
        kind: "resume",
        mimeType: "application/pdf",
        loadBytes: () => Promise.resolve(cvBytes),
      },
    ];
    input.hands.uploadFile = (_ref, uploaded) => {
      cvControl.value = uploaded.name;
      cvControl.upload = {
        described: uploaded.name,
        nearby: uploaded.name,
        shown: true,
        fileName: uploaded.name,
        selectedFileName: uploaded.name,
        inputFiles: [{ name: uploaded.name, size: uploaded.bytes.length }],
        network: "accepted",
      };
      return Promise.resolve({ ok: true, observedValue: uploaded.name });
    };

    const result = await runApplyAgent(
      input,
      model([
        { name: "type", args: { ref: "c1", text: "Alex" } },
        {
          name: "upload",
          args: { ref: "c0", documentId: "document_resume_sf" },
        },
        {
          name: "submit_application",
          id: "send-sf-redirect",
          args: { ref: "a0" },
        },
        {
          name: "record_send_outcome",
          args: {
            sendCallId: "send-sf-redirect",
            outcome: "confirmed",
            evidence: "Your application has been submitted.",
          },
        },
        done,
      ]),
    );

    expect(result.outcome).toBe("submitted");
    // aria-hidden file input inside scoped form MUST stay in prePressSnapshot & result!
    expect(
      submitApplication.mock.calls[0]?.[1]?.review.reviewAttachments,
    ).toEqual([
      expect.objectContaining({
        fileName: "alex-resume.pdf",
        savedSha256: cvSha,
        controlLabel: "Upload from Device",
      }),
    ]);
    expect(result.reviewAttachments).toEqual([
      expect.objectContaining({
        fileName: "alex-resume.pdf",
        savedSha256: cvSha,
        controlLabel: "Upload from Device",
      }),
    ]);
    expect(
      savedProgress.flatMap((entry) => entry.invalidatedUploadReceipts ?? []),
    ).toEqual([]);
  }

  // Subcase 3: Out-of-band main-tab `click` submits and clears form before `record_send_outcome("confirmed")`.
  {
    const formUrl = "https://careers.oob.example/apply";
    const cvControl: RawApplyControl = {
      ...nameControl(),
      index: 0,
      id: "oob-cv",
      name: "resume",
      inputType: "file",
      label: "Resume",
      value: "",
      upload: { described: "", nearby: "", shown: false, inputFiles: [] },
    };
    const source = page({
      url: formUrl,
      controls: [
        cvControl,
        {
          ...nameControl(),
          index: 1,
          id: "oob-name",
          name: "name",
          label: "Full Name",
          value: "",
        },
      ],
      actions: [
        { index: 0, label: "Complete", visible: true, disabled: false },
      ],
    });
    const recordSendOutcome = vi.fn<
      NonNullable<ApplyAgentConfig["recordSendOutcome"]>
    >((decision) =>
      Promise.resolve({
        recorded: true,
        sendCallId: decision.sendCallId,
        content: "Recorded.",
      }),
    );
    const input = config(source, { recordSendOutcome });
    input.authority.mode = "autonomous_submit";
    input.application.startingUrl = formUrl;
    input.sources.documents = [
      {
        id: "document_resume_oob",
        fileName: "alex-resume.pdf",
        label: "Your CV",
        kind: "resume",
        mimeType: "application/pdf",
        loadBytes: () => Promise.resolve(cvBytes),
      },
    ];
    input.hands.uploadFile = (_ref, uploaded) => {
      cvControl.value = uploaded.name;
      cvControl.upload = {
        described: uploaded.name,
        nearby: uploaded.name,
        shown: true,
        fileName: uploaded.name,
        selectedFileName: uploaded.name,
        inputFiles: [{ name: uploaded.name, size: uploaded.bytes.length }],
        network: "accepted",
      };
      return Promise.resolve({ ok: true, observedValue: uploaded.name });
    };
    input.hands.clickElement = () => {
      // Clicking submits out-of-band and clears the form immediately.
      cvControl.value = "";
      cvControl.upload = {
        described: "",
        nearby: "",
        shown: false,
        inputFiles: [],
      };
      source.controls[1].value = "";
      source.bodyText = "Submitted!";
      return Promise.resolve({ ok: true, observedValue: "Complete" });
    };

    const result = await runApplyAgent(
      input,
      model([
        { name: "type", args: { ref: "c1", text: "Alex Synthetic" } },
        {
          name: "upload",
          args: { ref: "c0", documentId: "document_resume_oob" },
        },
        { name: "click", args: { ref: "a0" } },
        {
          name: "record_send_outcome",
          args: {
            sendCallId: "oob-main-click",
            outcome: "confirmed",
            evidence: "Submitted!",
          },
        },
        done,
      ]),
    );

    expect(result.outcome).toBe("submitted");
    expect(
      recordSendOutcome.mock.calls[0]?.[0]?.prePressSnapshot?.review
        .reviewAttachments,
    ).toEqual([
      expect.objectContaining({
        fileName: "alex-resume.pdf",
        savedSha256: cvSha,
        controlLabel: "Resume",
      }),
    ]);
    expect(result.reviewAttachments).toEqual([
      expect.objectContaining({
        fileName: "alex-resume.pdf",
        savedSha256: cvSha,
        controlLabel: "Resume",
      }),
    ]);
  }
});

test("unlinked employer ATS opened via open_tab after an origin paywall captures aux URL, filled answers, and native CV (both submit_application and out-of-band click+redirect)", async () => {
  const paywallUrl =
    "https://board.paywall.example/onboarding/step_3?context=paywall&plan=pro";
  const employerAtsUrl = "https://ats.employer.example/acme/jobs/4324604007";
  const confirmationUrl =
    "https://ats.employer.example/acme/jobs/4324604007/confirmation";
  const cvBytes = new TextEncoder().encode("%PDF-1.4\naux-employer-cv");
  const cvSha = createHash("sha256").update(cvBytes).digest("hex");

  for (const mode of ["submit_application", "oob_click_and_close"] as const) {
    const formTab = {
      id: "form",
      url: paywallUrl,
      title: "Upgrade to Pro",
      active: true,
      primary: true,
    };
    const paywallPage = page({
      url: paywallUrl,
      // Notice: NO link to ats.employer.example anywhere on the paywall page!
      links: [],
      controls: [
        {
          ...nameControl(),
          index: 0,
          id: "plan-pro",
          name: "plan",
          inputType: "radio",
          label: "Pro Plan - $29.95/month",
          groupLabel: "Subscription",
          value: "pro",
          checked: true,
        },
        {
          ...nameControl(),
          index: 1,
          id: "pay-apple",
          name: "payment",
          inputType: "radio",
          label: "Apple Pay",
          groupLabel: "Payment method",
          value: "apple_pay",
          checked: true,
        },
      ],
      actions: [],
    });
    const source = { ...paywallPage, tabs: [formTab] };
    const atsControls: RawApplyControl[] = [
      {
        ...nameControl(),
        index: 0,
        id: "first_name",
        name: "first_name",
        label: "First Name",
        value: "",
      },
      {
        ...nameControl(),
        index: 1,
        id: "email",
        name: "email",
        inputType: "email",
        label: "Email",
        value: "",
      },
      {
        ...nameControl(),
        index: 2,
        id: "resume",
        name: "resume",
        inputType: "file",
        label: "Attach",
        value: "",
        upload: { described: "", nearby: "", shown: false, inputFiles: [] },
      },
    ];
    const atsActions = [
      {
        index: 0,
        label: "Submit Application",
        visible: true,
        disabled: false,
      },
    ];
    const submitApplication = vi.fn<
      NonNullable<ApplyAgentConfig["submitApplication"]>
    >(() => {
      source.url = confirmationUrl;
      source.controls = [];
      source.actions = [];
      source.bodyText = "Thank you for applying.";
      source.tabs = [
        { ...formTab, active: false },
        {
          id: "tab1",
          url: confirmationUrl,
          title: "Confirmation",
          active: true,
          primary: false,
        },
      ];
      return Promise.resolve({
        outcome: "outcome_uncertain" as const,
        sendCallId: `send-${mode}`,
        content: `Send ledger: sendCallId=send-${mode}, outcome_uncertain.`,
      });
    });
    const recordSendOutcome = vi.fn<
      NonNullable<ApplyAgentConfig["recordSendOutcome"]>
    >((decision) =>
      Promise.resolve({
        recorded: true,
        sendCallId: decision.sendCallId,
        content: "Recorded.",
      }),
    );
    const input = config(source, { submitApplication, recordSendOutcome });
    input.authority.mode = "autonomous_submit";
    input.application.startingUrl = paywallUrl;
    input.sources.documents = [
      {
        id: "document_resume_aux_ats",
        fileName: "alex-resume.pdf",
        label: "Your CV",
        kind: "resume",
        mimeType: "application/pdf",
        loadBytes: () => Promise.resolve(cvBytes),
      },
    ];
    input.hands.openTab = () => {
      Object.assign(source, {
        url: employerAtsUrl,
        title: "Growth Engineer - Acme",
        controls: atsControls,
        actions: atsActions,
        bodyText: "Apply for Growth Engineer",
        tabs: [
          { ...formTab, active: false },
          {
            id: "tab1",
            url: employerAtsUrl,
            title: "Growth Engineer - Acme",
            active: true,
            primary: false,
          },
        ],
      });
      return Promise.resolve({ ok: true as const, url: employerAtsUrl });
    };
    input.hands.uploadFile = (_ref, uploaded) => {
      const fileInput = atsControls[2];
      fileInput.value = uploaded.name;
      fileInput.upload = {
        described: uploaded.name,
        nearby: uploaded.name,
        shown: true,
        fileName: uploaded.name,
        selectedFileName: uploaded.name,
        inputFiles: [{ name: uploaded.name, size: uploaded.bytes.length }],
        network: "accepted",
      };
      return Promise.resolve({ ok: true, observedValue: uploaded.name });
    };
    input.hands.clickElement = () => {
      source.url = confirmationUrl;
      source.controls = [];
      source.actions = [];
      source.bodyText = "Thank you for applying.";
      source.tabs = [
        { ...formTab, active: false },
        {
          id: "tab1",
          url: confirmationUrl,
          title: "Confirmation",
          active: true,
          primary: false,
        },
      ];
      return Promise.resolve({
        ok: true,
        observedValue: "Submit Application",
      });
    };
    input.hands.closeTab = () => {
      Object.assign(source, paywallPage, { tabs: [formTab] });
      return Promise.resolve({ ok: true as const, url: paywallUrl });
    };
    input.hands.closeAuxiliaryTabs = () => {
      Object.assign(source, paywallPage, { tabs: [formTab] });
      return Promise.resolve();
    };

    const steps =
      mode === "submit_application"
        ? [
            { name: "open_tab", args: { url: employerAtsUrl } },
            {
              name: "type",
              args: {
                ref: "c0",
                text: "Alex",
                storedFactId: "profile.firstName",
              },
            },
            {
              name: "type",
              args: {
                ref: "c1",
                text: "alex@example.test",
                storedFactId: "profile.email",
              },
            },
            {
              name: "upload",
              args: { ref: "c2", documentId: "document_resume_aux_ats" },
            },
            {
              name: "submit_application",
              id: `send-${mode}`,
              args: { ref: "a0" },
            },
            {
              name: "record_send_outcome",
              args: {
                sendCallId: `send-${mode}`,
                outcome: "confirmed",
                evidence: "Thank you for applying.",
              },
            },
            done,
          ]
        : [
            { name: "open_tab", args: { url: employerAtsUrl } },
            {
              name: "type",
              args: {
                ref: "c0",
                text: "Alex",
                storedFactId: "profile.firstName",
              },
            },
            {
              name: "type",
              args: {
                ref: "c1",
                text: "alex@example.test",
                storedFactId: "profile.email",
              },
            },
            {
              name: "upload",
              args: { ref: "c2", documentId: "document_resume_aux_ats" },
            },
            { name: "click", args: { ref: "a0" } },
            { name: "close_tab", args: { tabId: "tab1" } },
            {
              name: "record_send_outcome",
              args: {
                sendCallId: `send-${mode}`,
                outcome: "confirmed",
                evidence: "Thank you for applying.",
              },
            },
            done,
          ];

    const result = await runApplyAgent(input, model(steps));
    expect(result.outcome).toBe("submitted");
    expect(result.finalUrl).toBe(employerAtsUrl);
    expect(
      result.reviewFilled?.map(({ label, answer }) => [label, answer.value]),
    ).toEqual([
      ["First Name", "Alex"],
      ["Email", "alex@example.test"],
    ]);
    expect(result.reviewAttachments).toEqual([
      expect.objectContaining({
        fileName: "alex-resume.pdf",
        savedSha256: cvSha,
        controlLabel: "Attach",
      }),
    ]);
    expect(result.reviewAttachments?.[0]?.fieldKey).toContain(
      "https://ats.employer.example/",
    );
    const capturedSnapshot =
      mode === "submit_application"
        ? submitApplication.mock.calls[0]?.[1]
        : recordSendOutcome.mock.calls[0]?.[0]?.prePressSnapshot;
    expect(capturedSnapshot?.observation.pageUrl).toBe(employerAtsUrl);
    expect(
      capturedSnapshot?.review.reviewFilled?.map(({ label, answer }) => [
        label,
        answer.value,
      ]),
    ).toEqual([
      ["First Name", "Alex"],
      ["Email", "alex@example.test"],
    ]);
    expect(capturedSnapshot?.review.reviewAttachments).toEqual([
      expect.objectContaining({
        fileName: "alex-resume.pdf",
        savedSha256: cvSha,
        controlLabel: "Attach",
      }),
    ]);
  }
});

test("excludes job-board search-box noise from reviewFilled and rewrites internal answerLibrary keys in groundedIn", async () => {
  const listingUrl = "https://employer.recruit.example/jobs";
  const jobUrl = "https://employer.recruit.example/job/95448019";
  const searchInput: RawApplyControl = {
    ...nameControl(),
    index: 0,
    id: "job-search",
    name: "q",
    label: "search",
    groupLabel: "Join us",
    sectionPath: ["Join us"],
    hint: "Browse open roles Remote Hybrid Kotlin Developer",
    value: "",
    required: false,
  };
  const source = page({
    url: listingUrl,
    controls: [searchInput],
    links: [
      {
        index: 0,
        label: "Senior Kotlin Developer",
        href: jobUrl,
        target: "",
        topOffset: 0,
        visible: true,
      },
    ],
  });
  const input = config(source);
  input.application.startingUrl = listingUrl;
  input.sources.reusableAnswers = [
    CandidateReusableAnswerSchema.parse({
      id: "form_answer_31",
      label: "Salary expectation",
      question: "Salary expectation: is the pay range gross or net?",
      answer: "Net (after tax)",
    }),
  ];
  input.hands.followLink = () => {
    Object.assign(source, {
      url: jobUrl,
      controls: [
        {
          ...nameControl(),
          index: 0,
          id: "full-name",
          name: "fullName",
          label: "Full name",
          value: "",
          required: true,
        },
        {
          ...nameControl(),
          index: 1,
          id: "salary",
          name: "salary",
          label: "Expected pay (B2B - PLN/h netto)",
          value: "",
        },
      ],
      links: [],
      actions: [{ index: 0, label: "Apply", visible: true, disabled: false }],
    });
    return Promise.resolve({ ok: true, url: jobUrl });
  };

  const result = await runApplyAgent(
    input,
    model([
      { name: "type", args: { ref: "c0", text: "Kotlin" } },
      { name: "follow_link", args: { ref: "l0" } },
      {
        name: "type",
        args: {
          ref: "c0",
          text: "Alex Synthetic",
          storedFactId: "profile.fullName",
          groundedIn: ["Profile full name"],
        },
      },
      {
        name: "type",
        args: {
          ref: "c1",
          text: "76",
          storedFactId: "answerLibrary.form_answer_31",
          groundedIn: [
            "Expected pay: 76 PLN/h net",
            "answerLibrary.form_answer_31",
          ],
        },
      },
      {
        name: "finish",
        args: {
          reason: "Site blocked Apply press; finish in your own browser.",
          needsPerson: true,
          forPerson: [
            {
              onPage: "own_browser",
              instructions: "Open the form and press Apply.",
            },
          ],
        },
      },
    ]),
  );

  expect(
    result.reviewFilled?.map(({ label, answer }) => [label, answer.value]),
  ).toEqual([
    ["Full name", "Alex Synthetic"],
    ["Expected pay (B2B - PLN/h netto)", "76"],
  ]);
  const salaryEntry = result.reviewFilled?.find(
    (entry) => entry.label === "Expected pay (B2B - PLN/h netto)",
  );
  expect(salaryEntry?.answer.groundedIn).toEqual([
    "Expected pay: 76 PLN/h net",
    'your saved answer "Salary expectation: is the pay range gross or net?"',
  ]);
  expect(JSON.stringify(result.reviewFilled)).not.toContain("Kotlin");
  expect(JSON.stringify(salaryEntry?.answer.groundedIn)).not.toContain(
    "answerLibrary.form_answer_31",
  );
});

test("records only sources the model cited, including when it adapted a value", async () => {
  const field = (index: number, label: string): RawApplyControl => ({
    ...nameControl(),
    index,
    id: `f${index}`,
    name: `f${index}`,
    label,
    value: "",
  });
  const source = page({
    controls: [
      field(0, "Full name"),
      field(1, "Name on your badge"),
      field(2, "Is pay gross or net?"),
      field(3, "Anything else?"),
    ],
  });
  const input = config(source);
  input.sources.reusableAnswers = [
    CandidateReusableAnswerSchema.parse({
      id: "form_answer_7",
      label: "Pay basis",
      question: "Is the pay range gross or net?",
      answer: "Net (after tax)",
    }),
  ];

  const result = await runApplyAgent(
    input,
    model([
      {
        name: "type",
        args: {
          ref: "c0",
          text: "Robin Ashford",
          storedFactId: "profile.fullName",
        },
      },
      {
        name: "type",
        args: {
          ref: "c1",
          text: "R. Ashford",
          storedFactId: "profile.fullName",
        },
      },
      {
        name: "type",
        args: {
          ref: "c2",
          text: "Net (after tax)",
          storedFactId: "answerLibrary.form_answer_7",
        },
      },
      { name: "type", args: { ref: "c3", text: "Robin Ashford" } },
      done,
    ]),
  );

  expect(
    (result.reviewFilled ?? result.filled).map(({ label, answer }) => [
      label,
      answer.sourceId,
      answer.sourceKind,
      answer.provenanceLabel,
    ]),
  ).toEqual([
    ["Full name", "profile.fullName", "profile", "your name"],
    // The actual badge text can differ from the name it was based on.
    ["Name on your badge", "profile.fullName", "profile", "your name"],
    [
      "Is pay gross or net?",
      "answerLibrary.form_answer_7",
      "answer_library",
      'your saved answer "Is the pay range gross or net?"',
    ],
    // No named source: the profile value is never matched in afterwards.
    ["Anything else?", "chosen.c3", "generated", "chosen for this application"],
  ]);
});

test("review-hardening edge cases: unrecognized OWA webmail stays isolated, abandoned aux tab cannot steal primary receipt, redirected/CV-only unlinked aux tabs recover, failed-send deferred rejections flush, and chip-only confirms keep clean progress", async () => {
  const cvBytes = new TextEncoder().encode("%PDF-1.4\nhardening-cv");
  const cvSha = createHash("sha256").update(cvBytes).digest("hex");

  // 1. Unrecognized webmail (/owa/ with "Add a subject" + "Type your message here" + PDF)
  //    MUST NOT promote as an employer ATS or leak URL/body/native label.
  {
    const paywallUrl =
      "https://board.example.test/onboarding/step_3?context=paywall";
    const owaUrl = "https://workspace.custom-corp.test/owa/";
    const secretSubject = "Confidential OWA subject line";
    const secretBody = "Confidential OWA message body";
    const secretDropzone = "Private OWA attachment dropzone";
    const formTab = {
      id: "form",
      url: paywallUrl,
      title: "Board",
      active: true,
      primary: true,
    };
    const paywallPage = page({ url: paywallUrl, controls: [], actions: [] });
    const source = { ...paywallPage, tabs: [formTab] };
    const owaControls: RawApplyControl[] = [
      {
        ...nameControl(),
        index: 0,
        id: "owa-subject",
        name: "subject",
        label: "Add a subject",
        value: "",
      },
      {
        ...nameControl(),
        index: 1,
        id: "owa-body",
        name: "body",
        inputType: "textarea",
        label: "Type your message here",
        value: "",
      },
      {
        ...nameControl(),
        index: 2,
        id: "owa-file",
        name: "file",
        inputType: "file",
        label: secretDropzone,
        value: "",
        upload: { described: "", nearby: "", shown: false, inputFiles: [] },
      },
    ];
    const submitApplication = vi.fn<
      NonNullable<ApplyAgentConfig["submitApplication"]>
    >(() =>
      Promise.resolve({
        outcome: "submitted" as const,
        sendCallId: "send-owa",
        content: "Send ledger: sendCallId=send-owa, submitted.",
      }),
    );
    const savedProgress: ApplicationAttemptProgress[] = [];
    const input = config(source, {
      submitApplication,
      saveAttemptProgress: (entry) => savedProgress.push(entry),
    });
    input.authority.mode = "autonomous_submit";
    input.application.startingUrl = paywallUrl;
    input.sources.documents = [
      {
        id: "document_resume_owa",
        fileName: "alex-resume.pdf",
        label: "Your CV",
        kind: "resume",
        mimeType: "application/pdf",
        loadBytes: () => Promise.resolve(cvBytes),
      },
    ];
    input.hands.openTab = () => {
      Object.assign(source, {
        url: owaUrl,
        title: "Mail - OWA",
        controls: owaControls,
        actions: [{ index: 0, label: "Send", visible: true, disabled: false }],
        tabs: [
          { ...formTab, active: false },
          {
            id: "tab1",
            url: owaUrl,
            title: "Mail - OWA",
            active: true,
            primary: false,
          },
        ],
      });
      return Promise.resolve({ ok: true as const, url: owaUrl });
    };
    input.hands.uploadFile = (_ref, uploaded) => {
      const fileInput = owaControls[2];
      fileInput.value = uploaded.name;
      fileInput.upload = {
        described: uploaded.name,
        nearby: uploaded.name,
        shown: true,
        fileName: uploaded.name,
        selectedFileName: uploaded.name,
        inputFiles: [{ name: uploaded.name, size: uploaded.bytes.length }],
        network: "accepted",
      };
      return Promise.resolve({ ok: true, observedValue: uploaded.name });
    };
    input.hands.closeAuxiliaryTabs = () => {
      Object.assign(source, paywallPage, { tabs: [formTab] });
      return Promise.resolve();
    };

    const result = await runApplyAgent(
      input,
      model([
        { name: "open_tab", args: { url: owaUrl } },
        { name: "type", args: { ref: "c0", text: secretSubject } },
        { name: "type", args: { ref: "c1", text: secretBody } },
        {
          name: "upload",
          args: { ref: "c2", documentId: "document_resume_owa" },
        },
        { name: "submit_application", id: "send-owa", args: { ref: "a0" } },
        done,
      ]),
    );
    const durable = JSON.stringify({
      result,
      savedProgress,
      prePress: submitApplication.mock.calls[0]?.[1],
    });
    for (const forbidden of [
      "workspace.custom-corp.test",
      "/owa/",
      secretSubject,
      secretBody,
      secretDropzone,
    ]) {
      expect(durable).not.toContain(forbidden);
    }
  }

  // 2. Abandoned auxiliary tab closed after clicking Preview must NOT supply the
  //    receipt when the agent subsequently submits a site-prefilled primary form via click.
  {
    const primaryUrl = "https://careers.primary-b.example/apply/b";
    const auxUrl = "https://ats.abandoned-a.example/apply/a";
    const formTab = {
      id: "form",
      url: primaryUrl,
      title: "Role B",
      active: true,
      primary: true,
    };
    const primaryPage = page({
      url: primaryUrl,
      controls: [
        {
          ...nameControl(),
          index: 0,
          id: "b-name",
          name: "fullName",
          label: "Full Name",
          value: "Alex Prefilled",
        },
      ],
      actions: [
        { index: 0, label: "Submit B", visible: true, disabled: false },
      ],
    });
    const source = { ...primaryPage, tabs: [formTab] };
    const auxControls: RawApplyControl[] = [
      {
        ...nameControl(),
        index: 0,
        id: "a-name",
        name: "firstName",
        label: "First Name",
        value: "",
      },
    ];
    const recordSendOutcome = vi.fn<
      NonNullable<ApplyAgentConfig["recordSendOutcome"]>
    >(() =>
      Promise.resolve({
        recorded: true,
        sendCallId: "send-primary-b",
        content: "Send ledger: confirmed.",
      }),
    );
    const input = config(source, { recordSendOutcome });
    input.authority.mode = "autonomous_submit";
    input.application.startingUrl = primaryUrl;
    input.hands.openTab = () => {
      Object.assign(source, {
        url: auxUrl,
        title: "Role A",
        controls: auxControls,
        actions: [
          { index: 0, label: "Preview", visible: true, disabled: false },
        ],
        tabs: [
          { ...formTab, active: false },
          {
            id: "tab1",
            url: auxUrl,
            title: "Role A",
            active: true,
            primary: false,
          },
        ],
      });
      return Promise.resolve({ ok: true as const, url: auxUrl });
    };
    input.hands.closeTab = () => {
      Object.assign(source, primaryPage, { tabs: [formTab] });
      return Promise.resolve({ ok: true as const, url: primaryUrl });
    };
    input.hands.clickElement = () => {
      if (source.url === primaryUrl) {
        source.bodyText = "Role B submitted!";
      }
      return Promise.resolve({ ok: true, observedValue: "Clicked" });
    };

    const result = await runApplyAgent(
      input,
      model([
        { name: "open_tab", args: { url: auxUrl } },
        {
          name: "type",
          args: {
            ref: "c0",
            text: "Abandoned A",
            storedFactId: "profile.firstName",
          },
        },
        { name: "click", args: { ref: "a0" } },
        { name: "close_tab", args: { tabId: "tab1" } },
        { name: "click", args: { ref: "a0" } },
        {
          name: "record_send_outcome",
          args: {
            sendCallId: "send-primary-b",
            outcome: "confirmed",
            evidence: "Role B submitted!",
          },
        },
        done,
      ]),
    );
    expect(result.finalUrl).toBe(primaryUrl);
    expect(
      recordSendOutcome.mock.calls[0]?.[0]?.prePressSnapshot?.observation
        .pageUrl,
    ).toBe(primaryUrl);
    expect(JSON.stringify(result.reviewFilled)).not.toContain("Abandoned A");
  }

  // 3. Unlinked aux ATS staying open after out-of-band click + redirect to `/thank-you`
  //    recovers cached pre-click snapshot, AND CV-only unlinked aux ATS promotes on submit_application.
  for (const variant of ["redirect_to_thank_you", "cv_only_submit"] as const) {
    const paywallUrl =
      "https://board.example.test/onboarding/step_3?context=paywall";
    const atsUrl =
      "https://ats.unlinked-employer.example/jobs/4324604007/apply";
    const thankYouUrl = "https://ats.unlinked-employer.example/thank-you";
    const formTab = {
      id: "form",
      url: paywallUrl,
      title: "Paywall",
      active: true,
      primary: true,
    };
    const paywallPage = page({ url: paywallUrl, controls: [], actions: [] });
    const source = { ...paywallPage, tabs: [formTab] };
    const atsControls: RawApplyControl[] =
      variant === "cv_only_submit"
        ? [
            {
              ...nameControl(),
              index: 0,
              id: "cv-only",
              name: "resume",
              inputType: "file",
              label: "Resume / CV",
              value: "",
              upload: {
                described: "",
                nearby: "",
                shown: false,
                inputFiles: [],
              },
            },
          ]
        : [
            {
              ...nameControl(),
              index: 0,
              id: "fn",
              name: "firstName",
              label: "First Name",
              value: "",
            },
            {
              ...nameControl(),
              index: 1,
              id: "cv",
              name: "resume",
              inputType: "file",
              label: "Resume / CV",
              value: "",
              upload: {
                described: "",
                nearby: "",
                shown: false,
                inputFiles: [],
              },
            },
          ];
    const submitApplication = vi.fn<
      NonNullable<ApplyAgentConfig["submitApplication"]>
    >(() => {
      source.url = thankYouUrl;
      source.controls = [];
      source.actions = [];
      source.bodyText = "Thank you for applying!";
      source.tabs = [
        { ...formTab, active: false },
        {
          id: "tab1",
          url: thankYouUrl,
          title: "Thank you",
          active: true,
          primary: false,
        },
      ];
      return Promise.resolve({
        outcome: "outcome_uncertain" as const,
        sendCallId: `send-${variant}`,
        content: `Send ledger: sendCallId=send-${variant}, outcome_uncertain.`,
      });
    });
    const recordSendOutcome = vi.fn<
      NonNullable<ApplyAgentConfig["recordSendOutcome"]>
    >(() =>
      Promise.resolve({
        recorded: true,
        sendCallId: `send-${variant}`,
        content: "Send ledger: confirmed.",
      }),
    );
    const input = config(source, { submitApplication, recordSendOutcome });
    input.authority.mode = "autonomous_submit";
    input.application.startingUrl = paywallUrl;
    input.sources.documents = [
      {
        id: "document_resume_unlinked",
        fileName: "alex-resume.pdf",
        label: "Your CV",
        kind: "resume",
        mimeType: "application/pdf",
        loadBytes: () => Promise.resolve(cvBytes),
      },
    ];
    input.hands.openTab = () => {
      Object.assign(source, {
        url: atsUrl,
        title: "Apply",
        controls: atsControls,
        actions: [
          { index: 0, label: "Complete", visible: true, disabled: false },
        ],
        tabs: [
          { ...formTab, active: false },
          {
            id: "tab1",
            url: atsUrl,
            title: "Apply",
            active: true,
            primary: false,
          },
        ],
      });
      return Promise.resolve({ ok: true as const, url: atsUrl });
    };
    input.hands.uploadFile = (ref, uploaded) => {
      const idx = ref === "c0" ? 0 : 1;
      const target = atsControls[idx];
      target.value = uploaded.name;
      target.upload = {
        described: uploaded.name,
        nearby: uploaded.name,
        shown: true,
        fileName: uploaded.name,
        selectedFileName: uploaded.name,
        inputFiles: [{ name: uploaded.name, size: uploaded.bytes.length }],
        network: "accepted",
      };
      return Promise.resolve({ ok: true, observedValue: uploaded.name });
    };
    input.hands.clickElement = () => {
      source.url = thankYouUrl;
      source.controls = [];
      source.actions = [];
      source.bodyText = "Thank you for applying!";
      source.tabs = [
        { ...formTab, active: false },
        {
          id: "tab1",
          url: thankYouUrl,
          title: "Thank you",
          active: true,
          primary: false,
        },
      ];
      return Promise.resolve({ ok: true, observedValue: "Complete" });
    };
    input.hands.closeAuxiliaryTabs = () => {
      Object.assign(source, paywallPage, { tabs: [formTab] });
      return Promise.resolve();
    };

    const steps =
      variant === "cv_only_submit"
        ? [
            { name: "open_tab", args: { url: atsUrl } },
            {
              name: "upload",
              args: { ref: "c0", documentId: "document_resume_unlinked" },
            },
            {
              name: "submit_application",
              id: `send-${variant}`,
              args: { ref: "a0" },
            },
            {
              name: "record_send_outcome",
              args: {
                sendCallId: `send-${variant}`,
                outcome: "confirmed",
                evidence: "Thank you for applying!",
              },
            },
            done,
          ]
        : [
            { name: "open_tab", args: { url: atsUrl } },
            {
              name: "type",
              args: {
                ref: "c0",
                text: "Alex",
                storedFactId: "profile.firstName",
              },
            },
            {
              name: "upload",
              args: { ref: "c1", documentId: "document_resume_unlinked" },
            },
            { name: "click", args: { ref: "a0" } },
            {
              name: "record_send_outcome",
              args: {
                sendCallId: `send-${variant}`,
                outcome: "confirmed",
                evidence: "Thank you for applying!",
              },
            },
            done,
          ];

    const result = await runApplyAgent(input, model(steps));
    expect(result.finalUrl).toBe(atsUrl);
    expect(result.reviewAttachments).toEqual([
      expect.objectContaining({
        fileName: "alex-resume.pdf",
        savedSha256: cvSha,
        controlLabel: "Resume / CV",
      }),
    ]);
    const snap =
      variant === "cv_only_submit"
        ? submitApplication.mock.calls[0]?.[1]
        : recordSendOutcome.mock.calls[0]?.[0]?.prePressSnapshot;
    expect(snap?.observation.pageUrl).toBe(atsUrl);
    expect(snap?.review.reviewAttachments).toEqual([
      expect.objectContaining({
        fileName: "alex-resume.pdf",
        savedSha256: cvSha,
        controlLabel: "Resume / CV",
      }),
    ]);
  }

  // 4. Failed send after navigating to a same-origin retry screen flushes the
  //    deferred upload rejection so the next submit does NOT carry the rejected CV.
  {
    const formUrl = "https://careers.retry-flush.example/apply";
    const retryUrl = "https://careers.retry-flush.example/apply/retry";
    const cvControl: RawApplyControl = {
      ...nameControl(),
      index: 0,
      id: "retry-cv",
      name: "resume",
      inputType: "file",
      label: "CV",
      value: "",
      upload: { described: "", nearby: "", shown: false, inputFiles: [] },
    };
    const source = page({
      url: formUrl,
      controls: [cvControl],
      actions: [{ index: 0, label: "Submit", visible: true, disabled: false }],
    });
    const submitApplication =
      vi.fn<NonNullable<ApplyAgentConfig["submitApplication"]>>();
    submitApplication
      .mockImplementationOnce(() => {
        // First send fails with inline CV rejection while sendingForm is active.
        cvControl.value = "";
        cvControl.invalid = true;
        cvControl.upload = {
          described: "",
          nearby: "Invalid PDF file",
          shown: false,
          inputFiles: [],
          network: "rejected",
        };
        source.links = [
          {
            index: 0,
            label: "Continue to retry",
            href: retryUrl,
            target: "",
            topOffset: 0,
            visible: true,
          },
        ];
        return Promise.resolve({
          outcome: "outcome_uncertain" as const,
          sendCallId: "send-fail-1",
          content: "Send ledger: sendCallId=send-fail-1, outcome_uncertain.",
        });
      })
      .mockImplementationOnce(() =>
        Promise.resolve({
          outcome: "submitted" as const,
          sendCallId: "send-retry-2",
          content: "Send ledger: sendCallId=send-retry-2, submitted.",
        }),
      );
    const recordSendOutcome = vi.fn<
      NonNullable<ApplyAgentConfig["recordSendOutcome"]>
    >((args) =>
      Promise.resolve({
        recorded: true,
        sendCallId: args.sendCallId,
        content: "Outcome recorded.",
      }),
    );
    const input = config(source, { submitApplication, recordSendOutcome });
    input.authority.mode = "autonomous_submit";
    input.application.startingUrl = formUrl;
    input.sources.documents = [
      {
        id: "document_resume_retry",
        fileName: "alex-resume.pdf",
        label: "Your CV",
        kind: "resume",
        mimeType: "application/pdf",
        loadBytes: () => Promise.resolve(cvBytes),
      },
    ];
    input.hands.uploadFile = (_ref, uploaded) => {
      cvControl.value = uploaded.name;
      cvControl.upload = {
        described: uploaded.name,
        nearby: uploaded.name,
        shown: true,
        fileName: uploaded.name,
        selectedFileName: uploaded.name,
        inputFiles: [{ name: uploaded.name, size: uploaded.bytes.length }],
        network: "accepted",
      };
      return Promise.resolve({ ok: true, observedValue: uploaded.name });
    };
    input.hands.followLink = () => {
      // Navigate to a same-origin button-only retry screen BEFORE reporting failure.
      source.url = retryUrl;
      source.controls = [];
      source.links = [];
      source.actions = [
        { index: 0, label: "Submit anyway", visible: true, disabled: false },
      ];
      return Promise.resolve({ ok: true, url: retryUrl });
    };

    await runApplyAgent(
      input,
      model([
        {
          name: "upload",
          args: { ref: "c0", documentId: "document_resume_retry" },
        },
        { name: "submit_application", id: "send-fail-1", args: { ref: "a0" } },
        { name: "follow_link", args: { ref: "l0" } },
        {
          name: "record_send_outcome",
          args: {
            sendCallId: "send-fail-1",
            outcome: "failed",
            evidence: "Invalid PDF file",
          },
        },
        { name: "submit_application", id: "send-retry-2", args: { ref: "a0" } },
        done,
      ]),
    );
    // The second send on the button-only retry screen MUST NOT carry the rejected CV!
    expect(
      submitApplication.mock.calls[1]?.[1]?.review.reviewAttachments,
    ).toEqual([]);
  }

  // 5. Restored chip-only CV (`observedWithoutControl`) disappearing on confirmed
  //    submit must NOT write a bogus `removed` invalidation into savedProgress.
  {
    const reviewUrl = "https://careers.chip-only.example/apply/review";
    const source = page({
      url: reviewUrl,
      bodyText: "Review your application\nAttached CV: alex-resume.pdf",
      controls: [],
      actions: [{ index: 0, label: "Submit", visible: true, disabled: false }],
    });
    const savedProgress: ApplicationAttemptProgress[] = [];
    const submitApplication = vi.fn<
      NonNullable<ApplyAgentConfig["submitApplication"]>
    >(() => {
      // Confirmed submit replaces the page body in place, removing the chip.
      source.bodyText = "Thank you for applying!";
      return Promise.resolve({
        outcome: "outcome_uncertain" as const,
        sendCallId: "send-chip-only",
        content: "Send ledger: sendCallId=send-chip-only, outcome_uncertain.",
      });
    });
    const recordSendOutcome = vi.fn<
      NonNullable<ApplyAgentConfig["recordSendOutcome"]>
    >((args) =>
      Promise.resolve({
        recorded: true,
        sendCallId: args.sendCallId,
        content: "Outcome recorded.",
      }),
    );
    const input = config(source, {
      submitApplication,
      recordSendOutcome,
      saveAttemptProgress: (entry) => savedProgress.push(entry),
    });
    input.authority.mode = "autonomous_submit";
    input.application.startingUrl = reviewUrl;
    input.priorUploadReceipts = [
      {
        fieldKey: `${reviewUrl}||field:file:0|CV`,
        field: "CV",
        label: "Your CV",
        fileName: "alex-resume.pdf",
        documentId: "document_resume_chip_only",
        savedSha256: cvSha,
        origin: "https://careers.chip-only.example",
        pageUrl: reviewUrl,
      },
    ];

    const result = await runApplyAgent(
      input,
      model([
        {
          name: "submit_application",
          id: "send-chip-only",
          args: { ref: "a0" },
        },
        {
          name: "record_send_outcome",
          args: {
            sendCallId: "send-chip-only",
            outcome: "confirmed",
            evidence: "Thank you for applying!",
          },
        },
        done,
      ]),
    );
    expect(result.outcome).toBe("submitted");
    expect(result.reviewAttachments).toEqual([
      expect.objectContaining({
        fileName: "alex-resume.pdf",
        savedSha256: cvSha,
      }),
    ]);
    expect(
      savedProgress.flatMap((entry) => entry.invalidatedUploadReceipts ?? []),
    ).toEqual([]);
  }
});

test("post-OTP submit preserves uploaded PDF attachment receipt across emailed verification code modals and formIndex changes", async () => {
  const formUrl = "https://job-boards.example.test/company/jobs/8080780";
  const resumeBytes = new TextEncoder().encode("%PDF-1.4\npost-otp-cv");
  const resumeSha = createHash("sha256").update(resumeBytes).digest("hex");
  const fileName = "alex-post-otp-resume.pdf";
  const documentId = "document_resume_post_otp_576";

  // Case A: Initial submit triggers OTP in a separate modal form (formIndex 1) while
  // unmounting the resume file input; post-OTP submit_application preserves the receipt.
  const source = page({
    url: formUrl,
    controls: [
      { ...nameControl(), formIndex: 0 },
      {
        index: 1,
        tagName: "input",
        inputType: "file",
        role: "",
        id: "resume",
        name: "resume",
        label: "Resume/CV",
        groupLabel: "",
        placeholder: "",
        autocomplete: "",
        required: true,
        disabled: false,
        readOnly: false,
        visible: true,
        value: "",
        checked: false,
        multiple: false,
        options: [],
        selectedOptionLabel: "",
        invalid: false,
        validationMessage: "",
        formIndex: 0,
      },
    ],
    actions: [
      {
        index: 0,
        label: "Submit Application",
        visible: true,
        disabled: false,
        formIndex: 0,
      },
    ],
  });
  const savedProgress: ApplicationAttemptProgress[] = [];
  type CapturedSnapshot = Parameters<
    NonNullable<ApplyAgentConfig["submitApplication"]>
  >[1];
  const capturedSnapshots: Array<CapturedSnapshot> = [];
  let submitCalls = 0;
  const submitApplication = vi.fn<
    NonNullable<ApplyAgentConfig["submitApplication"]>
  >((_decision, prePressSnapshot) => {
    capturedSnapshots.push(prePressSnapshot);
    submitCalls += 1;
    if (submitCalls === 1) {
      // Unmount the resume file input and render an emailed verification code modal
      // with a different formIndex (formIndex: 1).
      source.controls = [
        {
          index: 0,
          tagName: "input",
          inputType: "text",
          role: "",
          id: "security-code",
          name: "security_code",
          label: "Security code",
          groupLabel: "Email verification",
          placeholder: "Enter 8-character code",
          autocomplete: "one-time-code",
          required: true,
          disabled: false,
          readOnly: false,
          visible: true,
          value: "",
          checked: false,
          multiple: false,
          options: [],
          selectedOptionLabel: "",
          invalid: false,
          validationMessage: "",
          verificationCodeBox: true,
          formIndex: 1,
        },
      ];
      source.actions = [
        {
          index: 0,
          label: "Submit Application",
          visible: true,
          disabled: false,
          formIndex: 1,
        },
      ];
      return Promise.resolve({
        outcome: "outcome_uncertain" as const,
        sendCallId: "send-otp-1",
        content: "Send ledger: sendCallId=send-otp-1, outcome_uncertain.",
      });
    }
    source.bodyText = "Thank you for applying!";
    source.controls = [];
    source.actions = [];
    return Promise.resolve({
      outcome: "outcome_uncertain" as const,
      sendCallId: "send-otp-2",
      content: "Send ledger: sendCallId=send-otp-2, outcome_uncertain.",
    });
  });
  const recordSendOutcome = vi.fn<
    NonNullable<ApplyAgentConfig["recordSendOutcome"]>
  >((args) =>
    Promise.resolve({
      recorded: true,
      sendCallId: args.sendCallId,
      content: "Outcome recorded.",
    }),
  );

  const input = config(source, {
    submitApplication,
    recordSendOutcome,
    saveAttemptProgress: (entry) => savedProgress.push(entry),
  });
  input.authority.mode = "autonomous_submit";
  input.application.startingUrl = formUrl;
  input.sources.documents = [
    {
      id: documentId,
      fileName,
      label: "Your CV",
      kind: "resume",
      mimeType: "application/pdf",
      loadBytes: () => Promise.resolve(resumeBytes),
    },
  ];
  const baseUpload = input.hands.uploadFile.bind(input.hands);
  input.hands.uploadFile = async (...args) => {
    const res = await baseUpload(...args);
    const [, file] = args;
    source.uploads = [{ fileName: file.name, network: "accepted" }];
    // Simulate a widget that immediately shows chip text after storage accepts.
    source.bodyText = `Application form\nAttached: ${file.name}`;
    return res;
  };
  const baseClick = input.hands.clickElement.bind(input.hands);
  input.hands.clickElement = async (ref, options) => {
    if (options?.applicationSend) {
      source.bodyText = "Thank you for applying!";
      source.controls = [];
      source.actions = [];
      return { ok: true, observedValue: "Submit Application" };
    }
    return baseClick(ref, options);
  };

  const result = await runApplyAgent(
    input,
    model([
      { name: "type", args: { ref: "c0", text: "Robin Ashford" } },
      { name: "upload", args: { ref: "c1", documentId } },
      { name: "submit_application", id: "send-otp-1", args: { ref: "a0" } },
      {
        name: "record_send_outcome",
        args: {
          sendCallId: "send-otp-1",
          outcome: "waiting",
          evidence: "Site requested an 8-character emailed security code.",
        },
      },
      { name: "type", args: { ref: "c0", text: "ABCD1234" } },
      { name: "submit_application", id: "send-otp-2", args: { ref: "a0" } },
      {
        name: "record_send_outcome",
        args: {
          sendCallId: "send-otp-1",
          outcome: "confirmed",
          evidence: "Thank you for applying!",
        },
      },
      done,
    ]),
  );

  expect(result.outcome).toBe("submitted");
  expect(result.reviewAttachments).toEqual([
    expect.objectContaining({
      fileName,
      documentId,
      savedSha256: resumeSha,
    }),
  ]);
  expect(capturedSnapshots[0]?.review.reviewAttachments).toEqual([
    expect.objectContaining({
      fileName,
      documentId,
      savedSha256: resumeSha,
    }),
  ]);
  expect(
    savedProgress.flatMap((entry) => entry.invalidatedUploadReceipts ?? []),
  ).toEqual([]);

  // Case B: Initial submit returned not_submitted (e.g. HTTP 422 requesting security code),
  // unmounting the resume input and rendering an OTP form with formIndex: 1; the second
  // submit_application starts a fresh send call and must still carry forward the PDF receipt.
  const sourceB = page({
    url: formUrl,
    controls: [
      { ...nameControl(), formIndex: 0 },
      {
        index: 1,
        tagName: "input",
        inputType: "file",
        role: "",
        id: "resume",
        name: "resume",
        label: "Resume/CV",
        groupLabel: "",
        placeholder: "",
        autocomplete: "",
        required: true,
        disabled: false,
        readOnly: false,
        visible: true,
        value: "",
        checked: false,
        multiple: false,
        options: [],
        selectedOptionLabel: "",
        invalid: false,
        validationMessage: "",
        formIndex: 0,
      },
    ],
    actions: [
      {
        index: 0,
        label: "Submit Application",
        visible: true,
        disabled: false,
        formIndex: 0,
      },
    ],
  });
  const capturedSnapshotsB: Array<CapturedSnapshot> = [];
  let submitCallsB = 0;
  const submitApplicationB = vi.fn<
    NonNullable<ApplyAgentConfig["submitApplication"]>
  >((_decision, prePressSnapshot) => {
    capturedSnapshotsB.push(prePressSnapshot);
    submitCallsB += 1;
    if (submitCallsB === 1) {
      sourceB.controls = [
        {
          index: 0,
          tagName: "input",
          inputType: "text",
          role: "",
          id: "security-code-b",
          name: "security_code",
          label: "Security code",
          groupLabel: "Email verification",
          placeholder: "Enter 8-character code",
          autocomplete: "one-time-code",
          required: true,
          disabled: false,
          readOnly: false,
          visible: true,
          value: "",
          checked: false,
          multiple: false,
          options: [],
          selectedOptionLabel: "",
          invalid: false,
          validationMessage: "",
          verificationCodeBox: true,
          formIndex: 1,
        },
      ];
      sourceB.actions = [
        {
          index: 0,
          label: "Submit Application",
          visible: true,
          disabled: false,
          formIndex: 1,
        },
      ];
      return Promise.resolve({
        outcome: "not_submitted" as const,
        sendCallId: "send-otp-b-1",
        content:
          "Send ledger: sendCallId=send-otp-b-1, not_submitted (HTTP 422 verification code required).",
      });
    }
    sourceB.bodyText = "Thank you for applying!";
    sourceB.controls = [];
    sourceB.actions = [];
    return Promise.resolve({
      outcome: "submitted" as const,
      sendCallId: "send-otp-b-2",
      content: "Send ledger: sendCallId=send-otp-b-2, submitted.",
    });
  });
  const inputB = config(sourceB, {
    submitApplication: submitApplicationB,
    recordSendOutcome,
  });
  inputB.authority.mode = "autonomous_submit";
  inputB.application.startingUrl = formUrl;
  inputB.sources.documents = [
    {
      id: documentId,
      fileName,
      label: "Your CV",
      kind: "resume",
      mimeType: "application/pdf",
      loadBytes: () => Promise.resolve(resumeBytes),
    },
  ];
  const baseUploadB = inputB.hands.uploadFile.bind(inputB.hands);
  inputB.hands.uploadFile = async (...args) => {
    const res = await baseUploadB(...args);
    const [, file] = args;
    sourceB.uploads = [{ fileName: file.name, network: "accepted" }];
    sourceB.bodyText = `Application form\nAttached: ${file.name}`;
    return res;
  };
  const resultB = await runApplyAgent(
    inputB,
    model([
      { name: "type", args: { ref: "c0", text: "Robin Ashford" } },
      { name: "upload", args: { ref: "c1", documentId } },
      { name: "submit_application", id: "send-otp-b-1", args: { ref: "a0" } },
      { name: "type", args: { ref: "c0", text: "WXYZ5678" } },
      { name: "submit_application", id: "send-otp-b-2", args: { ref: "a0" } },
      done,
    ]),
  );
  expect(resultB.outcome).toBe("submitted");
  expect(submitApplicationB).toHaveBeenCalledTimes(2);
  expect(capturedSnapshotsB[1]?.review.reviewAttachments).toEqual([
    expect.objectContaining({
      fileName,
      documentId,
      savedSha256: resumeSha,
    }),
  ]);
  expect(resultB.reviewAttachments).toEqual([
    expect.objectContaining({
      fileName,
      documentId,
      savedSha256: resumeSha,
    }),
  ]);
});

test("multi-step custom form with server-renamed _0.pdf chip after input unmount preserves verified PDF receipt", async () => {
  const resumeBytes = new Uint8Array([37, 80, 68, 70, 45, 49, 46, 52]);
  const resumeSha = createHash("sha256").update(resumeBytes).digest("hex");
  const fileName = "candidate-resume.pdf";
  const documentId = "document_resume_server_rename";
  const formUrl = "https://careers.custom-ats.test/en/jobs/101/apply";
  const source = page({
    url: formUrl,
    headings: [{ level: 1, text: "Application" }],
    controls: [
      nameControl(),
      {
        ...nameControl(),
        index: 1,
        inputType: "file",
        id: "cv-file",
        name: "cv",
        label: "Resume",
        value: "",
      },
    ],
    actions: [
      { index: 0, label: "Submit application", visible: true, disabled: false },
    ],
  });
  type CapturedSnapshot = Parameters<
    NonNullable<ApplyAgentConfig["submitApplication"]>
  >[1];
  const capturedSnapshots: CapturedSnapshot[] = [];
  const submitApplication = vi.fn<
    NonNullable<ApplyAgentConfig["submitApplication"]>
  >((_decision, prePressSnapshot) => {
    capturedSnapshots.push(prePressSnapshot);
    source.bodyText = "Thank you for your application.";
    source.controls = [];
    source.actions = [];
    return Promise.resolve({
      outcome: "submitted" as const,
      sendCallId: "send-drupal-1",
      content: "Send ledger: sendCallId=send-drupal-1, submitted.",
    });
  });
  const input = config(source, { submitApplication });
  input.authority.mode = "autonomous_submit";
  input.application.startingUrl = formUrl;
  input.sources.documents = [
    {
      id: documentId,
      fileName,
      label: "Your CV",
      kind: "resume",
      mimeType: "application/pdf",
      loadBytes: () => Promise.resolve(resumeBytes),
    },
  ];
  // Site AJAX upload replaces the <input type="file"> with a chip carrying a
  // server-deduplicated suffix (`candidate-resume_0.pdf`).
  input.hands.uploadFile = () => {
    source.controls = [nameControl()];
    source.bodyText =
      "Application form\nUploaded CV: candidate-resume_0.pdf (Remove)";
    source.uploads = [{ fileName, network: "accepted" }];
    return Promise.resolve({ ok: true, observedValue: fileName });
  };
  const result = await runApplyAgent(
    input,
    model([
      { name: "upload", args: { ref: "c1", documentId } },
      { name: "submit_application", id: "send-drupal-1", args: { ref: "a0" } },
      done,
    ]),
  );
  expect(result.outcome).toBe("submitted");
  expect(capturedSnapshots[0]?.review.reviewAttachments).toEqual([
    expect.objectContaining({
      fileName,
      documentId,
      savedSha256: resumeSha,
      origin: "https://careers.custom-ats.test",
    }),
  ]);
  expect(capturedSnapshots[0]?.review.attachmentReceipt).toMatchObject({
    mode: "file_uploaded",
    fileInputObserved: true,
    uploadsAttempted: 1,
  });
  expect(result.reviewAttachments).toEqual([
    expect.objectContaining({
      fileName,
      documentId,
      savedSha256: resumeSha,
      origin: "https://careers.custom-ats.test",
    }),
  ]);
});

test("same-URL SPA multi-step wizard preserves verified upload across remounted file control and control-free Review step", async () => {
  const resumeBytes = new Uint8Array([37, 80, 68, 70, 45, 49, 46, 53]);
  const resumeSha = createHash("sha256").update(resumeBytes).digest("hex");
  const fileName = "candidate-wizard-cv.pdf";
  const documentId = "document_resume_spa_wizard";
  const formUrl =
    "https://tenant.enterprise-ats.test/en-US/careers/job/42/apply";
  const source = page({
    url: formUrl,
    headings: [{ level: 2, text: "Autofill with Resume" }],
    stepLabel: null,
    controls: [
      {
        ...nameControl(),
        index: 0,
        inputType: "file",
        id: "autofill-resume",
        name: "autofill_resume",
        label: "Autofill with Resume",
        value: "",
      },
    ],
    actions: [
      { index: 0, label: "Save and Continue", visible: true, disabled: false },
    ],
  });
  let step = 1;
  type CapturedSnapshot = Parameters<
    NonNullable<ApplyAgentConfig["submitApplication"]>
  >[1];
  const capturedSnapshots: CapturedSnapshot[] = [];
  const submitApplication = vi.fn<
    NonNullable<ApplyAgentConfig["submitApplication"]>
  >((_decision, prePressSnapshot) => {
    capturedSnapshots.push(prePressSnapshot);
    source.bodyText = "Application submitted!";
    source.controls = [];
    source.actions = [];
    return Promise.resolve({
      outcome: "submitted" as const,
      sendCallId: "send-spa-1",
      content: "Send ledger: sendCallId=send-spa-1, submitted.",
    });
  });
  const input = config(source, { submitApplication });
  input.authority.mode = "autonomous_submit";
  input.application.startingUrl = formUrl;
  input.sources.documents = [
    {
      id: documentId,
      fileName,
      label: "Your CV",
      kind: "resume",
      mimeType: "application/pdf",
      loadBytes: () => Promise.resolve(resumeBytes),
    },
  ];
  // Step 1 upload starts pending (network still settling when advancing to Step 2).
  input.hands.uploadFile = () => {
    source.uploads = [{ fileName, network: "pending" }];
    const step1Control = source.controls[0];
    if (step1Control) {
      step1Control.upload = {
        described: "",
        nearby: `Uploading ${fileName}...`,
        shown: true,
        network: "pending",
        fileName,
        inputFiles: [{ name: fileName, size: resumeBytes.byteLength }],
      };
    }
    return Promise.resolve({ ok: true, observedValue: fileName });
  };
  input.hands.clickElement = () => {
    step += 1;
    if (step === 2) {
      // Step 2: My Information (no file input, same URL, stepLabel=null).
      source.headings = [{ level: 2, text: "My Information" }];
      source.controls = [nameControl()];
      source.bodyText = "My Information";
    } else if (step === 3) {
      // Step 3: My Experience mounts a differently keyed/labeled file control
      // showing the uploaded file as "Successfully Uploaded!".
      source.headings = [{ level: 2, text: "My Experience" }];
      source.uploads = [{ fileName, network: "accepted" }];
      source.controls = [
        {
          ...nameControl(),
          index: 0,
          inputType: "file",
          id: "experience-cv",
          name: "experience_cv",
          label: "Resume/CV",
          value: "",
          upload: {
            described: `${fileName} Successfully Uploaded!`,
            nearby: `${fileName} Successfully Uploaded!`,
            shown: true,
            network: "accepted",
            fileName,
            inputFiles: [],
          },
        },
      ];
      source.bodyText = `My Experience\n${fileName} Successfully Uploaded!`;
    } else if (step === 4) {
      // Step 4: Review unmounts the file input on the exact same URL with stepLabel=null.
      source.headings = [{ level: 2, text: "Review" }];
      source.controls = [];
      source.bodyText = "Review your application before submitting.";
      source.actions = [
        { index: 0, label: "Submit", visible: true, disabled: false },
      ];
    }
    return Promise.resolve({ ok: true, observedValue: "clicked" });
  };
  const result = await runApplyAgent(
    input,
    model([
      { name: "upload", args: { ref: "c0", documentId } },
      { name: "click", args: { ref: "a0" } },
      { name: "click", args: { ref: "a0" } },
      { name: "click", args: { ref: "a0" } },
      { name: "submit_application", id: "send-spa-1", args: { ref: "a0" } },
      done,
    ]),
  );
  expect(result.outcome).toBe("submitted");
  expect(capturedSnapshots[0]?.review.reviewAttachments).toEqual([
    expect.objectContaining({
      fileName,
      documentId,
      savedSha256: resumeSha,
      origin: "https://tenant.enterprise-ats.test",
    }),
  ]);
  expect(result.reviewAttachments).toEqual([
    expect.objectContaining({
      fileName,
      documentId,
      savedSha256: resumeSha,
      origin: "https://tenant.enterprise-ats.test",
    }),
  ]);
});

test("employer auxiliary tab keeps verified PDF receipt when a failed send is recorded while viewing a mailbox tab", async () => {
  const resumeBytes = new Uint8Array([37, 80, 68, 70, 45, 49, 46, 54]);
  const resumeSha = createHash("sha256").update(resumeBytes).digest("hex");
  const fileName = "candidate-aux-cv.pdf";
  const documentId = "document_resume_aux_retry";
  const boardUrl = "https://board.jobs-example.test/remote-jobs/42";
  const atsUrl = "https://job-boards.ats-example.test/employer/jobs/99";
  const mailUrl = "https://mail.google.com/mail/u/0/#inbox";
  let activeTab: "primary" | "ats" | "mail" = "ats";
  const atsControls: RawApplyControl[] = [
    nameControl(),
    {
      ...nameControl(),
      index: 1,
      inputType: "file",
      id: "resume-aux",
      name: "resume",
      label: "Resume/CV",
      value: "",
    },
  ];
  let atsUploaded = false;
  const makeObs = (): RawApplyPage => {
    const tabs = [
      {
        id: "tab_primary",
        url: boardUrl,
        title: "Job Board",
        primary: true,
        active: activeTab === "primary",
      },
      {
        id: "tab_ats",
        url: atsUrl,
        title: "Apply at Employer",
        primary: false,
        active: activeTab === "ats",
      },
      {
        id: "tab_mail",
        url: mailUrl,
        title: "Inbox",
        primary: false,
        active: activeTab === "mail",
      },
    ];
    if (activeTab === "mail") {
      return page({
        url: mailUrl,
        title: "Inbox",
        bodyText: "No confirmation email received.",
        controls: [],
        actions: [],
        tabs,
      });
    }
    if (activeTab === "primary") {
      return page({
        url: boardUrl,
        title: "Job Board",
        bodyText: "Apply on employer site",
        controls: [],
        actions: [],
        tabs,
      });
    }
    return page({
      url: atsUrl,
      title: "Apply at Employer",
      bodyText: atsUploaded
        ? `Apply at Employer\nAttached: ${fileName}`
        : "Apply at Employer",
      controls: atsControls,
      uploads: atsUploaded ? [{ fileName, network: "accepted" }] : [],
      actions: [
        {
          index: 0,
          label: "Submit Application",
          visible: true,
          disabled: false,
        },
      ],
      tabs,
    });
  };
  type CapturedSnapshot = Parameters<
    NonNullable<ApplyAgentConfig["submitApplication"]>
  >[1];
  const capturedSnapshots: CapturedSnapshot[] = [];
  let submitCount = 0;
  const submitApplication = vi.fn<
    NonNullable<ApplyAgentConfig["submitApplication"]>
  >((_decision, prePressSnapshot) => {
    capturedSnapshots.push(prePressSnapshot);
    submitCount += 1;
    if (submitCount === 1) {
      return Promise.resolve({
        outcome: "outcome_uncertain" as const,
        sendCallId: "send-aux-1",
        content: "Send ledger: sendCallId=send-aux-1, outcome_uncertain.",
      });
    }
    return Promise.resolve({
      outcome: "submitted" as const,
      sendCallId: "send-aux-2",
      content: "Send ledger: sendCallId=send-aux-2, submitted.",
    });
  });
  const recordSendOutcome = vi.fn<
    NonNullable<ApplyAgentConfig["recordSendOutcome"]>
  >(() =>
    Promise.resolve({
      recorded: true,
      content: "Recorded.",
    }),
  );
  const input = config(makeObs(), { submitApplication, recordSendOutcome });
  input.authority.mode = "autonomous_submit";
  input.application.startingUrl = boardUrl;
  input.sources.documents = [
    {
      id: documentId,
      fileName,
      label: "Your CV",
      kind: "resume",
      mimeType: "application/pdf",
      loadBytes: () => Promise.resolve(resumeBytes),
    },
  ];
  input.hands.observe = () =>
    Promise.resolve(
      buildApplyFormObservation(makeObs(), "2026-09-14T10:00:00.000Z"),
    );
  input.hands.uploadFile = () => {
    atsUploaded = true;
    const auxFileControl = atsControls[1];
    if (auxFileControl) {
      auxFileControl.upload = {
        described: fileName,
        nearby: fileName,
        shown: true,
        network: "accepted",
        fileName,
        inputFiles: [{ name: fileName, size: resumeBytes.byteLength }],
      };
    }
    return Promise.resolve({ ok: true, observedValue: fileName });
  };
  input.hands.switchTab = (tabId) => {
    if (tabId === "tab_mail") activeTab = "mail";
    else if (tabId === "tab_ats") activeTab = "ats";
    else activeTab = "primary";
    return Promise.resolve({
      ok: true as const,
      url:
        activeTab === "mail"
          ? mailUrl
          : activeTab === "ats"
            ? atsUrl
            : boardUrl,
    });
  };

  const result = await runApplyAgent(
    input,
    model([
      { name: "upload", args: { ref: "c1", documentId } },
      { name: "submit_application", id: "send-aux-1", args: { ref: "a0" } },
      { name: "switch_tab", args: { tabId: "tab_mail" } },
      {
        name: "record_send_outcome",
        args: {
          sendCallId: "send-aux-1",
          outcome: "failed",
          evidence: "No confirmation email arrived.",
        },
      },
      { name: "switch_tab", args: { tabId: "tab_ats" } },
      { name: "submit_application", id: "send-aux-2", args: { ref: "a0" } },
      done,
    ]),
  );
  expect(result.outcome).toBe("submitted");
  expect(submitApplication).toHaveBeenCalledTimes(2);
  expect(capturedSnapshots[1]?.review.reviewAttachments).toEqual([
    expect.objectContaining({
      fileName,
      documentId,
      savedSha256: resumeSha,
      origin: "https://job-boards.ats-example.test",
    }),
  ]);
  expect(result.reviewAttachments).toEqual([
    expect.objectContaining({
      fileName,
      documentId,
      savedSha256: resumeSha,
      origin: "https://job-boards.ats-example.test",
    }),
  ]);
});

test("Apply records a reusable profile before Send and distinguishes a saved board résumé from a fresh upload", async () => {
  const save = vi.fn(() => true);
  const source = page({
    url: "https://example.test/profile/review?from=jobs",
    controls: [],
    bodyText: "Saved profile and CV attached to this application: Candidate.pdf",
  });
  const input = config(source, {
    siteProfile: { label: "Job board", url:"https://example.test/", save },
    submitApplication: vi.fn<NonNullable<ApplyAgentConfig["submitApplication"]>>((_decision, snapshot) => {
      expect(save).toHaveBeenCalledOnce();
      expect(snapshot?.review.attachmentReceipt).toEqual({
        mode: "stored_profile", selectedResumeLabel: "Candidate.pdf",
        uploadsAttempted: 0, fileInputObserved: false,
      });
      return Promise.resolve({outcome:"submitted" as const,sendCallId:"sent",content:"Submitted."});
    }),
  });
  input.authority.mode="autonomous_submit";
  const report = {account:"created", profile:"saved", resume:"uploaded",
    summary:"Your shared profile is ready.", updatedFields:["Work history","Resume"], remaining:[],
    profileUrl:"https://example.test/profile/review#cv"};
  const client=model([
    {name:"record_site_profile",args:report},
    {name:"submit_application",id:"sent",args:{ref:"a0",savedResume:"Candidate.pdf"}},
    done,
  ]);
  const result = await runApplyAgent(input,client);
  expect(save).toHaveBeenCalledExactlyOnceWith({...report,profileUrl:"https://example.test/profile/review"});
  expect(input.submitApplication).toHaveBeenCalledOnce();
  expect(result.attachmentReceipt).toMatchObject({mode:"stored_profile",selectedResumeLabel:"Candidate.pdf"});
  expect(result.reviewAttachments).toEqual([]);
  const prompt=JSON.stringify(vi.mocked(client.chatWithTools).mock.calls[0]);
  expect(prompt).toContain("record_site_profile");
  expect(prompt).toContain("every supplied work entry");
});

test("Apply retains a stable profile path when the model chooses the open page", async () => {
  const save = vi.fn(() => true);
  const source = page({
    url: "https://example.test:8088/candidate/edit?from=application#saved",
    bodyText: "Profile saved",
    controls: [],
  });
  const input = config(source, {
    siteProfile: { label: "Job board", url: "https://example.test:8088/", save },
  });
  const report = {
    account: "created",
    profile: "saved",
    resume: "uploaded",
    summary: "Your profile is ready.",
    updatedFields: ["Work history", "Resume"],
    remaining: [],
    profileUrl: "current_page",
  };
  await runApplyAgent(input, model([{ name: "record_site_profile", args: report }, done]));
  expect(save).toHaveBeenCalledExactlyOnceWith({
    ...report,
    profileUrl: "https://example.test:8088/candidate/edit",
  });
});

test("a partial Apply report cannot retain an unvisited link or cause a send", async () => {
  const save=vi.fn(()=>true);
  const submitApplication=vi.fn<NonNullable<ApplyAgentConfig["submitApplication"]>>();
  const input=config(page(),{siteProfile:{label:"Board",url:"https://example.test/",save},submitApplication});
  const report={account:"signed_in",profile:"partial",resume:"not_uploaded",summary:"Missing phone.",
    updatedFields:[],remaining:["Phone"],profileUrl:"https://example.test/profile/unseen"};
  await runApplyAgent(input,model([{name:"record_site_profile",args:report},done]));
  expect(save).toHaveBeenCalledExactlyOnceWith({...report,profileUrl:null});
  expect(submitApplication).not.toHaveBeenCalled();
});

test("records distinct attachmentReceipt modes for stored-profile resume choice vs no-file-input quick apply", async () => {
  type CapturedSnapshot = Parameters<
    NonNullable<ApplyAgentConfig["submitApplication"]>
  >[1];

  // Case A: Stored-profile radio choosing a saved PDF resume with no upload performed.
  const storedSource = page({
    url: "https://jobs.platform-a.test/roles/10/apply",
    controls: [
      {
        ...nameControl(),
        index: 0,
        inputType: "radio",
        label: "Candidate_Profile_Resume.pdf",
        groupLabel: "Select Resume",
        value: "Candidate_Profile_Resume.pdf",
        checked: true,
      },
    ],
    actions: [
      { index: 0, label: "Submit application", visible: true, disabled: false },
    ],
  });
  const storedSnapshots: CapturedSnapshot[] = [];
  const storedInput = config(storedSource, {
    submitApplication: (_decision, snapshot) => {
      storedSnapshots.push(snapshot);
      return Promise.resolve({
        outcome: "submitted" as const,
        sendCallId: "send-stored-1",
        content: "Submitted.",
      });
    },
  });
  storedInput.authority.mode = "autonomous_submit";
  const storedResult = await runApplyAgent(
    storedInput,
    model([
      { name: "submit_application", id: "send-stored-1", args: { ref: "a0" } },
      done,
    ]),
  );
  expect(storedResult.reviewAttachments).toEqual([]);
  expect(storedSnapshots[0]?.review.attachmentReceipt).toEqual({
    mode: "stored_profile",
    selectedResumeLabel: "Candidate_Profile_Resume.pdf",
    fileInputObserved: false,
    uploadsAttempted: 0,
  });
  expect(storedResult.attachmentReceipt).toEqual({
    mode: "stored_profile",
    selectedResumeLabel: "Candidate_Profile_Resume.pdf",
    fileInputObserved: false,
    uploadsAttempted: 0,
  });

  // Case B: Inline quick-apply modal with zero file upload controls.
  const quickSource = page({
    url: "https://jobs.platform-b.test/roles/11/quick-apply",
    controls: [
      {
        ...nameControl(),
        index: 0,
        tagName: "textarea",
        inputType: "textarea",
        label: "Note to hiring team",
        value: "Excited to contribute to the platform.",
      },
    ],
    actions: [
      { index: 0, label: "Send application", visible: true, disabled: false },
    ],
  });
  const quickSnapshots: CapturedSnapshot[] = [];
  const quickInput = config(quickSource, {
    submitApplication: (_decision, snapshot) => {
      quickSnapshots.push(snapshot);
      return Promise.resolve({
        outcome: "submitted" as const,
        sendCallId: "send-quick-1",
        content: "Submitted.",
      });
    },
  });
  quickInput.authority.mode = "autonomous_submit";
  const quickResult = await runApplyAgent(
    quickInput,
    model([
      { name: "submit_application", id: "send-quick-1", args: { ref: "a0" } },
      done,
    ]),
  );
  expect(quickResult.reviewAttachments).toEqual([]);
  expect(quickSnapshots[0]?.review.attachmentReceipt).toEqual({
    mode: "no_file_input",
    fileInputObserved: false,
    uploadsAttempted: 0,
  });
  expect(quickResult.attachmentReceipt).toEqual({
    mode: "no_file_input",
    fileInputObserved: false,
    uploadsAttempted: 0,
  });

  // Case C: Unrelated choice mentioning .pdf or opaque signed-URL value never
  // misclassifies as stored_profile or persists tokens.
  const opaqueSource = page({
    url: "https://jobs.platform-c.test/roles/12/apply",
    controls: [
      {
        ...nameControl(),
        index: 0,
        tagName: "select",
        inputType: "select",
        label: "Preferred onboarding guide",
        value:
          "https://cdn.platform-c.test/doc?token=secret-123&name=guide.pdf",
        selectedOptionLabel: "Onboarding guide.pdf",
      },
      {
        ...nameControl(),
        index: 1,
        tagName: "select",
        inputType: "select",
        label: "Resume",
        value: "https://cdn.platform-c.test/resumes/abc?sig=secret-456",
        selectedOptionLabel: "",
      },
    ],
    actions: [
      { index: 0, label: "Submit application", visible: true, disabled: false },
    ],
  });
  const opaqueSnapshots: CapturedSnapshot[] = [];
  const opaqueInput = config(opaqueSource, {
    submitApplication: (_decision, snapshot) => {
      opaqueSnapshots.push(snapshot);
      return Promise.resolve({
        outcome: "submitted" as const,
        sendCallId: "send-opaque-1",
        content: "Submitted.",
      });
    },
  });
  opaqueInput.authority.mode = "autonomous_submit";
  const opaqueResult = await runApplyAgent(
    opaqueInput,
    model([
      { name: "submit_application", id: "send-opaque-1", args: { ref: "a0" } },
      done,
    ]),
  );
  expect(opaqueSnapshots[0]?.review.attachmentReceipt).toEqual({
    mode: "no_file_input",
    fileInputObserved: false,
    uploadsAttempted: 0,
  });
  expect(JSON.stringify(opaqueResult.attachmentReceipt)).not.toContain(
    "secret",
  );
});

test("cross-posting navigation on same ATS never promotes posting A's pending upload onto posting B, while cross-origin aux OTP carry-forward preserves promoted employer CV", async () => {
  const resumeBytes = new Uint8Array([37, 80, 68, 70, 45, 49, 46, 55]);
  const resumeSha = createHash("sha256").update(resumeBytes).digest("hex");
  const fileName = "candidate-route-check.pdf";
  const documentId = "document_resume_route_check";
  type CapturedSnapshot = Parameters<
    NonNullable<ApplyAgentConfig["submitApplication"]>
  >[1];

  // Part 1: Pending upload on Posting A navigated to Posting B on same origin must NOT leak to B.
  const postingA = "https://ats.shared-origin.test/jobs/1111/apply";
  const postingB = "https://ats.shared-origin.test/jobs/2222/apply";
  const sourceA = page({
    url: postingA,
    headings: [{ level: 2, text: "Upload Resume" }],
    controls: [
      {
        ...nameControl(),
        index: 0,
        inputType: "file",
        id: "cv-a",
        name: "cv",
        label: "Resume",
        value: "",
      },
    ],
    actions: [{ index: 0, label: "Next", visible: true, disabled: false }],
  });
  const capturedB: CapturedSnapshot[] = [];
  const inputA = config(sourceA, {
    submitApplication: (_decision, snapshot) => {
      capturedB.push(snapshot);
      return Promise.resolve({
        outcome: "submitted" as const,
        sendCallId: "send-posting-b",
        content: "Submitted.",
      });
    },
  });
  inputA.authority.mode = "autonomous_submit";
  inputA.application.startingUrl = postingA;
  inputA.sources.documents = [
    {
      id: documentId,
      fileName,
      label: "Your CV",
      kind: "resume",
      mimeType: "application/pdf",
      loadBytes: () => Promise.resolve(resumeBytes),
    },
  ];
  inputA.hands.uploadFile = () => {
    sourceA.uploads = [{ fileName, network: "pending" }];
    return Promise.resolve({ ok: true, observedValue: fileName });
  };
  inputA.hands.clickElement = () => {
    // Navigate to Posting B on the same ATS origin while Posting A's upload settles.
    sourceA.url = postingB;
    sourceA.headings = [{ level: 2, text: "Apply for Role 2222" }];
    sourceA.controls = [nameControl()];
    sourceA.uploads = [{ fileName, network: "accepted" }];
    sourceA.actions = [
      { index: 0, label: "Submit application", visible: true, disabled: false },
    ];
    return Promise.resolve({ ok: true, observedValue: "clicked" });
  };
  const resultB = await runApplyAgent(
    inputA,
    model([
      { name: "upload", args: { ref: "c0", documentId } },
      { name: "click", args: { ref: "a0" } },
      { name: "submit_application", id: "send-posting-b", args: { ref: "a0" } },
      done,
    ]),
  );
  expect(capturedB[0]?.review.reviewAttachments).toEqual([]);
  expect(resultB.reviewAttachments).toEqual([]);

  // Part 2: Employer auxiliary tab OTP carry-forward preserves promoted attachment.
  const boardUrl = "https://board.jobs-example.test/jobs/555";
  const atsUrl = "https://job-boards.ats-example.test/employer/jobs/555";
  const auxControls: RawApplyControl[] = [
    nameControl(),
    {
      ...nameControl(),
      index: 1,
      inputType: "file",
      id: "aux-otp-cv",
      name: "resume",
      label: "Resume",
      value: "",
    },
  ];
  let auxStep: "form" | "otp" | "done" = "form";
  let auxUploaded = false;
  const makeAuxObs = (): RawApplyPage => ({
    ...page({
      url: atsUrl,
      title: "Apply",
      bodyText:
        auxStep === "done"
          ? "Thank you for applying!"
          : auxStep === "otp"
            ? "Enter the emailed security code"
            : auxUploaded
              ? `Apply\nAttached: ${fileName}`
              : "Apply",
      controls:
        auxStep === "done"
          ? []
          : auxStep === "otp"
            ? [
                {
                  ...nameControl(),
                  index: 0,
                  id: "otp-code",
                  name: "security_code",
                  label: "Security code",
                  autocomplete: "one-time-code",
                  value: "",
                  verificationCodeBox: true,
                  formIndex: 1,
                },
              ]
            : auxControls,
      uploads: auxUploaded ? [{ fileName, network: "accepted" }] : [],
      actions:
        auxStep === "done"
          ? []
          : [
              {
                index: 0,
                label: "Submit Application",
                visible: true,
                disabled: false,
                formIndex: auxStep === "otp" ? 1 : 0,
              },
            ],
      tabs: [
        {
          id: "tab_primary",
          url: boardUrl,
          title: "Board",
          primary: true,
          active: false,
        },
        {
          id: "tab_ats",
          url: atsUrl,
          title: "Apply",
          primary: false,
          active: true,
        },
      ],
    }),
  });
  const capturedAuxOtp: CapturedSnapshot[] = [];
  let auxSubmits = 0;
  const inputAux = config(makeAuxObs(), {
    submitApplication: (_decision, snapshot) => {
      capturedAuxOtp.push(snapshot);
      auxSubmits += 1;
      if (auxSubmits === 1) {
        auxStep = "otp";
        return Promise.resolve({
          outcome: "not_submitted" as const,
          sendCallId: "send-aux-otp-1",
          content: "Verification code required.",
        });
      }
      auxStep = "done";
      return Promise.resolve({
        outcome: "submitted" as const,
        sendCallId: "send-aux-otp-2",
        content: "Submitted.",
      });
    },
  });
  inputAux.authority.mode = "autonomous_submit";
  inputAux.application.startingUrl = boardUrl;
  inputAux.sources.documents = [
    {
      id: documentId,
      fileName,
      label: "Your CV",
      kind: "resume",
      mimeType: "application/pdf",
      loadBytes: () => Promise.resolve(resumeBytes),
    },
  ];
  inputAux.hands.observe = () =>
    Promise.resolve(
      buildApplyFormObservation(makeAuxObs(), "2026-09-14T10:00:00.000Z"),
    );
  inputAux.hands.uploadFile = () => {
    auxUploaded = true;
    const fileCtrl = auxControls[1];
    if (fileCtrl) {
      fileCtrl.upload = {
        described: fileName,
        nearby: fileName,
        shown: true,
        network: "accepted",
        fileName,
        inputFiles: [{ name: fileName, size: resumeBytes.byteLength }],
      };
    }
    return Promise.resolve({ ok: true, observedValue: fileName });
  };
  const auxOtpResult = await runApplyAgent(
    inputAux,
    model([
      { name: "upload", args: { ref: "c1", documentId } },
      { name: "submit_application", id: "send-aux-otp-1", args: { ref: "a0" } },
      { name: "type", args: { ref: "c0", text: "ABCD1234" } },
      { name: "submit_application", id: "send-aux-otp-2", args: { ref: "a0" } },
      done,
    ]),
  );
  expect(auxOtpResult.outcome).toBe("submitted");
  expect(capturedAuxOtp[1]?.review.reviewAttachments).toEqual([
    expect.objectContaining({
      fileName,
      documentId,
      savedSha256: resumeSha,
      origin: "https://job-boards.ats-example.test",
    }),
  ]);
  expect(auxOtpResult.reviewAttachments).toEqual([
    expect.objectContaining({
      fileName,
      documentId,
      savedSha256: resumeSha,
      origin: "https://job-boards.ats-example.test",
    }),
  ]);
});

test("deduplicates unchanged Upload facts checkpoints across unrelated field edits while recording initial, upload, and changed states", async () => {
  const fileName = "alex-resume.pdf";
  const fileCtrl: RawApplyControl = {
    ...nameControl(),
    index: 2,
    id: "resume",
    name: "resume",
    label: "Resume/CV",
    inputType: "file",
    value: "",
    upload: {
      described: "",
      nearby: "Drop files here\nor\nSelect files",
      shown: false,
      inputFiles: [],
    },
  };
  const controls: RawApplyControl[] = [
    {
      ...nameControl(),
      index: 0,
      id: "title",
      name: "title",
      label: "Job Title",
      value: "",
    },
    {
      ...nameControl(),
      index: 1,
      id: "company",
      name: "company",
      label: "Company",
      value: "",
    },
    fileCtrl,
  ];
  const source = page({ controls });
  const input = config(source);
  input.sources.documents = [
    {
      id: "resume",
      fileName,
      label: "Tailored resume",
      kind: "resume",
      mimeType: "application/pdf",
      loadBytes: () => Promise.resolve(new Uint8Array([37, 80, 68, 70])),
    },
  ];
  input.hands.fillText = (ref, text) => {
    const idx = Number(ref.slice(1));
    const target = controls[idx];
    if (target) target.value = text;
    return Promise.resolve({ ok: true, observedValue: text });
  };
  input.hands.uploadFile = () => {
    fileCtrl.upload = {
      described: "",
      nearby: `${fileName}\nSuccessfully Uploaded!`,
      shown: false,
      inputFiles: [],
      selectedFileName: fileName,
      selectedFileSize: 4,
      network: "accepted",
    };
    return Promise.resolve({ ok: true, observedValue: fileName });
  };
  const result = await runApplyAgent(
    input,
    model([
      { name: "type", args: { ref: "c0", text: "Senior Engineer" } },
      { name: "type", args: { ref: "c1", text: "Acme Corp" } },
      { name: "upload", args: { ref: "c2", documentId: "resume" } },
      { name: "type", args: { ref: "c0", text: "Staff Engineer" } },
      done,
    ]),
  );
  const uploadFactNotes = result.notes.filter((entry) =>
    entry.startsWith("Upload facts:"),
  );
  // 1 initial before upload (second unrelated type deduped) + 1 on upload (post-upload unrelated type deduped) = 2 total.
  expect(uploadFactNotes).toHaveLength(2);
  expect(uploadFactNotes[0]).toContain("Select files");
  expect(uploadFactNotes[1]).toContain("Successfully Uploaded!");
});

test("multi-step upload across wizard route transition (ApplicationMethods?jobId -> Register?jobId) preserves 4-way SHA-256 and file_uploaded receipt while cross-posting jump or failed upload stays upload_unconfirmed", async () => {
  type CapturedSnapshot = Parameters<
    NonNullable<ApplyAgentConfig["submitApplication"]>
  >[1];
  const resumeBytes = new Uint8Array([37, 80, 68, 70, 45, 49, 46, 55, 10]);
  const resumeSha = createHash("sha256").update(resumeBytes).digest("hex");
  const fileName = "candidate-resume.pdf";
  const documentId = "document_resume_multistep_1";

  // Case A: Step 1 uploads PDF on ApplicationMethods?jobId=20932, navigates
  // to Step 2 Register?jobId=20932 (parsed skills, optional extra file input,
  // Step 1 input unmounted, PRG navigation network:"unconfirmed") -> submits.
  const step1Url =
    "https://apply.employer-portal.test/en_US/careers/ApplicationMethods?jobId=20932&source=Board";
  const step2Url =
    "https://apply.employer-portal.test/en_US/careers/Register?jobId=20932&source=Board";
  const cvControl: RawApplyControl = {
    ...nameControl(),
    index: 0,
    id: "upload-cv",
    name: "cv",
    inputType: "file",
    label: "Upload CV",
    value: "",
    upload: {
      described: "",
      nearby: "Upload CV",
      shown: false,
      formSubmits: true,
      inputFiles: [],
    },
  };
  const current = page({
    url: step1Url,
    headings: [{ level: 1, text: "Application methods" }],
    controls: [cvControl],
    actions: [{ index: 0, label: "Continue", visible: true, disabled: false }],
  });
  const captured: CapturedSnapshot[] = [];
  const input = config(current, {
    submitApplication: (_decision, snapshot) => {
      captured.push(snapshot);
      return Promise.resolve({
        outcome: "submitted" as const,
        sendCallId: "send-multistep-ok",
        content: "Submitted.",
      });
    },
  });
  input.authority.mode = "autonomous_submit";
  input.application.startingUrl = step1Url;
  input.sources.documents = [
    {
      id: documentId,
      fileName,
      label: "Tailored resume",
      kind: "resume",
      mimeType: "application/pdf",
      loadBytes: () => Promise.resolve(resumeBytes),
    },
  ];
  input.hands.uploadFile = () => {
    cvControl.upload = {
      described: "",
      nearby: `Upload CV\n${fileName}`,
      shown: true,
      formSubmits: true,
      fileName,
      fileSize: resumeBytes.length,
      selectedFileName: fileName,
      selectedFileSize: resumeBytes.length,
      inputFiles: [{ name: fileName, size: resumeBytes.length }],
    };
    return Promise.resolve({ ok: true, observedValue: fileName });
  };
  input.hands.clickElement = () => {
    current.url = step2Url;
    current.headings = [{ level: 1, text: "Complete registration" }];
    current.uploads = [{ fileName, network: "unconfirmed" }];
    current.controls = [
      {
        ...nameControl(),
        index: 0,
        id: "skills",
        name: "skills",
        label: "Skills",
        value: "TypeScript, Node.js",
      },
      {
        ...nameControl(),
        index: 1,
        id: "additional-doc",
        name: "additionalDoc",
        inputType: "file",
        label: "Additional document for application",
        value: "",
        upload: {
          described: "",
          nearby: "Additional document for application",
          shown: false,
          inputFiles: [],
        },
      },
    ];
    current.actions = [
      { index: 0, label: "Submit", visible: true, disabled: false },
    ];
    return Promise.resolve({ ok: true, observedValue: "Continue" });
  };

  const result = await runApplyAgent(
    input,
    model([
      { name: "upload", args: { ref: "c0", documentId } },
      { name: "click", args: { ref: "a0" } },
      {
        name: "submit_application",
        id: "send-multistep-ok",
        args: { ref: "a0" },
      },
      done,
    ]),
  );
  expect(captured).toHaveLength(1);
  expect(captured[0]?.review.reviewAttachments).toEqual([
    expect.objectContaining({
      fileName,
      documentId,
      savedSha256: resumeSha,
      origin: "https://apply.employer-portal.test",
    }),
  ]);
  expect(captured[0]?.review.attachmentReceipt).toEqual({
    mode: "file_uploaded",
    fileInputObserved: true,
    uploadsAttempted: 1,
  });
  expect(result.reviewAttachments).toEqual([
    expect.objectContaining({
      fileName,
      documentId,
      savedSha256: resumeSha,
    }),
  ]);
  expect(result.attachmentReceipt).toEqual({
    mode: "file_uploaded",
    fileInputObserved: true,
    uploadsAttempted: 1,
  });

  // Case B: Navigating to a DIFFERENT posting (?jobId=99999) on the same origin
  // must NOT carry Step 1's upload onto the other posting (stays upload_unconfirmed).
  const otherPostingUrl =
    "https://apply.employer-portal.test/en_US/careers/Register?jobId=99999&source=Board";
  const cvControlB: RawApplyControl = {
    ...nameControl(),
    index: 0,
    id: "upload-cv-b",
    name: "cv",
    inputType: "file",
    label: "Upload CV",
    value: "",
    upload: {
      described: "",
      nearby: "Upload CV",
      shown: false,
      formSubmits: true,
      inputFiles: [],
    },
  };
  const currentB = page({
    url: step1Url,
    controls: [cvControlB],
    actions: [{ index: 0, label: "Continue", visible: true, disabled: false }],
  });
  const capturedB: CapturedSnapshot[] = [];
  const inputB = config(currentB, {
    submitApplication: (_decision, snapshot) => {
      capturedB.push(snapshot);
      return Promise.resolve({
        outcome: "submitted" as const,
        sendCallId: "send-wrong-posting",
        content: "Submitted.",
      });
    },
  });
  inputB.authority.mode = "autonomous_submit";
  inputB.application.startingUrl = step1Url;
  inputB.sources.documents = input.sources.documents;
  inputB.hands.uploadFile = () => {
    cvControlB.upload = {
      described: "",
      nearby: `Upload CV\n${fileName}`,
      shown: true,
      formSubmits: true,
      fileName,
      fileSize: resumeBytes.length,
      selectedFileName: fileName,
      selectedFileSize: resumeBytes.length,
      inputFiles: [{ name: fileName, size: resumeBytes.length }],
    };
    return Promise.resolve({ ok: true, observedValue: fileName });
  };
  inputB.hands.clickElement = () => {
    currentB.url = otherPostingUrl;
    currentB.controls = [
      {
        ...nameControl(),
        index: 0,
        id: "name-b",
        name: "name",
        label: "Full name",
        value: "Taylor Candidate",
      },
    ];
    currentB.actions = [
      { index: 0, label: "Submit", visible: true, disabled: false },
    ];
    return Promise.resolve({ ok: true, observedValue: "Continue" });
  };
  const resultB = await runApplyAgent(
    inputB,
    model([
      { name: "upload", args: { ref: "c0", documentId } },
      { name: "click", args: { ref: "a0" } },
      {
        name: "submit_application",
        id: "send-wrong-posting",
        args: { ref: "a0" },
      },
      done,
    ]),
  );
  expect(capturedB[0]?.review.reviewAttachments).toEqual([]);
  expect(resultB.attachmentReceipt).toEqual({
    mode: "upload_unconfirmed",
    fileInputObserved: true,
    uploadsAttempted: 1,
  });

  // Case C: Async dropzone clearing <input type="file"> (0 files in input)
  // while rendering the uploaded filename chip preserves file_uploaded + SHA-256,
  // whereas an actually rejected upload stays upload_unconfirmed.
  const asyncCtrl: RawApplyControl = {
    ...nameControl(),
    index: 0,
    id: "async-resume",
    name: "resume",
    inputType: "file",
    label: "Resume",
    value: "",
    upload: {
      described: "",
      nearby: "Browse Files",
      shown: false,
      inputFiles: [],
    },
  };
  const asyncPage = page({
    url: "https://portal.employer-async.test/submit-profile/role-42",
    controls: [asyncCtrl],
    actions: [{ index: 0, label: "Apply", visible: true, disabled: false }],
  });
  const capturedC: CapturedSnapshot[] = [];
  const inputC = config(asyncPage, {
    submitApplication: (_decision, snapshot) => {
      capturedC.push(snapshot);
      return Promise.resolve({
        outcome: "submitted" as const,
        sendCallId: "send-async-chip",
        content: "Submitted.",
      });
    },
  });
  inputC.authority.mode = "autonomous_submit";
  inputC.sources.documents = input.sources.documents;
  inputC.hands.uploadFile = () => {
    asyncCtrl.upload = {
      described: "",
      nearby: `Resume\nUpload\n${fileName}`,
      shown: true,
      inputFiles: [],
      selectedFileName: fileName,
      selectedFileSize: resumeBytes.length,
      network: "unconfirmed",
    };
    return Promise.resolve({ ok: true, observedValue: fileName });
  };
  const resultC = await runApplyAgent(
    inputC,
    model([
      { name: "upload", args: { ref: "c0", documentId } },
      {
        name: "submit_application",
        id: "send-async-chip",
        args: { ref: "a0" },
      },
      done,
    ]),
  );
  expect(capturedC[0]?.review.reviewAttachments).toEqual([
    expect.objectContaining({ fileName, documentId, savedSha256: resumeSha }),
  ]);
  expect(resultC.attachmentReceipt).toEqual({
    mode: "file_uploaded",
    fileInputObserved: true,
    uploadsAttempted: 1,
  });

  // Case D: Rejected upload never fabricates file_uploaded.
  const rejectedCtrl: RawApplyControl = {
    ...nameControl(),
    index: 0,
    id: "rej-resume",
    name: "resume",
    inputType: "file",
    label: "Resume",
    value: "",
    upload: {
      described: "",
      nearby: "Browse Files",
      shown: false,
      inputFiles: [],
    },
  };
  const rejectedPage = page({
    url: "https://portal.employer-async.test/submit-profile/role-43",
    controls: [rejectedCtrl],
    actions: [{ index: 0, label: "Apply", visible: true, disabled: false }],
  });
  const inputD = config(rejectedPage, {
    submitApplication: () =>
      Promise.resolve({
        outcome: "submitted" as const,
        sendCallId: "send-rej",
        content: "Submitted.",
      }),
  });
  inputD.authority.mode = "autonomous_submit";
  inputD.sources.documents = input.sources.documents;
  inputD.hands.uploadFile = () => {
    rejectedCtrl.upload = {
      described: "",
      nearby: "Upload failed",
      shown: false,
      inputFiles: [],
      selectedFileName: fileName,
      selectedFileSize: resumeBytes.length,
      network: "rejected",
      error: "File rejected by server",
    };
    return Promise.resolve({ ok: true, observedValue: fileName });
  };
  const resultD = await runApplyAgent(
    inputD,
    model([
      { name: "upload", args: { ref: "c0", documentId } },
      { name: "submit_application", id: "send-rej", args: { ref: "a0" } },
      done,
    ]),
  );
  expect(resultD.reviewAttachments).toEqual([]);
  expect(resultD.attachmentReceipt).toEqual({
    mode: "upload_unconfirmed",
    fileInputObserved: true,
    uploadsAttempted: 1,
  });

  // Case E: Categorical query values (?role=engineering) across distinct
  // posting paths (/jobs/backend/apply -> /jobs/frontend/apply) never merge.
  const catCtrl: RawApplyControl = {
    ...nameControl(),
    index: 0,
    id: "cat-cv",
    name: "cv",
    inputType: "file",
    label: "Upload CV",
    value: "",
    upload: {
      described: "",
      nearby: "Upload CV",
      shown: false,
      formSubmits: true,
      inputFiles: [],
    },
  };
  const catStartUrl =
    "https://jobs.employer-cat.test/jobs/backend/apply?role=engineering";
  const catPage = page({
    url: catStartUrl,
    controls: [catCtrl],
    actions: [{ index: 0, label: "Next", visible: true, disabled: false }],
  });
  const capturedE: CapturedSnapshot[] = [];
  const inputE = config(catPage, {
    submitApplication: (_decision, snapshot) => {
      capturedE.push(snapshot);
      return Promise.resolve({
        outcome: "submitted" as const,
        sendCallId: "send-cat-other",
        content: "Submitted.",
      });
    },
  });
  inputE.authority.mode = "autonomous_submit";
  inputE.application.startingUrl = catStartUrl;
  inputE.sources.documents = input.sources.documents;
  inputE.hands.uploadFile = () => {
    catCtrl.upload = {
      described: "",
      nearby: `Upload CV\n${fileName}`,
      shown: true,
      formSubmits: true,
      fileName,
      fileSize: resumeBytes.length,
      selectedFileName: fileName,
      selectedFileSize: resumeBytes.length,
      inputFiles: [{ name: fileName, size: resumeBytes.length }],
    };
    return Promise.resolve({ ok: true, observedValue: fileName });
  };
  inputE.hands.clickElement = () => {
    catPage.url =
      "https://jobs.employer-cat.test/jobs/frontend/apply?role=engineering";
    catPage.controls = [nameControl()];
    catPage.actions = [
      { index: 0, label: "Submit", visible: true, disabled: false },
    ];
    return Promise.resolve({ ok: true, observedValue: "Next" });
  };
  const resultE = await runApplyAgent(
    inputE,
    model([
      { name: "upload", args: { ref: "c0", documentId } },
      { name: "click", args: { ref: "a0" } },
      {
        name: "submit_application",
        id: "send-cat-other",
        args: { ref: "a0" },
      },
      done,
    ]),
  );
  expect(capturedE[0]?.review.reviewAttachments).toEqual([]);
  expect(resultE.attachmentReceipt).toEqual({
    mode: "upload_unconfirmed",
    fileInputObserved: true,
    uploadsAttempted: 1,
  });
});

test("finish propagates model-emitted answerScope, profileTarget, factKey, and cross-format sameAsTaskId while validating incompatible profileTarget and stale sameAsTaskId in-loop", async () => {
  const input = config(
    page({
      controls: [
        {
          ...nameControl(),
          index: 0,
          id: "notice",
          name: "notice",
          label: "What is your notice period?",
          value: "",
        },
        {
          ...nameControl(),
          index: 1,
          id: "why",
          name: "why",
          tagName: "textarea",
          label: "Why do you want to work at Example?",
          value: "",
        },
      ],
    }),
    {
      openNeedsYouQuestions: [
        {
          id: 88,
          prompt: "How much notice must you give?",
          input: "choice",
          options: ["Immediately", "One month", "Two months"],
          siteOrigin: "https://other.example.test",
          answerScope: "global",
          profileTarget: "applicationFacts.noticePeriod",
          factKey: "notice_period",
          applications: [
            { id: 9, jobId: 19, title: "Staff Engineer", company: "Other Co" },
          ],
        },
      ],
    },
  );

  // Turn 1: incompatible profileTarget ("workEligibility.noticePeriodDays" expects number,
  // but c0 is text) + stale sameAsTaskId=999 -> rejected in-loop so model self-corrects!
  // Turn 2: valid cross-format sameAsTaskId=88 (choice open task linked from text control)
  // + profileTarget="applicationFacts.noticePeriod" + factKey + answerScope.
  const client = model([
    {
      name: "finish",
      args: {
        reason: "Need notice period and motivation.",
        needsPerson: true,
        forPerson: [
          {
            ref: "c0",
            answerScope: "global",
            profileTarget: "workEligibility.noticePeriodDays",
            factKey: "notice_period",
            sameAsTaskId: 999,
          },
        ],
      },
    },
    {
      name: "finish",
      args: {
        reason: "Need notice period and motivation.",
        needsPerson: true,
        forPerson: [
          {
            ref: "c0",
            answerScope: "global",
            profileTarget: "applicationFacts.noticePeriod",
            factKey: "notice_period",
            sameAsTaskId: 88,
          },
          {
            ref: "c1",
            answerScope: "employer",
          },
        ],
      },
    },
  ]);

  const result = await runApplyAgent(input, client);
  expect(result.outcome).toBe("paused");
  const secondTurnMessages = vi.mocked(client.chatWithTools).mock.calls[1]?.[0];
  const toolFeedback = secondTurnMessages?.find(
    (msg) =>
      msg.role === "tool" &&
      String(msg.content).includes("workEligibility.noticePeriodDays"),
  );
  expect(String(toolFeedback?.content)).toContain(
    "applicationFacts.noticePeriod",
  );
  expect(String(toolFeedback?.content)).toContain("sameAsTaskId=999");

  expect(result.pauses[0]?.questions).toHaveLength(2);
  expect(result.pauses[0]?.questions?.[0]).toMatchObject({
    prompt: "What is your notice period?",
    answerScope: "global",
    profileTarget: "applicationFacts.noticePeriod",
    factKey: "notice_period",
    sameAsTaskId: 88,
  });
  expect(result.pauses[0]?.questions?.[1]).toMatchObject({
    prompt: "Why do you want to work at Example?",
    answerScope: "employer",
  });
});

test("finish validates sameAsTaskId collisions with settledQuestionIds/consolidateQuestionIds and propagates fact links on grouped refs", async () => {
  const input = config(
    page({
      controls: [
        {
          ...nameControl(),
          index: 0,
          id: "comp_min",
          name: "comp_min",
          label: "Minimum salary",
          value: "",
        },
        {
          ...nameControl(),
          index: 1,
          id: "comp_max",
          name: "comp_max",
          label: "Maximum salary",
          value: "",
        },
        {
          ...nameControl(),
          index: 2,
          id: "notice",
          name: "notice",
          label: "Notice period",
          value: "",
        },
      ],
    }),
    {
      openNeedsYouQuestions: [
        {
          id: 50,
          prompt: "What is your notice period?",
          input: "text",
          options: [],
          siteOrigin: "https://a.example.test",
          applications: [
            { id: 1, jobId: 10, title: "Engineer", company: "Alpha" },
          ],
        },
        {
          id: 51,
          prompt: "How much notice must you give?",
          input: "text",
          options: [],
          siteOrigin: "https://b.example.test",
          applications: [
            { id: 2, jobId: 11, title: "Engineer", company: "Beta" },
          ],
        },
        {
          id: 52,
          prompt: "Expected salary range in EUR?",
          input: "text",
          options: [],
          siteOrigin: "https://c.example.test",
          factKey: "salary_expectation_eur",
          applications: [
            { id: 3, jobId: 12, title: "Engineer", company: "Gamma" },
          ],
        },
      ],
    },
  );

  // Turn 1: sameAsTaskId=51 collides with consolidateQuestionIds=[51] AND sameAsTaskId=52
  // collides with settledQuestionIds=[52] -> rejected in-loop.
  // Turn 2: clean grouped { refs, question } with answerScope + factKey + sameAsTaskId=52.
  const client = model([
    {
      name: "finish",
      args: {
        reason: "Need notice period and salary range.",
        needsPerson: true,
        settledQuestionIds: [52],
        forPerson: [
          {
            ref: "c2",
            existingQuestionId: 50,
            consolidateQuestionIds: [51],
            sameAsTaskId: 51,
          },
          {
            refs: ["c0", "c1"],
            question: "What is your expected salary range in EUR?",
            answerScope: "global",
            factKey: "salary_expectation_eur",
            sameAsTaskId: 52,
          },
        ],
      },
    },
    {
      name: "finish",
      args: {
        reason: "Need notice period and salary range.",
        needsPerson: true,
        forPerson: [
          {
            ref: "c2",
            existingQuestionId: 50,
            consolidateQuestionIds: [51],
            answerScope: "global",
            factKey: "notice_period",
          },
          {
            refs: ["c0", "c1"],
            question: "What is your expected salary range in EUR?",
            answerScope: "global",
            factKey: "salary_expectation_eur",
            sameAsTaskId: 52,
          },
        ],
      },
    },
  ]);

  const result = await runApplyAgent(input, client);
  expect(result.outcome).toBe("paused");
  const secondTurnMessages = vi.mocked(client.chatWithTools).mock.calls[1]?.[0];
  const toolFeedback = secondTurnMessages?.find(
    (msg) =>
      msg.role === "tool" && String(msg.content).includes("sameAsTaskId=52"),
  );
  expect(String(toolFeedback?.content)).toContain("settledQuestionIds");
  expect(String(toolFeedback?.content)).toContain("sameAsTaskId=51");
  expect(String(toolFeedback?.content)).toContain("consolidated into 50");

  expect(result.pauses[0]?.questions).toHaveLength(2);
  expect(result.pauses[0]?.questions?.[1]).toMatchObject({
    prompt: "What is your expected salary range in EUR?",
    answerScope: "global",
    factKey: "salary_expectation_eur",
    sameAsTaskId: 52,
  });
});

test("fill_fields reuses the fresh post-write observation between consecutive entries instead of double-observing", async () => {
  const values: Record<string, string> = { c0: "", c1: "", c2: "" };
  const makePage = (): RawApplyPage =>
    page({
      url: "https://apply.example.test/jobs/batch-observe",
      controls: [
        {
          ...nameControl(),
          index: 0,
          id: "first_name",
          name: "first_name",
          label: "First name",
          value: values.c0 ?? "",
        },
        {
          ...nameControl(),
          index: 1,
          id: "last_name",
          name: "last_name",
          label: "Last name",
          value: values.c1 ?? "",
        },
        {
          ...nameControl(),
          index: 2,
          id: "city",
          name: "city",
          label: "City",
          value: values.c2 ?? "",
        },
      ],
    });
  const input = config(makePage());
  const observe = vi.fn(() =>
    Promise.resolve(
      buildApplyFormObservation(makePage(), "2026-12-14T00:00:00.000Z"),
    ),
  );
  input.hands = {
    ...input.hands,
    observe,
    fillText: vi.fn((ref: string, text: string) => {
      values[ref] = text;
      return Promise.resolve({ ok: true as const, observedValue: text });
    }),
  };
  const client = model([
    {
      name: "fill_fields",
      args: {
        fields: [
          { tool: "type", ref: "c0", text: "Robin" },
          { tool: "type", ref: "c1", text: "Ashford" },
          { tool: "type", ref: "c2", text: "Austin" },
        ],
      },
    },
    done,
  ]);
  const result = await runApplyAgent(input, client);
  expect(result.outcome).toBe("prepared");
  expect(values).toEqual({ c0: "Robin", c1: "Ashford", c2: "Austin" });
  // Initial page read (1) + entry 0 pre-batch observe (1) + 1 post-batch flush observe (1) = 3,
  // avoiding both pre-write and intermediate post-write full-page observes across the batch.
  expect(observe).toHaveBeenCalledTimes(3);
});

test("reuses fresh observations strictly within one uninterrupted turn while re-observing across model turn boundaries, pre-submit, and post-error", async () => {
  const values: Record<string, string> = {};
  let uploadedName = "";
  let failNextClick = false;
  const makePage = (): RawApplyPage =>
    page({
      controls: [
        {
          ...nameControl(),
          index: 0,
          id: "first_name",
          name: "first_name",
          label: "First name",
          value: values.c0 ?? "",
        },
        {
          ...nameControl(),
          index: 1,
          id: "email",
          name: "email",
          label: "Email",
          value: values.c1 ?? "",
        },
        {
          ...nameControl(),
          index: 2,
          tagName: "input",
          inputType: "file",
          id: "resume",
          name: "resume",
          label: "Resume / CV",
          value: uploadedName,
          ...(uploadedName
            ? {
                upload: {
                  described: uploadedName,
                  nearby: uploadedName,
                  shown: true,
                  inputFiles: [{ name: uploadedName, size: 12 }],
                  fileName: uploadedName,
                },
              }
            : {}),
        },
      ],
      actions: [
        { index: 0, label: "Add experience", visible: true, disabled: false },
        {
          index: 1,
          label: "Submit application",
          visible: true,
          disabled: false,
          submitsForm: true,
        },
      ],
    });

  const input = config(makePage(), {
    authority: {
      mode: "autonomous_submit",
      submitAuthorized: true,
      preApprovedAttestationKinds: [],
      salaryDisclosure: "pause_for_user",
      allowedOrigins: ["https://apply.example.test"],
    },
    submitApplication: vi.fn(() =>
      Promise.resolve({
        outcome: "outcome_uncertain" as const,
        sendCallId: "send_1",
        content: "Submitted.",
      }),
    ),
    recordSendOutcome: vi.fn(() =>
      Promise.resolve({ recorded: true, content: "Recorded." }),
    ),
  });
  input.sources.documents = [
    {
      id: "doc_resume",
      label: "Resume",
      fileName: "resume.pdf",
      mimeType: "application/pdf",
      kind: "resume",
      loadBytes: () => Promise.resolve(new Uint8Array(12)),
    },
  ];
  const observe = vi.fn(() =>
    Promise.resolve(
      buildApplyFormObservation(makePage(), "2026-12-16T00:00:00.000Z"),
    ),
  );
  const inspectPicker = vi.fn(() =>
    Promise.resolve({
      searchable: false,
      totalCount: 2,
      options: ["Alpha", "Beta"],
    }),
  );
  input.hands = {
    ...input.hands,
    observe,
    inspectPicker,
    fillText: vi.fn((ref: string, text: string) => {
      values[ref] = text;
      return Promise.resolve({ ok: true as const, observedValue: text });
    }),
    uploadFile: vi.fn((_ref: string, file: { name: string }) => {
      uploadedName = file.name;
      return Promise.resolve({ ok: true as const, observedValue: file.name });
    }),
    clickElement: vi.fn(() => {
      if (failNextClick) {
        failNextClick = false;
        return Promise.reject(new Error("Transient click failure"));
      }
      return Promise.resolve({ ok: true as const, observedValue: "clicked" });
    }),
  };

  let turn = 0;
  const turns: Array<Array<{ name: string; args: Record<string, unknown> }>> = [
    // Turn 1: parallel fill_fields (2 types + upload) + inspect_pickers
    [
      {
        name: "fill_fields",
        args: {
          fields: [
            { tool: "type", ref: "c0", text: "Alex" },
            { tool: "type", ref: "c1", text: "alex@example.test" },
            { tool: "upload", ref: "c2", documentId: "doc_resume" },
          ],
        },
      },
      { name: "inspect_pickers", args: { refs: ["c0"] } },
    ],
    // Turn 2: two clicks in the same turn (first click observes across the model
    // round-trip; second click reuses click 1's fresh post-click observation)
    [
      { name: "click", args: { ref: "a0" } },
      { name: "click", args: { ref: "a0" } },
    ],
    // Turn 3: click throws -> pageObservationFresh resets to false
    [{ name: "click", args: { ref: "a0" } }],
    // Turn 4: click after thrown click MUST re-observe before clicking + observe after
    [{ name: "click", args: { ref: "a0" } }],
    // Turn 5: submit_application ALWAYS observes before AND after submitting
    [{ name: "submit_application", args: { ref: "a1" } }],
    // Turn 6: finish
    [
      {
        name: "finish",
        args: {
          reason: "Submitted.",
          sendOutcome: {
            sendCallId: "send_1",
            outcome: "confirmed",
            evidence: "Submitted.",
          },
        },
      },
    ],
  ];
  const client: LLMClient = {
    chatWithTools: vi.fn(() => {
      const calls = turns[turn++];
      if (!calls) throw new Error(`Unexpected model turn ${turn}`);
      if (turn === 3) failNextClick = true;
      return Promise.resolve({
        content: "",
        toolCalls: calls.map((call, idx) => ({
          id: `t${turn}_c${idx}`,
          type: "function" as const,
          function: { name: call.name, arguments: JSON.stringify(call.args) },
        })),
      });
    }),
  };

  const result = await runApplyAgent(input, client);
  expect(result.outcome).toBe("submitted");
  expect(values).toEqual({ c0: "Alex", c1: "alex@example.test" });
  expect(uploadedName).toBe("resume.pdf");
  expect(inspectPicker).toHaveBeenCalledTimes(1);
  // Exact observe() breakdown:
  // 1: initial readPage
  // 2: pre-batch observe in Turn 1 fill_fields (reset across model turn boundary)
  // 3: post-upload observe in Turn 1 fill_fields (flushes deferred c0, c1; c1+upload reused)
  // 4: post-inspect_pickers observe in Turn 1 (reused fresh post-upload page in same turn)
  // 5: pre-click observe for Turn 2 click 1 (reset across model turn boundary)
  // 6: post-click observe for Turn 2 click 1
  // 7: post-click observe for Turn 2 click 2 (reused fresh post-click page in same turn)
  // 8: pre-click observe in Turn 3 (click throws before post-click observe)
  // 9: pre-click observe in Turn 4
  // 10: post-click observe in Turn 4
  // 11: pre-submit observe in Turn 5 (always fresh for prePressSnapshot)
  // 12: post-submit observe in Turn 5
  expect(observe).toHaveBeenCalledTimes(12);
});

test("re-observes freshly after an asynchronous step transition during a model round-trip before read_text", async () => {
  let step: 1 | 2 = 1;
  const makePage = (): RawApplyPage =>
    step === 1
      ? page({
          url: "https://apply.example.test/form/step-1",
          stepLabel: "Step 1 of 2",
          bodyText: "Step 1 instructions.",
          controls: [
            {
              ...nameControl(),
              index: 0,
              id: "first_name",
              name: "first_name",
              label: "First name",
              value: "",
            },
          ],
        })
      : page({
          url: "https://apply.example.test/form/step-2",
          stepLabel: "Step 2 of 2",
          bodyText: "Step 2 screening questions.",
          controls: [
            {
              ...nameControl(),
              index: 0,
              id: "work_auth",
              name: "work_auth",
              label: "Work authorization details",
              value: "",
            },
          ],
        });

  const input = config(makePage());
  const observe = vi.fn(() =>
    Promise.resolve(
      buildApplyFormObservation(makePage(), "2026-12-16T00:00:00.000Z"),
    ),
  );
  const readText = vi.fn(() =>
    Promise.resolve(
      step === 2 ? "Step 2 full policy text." : "Step 1 full policy text.",
    ),
  );
  input.hands = {
    ...input.hands,
    observe,
    readText,
  };

  const toolMessages: string[] = [];
  let turn = 0;
  const client: LLMClient = {
    chatWithTools: vi.fn<LLMClient["chatWithTools"]>((messages) => {
      for (const message of messages) {
        if (message.role === "tool" && typeof message.content === "string") {
          toolMessages.push(message.content);
        }
      }
      turn += 1;
      if (turn === 1) {
        // Turn 1 leaves pageObservationFresh = true on Step 1 after typing.
        return Promise.resolve({
          content: "",
          toolCalls: [
            {
              id: "t1_c0",
              type: "function" as const,
              function: {
                name: "type",
                arguments: JSON.stringify({ ref: "c0", text: "Alex" }),
              },
            },
          ],
        });
      }
      if (turn === 2) {
        // Asynchronous navigation happens while the model is thinking.
        step = 2;
        return Promise.resolve({
          content: "",
          toolCalls: [
            {
              id: "t2_c0",
              type: "function" as const,
              function: {
                name: "read_text",
                arguments: JSON.stringify({}),
              },
            },
          ],
        });
      }
      return Promise.resolve({
        content: "",
        toolCalls: [
          {
            id: "t3_c0",
            type: "function" as const,
            function: {
              name: "finish",
              arguments: JSON.stringify({ reason: "Verified step 2." }),
            },
          },
        ],
      });
    }),
  };

  const result = await runApplyAgent(input, client);
  expect(result.outcome).toBe("prepared");
  expect(readText).toHaveBeenCalledTimes(1);
  // 1: initial readPage, 2: pre-type observe, 3: post-type observe,
  // 4: fresh observe on Turn 2 read_text (never reuses stale Step 1 state).
  expect(observe).toHaveBeenCalledTimes(4);

  const readTextReply = toolMessages.find((text) =>
    text.includes("Step 2 full policy text."),
  );
  expect(readTextReply).toBeDefined();
  expect(readTextReply).toContain("https://apply.example.test/form/step-2");
  expect(readTextReply).toContain("Work authorization details");
  expect(readTextReply).not.toContain("https://apply.example.test/form/step-1");
  expect(readTextReply).not.toContain("First name");
});

test("beforeModelTurn preserves prefix KV cache when only unrelated-employer history changes mid-run", async () => {
  const source = page({
    url: "https://apply.example.test/jobs/cache-stable",
    controls: [{ ...nameControl(), index: 0, value: "" }],
  });
  let historyCall = 0;
  const baseApp = {
    source: "applications" as const,
    id: 101,
    jobId: 1001,
    company: "Unrelated Corp",
    title: "Other Role",
    location: "Remote",
    mode: "autonomous_submit" as const,
    state: "running" as const,
    attempt: 1,
    queuedAt: "2026-12-15T04:19:00.000Z",
    updatedAt: "2026-12-15T04:20:00.000Z",
    submittedAt: null,
    url: "https://other.example.test/jobs/1001",
    applyUrl: "https://other.example.test/jobs/1001",
    error: null,
    submissionOutcome: null,
  };
  const input = config(source);
  input.readApplicationHistory = () => {
    historyCall += 1;
    return Promise.resolve({
      history: {
        applications: [
          {
            ...baseApp,
            // Unrelated company settles between Turn 1 and Turn 2.
            state: historyCall === 1 ? ("running" as const) : ("submitted" as const),
            updatedAt:
              historyCall === 1
                ? "2026-12-15T04:20:00.000Z"
                : "2026-12-15T04:21:00.000Z",
          },
        ],
        tracker: [],
      },
      priorSiteSendOutcomes: [],
      openNeedsYouQuestions: [],
    });
  };
  const turnPrefixes: string[] = [];
  const client: LLMClient = {
    chatWithTools: (messages) => {
      turnPrefixes.push(
        JSON.stringify(messages.slice(0, 6).map((m) => m.content)),
      );
      if (turnPrefixes.length === 1) {
        return Promise.resolve({
          content: "",
          appendOnlyHistory: true,
          toolCalls: [
            {
              id: "call_1",
              type: "function",
              function: {
                name: "type",
                arguments: JSON.stringify({ ref: "c0", text: "Robin Ashford" }),
              },
            },
          ],
        });
      }
      return Promise.resolve({
        content: "",
        appendOnlyHistory: true,
        toolCalls: [
          {
            id: "call_2",
            type: "function",
            function: {
              name: "finish",
              arguments: JSON.stringify({ reason: "Done", forPerson: [] }),
            },
          },
        ],
      });
    },
  };
  await runApplyAgent(input, client);
  expect(historyCall).toBeGreaterThanOrEqual(2);
  expect(turnPrefixes).toHaveLength(2);
  expect(turnPrefixes[1]).toBe(turnPrefixes[0]);
});

test("preserves record_send_investigation evidence, last safe primary page, and auxiliary mailbox check when primary tab lands on chrome-error://", async () => {
  const formUrl = "https://employer.example.test/apply/role-42";
  const portalUrl = "https://employer.example.test/applied";
  const errorUrl = "chrome-error://chromewebdata/";
  const mailUrl = "https://mail.google.com/mail/u/0/#inbox";
  let activeTab: "primary" | "aux_mail" = "primary";
  let primaryUrl = formUrl;
  let primaryBody = "Application form for Role 42.";

  const currentRawPage = (): RawApplyPage => {
    const tabs =
      activeTab === "aux_mail"
        ? [
            { id: "primary", url: primaryUrl, title: "Error", active: false, primary: true },
            { id: "aux_mail", url: mailUrl, title: "Inbox", active: true, primary: false },
          ]
        : [{ id: "primary", url: primaryUrl, title: "Employer", active: true, primary: true }];
    return page({
      url: activeTab === "aux_mail" ? mailUrl : primaryUrl,
      bodyText:
        activeTab === "aux_mail"
          ? "Application received for Role 42 at Employer Example."
          : primaryBody,
      tabs,
    });
  };

  const savedProgress: ApplicationAttemptProgress[] = [];
  const recordedOutcomes: Array<{ sendCallId: string; outcome: string; evidence: string; pageUrl: string | null }> = [];
  const input = config(currentRawPage(), {
    receiptOnly: true,
    priorUncertainSendIds: ["send-call-42"],
    saveAttemptProgress: (progress) => {
      savedProgress.push(structuredClone(progress));
    },
    recordSendOutcome: (decision) => {
      recordedOutcomes.push({
        sendCallId: decision.sendCallId,
        outcome: decision.outcome,
        evidence: decision.evidence,
        pageUrl: decision.pageUrl ?? null,
      });
      return Promise.resolve({
        recorded: true,
        sendCallId: decision.sendCallId,
        content: "Recorded confirmed.",
      });
    },
  });
  input.application.startingUrl = formUrl;
  input.hands = {
    ...input.hands,
    observe: () =>
      Promise.resolve(
        buildApplyFormObservation(currentRawPage(), "2026-12-14T00:00:00.000Z"),
      ),
    navigate: (url: string) => {
      if (url === portalUrl) {
        primaryUrl = errorUrl;
        primaryBody = "This page isn't working. ERR_EMPTY_RESPONSE";
      }
      return Promise.resolve({ ok: true as const, url: primaryUrl });
    },
    openTab: () => {
      activeTab = "aux_mail";
      return Promise.resolve({ ok: true as const, url: mailUrl, tabId: "aux_mail" });
    },
    closeTab: () => {
      activeTab = "primary";
      return Promise.resolve({ ok: true as const, url: primaryUrl });
    },
  };

  const client = model([
    { name: "navigate", args: { url: portalUrl, fresh: true } },
    {
      name: "record_send_investigation",
      args: { channel: "employer_site", result: "unavailable" },
    },
    { name: "open_tab", args: { url: mailUrl } },
    {
      name: "record_send_investigation",
      args: { channel: "mailbox", result: "receipt_observed" },
    },
    { name: "close_tab", args: { tabId: "aux_mail" } },
    {
      name: "record_send_outcome",
      args: {
        sendCallId: "send-call-42",
        outcome: "confirmed",
        evidence: "Mailbox confirmed delivery for Role 42 after employer portal was unavailable.",
      },
    },
    done,
  ]);

  const result = await runApplyAgent(input, client);
  expect(result.outcome).toBe("submitted");
  const latestProgress = savedProgress.at(-1);
  expect(latestProgress?.pageUrl).toBe(formUrl);
  expect(latestProgress?.investigations).toEqual(
    expect.arrayContaining([
      { channel: "employer_site", result: "unavailable" },
      { channel: "mailbox", result: "receipt_observed" },
    ]),
  );
  expect(recordedOutcomes).toEqual([
    expect.objectContaining({
      sendCallId: "send-call-42",
      outcome: "confirmed",
      pageUrl: formUrl,
    }),
  ]);
  expect(result.finalUrl).toBe(formUrl);
});

test("preserves receiptOnly investigation evidence via startingUrl fallback when the initial page is already chrome-error://", async () => {
  const formUrl = "https://employer.example.test/apply/role-99";
  const errorUrl = "chrome-error://chromewebdata/";
  const mailUrl = "https://mail.google.com/mail/u/0/#inbox";
  let activeTab: "primary" | "aux_mail" = "primary";

  const currentRawPage = (): RawApplyPage => {
    const tabs =
      activeTab === "aux_mail"
        ? [
            { id: "primary", url: errorUrl, title: "Error", active: false, primary: true },
            { id: "aux_mail", url: mailUrl, title: "Inbox", active: true, primary: false },
          ]
        : [{ id: "primary", url: errorUrl, title: "Error", active: true, primary: true }];
    return page({
      url: activeTab === "aux_mail" ? mailUrl : errorUrl,
      bodyText:
        activeTab === "aux_mail"
          ? "No confirmation emails found."
          : "This site can't be reached. ERR_CONNECTION_RESET",
      tabs,
    });
  };

  const savedProgress: ApplicationAttemptProgress[] = [];
  const input = config(currentRawPage(), {
    receiptOnly: true,
    priorUncertainSendIds: ["send-call-99"],
    saveAttemptProgress: (progress) => {
      savedProgress.push(structuredClone(progress));
    },
    recordSendOutcome: (decision) =>
      Promise.resolve({
        recorded: true,
        sendCallId: decision.sendCallId,
        content: "Recorded uncertain.",
      }),
  });
  input.application.startingUrl = formUrl;
  input.hands = {
    ...input.hands,
    observe: () =>
      Promise.resolve(
        buildApplyFormObservation(currentRawPage(), "2026-12-14T00:00:00.000Z"),
      ),
    openTab: () => {
      activeTab = "aux_mail";
      return Promise.resolve({ ok: true as const, url: mailUrl, tabId: "aux_mail" });
    },
    closeTab: () => {
      activeTab = "primary";
      return Promise.resolve({ ok: true as const, url: errorUrl });
    },
  };

  const client = model([
    {
      name: "record_send_investigation",
      args: { channel: "employer_site", result: "unavailable" },
    },
    { name: "open_tab", args: { url: mailUrl } },
    {
      name: "record_send_investigation",
      args: { channel: "mailbox", result: "no_receipt_observed" },
    },
    { name: "close_tab", args: { tabId: "aux_mail" } },
    {
      name: "record_send_outcome",
      args: {
        sendCallId: "send-call-99",
        outcome: "uncertain",
        evidence: "Employer site unavailable and no mailbox receipt observed.",
      },
    },
    done,
  ]);

  const result = await runApplyAgent(input, client);
  expect(result.outcome).toBe("uncertain");
  const latestProgress = savedProgress.at(-1);
  expect(latestProgress?.pageUrl).toBe(formUrl);
  expect(latestProgress?.investigations).toEqual(
    expect.arrayContaining([
      { channel: "employer_site", result: "unavailable" },
      { channel: "mailbox", result: "no_receipt_observed" },
    ]),
  );
});

// Batch 10 (WeTravel #707, Blackwall #710, Talk360 #715): the person's saved
// answer said how to handle a gross field, yet the prompt told the model never
// to convert net to gross, so it paused on a question the person had answered.
test("follows the person's saved net/gross rule for a gross pay field, and asks once only when no rule is saved", async () => {
  const salaryField = (): RawApplyControl => ({
    ...nameControl(),
    index: 1,
    id: "salary",
    name: "salary",
    label: "Expected annual gross salary (EUR)",
    value: "",
  });
  const savedRule = CandidateReusableAnswerSchema.parse({
    id: "form_answer_31",
    label: "Salary expectation",
    question: "What are your salary expectations?",
    answer:
      "Net (after tax): EUR 2,000 to 4,000 per month. If a form asks for gross, convert it as a careful person would or state that the figures are net.",
  });
  const netOnly = CandidateReusableAnswerSchema.parse({
    id: "form_answer_32",
    label: "Salary expectation",
    question: "What are your salary expectations?",
    answer: "Net (after tax): EUR 2,000 to 4,000 per month.",
  });

  // A saved rule for the other tax basis: the model follows it, no question.
  {
    const source = page({ controls: [nameControl(), salaryField()] });
    const input = config(source);
    input.authority.salaryDisclosure = "answer_from_profile";
    input.sources.reusableAnswers = [savedRule];
    const scripted = model([
      {
        name: "type",
        args: {
          ref: "c1",
          text: "54000",
          storedFactId: "answerLibrary.form_answer_31",
          groundedIn: [
            "Saved net EUR 2,000-4,000/month, midpoint 3,000 x 12 = 36,000 net; converted to about 54,000 gross as the saved rule asks",
            "answerLibrary.form_answer_31",
          ],
        },
      },
      done,
    ]);
    const result = await runApplyAgent(input, scripted);
    const opening = vi.mocked(scripted.chatWithTools).mock.calls[0][0];
    const system = String(opening[0]?.content).replace(/\s+/gu, " ");
    const sent = JSON.stringify(opening);
    expect(system).toContain("net↔gross per saved rule, else ask once");
    expect(system).not.toContain("never convert net↔gross");
    expect(sent).toContain(
      "When they give a rule for a field on another tax basis (for example convert net to gross as a careful person would, or state that the figures are net), follow that rule directly without asking again",
    );
    expect(sent).toContain(
      "If a form asks for gross, convert it as a careful person would or state that the figures are net.",
    );
    expect(result.pauses).toEqual([]);
    expect(result.outcome).not.toBe("paused");
    expect(
      result.reviewFilled?.find(
        ({ label }) => label === "Expected annual gross salary (EUR)",
      )?.answer.value,
    ).toBe("54000");
  }

  // No saved figure or rule on the field's basis: the model asks once.
  {
    const source = page({ controls: [nameControl(), salaryField()] });
    const input = config(source);
    input.authority.salaryDisclosure = "answer_from_profile";
    input.sources.reusableAnswers = [netOnly];
    const scripted = model([
      {
        name: "finish",
        args: {
          reason: "The form asks for gross pay and only a net range is saved.",
          needsPerson: true,
          forPerson: [
            {
              ref: "c1",
              question:
                "What gross annual salary should I enter? Your saved range is net.",
            },
          ],
        },
      },
    ]);
    const result = await runApplyAgent(input, scripted);
    const sent = JSON.stringify(
      vi.mocked(scripted.chatWithTools).mock.calls[0][0],
    );
    expect(sent).toContain(
      "Only when no saved figure matches the field's tax basis and the person gave no such rule, ask once rather than inventing a net-gross multiplier.",
    );
    expect(result.outcome).toBe("paused");
    expect(result.pauses).toHaveLength(1);
    expect(result.pauses[0]?.code).toBe("question_needs_you");
    expect(result.pauses[0]?.questions?.[0]?.prompt).toContain(
      "gross annual salary",
    );
  }
});

// Batch 3 (EverAI #726 / Needs you #333): a gross EUR band choice paused with
// "no gross conversion rule" while the person's saved global answer gave one
// and the profile range said after_tax. The model reads both, beside each
// other, and picks the band from the person's rule without a question.
test("a gross EUR band choice follows the saved net/gross rule beside an after-tax profile range", async () => {
  const bands = [
    "Up to 70,000€",
    "70,000€ - 80,000€",
    "80,000€ - 90,000€",
    "90,000€ - 100,000€",
    "100,000€ - 110,000€",
    "110,000€ - 120,000€",
    "120,000€ - 130,000€",
    "More than 130,000€",
  ];
  const source = page({
    controls: [
      nameControl(),
      {
        ...nameControl(),
        index: 1,
        id: "comp",
        name: "comp",
        tagName: "select",
        inputType: "",
        label: "What is your expected annual compensation (gross, in EUR)?",
        hint: "If you prefer to be paid in another currency, simply convert to EUR and pick the closest range.",
        value: "",
        options: bands,
      },
    ],
  });
  const input = config(source);
  input.hands.chooseOption = (ref, option) => {
    const control = source.controls.find(
      (entry) => (entry.ref ?? `c${entry.index}`) === ref,
    );
    if (control) {
      control.value = option;
      control.selectedOptionLabel = option;
    }
    return Promise.resolve({ ok: true, observedValue: option });
  };
  input.authority.salaryDisclosure = "answer_from_profile";
  input.sources.preferences = JobSearchPreferencesSchema.parse({
    minimumSalaryUsd: null,
    approvalMode: "review_before_submit",
    tailoringMode: "balanced",
    compensation: {
      minimum: 2000,
      maximum: 4000,
      interval: "month",
      currency: "EUR",
      currencyStatus: "explicit",
      taxBasis: "after_tax",
    },
  });
  input.sources.reusableAnswers = [
    CandidateReusableAnswerSchema.parse({
      id: "form_answer_31",
      kind: "other",
      label:
        "Salary expectation: is the pay range gross or net (before or after tax)?",
      question:
        "Salary expectation: is the pay range gross or net (before or after tax)?",
      answer:
        "Net (after tax): EUR 2,000 to 4,000 per month after tax, which is also the range in my profile. If a form asks for gross, convert it as a careful person would or state that the figures are net.",
      context: {
        options: [],
        siteOrigin: "",
        scope: "global",
        savedAt: 1797000000000,
        givenBy: "person",
        country: "",
      },
    }),
  ];
  const scripted = model([
    {
      name: "select",
      args: {
        ref: "c1",
        option: "Up to 70,000€",
        storedFactId: "answerLibrary.form_answer_31",
        groundedIn: [
          "Saved net EUR 2,000-4,000/month, midpoint 3,000 x 12 = 36,000 net a year; as gross under ordinary European income tax it stays well under 70,000, so the saved rule picks Up to 70,000€",
          "answerLibrary.form_answer_31",
        ],
      },
    },
    done,
  ]);
  const result = await runApplyAgent(input, scripted);
  const opening = vi.mocked(scripted.chatWithTools).mock.calls[0][0];
  const system = String(opening[0]?.content).replace(/\s+/gu, " ");
  const sent = JSON.stringify(opening);
  // What the model is told to read together.
  expect(system).toContain(
    "Read preferences.compensation and saved pay answers/rules for gross/net",
  );
  expect(system).toContain("net↔gross per saved rule, else ask once");
  expect(sent).toContain(
    "The rule covers a typed amount and a banded or range choice alike",
  );
  expect(sent).toContain(
    "read every saved pay answer before concluding there is none",
  );
  // What the model reads: the after-tax profile range with its pointer, and
  // the saved rule itself, both unaltered.
  expect(sent).toContain('\\"taxBasis\\":\\"after_tax\\"');
  expect(sent).toContain(
    "preferences.compensation holds the person's pay figures and their tax basis only.",
  );
  expect(sent).toContain(
    "If a form asks for gross, convert it as a careful person would or state that the figures are net.",
  );
  expect(sent).toContain("answerLibrary.form_answer_31");
  // No multiplier of ours anywhere in what the model reads.
  expect(sent).not.toMatch(/1\.35|1\.55|net-to-gross/u);
  expect(result.pauses).toEqual([]);
  expect(result.outcome).not.toBe("paused");
  expect(
    result.reviewFilled?.find(({ label }) => label.includes("gross, in EUR"))
      ?.answer.value,
  ).toBe("Up to 70,000€");
});

// Batch 10 (Crosslake #708, Lever): Submit opened an hCaptcha, nothing reached
// the employer, and the run settled uncertain with no Needs you card because
// the press was never recorded as held behind the challenge.
test.each(["held by the challenge", "reached the employer"] as const)(
  "a Send press that opened a CAPTCHA and %s is recorded by the model and handed off on the open form",
  async (scenario) => {
    const formUrl = "https://jobs.lever.example.test/acme/123/apply";
    const source = page({ url: formUrl });
    const input = config(source);
    input.authority.mode = "autonomous_submit";
    input.authority.submitAuthorized = true;
    const requestsAfterClick =
      scenario === "held by the challenge"
        ? [
            {
              method: "POST",
              host: "api.hcaptcha.example.test",
              path: "/getcaptcha/site",
              status: 200,
              failure: null,
              finalSubmit: false,
            },
          ]
        : [
            {
              method: "POST",
              host: "jobs.lever.example.test",
              path: "/acme/123/apply",
              status: 502,
              failure: null,
              finalSubmit: true,
            },
          ];
    input.submitApplication = () => {
      source.bodyText = "Please complete the security check to continue.";
      return Promise.resolve({
        outcome: "outcome_uncertain",
        sendCallId: "send-1",
        requestsAfterClick,
        content: `Send ledger: sendCallId=send-1, outcome_uncertain. Network requests the harness observed during the press: ${JSON.stringify(requestsAfterClick)}.`,
      });
    };
    const recorded: Array<{ sendCallId: string; outcome: string }> = [];
    input.recordSendOutcome = (decision) => {
      recorded.push({
        sendCallId: decision.sendCallId,
        outcome: decision.outcome,
      });
      return Promise.resolve({ recorded: true, content: "Recorded outcome" });
    };
    const held = scenario === "held by the challenge";
    const scripted = model([
      { name: "submit_application", id: "send-1", args: { ref: "a0" } },
      {
        name: "record_send_outcome",
        args: {
          sendCallId: "send-1",
          outcome: held ? "failed" : "uncertain",
          evidence: held
            ? "Submit opened an hCaptcha on the still-open form; no request reached the employer."
            : "The employer's apply POST returned 502 while a challenge appeared; delivery unclear.",
        },
      },
      {
        name: "finish",
        args: {
          reason: "The hCaptcha on the open form needs the person.",
          needsPerson: true,
          forPerson: [
            {
              onPage: "captcha",
              instructions:
                "Solve the security check on the open application, then press Check again.",
            },
          ],
        },
      },
    ]);
    const tools = new Map<string, string>();
    const result = await runApplyAgent(input, {
      async chatWithTools(messages, offered, options) {
        for (const tool of offered)
          tools.set(tool.function.name, tool.function.description ?? "");
        return scripted.chatWithTools(messages, offered, options);
      },
    });

    // The model is told what a challenge-held press means and that an
    // employer request with an unclear answer stays uncertain.
    expect(tools.get("submit_application")).toContain(
      "A press that only opened a CAPTCHA or other challenge on the still-open form, with no request reaching the employer's site, has not sent the application: record it failed, then solve the challenge or hand it off with onPage: captcha.",
    );
    expect(tools.get("record_send_outcome")).toContain(
      "the application is held behind the challenge and was not sent: record failed with that evidence",
    );
    expect(tools.get("record_send_outcome")).toContain(
      "A request that reached the employer with an unclear result stays uncertain.",
    );
    const system = String(
      vi.mocked(scripted.chatWithTools).mock.calls[0]?.[0][0]?.content,
    ).replace(/\s+/gu, " ");
    expect(system).toContain("failed (unsent/challenge-held)");
    expect(system).not.toContain("challenge alone stays uncertain");

    // The harness records exactly what the model decided and keeps the
    // captcha handoff on the open form.
    expect(recorded).toEqual([
      { sendCallId: "send-1", outcome: held ? "failed" : "uncertain" },
    ]);
    expect(result.outcome).toBe("paused");
    expect(result.finalUrl).toBe(formUrl);
    expect(result.pauses).toHaveLength(1);
    expect(result.pauses[0]?.blocker).toMatchObject({
      code: "security_challenge",
      requiresPerson: true,
    });
  },
);

// Batch 10 (Chainguard #709, Greenhouse): 21 switch_tab calls while waiting
// for the emailed code. Waiting belongs on the mailbox tab.
test("waits for an emailed code on the mailbox tab and switches back to the form once", async () => {
  const code = "731905";
  const formUrl = "https://boards.greenhouse.example.test/acme/jobs/9/verify";
  const mailUrl = "https://mail.google.com/mail/u/0/";
  const employer = page({
    url: formUrl,
    bodyText: "We sent a security code to your email.",
    controls: [
      {
        ...nameControl(),
        autocomplete: "one-time-code",
        label: "Security code",
        value: "",
      },
    ],
  });
  const source = { ...employer };
  const formTab = {
    id: "form",
    url: formUrl,
    title: "Verify your email",
    active: true,
    primary: true,
  };
  source.tabs = [formTab];
  const input = config(source);
  const mailTabs = [
    { ...formTab, active: false },
    { id: "mail", url: mailUrl, title: "Inbox", active: true, primary: false },
  ];
  input.hands.openTab = (url: string) => {
    Object.assign(source, {
      url,
      title: "Inbox",
      bodyText: "Inbox. No new messages.",
      controls: [],
      tabs: mailTabs,
    });
    return Promise.resolve({ ok: true as const, url });
  };
  const waits: Array<{ ms: number; url: string | null | undefined }> = [];
  input.hands.wait = (ms: number) => {
    waits.push({ ms, url: source.url });
    if (source.url === mailUrl)
      source.bodyText = `Inbox. Greenhouse: your security code is ${code}.`;
    return Promise.resolve();
  };
  const switchTab = vi.fn(() => {
    Object.assign(source, employer, { tabs: [formTab] });
    return Promise.resolve({ ok: true as const, url: formUrl });
  });
  input.hands.switchTab = switchTab;
  input.hands.closeTab = () => Promise.resolve({ ok: true as const, url: formUrl });
  input.hands.closeAuxiliaryTabs = () => Promise.resolve();
  const scripted = model([
    { name: "open_tab", args: { url: mailUrl } },
    { name: "record_verification_code_lookup", args: { status: "not_found" } },
    { name: "wait", args: { milliseconds: 8000 } },
    { name: "record_verification_code_lookup", args: { status: "matched" } },
    { name: "switch_tab", args: { tabId: "form" } },
    { name: "type", args: { ref: "c0", text: code } },
    done,
  ]);
  const tools = new Map<string, string>();
  await runApplyAgent(input, {
    async chatWithTools(messages, offered, options) {
      for (const tool of offered)
        tools.set(tool.function.name, tool.function.description ?? "");
      return scripted.chatWithTools(messages, offered, options);
    },
  });

  const calls = vi.mocked(scripted.chatWithTools).mock.calls;
  const system = String(calls[0]?.[0][0]?.content).replace(/\s+/gu, " ");
  expect(system).toContain(
    "For emailed codes, open_tab to signed-in Gmail, stay there (wait 5–10s, recheck) until it arrives, call record_verification_code_lookup, switch_tab back once to type it, close_tab.",
  );
  expect(tools.get("wait")).toContain(
    "While an emailed verification code has not arrived yet, stay on the mailbox tab and wait 5000 to 10000 between inbox checks instead of switching back and forth between tabs.",
  );
  expect(tools.get("record_verification_code_lookup")).toContain(
    "When the email has not arrived yet, stay on this mailbox tab: wait 5000 to 10000 and check the inbox again",
  );
  const toolResults = (calls.at(-1)?.[0] ?? [])
    .filter((message) => message.role === "tool")
    .map((message) => String(message.content));
  expect(toolResults[1]).toContain(
    "The code has not arrived in this mailbox yet: stay on this tab, wait 5000 to 10000 and check the inbox again; switch back to the form only to type the code.",
  );
  expect(toolResults[3]).toContain(
    "switch_tab to the form to type the code, then close_tab this mailbox.",
  );
  // The open_tab result names every task tab with its id and title.
  const opened = (calls[1]?.[0] ?? [])
    .filter((message) => message.role === "tool")
    .map((message) => String(message.content));
  expect(opened[0]).toContain('"id":"mail"');
  expect(opened[0]).toContain('"title":"Inbox"');
  expect(opened[0]).toContain('"title":"Verify your email"');
  // The wait ran on the mailbox, and the form was reached with one switch.
  expect(waits).toEqual([{ ms: 8000, url: mailUrl }]);
  expect(switchTab).toHaveBeenCalledOnce();
});

test("preserves monotonic historyChars and frozen opening history blocks when unrelated applications cross a block boundary and URL advances mid-run", async () => {
  const overviewUrl = "https://apply.workable.com/uni-systems/j/B78254C576";
  const applyFormUrl = "https://apply.workable.com/uni-systems/j/B78254C576/apply/";
  let currentUrl = overviewUrl;
  let historyCall = 0;

  const makeUnrelatedApp = (index: number) => ({
    source: "applications" as const,
    id: 100 + index,
    jobId: 1000 + index,
    company: `Other Employer ${index}`,
    title: `Role ${index} with detailed description text`,
    location: "Remote",
    mode: "autonomous_submit" as const,
    state: "needs_you" as const,
    attempt: 1,
    queuedAt: `2026-12-15T10:${String(index).padStart(2, "0")}:00.000Z`,
    updatedAt: `2026-12-15T10:${String(index).padStart(2, "0")}:30.000Z`,
    submittedAt: null,
    url: `https://other-${index}.example.test/jobs/${index}`,
    applyUrl: `https://other-${index}.example.test/jobs/${index}/apply`,
    error: null,
    submissionOutcome: null,
  });

  // 23 unrelated apps = 2 complete blocks (16) + 1 partial block (7).
  // Adding a 24th unrelated app crosses HISTORY_ROWS_PER_BLOCK = 8 (3*8 = 24),
  // which previously shifted completeHistory and dropped 7 rows from partialHistory.
  const baseApps = Array.from({ length: 23 }, (_, i) => makeUnrelatedApp(i + 1));

  const source = page({
    url: overviewUrl,
    controls: [{ ...nameControl(), index: 0, value: "" }],
  });
  const input = config(source);
  input.application.startingUrl = overviewUrl;
  input.hands.observe = () =>
    Promise.resolve(
      buildApplyFormObservation(
        page({
          url: currentUrl,
          controls: [{ ...nameControl(), index: 0, value: "" }],
        }),
        "2026-12-15T14:21:00.000Z",
      ),
    );
  input.readApplicationHistory = () => {
    historyCall += 1;
    // Turn 1..2: 23 unrelated apps, no open questions.
    // Turn 3 (after URL moves to /apply/): 24th unrelated app queued + sibling opens a Needs you card.
    const apps =
      historyCall >= 3 ? [...baseApps, makeUnrelatedApp(24)] : baseApps;
    const openNeedsYouQuestions =
      historyCall >= 3
        ? [
            {
              id: 346,
              prompt: "Polish language level?",
              input: "text" as const,
              multiple: false,
              options: [],
              answerScope: "global" as const,
              siteOrigin: "https://jobs.lever.co",
              country: "PL",
              applications: [
                { id: 736, jobId: 9344, company: "XTB", title: "Lead" },
              ],
            },
          ]
        : [];
    return Promise.resolve({
      history: { applications: apps, tracker: [] },
      priorSiteSendOutcomes: [],
      openNeedsYouQuestions,
    });
  };

  const capturedTurns: Array<{ prefix: string[]; totalChars: number }> = [];
  const client: LLMClient = {
    chatWithTools: (messages) => {
      // system(0), owner(1), completeBlock1(2), completeBlock2(3), partialBlock(4)
      capturedTurns.push({
        prefix: messages.slice(0, 5).map((m) => String(m.content)),
        totalChars: JSON.stringify(messages).length,
      });
      const turn = capturedTurns.length;
      if (turn === 1) {
        currentUrl = applyFormUrl;
        return Promise.resolve({
          content: "",
          appendOnlyHistory: true,
          toolCalls: [
            {
              id: "call_1",
              type: "function",
              function: { name: "observe", arguments: "{}" },
            },
          ],
        });
      }
      if (turn === 2) {
        return Promise.resolve({
          content: "",
          appendOnlyHistory: true,
          toolCalls: [
            {
              id: "call_2",
              type: "function",
              function: {
                name: "type",
                arguments: JSON.stringify({ ref: "c0", text: "Robin Ashford" }),
              },
            },
          ],
        });
      }
      return Promise.resolve({
        content: "",
        appendOnlyHistory: true,
        toolCalls: [
          {
            id: "call_3",
            type: "function",
            function: {
              name: "finish",
              arguments: JSON.stringify({ reason: "Done", forPerson: [] }),
            },
          },
        ],
      });
    },
  };

  const result = await runApplyAgent(input, client);
  expect(capturedTurns).toHaveLength(3);
  // Turn 1 -> Turn 2 (URL moved /job -> /apply/ with no matching sibling): opening prefix untouched.
  expect(capturedTurns[1]?.prefix).toEqual(capturedTurns[0]?.prefix);
  // Turn 2 -> Turn 3 (24th unrelated app crossed 8-row block boundary + sibling opened Needs you):
  // owner, completeHistory blocks, and partialHistory remain 100% byte-identical and historyChars never shrinks.
  expect(capturedTurns[2]?.prefix).toEqual(capturedTurns[0]?.prefix);
  const requestChars = (result.timing?.requests ?? []).map((r) => r.historyChars);
  expect(requestChars).toHaveLength(3);
  expect(requestChars[1]).toBeGreaterThanOrEqual(requestChars[0] ?? 0);
  expect(requestChars[2]).toBeGreaterThanOrEqual(requestChars[1] ?? 0);
});

test("multi-step async multipart chooser upload with cleared input preserves file_uploaded proof across screening-questions while unconfirmed upload stays upload_unconfirmed", async () => {
  type CapturedSnapshot = Parameters<
    NonNullable<ApplyAgentConfig["submitApplication"]>
  >[1];
  const resumeBytes = new Uint8Array([37, 80, 68, 70, 45, 49, 46, 55, 42]);
  const resumeSha = createHash("sha256").update(resumeBytes).digest("hex");
  const fileName = "candidate-resume.pdf";
  const documentId = "document_resume_sr_multistep";

  for (const scenario of ["accepted", "unconfirmed"] as const) {
    const step1Url =
      "https://jobs.ats-multistep.test/oneclick-ui/company/demo/publication/posting-sr-1";
    const step2Url = `${step1Url}/screening-questions`;
    const hiddenFile: RawApplyControl = {
      ...nameControl(),
      index: 0,
      id: "resume-input",
      name: "file",
      inputType: "file",
      label: "Resume",
      value: "",
      upload: {
        described: "",
        nearby: "Drop your resume here or browse files",
        shown: false,
        inputFiles: [],
      },
    };
    const current = page({
      url: step1Url,
      headings: [{ level: 1, text: "Personal Information" }],
      controls: [hiddenFile],
      actions: [
        { index: 0, label: "Browse files", visible: true, disabled: false },
        { index: 1, label: "Next", visible: true, disabled: false },
      ],
    });
    const captured: CapturedSnapshot[] = [];
    const input = config(current, {
      submitApplication: (_decision, snapshot) => {
        captured.push(snapshot);
        return Promise.resolve({
          outcome: "submitted" as const,
          sendCallId: `send-sr-${scenario}`,
          content: "Submitted.",
        });
      },
    });
    input.authority.mode = "autonomous_submit";
    input.application.startingUrl = step1Url;
    input.sources.documents = [
      {
        id: documentId,
        fileName,
        label: "Tailored resume",
        kind: "resume",
        mimeType: "application/pdf",
        loadBytes: () => Promise.resolve(resumeBytes),
      },
    ];
    input.hands.uploadFile = () => {
      // Widget clears input.value = "" synchronously after picking the file.
      hiddenFile.upload = {
        described: "",
        nearby: "Drop your resume here or browse files",
        shown: false,
        selectedFileName: fileName,
        selectedFileSize: resumeBytes.length,
        inputFiles: [],
        ...(scenario === "accepted"
          ? {
              network: "accepted" as const,
              requests: [
                {
                  endpoint: "jobs.ats-multistep.test/oneclick-ui/api/v1/attachments",
                  status: 201,
                  blocked: false,
                },
              ],
            }
          : {}),
      };
      current.uploads = [{ fileName, network: scenario }];
      return Promise.resolve({
        ok: true,
        observedValue: `${fileName} was selected, then the page cleared the input. Check the site's upload response.`,
        attachedControlRef: "c0",
      });
    };
    input.hands.clickElement = () => {
      current.url = step2Url;
      current.headings = [{ level: 1, text: "Preliminary questions" }];
      current.controls = [
        {
          ...nameControl(),
          index: 0,
          label: "Are you eligible to work remotely?",
          value: "Yes",
        },
      ];
      current.actions = [
        { index: 0, label: "Submit", visible: true, disabled: false },
      ];
      return Promise.resolve({ ok: true, observedValue: "Next" });
    };

    const result = await runApplyAgent(
      input,
      model([
        {
          name: "upload",
          args: { ref: "a0", documentId, method: "chooser" },
        },
        { name: "click", args: { ref: "a1" } },
        {
          name: "submit_application",
          id: `send-sr-${scenario}`,
          args: { ref: "a0" },
        },
        done,
      ]),
    );
    expect(captured).toHaveLength(1);
    if (scenario === "accepted") {
      expect(captured[0]?.review.reviewAttachments).toEqual([
        expect.objectContaining({
          fileName,
          documentId,
          savedSha256: resumeSha,
        }),
      ]);
      expect(captured[0]?.review.attachmentReceipt).toEqual({
        mode: "file_uploaded",
        fileInputObserved: true,
        uploadsAttempted: 1,
      });
      expect(result.attachmentReceipt).toEqual({
        mode: "file_uploaded",
        fileInputObserved: true,
        uploadsAttempted: 1,
      });
    } else {
      expect(captured[0]?.review.reviewAttachments).toEqual([]);
      expect(captured[0]?.review.attachmentReceipt).toEqual({
        mode: "upload_unconfirmed",
        fileInputObserved: true,
        uploadsAttempted: 1,
      });
      expect(result.attachmentReceipt).toEqual({
        mode: "upload_unconfirmed",
        fileInputObserved: true,
        uploadsAttempted: 1,
      });
    }
  }
});

test("no-file quick-apply modal records no_file_input or stored_profile without taint from profile routes or off-form background file inputs", async () => {
  type CapturedSnapshot = Parameters<
    NonNullable<ApplyAgentConfig["submitApplication"]>
  >[1];

  // Case 1: Primary tab visits profile route with file input, then submits a
  // zero-input <form> modal while an off-form <form> file input sits behind it.
  const profileUrl = "https://board.nofile.test/profile/edit";
  const jobUrl = "https://board.nofile.test/jobs/5314677-software-engineer";
  const bgFileControl: RawApplyControl = {
    ...nameControl(),
    index: 0,
    formIndex: 0,
    scopeKey: "scope:profile",
    inputType: "file",
    label: "Profile Resume",
    value: "",
    upload: {
      described: "",
      nearby: "Upload profile resume",
      shown: false,
      inputFiles: [],
    },
  };
  const current = page({
    url: profileUrl,
    controls: [bgFileControl],
    actions: [
      {
        index: 0,
        label: "Open role",
        visible: true,
        disabled: false,
      },
    ],
  });
  const captured: CapturedSnapshot[] = [];
  const input = config(current, {
    submitApplication: (_decision, snapshot) => {
      captured.push(snapshot);
      return Promise.resolve({
        outcome: "submitted" as const,
        sendCallId: "send-nofile-modal-1",
        content: "Submitted.",
      });
    },
  });
  input.authority.mode = "autonomous_submit";
  input.application.startingUrl = profileUrl;
  input.hands.clickElement = () => {
    current.url = jobUrl;
    current.controls = [bgFileControl];
    current.actions = [
      {
        index: 0,
        formIndex: 1,
        scopeKey: "scope:apply-modal",
        label: "Send application",
        visible: true,
        disabled: false,
      },
    ];
    return Promise.resolve({ ok: true, observedValue: "Open role" });
  };
  const result = await runApplyAgent(
    input,
    model([
      { name: "click", args: { ref: "a0" } },
      {
        name: "submit_application",
        id: "send-nofile-modal-1",
        args: { ref: "a0" },
      },
      done,
    ]),
  );
  expect(result.reviewAttachments).toEqual([]);
  expect(captured[0]?.review.attachmentReceipt).toEqual({
    mode: "no_file_input",
    fileInputObserved: false,
    uploadsAttempted: 0,
  });
  expect(result.attachmentReceipt).toEqual({
    mode: "no_file_input",
    fileInputObserved: false,
    uploadsAttempted: 0,
  });

  // Case 2: Auxiliary tab modal with note textarea + off-form background file
  // input + read-only savedResume records stored_profile with fileInputObserved: false.
  const auxModalUrl = "https://board.nofile.test/jobs/5314677-staff-engineer";
  const auxPage = page({
    url: "https://board.nofile.test/jobs",
    controls: [],
    actions: [{ index: 0, label: "Apply", visible: true, disabled: false }],
    tabs: [
      {
        id: "primary",
        url: "https://board.nofile.test/jobs",
        title: "Jobs",
        primary: true,
        active: true,
      },
    ],
  });
  const auxCaptured: CapturedSnapshot[] = [];
  const auxInput = config(auxPage, {
    submitApplication: (_decision, snapshot) => {
      auxCaptured.push(snapshot);
      return Promise.resolve({
        outcome: "submitted" as const,
        sendCallId: "send-aux-nofile-1",
        content: "Submitted.",
      });
    },
  });
  auxInput.authority.mode = "autonomous_submit";
  auxInput.hands.openTab = (url: string) => {
    auxPage.url = url;
    auxPage.controls = [
      bgFileControl,
      {
        ...nameControl(),
        index: 1,
        formIndex: 1,
        scopeKey: "scope:apply-modal",
        tagName: "textarea",
        inputType: "textarea",
        label: "What interests you about working for this company?",
        value: "Building developer infrastructure.",
      },
    ];
    auxPage.actions = [
      {
        index: 0,
        formIndex: 1,
        scopeKey: "scope:apply-modal",
        label: "Send application",
        visible: true,
        disabled: false,
      },
    ];
    auxPage.tabs = [
      {
        id: "primary",
        url: "https://board.nofile.test/jobs",
        title: "Jobs",
        primary: true,
        active: false,
      },
      {
        id: "aux-modal",
        url,
        title: "Apply",
        primary: false,
        active: true,
      },
    ];
    return Promise.resolve({ ok: true as const, url });
  };
  const auxResult = await runApplyAgent(
    auxInput,
    model([
      { name: "open_tab", args: { url: auxModalUrl } },
      {
        name: "submit_application",
        id: "send-aux-nofile-1",
        args: { ref: "a0", savedResume: "Candidate_Profile_Resume.pdf" },
      },
      done,
    ]),
  );
  expect(auxResult.reviewAttachments).toEqual([]);
  expect(auxCaptured[0]?.review.attachmentReceipt).toEqual({
    mode: "stored_profile",
    selectedResumeLabel: "Candidate_Profile_Resume.pdf",
    fileInputObserved: false,
    uploadsAttempted: 0,
  });
  expect(auxResult.attachmentReceipt).toEqual({
    mode: "stored_profile",
    selectedResumeLabel: "Candidate_Profile_Resume.pdf",
    fileInputObserved: false,
    uploadsAttempted: 0,
  });
});

test("post-Submit blank hCaptcha with zero employer POST settles failed and switches to paired Chrome, while an uncertain POST stays put", async () => {
  const employerUrl = "https://jobs.lever.co/acme/role-42/apply";
  const blankForm = () =>
    page({
      url: employerUrl,
      actions: [
        {
          index: 0,
          label: "Submit application",
          visible: true,
          disabled: false,
        },
      ],
    });

  // Case 1: Zero employer POST + unsent form remains + blank post-Submit challenge.
  // Model settles failed in finish.sendOutcome and switches with onPage: captcha + continueInCompanion: true.
  const noPostInput = config(blankForm(), {
    companion: { state: "available" },
  });
  noPostInput.authority.mode = "autonomous_submit";
  noPostInput.submitApplication = vi.fn(() =>
    Promise.resolve({
      outcome: "not_submitted" as const,
      content: "Send press recorded. No request reached the employer host.",
      requestsAfterClick: [],
    }),
  );
  noPostInput.recordSendOutcome = vi.fn().mockResolvedValue({
    recorded: true,
    content: "Outcome recorded.",
  });

  const switched = await runApplyAgent(
    noPostInput,
    model([
      { name: "submit_application", id: "lever-blank-send-1", args: { ref: "a0" } },
      {
        name: "finish",
        args: {
          reason:
            "Post-Submit hCaptcha stayed blank in Nestor's browser; zero requests reached the employer and the unsent form remains.",
          needsPerson: true,
          continueInCompanion: true,
          sendOutcome: {
            sendCallId: "lever-blank-send-1",
            outcome: "failed",
            evidence:
              "No POST/PUT/PATCH reached jobs.lever.co and the unsent application form remained open behind the blank hCaptcha.",
          },
          forPerson: [
            {
              onPage: "captcha",
              instructions:
                "Complete the hCaptcha in your paired browser and submit the form.",
            },
          ],
        },
      },
    ]),
  );
  expect(switched.pauses[0]?.blocker?.code).toBe("security_challenge");
  expect(switched.companionContinuation).toEqual({
    failedSendIds: ["lever-blank-send-1"],
  });
  expect(switched.handoffEntryUrl).toBe(employerUrl);

  // Case 2: A POST reached the employer and outcome stays uncertain -> never switch (no double-send).
  const uncertainInput = config(blankForm(), {
    companion: { state: "available" },
  });
  uncertainInput.authority.mode = "autonomous_submit";
  uncertainInput.submitApplication = vi.fn(() =>
    Promise.resolve({
      outcome: "outcome_uncertain" as const,
      content: "Send press recorded. Request reached the employer.",
      requestsAfterClick: [
        {
          method: "POST",
          host: "jobs.lever.co",
          path: "/acme/role-42/apply",
          status: 200,
          finalSubmit: true,
          failure: null,
        },
      ],
    }),
  );
  uncertainInput.recordSendOutcome = vi.fn().mockResolvedValue({
    recorded: true,
    content: "Outcome recorded.",
  });

  const stayed = await runApplyAgent(
    uncertainInput,
    model([
      { name: "submit_application", id: "lever-posted-send-1", args: { ref: "a0" } },
      {
        name: "finish",
        args: {
          reason: "Request reached jobs.lever.co; outcome is uncertain.",
          needsPerson: true,
          continueInCompanion: true,
          sendOutcome: {
            sendCallId: "lever-posted-send-1",
            outcome: "uncertain",
            evidence: "POST to jobs.lever.co returned 200 without visible receipt.",
          },
          forPerson: [
            {
              onPage: "captcha",
              instructions: "Verify whether the application was received.",
            },
          ],
        },
      },
    ]),
  );
  expect(stayed.companionContinuation).toBe("keep_page");
});
