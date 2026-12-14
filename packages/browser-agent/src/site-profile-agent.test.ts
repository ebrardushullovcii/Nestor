import {
  CandidateReusableAnswerSchema,
  JobSearchPreferencesSchema,
  JobSiteSchema,
  NEW_PROFILE_BROWSER_PERMISSIONS,
  type ApplyUploadFile,
  type JobSiteProfileReport,
  type RawApplyControl,
  type RawApplyPage,
} from "@nestor/contracts";
import { expect, test, vi } from "vitest";
import { createProfile } from "./agent.test-fixtures";
import {
  buildApplyFormObservation,
  runSiteProfileAgent,
  type SiteProfileAgentInput,
} from "./index";

const origin = "https://careers.example.test";
const email = "alex@example.test";
const publicUrl = origin + "/people/alex";
const now = "2026-12-14T10:00:00Z";
const saved: JobSiteProfileReport = {
  account: "created",
  profile: "saved",
  resume: "uploaded",
  summary:
    "Created the account and saved the profile and original CV. Please review your profile.",
  updatedFields: ["Headline", "CV"],
  remaining: [],
  profileUrl: publicUrl,
};

function field(
  index: number,
  label: string,
  inputType = "text",
): RawApplyControl {
  return {
    index,
    ref: "c" + index,
    tagName: "input",
    inputType,
    role: "",
    id: "f" + index,
    name: "f" + index,
    label,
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
    options: [],
    selectedOptionLabel: "",
  };
}

