import { CandidateProfileSchema } from "@nestor/contracts";
import type { RawApplyControl, RawApplyPage } from "@nestor/contracts";
import { expect, test, vi } from "vitest";

import type { LLMClient } from "../agent/contracts";
import { runApplyAgent } from "./apply-agent";
import { applyPageStepHash } from "./apply-timing";
import { buildApplyFormObservation } from "./page-hands";
import type { ApplyAgentConfig, ApplyPageHands } from "./types";

function field(index: number, label: string): RawApplyControl {
  return {
    index,
    tagName: "input",
    inputType: "text",
    role: "",
    id: `f${index}`,
    name: `f${index}`,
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

const FORM_URL = "https://apply.example.test/form?session=1";

function form(): RawApplyPage {
  return {
    url: FORM_URL,
    title: "Apply",
    bodyText: "Apply for the role",
    controls: [field(0, "Full name"), field(1, "City")],
    actions: [{ index: 0, label: "Continue", visible: true, disabled: false }],
    links: [],
    headings: [],
    clickables: [],
    openedTabs: [],
    loading: false,
    validationErrors: [],
    stepLabel: null,
  };
}

function hands(
  source: RawApplyPage,
  fillText: ApplyPageHands["fillText"],
): ApplyPageHands {
  return {
    observe: () =>
      Promise.resolve(
        buildApplyFormObservation(source, "2026-09-14T10:00:00.000Z"),
      ),
    navigate: () => Promise.resolve({ ok: true, url: FORM_URL }),
    clickElement: vi.fn<ApplyPageHands["clickElement"]>(() =>
      Promise.resolve({ ok: true, observedValue: "clicked" }),
    ),
    clickAction: vi.fn<NonNullable<ApplyPageHands["clickAction"]>>(() =>
      Promise.resolve({ ok: true, observedValue: "clicked" }),
    ),
    scroll: () => Promise.resolve({ ok: true, observedValue: "down" }),
    wait: () => Promise.resolve(),
    goBack: () => Promise.resolve({ ok: true, url: FORM_URL }),
    readText: () => Promise.resolve("Apply for the role"),
    fillText,
    chooseOption: (_ref, option) =>
      Promise.resolve({ ok: true, observedValue: option }),
    setToggle: () => Promise.resolve({ ok: true, observedValue: "checked" }),
    uploadFile: (_ref, file) =>
      Promise.resolve({ ok: true, observedValue: file.name }),
    followLink: () => Promise.resolve({ ok: true, url: FORM_URL }),
  };
}

/** The City field refuses every write; the name field takes it. */
function refusingCity(source: RawApplyPage): ApplyPageHands["fillText"] {
  return (ref, value) => {
    const control = source.controls.find((entry) => `c${entry.index}` === ref);
    if (!control || control.label === "City")
      return Promise.resolve({
        ok: false,
        error: "The field did not accept the text.",
      });
    control.value = value;
    return Promise.resolve({ ok: true, observedValue: value });
  };
}

function config(
  source: RawApplyPage,
  fillText: ApplyPageHands["fillText"],
  mode: ApplyAgentConfig["authority"]["mode"],
): ApplyAgentConfig {
  return {
    hands: hands(source, fillText),
    authority: {
      mode,
      submitAuthorized: mode === "autonomous_submit",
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
      startingUrl: FORM_URL,
    },
    siteLabel: "the careers site",
    now: () => new Date("2026-09-14T10:00:00.000Z"),
    intermediateWritesAuthorized: true,
  };
}

type Turn = { name: string; args: Record<string, unknown> } | { words: string };

/** A scripted model that keeps every tool result it was shown. */
function model(turns: Turn[]): LLMClient & { toolResults: string[] } {
  let index = 0;
  const toolResults: string[] = [];
  return {
    toolResults,
    chatWithTools: vi.fn<LLMClient["chatWithTools"]>(async (messages) => {
      await Promise.resolve();
      const last = messages.at(-1);
      if (last?.role === "tool") toolResults.push(last.content);
      const turn = turns[index++];
      if (!turn) throw new Error("Unexpected model turn");
      if ("words" in turn) return { content: turn.words };
      return {
        content: "",
        toolCalls: [
          {
            id: `call_${index}`,
            type: "function" as const,
            function: { name: turn.name, arguments: JSON.stringify(turn.args) },
          },
        ],
      };
    }),
  };
}

const done = { name: "finish", args: { reason: "Finished", forPerson: [] } };

test("a failed entry leaves Continue unpressed and says which entry failed", async () => {
  const source = form();
  const input = config(source, refusingCity(source), "autonomous_submit");
  const client = model([
    {
      name: "fill_fields",
      args: {
        fields: [
          { tool: "type", ref: "c0", text: "Robin Ashford" },
          { tool: "type", ref: "c1", text: "Manchester" },
        ],
        thenContinue: "a0",
      },
    },
    done,
  ]);

  const result = await runApplyAgent(input, client);

  expect(input.hands.clickElement).not.toHaveBeenCalled();
  expect(input.hands.clickAction).not.toHaveBeenCalled();
  const batch = client.toolResults[0] ?? "";
  expect(batch).toContain("1. type c0");
  expect(batch).toContain("3. click a0: not attempted.");
  expect(batch).toContain("Continue not pressed: entry 2 failed.");

  // The request that proposed the batch records how it went, without values.
  const request = result.timing?.requests[0];
  expect(request?.toolNames).toEqual(["fill_fields"]);
  expect(request?.toolStatuses).toEqual(["failed"]);
  expect(request?.unattemptedCount).toBe(1);
  expect(request?.noToolReply).toBe(false);
  expect(request?.reconnected).toBe(false);
  expect(request?.pageStepHash).toBe(
    applyPageStepHash(
      buildApplyFormObservation(form(), "2026-09-14T10:00:00.000Z"),
    ),
  );
  expect(request?.pageStepHash).toMatch(/^[0-9a-f]{16}$/u);
  expect(JSON.stringify(result.timing)).not.toContain("Manchester");
  expect(JSON.stringify(result.timing)).not.toContain("Robin");
});

test("Continue is pressed when every entry in the batch went through", async () => {
  const source = form();
  const input = config(
    source,
    (ref, value) => {
      const control = source.controls.find(
        (entry) => `c${entry.index}` === ref,
      );
      if (control) control.value = value;
      return Promise.resolve({ ok: true, observedValue: value });
    },
    "autonomous_submit",
  );
  const client = model([
    {
      name: "fill_fields",
      args: {
        fields: [
          { tool: "type", ref: "c0", text: "Robin Ashford" },
          { tool: "type", ref: "c1", text: "Manchester" },
        ],
        thenContinue: "a0",
      },
    },
    done,
  ]);

  await runApplyAgent(input, client);

  const clicks =
    vi.mocked(input.hands.clickElement).mock.calls.length +
    vi.mocked(input.hands.clickAction).mock.calls.length;
  expect(clicks).toBe(1);
  expect(client.toolResults[0]).not.toContain("Continue not pressed");
});

test("finishWhenReady names the failed entry when it does not finish", async () => {
  const source = form();
  const input = config(source, refusingCity(source), "prepare_only");
  const client = model([
    {
      name: "fill_fields",
      args: {
        fields: [
          { tool: "type", ref: "c0", text: "Robin Ashford" },
          { tool: "type", ref: "c1", text: "Manchester" },
        ],
        finishWhenReady: true,
      },
    },
    done,
  ]);

  await runApplyAgent(input, client);

  expect(client.toolResults[0]).toContain(
    "finishWhenReady not honored: entry 2 failed.",
  );
});

test("finishWhenReady names new validation errors when it does not finish", async () => {
  const source = form();
  const input = config(
    source,
    (ref, value) => {
      const control = source.controls.find(
        (entry) => `c${entry.index}` === ref,
      );
      if (control) control.value = value;
      source.validationErrors = ["Enter a city from the list."];
      return Promise.resolve({ ok: true, observedValue: value });
    },
    "prepare_only",
  );
  const client = model([
    {
      name: "fill_fields",
      args: {
        fields: [{ tool: "type", ref: "c1", text: "Manchester" }],
        finishWhenReady: true,
      },
    },
    done,
  ]);

  await runApplyAgent(input, client);

  expect(client.toolResults[0]).toContain(
    'finishWhenReady not honored: new validation errors appeared: "Enter a city from the list."',
  );
});

test.each(["finishWhenReady", "thenContinue"] as const)(
  "a pending resume parser returns the form before %s and preserves the settled upload",
  async (trailer) => {
    const source = form();
    const resume = { ...field(2, "Resume/CV"), inputType: "file" };
    source.controls.push(resume);
    const input = config(source, refusingCity(source), "confirm_before_submit");
    input.sources.documents = [{
      id: "resume_test",
      fileName: "resume.pdf",
      mimeType: "application/pdf",
      label: "Your CV",
      kind: "resume",
      loadBytes: () => Promise.resolve(new Uint8Array([1, 2, 3])),
    }];
    input.hands.uploadFile = vi.fn<ApplyPageHands["uploadFile"]>((_ref, file) => {
      source.uploads = [{ fileName: file.name, network: "pending" }];
      resume.upload = {
        fileName: file.name,
        inputFiles: [{ name: file.name, size: 3 }],
        described: "",
        nearby: "resume.pdf Analyzing resume...",
        shown: false,
        formSubmits: true,
        network: "pending",
      };
      return Promise.resolve({ ok: true, observedValue: file.name });
    });
    input.hands.wait = () => {
      // A parser can return 200 without an upload receipt. The settled
      // filename on the page then provides the attachment evidence.
      const network = trailer === "thenContinue" ? "accepted" : "unconfirmed";
      source.uploads = [{ fileName: "resume.pdf", network }];
      resume.upload = { ...resume.upload!, network, nearby: "resume.pdf" };
      source.controls[1].value = "Manchester";
      return Promise.resolve();
    };
    const name = { tool: "type", ref: "c0", text: "Robin Ashford" };
    const client = model([
      {
        name: "fill_fields",
        args: {
          fields: [{ tool: "upload", ref: "c2", documentId: "resume_test" }, name],
          [trailer]: trailer === "thenContinue" ? "a0" : true,
        },
      },
      { name: "wait", args: { milliseconds: 500 } },
      { name: "fill_fields", args: { fields: [name], finishWhenReady: true } },
    ]);
    const result = await runApplyAgent(input, client);
    expect(result.outcome).toBe("awaiting_your_review");
    expect(client.toolResults[0]).toContain("entry 1 (upload) is pending");
    expect(client.toolResults[0]).toContain("2. type c0: not attempted");
    expect(input.hands.clickElement).not.toHaveBeenCalled();
    expect(input.hands.uploadFile).toHaveBeenCalledTimes(1);
    expect(result.attachmentReceipt).toMatchObject({
      mode: "file_uploaded",
      uploadsAttempted: 1,
    });
    expect(result.reviewAttachments).toMatchObject([{ fileName: "resume.pdf" }]);
    expect(result.reviewFilled?.map(({ answer }) => answer.value)).toEqual(
      expect.arrayContaining(["Robin Ashford", "Manchester"]),
    );
  },
);

test.each([true, false])("a fill_fields batch counts writes and verified attachments (upload confirmed: %s)", async (confirmed) => {
  const source = form();
  source.controls.push({
    ...field(2, "Resume"),
    inputType: "file",
    required: false,
  });
  const input = config(source, refusingCity(source), "prepare_only");
  input.hands.uploadFile = (_ref, file) => {
    if (confirmed) source.uploads = [{ fileName: file.name, network: "accepted" }];
    return Promise.resolve({ ok: true, observedValue: file.name });
  };
  input.sources.documents = [
    {
      id: "resume_test",
      fileName: "resume.pdf",
      mimeType: "application/pdf",
      label: "Your CV",
      kind: "resume",
      loadBytes: () => Promise.resolve(new Uint8Array([1, 2, 3])),
    },
  ];
  const client = model([
    {
      name: "fill_fields",
      args: {
        fields: [
          { tool: "type", ref: "c0", text: "Robin Ashford" },
          { tool: "upload", ref: "c2", documentId: "resume_test" },
          { tool: "type", ref: "c1", text: "Manchester" },
        ],
      },
    },
    { name: "type", args: { ref: "c0", text: "Robin Ashford" } },
    done,
  ]);

  const result = await runApplyAgent(input, client);

  expect(client.toolResults[0]).toContain("2. upload c2");
  // Both typed entries were attempted. Only a verified upload counts.
  expect(result.reviewAttachments).toHaveLength(confirmed ? 1 : 0);
  expect(result.timing?.requests[0]).toMatchObject({
    toolNames: ["fill_fields"],
    fieldsAttempted: 2,
    fieldsFilled: 1,
    uploadsAttached: confirmed ? 1 : 0,
  });
  // A single field tool call counts on its own request, not the batch's.
  expect(result.timing?.requests[1]).toMatchObject({
    toolNames: ["type"],
    fieldsAttempted: 1,
    fieldsFilled: 1,
    uploadsAttached: 0,
  });
  expect(result.timing?.requests[2]).toMatchObject({
    toolNames: ["finish"],
    fieldsAttempted: 0,
    fieldsFilled: 0,
    uploadsAttached: 0,
  });
});

test("a reply in words without a tool call is recorded on its request", async () => {
  const source = form();
  const input = config(source, refusingCity(source), "prepare_only");
  const client = model([{ words: "I will fill the form next." }, done]);

  const result = await runApplyAgent(input, client);

  expect(result.timing?.requests[0]).toMatchObject({
    noToolReply: true,
    toolNames: [],
    toolStatuses: [],
  });
  expect(result.timing?.requests[1]).toMatchObject({
    noToolReply: false,
    toolNames: ["finish"],
    toolStatuses: ["finished"],
  });
});