function fixture(...script: [string, unknown][]) {
  const action = (ref: string, label: string) => ({
    ref,
    index: Number(ref.slice(1)),
    label,
    visible: true,
    disabled: false,
  });
  const page: RawApplyPage = {
    url: origin,
    title: "Candidates",
    bodyText: "Sign in or register",
    controls: [field(0, "Email", "email"), field(1, "Password", "password")],
    actions: [action("a1", "Register"), action("a2", "Sign in")],
    links: [],
    headings: [],
    clickables: [],
    openedTabs: [],
    loading: false,
    validationErrors: [],
    stepLabel: null,
  };
  const editor = () => {
    page.url = origin + "/edit";
    page.bodyText = "Signed in. Edit your candidate profile.";
    page.controls = [field(2, "Headline"), field(3, "CV", "file")];
    page.actions = [action("a3", "Save profile"), action("a4", "Easy Apply")];
  };
  const bytes = new Uint8Array([0, 1, 2, 255]);
  const loadBytes = vi.fn(() => Promise.resolve(bytes));
  const click = vi.fn((ref: string) => {
    if (ref === "a1" || ref === "a2") editor();
    if (ref === "a3") {
      page.url = publicUrl + "?token=private-token#hidden";
      page.bodyText =
        "Saved. Public profile. " +
        page.controls[0]?.value +
        " " +
        page.controls[1]?.value;
    }
    return Promise.resolve({ ok: true as const, observedValue: ref });
  });
  const unexpected = vi.fn(() =>
    Promise.reject(new Error("Unexpected action")),
  );
  const generate = vi.fn(() =>
    Promise.resolve({
      ok: true,
      credentialId: "draft",
      origin,
      username: email,
      message: "Draft filled",
    }),
  );
  const resolve = vi.fn(() => Promise.resolve(true));
  const fillSaved = vi.fn(() => Promise.resolve(true));
  const cleanup = vi.fn(() => Promise.resolve());
  const history: string[] = [];
  const input: SiteProfileAgentInput = {
    site: JobSiteSchema.parse({
      id: 1,
      url: origin,
      label: "Synthetic board",
      enabled: true,
      lane: "auto",
      provider: null,
      health: "unknown",
      lastSearchedAt: null,
      signInState: "unknown",
      customInstructions: "Keep my public bio.",
      instructionStatus: "validated",
      validatedInstructionId: null,
      draftInstructionId: null,
      lastDebugRunId: null,
      lastVerifiedAt: null,
      staleReason: null,
    }),
    profile: createProfile(),
    intendedEmail: email,
    browserPermissions: NEW_PROFILE_BROWSER_PERMISSIONS,
    preferences: JobSearchPreferencesSchema.parse({
      tailoringMode: "balanced",
      minimumSalaryUsd: null,
      approvalMode: "review_before_submit",
    }),
    savedAnswers: [
      CandidateReusableAnswerSchema.parse({
        id: "notice",
        label: "Notice",
        question: "When can you start?",
        answer: "Three weeks",
      }),
    ],
    resume: { name: "original.pdf", mimeType: "application/pdf", loadBytes },
    signal: new AbortController().signal,
    hands: {
      observe: () => Promise.resolve(buildApplyFormObservation(page, now)),
      wait: () => Promise.resolve(),
      readText: () => Promise.resolve(page.bodyText),
      fillText: vi.fn((ref: string, value: string) => {
        page.controls.find((control) => control.ref === ref)!.value = value;
        return Promise.resolve({ ok: true as const, observedValue: value });
      }),
      clickElement: click,
      uploadFile: vi.fn((ref: string, file: ApplyUploadFile) => {
        page.controls.find((control) => control.ref === ref)!.value = file.name;
        return Promise.resolve({ ok: true as const, observedValue: file.name });
      }),
      generateAccountCredential: generate,
      resolveAccountCredential: resolve,
      listSavedCredentials: () =>
        Promise.resolve({
          available: true,
          message: null,
          credentials: [
            {
              id: "known",
              origin,
              username: email,
              createdAt: now,
              updatedAt: now,
            },
          ],
        }),
      fillSavedCredential: fillSaved,
      closeAuxiliaryTabs: cleanup,
      clickAction: unexpected,
      chooseOption: unexpected,
      setToggle: unexpected,
      goBack: unexpected,
      navigate: unexpected,
      followLink: unexpected,
      scroll: unexpected,
    },
    llmClient: {
      chatWithTools: (messages, tools, options) => {
        expect(options?.reasoningTask).toBe("apply");
        const names = tools.map((t) => t.function.name);
        expect(names).toEqual(
          expect.arrayContaining([
            "open_tab",
            "switch_tab",
            "close_tab",
            "generate_account_login",
            "fill_profile_fields",
            "upload_original_resume",
            "read_context_history",
            "finish",
          ]),
        );
        expect(names).not.toContain("submit_application");
        const step = script[history.length];
        if (!step)
          throw new Error("Script exhausted. " + messages.at(-1)?.content);
        history.push(messages.map((m) => m.content).join("\n"));
        const [name, args] = step;
        return Promise.resolve({
          toolCalls: [
            {
              type: "function",
              id: String(history.length),
              function: { name, arguments: JSON.stringify(args) },
            },
          ],
        });
      },
    },
  };
  input.profile.baseResume.storagePath = "/private/fixture/original.pdf";
  return {
    input,
    history,
    page,
    editor,
    click,
    unexpected,
    bytes,
    loadBytes,
    generate,
    resolve,
    fillSaved,
    cleanup,
  };
}

test("several profile edits return all field results and one retained view", async () => {
  const fields = [
    { ref: "c2", text: "Staff designer" },
    { ref: "c4", text: "Lisbon" },
  ];
  const f = fixture(
    ["fill_profile_fields", { fields }],
    ["finish", { ...saved, profileUrl: null }],
  );
  f.editor();
  f.page.controls.push(field(4, "City"));
  await runSiteProfileAgent(f.input);
  expect(vi.mocked(f.input.hands.fillText).mock.calls).toEqual([
    ["c2", "Staff designer"],
    ["c4", "Lisbon"],
  ]);
  expect(f.history.at(-1)).toContain("Typed into c2.");
  expect(f.history.at(-1)).toContain("Typed into c4.");
  expect(f.history.at(-1)?.match(/The page now:/gu)).toHaveLength(1);
  expect(f.page.controls.at(-1)?.value).toBe("Lisbon");
  expect(f.click).not.toHaveBeenCalled();
});

test("a field that cannot be edited is visible alongside the successful writes", async () => {
  const f = fixture(
    [
      "fill_profile_fields",
      {
        fields: [
          { ref: "c2", text: "Engineer" },
          { ref: "c4", text: "Berlin" },
        ],
      },
    ],
    [
      "finish",
      {
        ...saved,
        profile: "partial",
        remaining: ["Headline"],
        profileUrl: null,
      },
    ],
  );
  f.editor();
  f.page.controls.push(field(4, "City"));
  vi.mocked(f.input.hands.fillText).mockResolvedValueOnce({
    ok: false,
    error: "Edit unavailable",
  });
  const result = await runSiteProfileAgent(f.input);
  expect(result.profile).toBe("partial");
  expect(f.history.at(-1)).toContain(
    "c2: The field would not take that: Edit unavailable",
  );
  expect(f.history.at(-1)).toContain("Typed into c4.");
});

test("registers via the vault, saves original bytes on the profile and never presses Easy Apply", async () => {
  const draft = { username: email, passwordRefs: ["c1"] };
  const accepted = { credentialId: "draft", outcome: "accepted" };
  const f = fixture(
    ["type", { ref: "c0", text: email }],
    ["generate_account_login", draft],
    ["click", { ref: "a1" }],
    ["resolve_account_login", accepted],
    ["type", { ref: "c2", text: "Workflow engineer" }],
    ["upload_original_resume", { ref: "c3", method: "input" }],
    ["click", { ref: "a3" }],
    ["finish", { ...saved, profileUrl: publicUrl + "?ref=source#fragment" }],
  );
  f.input.resume!.name = "C:\\fixture\\original.pdf";
  const result = await runSiteProfileAgent(f.input);
  expect(result).toEqual(saved);
  expect(f.history.join("")).not.toContain("C:");
  expect(f.generate).toHaveBeenCalledWith(draft);
  expect(f.resolve).toHaveBeenCalledWith(accepted);
  expect(f.input.hands.fillText).toHaveBeenCalledWith("c0", email);
  expect(f.input.hands.uploadFile).toHaveBeenCalledExactlyOnceWith("c3", {
    name: "original.pdf",
    mimeType: "application/pdf",
    method: "input",
    bytes: f.bytes,
  });
  expect(f.loadBytes).toHaveBeenCalledTimes(1);
  expect(f.click.mock.calls).toEqual([["a1"], ["a3"]]);
  expect(f.unexpected).not.toHaveBeenCalled();
  for (const fact of [
    "Keep my public bio.",
    "Three weeks",
    "Resume text",
    "Workflow engineer",
    email,
    "account creation ON",
    "Never start, fill or send a job application",
  ])
    expect(f.history[0]).toContain(fact);
  expect(f.history.at(-1)).toContain("The vault saved the accepted login");
  expect(f.history.at(-1)).toContain(
    "Saved. Public profile. Workflow engineer original.pdf",
  );
  expect(f.history.join("")).not.toContain("/private/");
  expect(f.history.join("")).not.toContain("private-token");
});

test("reuses a manually created saved login and leaves a complete profile and CV alone", async () => {
  const report = {
    ...saved,
    account: "signed_in",
    profile: "unchanged",
    resume: "already_present",
    updatedFields: [],
    profileUrl: null,
    summary:
      "Your account already has your CV. Please review your existing profile.",
  };
  const f = fixture(
    ["list_saved_logins", {}],
    ["type", { ref: "c0", text: email }],
    ["fill_saved_login", { ref: "c1", credentialId: "known" }],
    ["click", { ref: "a2" }],
    ["observe", {}],
    ["finish", report],
  );
  f.input.browserPermissions = {
    ...NEW_PROFILE_BROWSER_PERMISSIONS,
    createAccounts: false,
  };
  f.click.mockImplementationOnce(() => {
    f.editor();
    f.page.bodyText =
      "Signed in. Workflow engineer. My detailed bio. Original CV on file.";
    return Promise.resolve({ ok: true, observedValue: "Signed in" });
  });
  expect(await runSiteProfileAgent(f.input)).toEqual(report);
  expect(f.history[0]).toContain("account creation OFF");
  expect(f.history.at(-1)).toContain("My detailed bio");
  expect(f.fillSaved).toHaveBeenCalledWith("c1", "known");
  expect(f.generate).not.toHaveBeenCalled();
  expect(f.click.mock.calls).toEqual([["a2"]]);
  expect(f.loadBytes).not.toHaveBeenCalled();
});

test("the model can request a personal action separately from the status report", async () => {
  const report = {
    ...saved,
    profile: "partial",
    remaining: ["Phone"],
    personStep: "Add your phone number to finish this profile.",
    profileUrl: null,
  };
  const f = fixture(["finish", report]);
  expect(await runSiteProfileAgent(f.input)).toEqual(report);
  expect(f.history[0]).toContain("personStep");
});

test("keeps partial work separate from a missing original CV and omits a guessed link", async () => {
  const report = {
    ...saved,
    account: "signed_in",
    profile: "partial",
    resume: "not_uploaded",
    summary: "Saved the headline. Review the profile and add your CV.",
    updatedFields: ["Headline"],
    remaining: ["Add an original CV."],
  };
  const f = fixture(
    ["upload_original_resume", { ref: "c3" }],
    ["type", { ref: "c2", text: "Workflow engineer" }],
    ["click", { ref: "a3" }],
    ["finish", { ...report, profileUrl: origin + "/unseen" }],
  );
  f.editor();
  f.input.resume = null;
  expect(await runSiteProfileAgent(f.input)).toEqual({
    ...report,
    profileUrl: null,
  });
  expect(f.history.at(-1)).toContain("No original CV file is available");
  expect(f.input.hands.uploadFile).not.toHaveBeenCalled();
  expect(f.click.mock.calls).toEqual([["a3"]]);
});

test("hands off sign-in on the open form without retaining mailbox text, codes or private URLs", async () => {
  const inbox = "https://mail.google.com/mail/u/0/#inbox";
  const subject = "Private fixture correspondence for Tuesday";
  const code = "865291";
  const f = fixture(
    ["click", { ref: "a2" }],
    ["open_tab", { url: inbox }],
    ["read_text", {}],
    ["switch_tab", { tabId: "form" }],
    ["type", { ref: "c2", text: code }],
    ["click", { ref: "a5" }],
    [
      "finish",
      {
        account: "sign_in_needed",
        profile: "unknown",
        resume: "unknown",
        updatedFields: [],
        remaining: ["Confirm the sign-in on your device."],
        personStep: "Confirm on your device. " + subject + " " + code,
        summary: "Sign-in still needs your device. " + subject + " " + code,
        profileUrl: inbox,
      },
    ],
  );
  const form = origin + "/check";
  f.click.mockImplementation((ref) => {
    f.page.url = form;
    f.page.bodyText =
      ref === "a2" ? "Enter emailed code" : "Approve sign-in on your device";
    f.page.controls = [{ ...field(2, "Code"), autocomplete: "one-time-code" }];
    f.page.actions = [
      { index: 5, label: "Verify", visible: true, disabled: false },
    ];
    return Promise.resolve({ ok: true, observedValue: ref });
  });
  f.input.hands.openTab = () => {
    f.page.url = inbox;
    f.page.bodyText = "Subject: " + subject + "\nVerification code " + code;
    return Promise.resolve({ ok: true, url: inbox });
  };
  f.input.hands.switchTab = () => {
    f.page.url = form;
    f.page.bodyText = "Enter emailed code";
    return Promise.resolve({ ok: true, url: form });
  };
  const result = await runSiteProfileAgent(f.input);
  expect(f.history.at(-1)).toContain(subject);
  expect(f.input.hands.fillText).toHaveBeenCalledWith("c2", code);
  expect(result.account).toBe("sign_in_needed");
  expect(result.profileUrl).toBeNull();
  expect(result.remaining).toEqual(["Confirm the sign-in on your device."]);
  expect(result.personStep).toContain("Confirm on your device.");
  expect(JSON.stringify(result)).not.toContain(code);
  expect(JSON.stringify(result)).not.toContain(subject);
  expect(f.page.url).toBe(form);
  expect(f.cleanup).toHaveBeenCalledOnce();
});

test("returns malformed tool calls to the same model without loading the file", async () => {
  const f = fixture(
    ["upload_original_resume", { ref: "c3", file: "other.pdf" }],
    ["finish", { account: "created" }],
    [
      "finish",
      {
        ...saved,
        account: "unknown",
        profile: "unavailable",
        resume: "not_uploaded",
        summary: "No candidate profile is offered.",
        updatedFields: [],
        profileUrl: null,
      },
    ],
  );
  expect((await runSiteProfileAgent(f.input)).profile).toBe("unavailable");
  expect(f.history[1]).toContain("Unrecognized key");
  expect(f.history[2]).toContain("finish contract");
  expect(f.loadBytes).not.toHaveBeenCalled();
});

test("returns the upload error without a local path and keeps a signed-in account available", async () => {
  const report = {
    ...saved,
    account: "signed_in",
    profile: "unchanged",
    resume: "not_uploaded",
    summary: "The site rejected the file format. Review the current profile.",
    updatedFields: [],
    remaining: ["CV upload failed."],
    profileUrl: null,
  };
  const f = fixture(
    ["upload_original_resume", { ref: "c3", method: "drop" }],
    ["finish", report],
  );
  f.editor();
  f.input.hands.uploadFile = () =>
    Promise.resolve({
      ok: false,
      error: "Unsupported file format for /private/fixture/original.pdf",
    });
  expect(await runSiteProfileAgent(f.input)).toEqual(report);
  expect(f.history[1]).toContain("Unsupported file format");
  expect(f.history[1]).not.toContain("/private/");
  expect(f.generate).not.toHaveBeenCalled();
});

test("stopping during file loading never starts the browser upload", async () => {
  const f = fixture(["upload_original_resume", { ref: "c3" }]);
  f.editor();
  const controller = new AbortController();
  f.input.signal = controller.signal;
  f.loadBytes.mockImplementationOnce(() => {
    controller.abort();
    return Promise.resolve(f.bytes);
  });
  await expect(runSiteProfileAgent(f.input)).rejects.toMatchObject({
    name: "AbortError",
  });
  expect(f.loadBytes).toHaveBeenCalledOnce();
  expect(f.input.hands.uploadFile).not.toHaveBeenCalled();
  expect(f.cleanup).toHaveBeenCalledOnce();
});

test("the current profile page can be used for review without a redirect or fragment", async () => {
  const f = fixture(["finish", { ...saved, profileUrl: "current_page" }]);
  f.page.url = publicUrl + "?returnTo=jobs#saved";
  expect((await runSiteProfileAgent(f.input)).profileUrl).toBe(publicUrl);
});

test.each([
  "/candidate/alex%40example.test",
  "/verify/abcDEF123456",
  "/profile/eyJabcdef.eyJabcdef.token123",
])("omits an observed private path %s from the review link", async (path) => {
  const url = origin + path;
  const f = fixture(["finish", { ...saved, profileUrl: url }]);
  f.page.url = url;
  expect((await runSiteProfileAgent(f.input)).profileUrl).toBeNull();
  const current = fixture(["finish", { ...saved, profileUrl: "current_page" }]);
  current.page.url = url;
  expect((await runSiteProfileAgent(current.input)).profileUrl).toBeNull();
});

test("supports uploading a tailored resume PDF on a multi-step portal wizard without inventing a blocker", async () => {
  const f = fixture(
    ["upload_original_resume", { ref: "c3" }],
    ["finish", { ...saved, resume: "uploaded", summary: "Uploaded tailored resume PDF." }],
  );
  f.editor();
  f.input.resume = {
    name: "Reframe-Tailored.pdf",
    mimeType: "application/pdf",
    loadBytes: f.loadBytes,
    kind: "tailored",
  };
  const report = await runSiteProfileAgent(f.input);
  expect(report.resume).toBe("uploaded");
  expect(f.input.hands.uploadFile).toHaveBeenCalledWith(
    "c3",
    expect.objectContaining({
      name: "Reframe-Tailored.pdf",
      mimeType: "application/pdf",
      bytes: f.bytes,
    }),
  );
  expect(f.history[0]).toContain("supplied tailored resume PDF");
  expect(f.history[0]).toContain('report resume: "unavailable"');
  expect(f.history[1]).toContain("The browser attached the tailored resume PDF.");
});
