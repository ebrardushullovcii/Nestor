import type {
  ApplyWriteResult,
  RawApplyControl,
  RawApplyPage,
} from "@nestor/contracts";
import {
  CandidateProfileSchema,
  isOpaqueControlValue,
} from "@nestor/contracts";
import { describe, expect, test } from "vitest";
import { runApplyAgent } from "./apply-agent";
import {
  applyObservationView,
  applyStepShape,
  describeObservation,
} from "./apply-prompts";
import { controlValueFingerprint } from "./form-facts";
import { buildApplyFormObservation } from "./page-hands";
import { createApplyGuardState, executeApplyProposal } from "./policy-executor";
import { observedControlValue } from "./step-receipts";
import type { LLMClient } from "../agent/contracts";
import type { ApplyAgentConfig } from "./types";

function makeControl(overrides: Partial<RawApplyControl> = {}): RawApplyControl {
  return {
    index: 0,
    tagName: "input",
    inputType: "text",
    role: "combobox",
    id: "country_phone_code",
    name: "country_phone_code",
    label: "Country Phone Code*",
    groupLabel: "",
    placeholder: "Search",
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
    ...overrides,
  };
}

function makeRawPage(controls: RawApplyControl[]): RawApplyPage {
  return {
    url: "https://employer.wd3.myworkdayjobs.example/apply",
    title: "My Information",
    bodyText: "My Information",
    headings: [{ level: 1, text: "My Information" }],
    controls,
    actions: [
      {
        index: 0,
        label: "Save and Continue",
        visible: true,
        disabled: false,
      },
    ],
    links: [],
    clickables: [],
    openedTabs: [],
    validationErrors: [],
    stepLabel: "Step 1 of 4",
    loading: false,
  };
}

function makeConfig(
  readPage: () => RawApplyPage,
  overrides: {
    chooseOption?: (ref: string, option: string) => Promise<ApplyWriteResult>;
    setToggle?: (ref: string, checked: boolean) => Promise<ApplyWriteResult>;
    fillText?: (ref: string, text: string) => Promise<ApplyWriteResult>;
  } = {},
): ApplyAgentConfig {
  return {
    hands: {
      observe: () =>
        Promise.resolve(
          buildApplyFormObservation(readPage(), "2026-12-03T12:00:00.000Z"),
        ),
      readText: () => Promise.resolve(""),
      navigate: () => Promise.resolve({ ok: true, url: "" }),
      followLink: () => Promise.resolve({ ok: true, url: "" }),
      goBack: () => Promise.resolve({ ok: true, url: "" }),
      clickAction: () =>
        Promise.resolve({ ok: true, observedValue: "clicked" }),
      clickElement: () =>
        Promise.resolve({ ok: true, observedValue: "clicked" }),
      fillText:
        overrides.fillText ??
        (() => Promise.resolve({ ok: true, observedValue: "" })),
      chooseOption:
        overrides.chooseOption ??
        (() => Promise.resolve({ ok: true, observedValue: "" })),
      setToggle:
        overrides.setToggle ??
        (() => Promise.resolve({ ok: true, observedValue: "checked" })),
      uploadFile: () => Promise.resolve({ ok: true, observedValue: "cv.pdf" }),
      scroll: () => Promise.resolve({ ok: true, observedValue: "scrolled" }),
      wait: () => Promise.resolve(),
    },
    authority: {
      mode: "prepare_only",
      submitAuthorized: false,
      preApprovedAttestationKinds: [],
      salaryDisclosure: "pause_for_user",
      allowedOrigins: ["https://employer.wd3.myworkdayjobs.example"],
    },
    sources: {
      profile: CandidateProfileSchema.parse({
        id: "cand-1",
        fullName: "Test Applicant",
        yearsExperience: 5,
        baseResume: {
          id: "res-1",
          fileName: "resume.pdf",
          uploadedAt: "2026-12-01T00:00:00.000Z",
        },
      }),
      resumeText: null,
      posting: {
        title: "Software Engineer",
        company: "Example Corp",
        location: "Remote",
        description: "Build software.",
      },
      reusableAnswers: [],
      documents: [],
    },
    application: {
      jobId: "job-1",
      applicationId: "app-1",
      startingUrl: "https://employer.wd3.myworkdayjobs.example/apply",
    },
    siteLabel: "Employer Careers",
  };
}

describe("apply value readback and opaque/unreadable control facts", () => {
  test("reports actual held selectedItems (Kosovo (+386)) in writeFacts, tool feedback, and reviewFilled when select requested Kosovo", async () => {
    const control = makeControl({ selectedItems: [] });
    const config = makeConfig(() => makeRawPage([control]), {
      chooseOption: (_ref, option) => {
        // Widget actually committed "Kosovo (+386)" in its held pills even though "Kosovo" was requested.
        control.value = "";
        control.selectedItems = ["Kosovo (+386)"];
        return Promise.resolve({
          ok: true,
          observedValue: option,
          controlState: {
            present: true,
            value: "",
            selectedOptions: [option],
          },
        });
      },
    });

    const outcome = await executeApplyProposal(
      { tool: "select", ref: "c0", option: "Kosovo" },
      "",
      {
        config,
        now: () => new Date("2026-12-03T12:00:00.000Z"),
        guardState: createApplyGuardState(),
      },
    );

    expect(outcome.kind).toBe("filled");
    if (outcome.kind !== "filled") return;
    expect(outcome.filled.answer.value).toBe("Kosovo (+386)");
    expect(outcome.stateNote).toContain('"selectedItems":["Kosovo (+386)"]');
    expect(outcome.stateNote).toContain('"committedCallingCode":"+386"');

    // Full agent turn also reports the actual held value alongside requested option and stores it in reviewFilled.
    control.selectedItems = [];
    const toolMessages: string[] = [];
    const calls = [
      { name: "select", args: { ref: "c0", option: "Kosovo" } },
      { name: "finish", args: { reason: "Checked phone code." } },
    ];
    const llm: LLMClient = {
      chatWithTools: (messages) => {
        for (const msg of messages) {
          if (msg.role === "tool" && typeof msg.content === "string") {
            toolMessages.push(msg.content);
          }
        }
        const next = calls.shift();
        if (!next) throw new Error("Unexpected turn");
        return Promise.resolve({
          toolCalls: [
            {
              id: next.name,
              type: "function",
              function: {
                name: next.name,
                arguments: JSON.stringify(next.args),
              },
            },
          ],
        });
      },
    };
    const result = await runApplyAgent(config, llm);
    expect(
      toolMessages.some(
        (m) =>
          m.includes('now holds "Kosovo (+386)"') &&
          m.includes('(requested "Kosovo")') &&
          m.includes('"selectedItems":["Kosovo (+386)"]'),
      ),
    ).toBe(true);
    expect(result.reviewFilled).toHaveLength(1);
    expect(result.reviewFilled?.[0]?.answer.value).toBe("Kosovo (+386)");
  });

  test("distinguishes opaque UUID and unreadable controls from empty in observations and omits opaque UUIDs from reviewFilled", async () => {
    const opaqueControl = makeControl({
      index: 0,
      tagName: "input",
      inputType: "text",
      role: "combobox",
      id: "country",
      name: "country",
      label: "Country*",
      value: "345b23e4528c4432af57172241a5f5eb",
      selectedOptionLabel: "",
    });
    const unreadableControl = makeControl({
      index: 1,
      tagName: "button",
      inputType: "select",
      role: "",
      id: "device",
      name: "device",
      label: "Phone Device Type*",
      value: "",
      selectedOptionLabel: "",
      valueReadability: "unreadable",
    });
    const readableSelectWithUuidValue = makeControl({
      index: 2,
      tagName: "select",
      inputType: "select",
      role: "",
      id: "phone_code",
      name: "phone_code",
      label: "Country Phone Code*",
      value: "345b23e4528c4432af57172241a5f5eb",
      selectedOptionLabel: "Kosovo (+386)",
    });

    const obs = buildApplyFormObservation(
      makeRawPage([opaqueControl, unreadableControl, readableSelectWithUuidValue]),
      "2026-12-03T12:00:00.000Z",
    );
    const rendered = describeObservation(obs);

    // Opaque UUID control must NOT be rendered as answered with raw UUID or collapsed to empty
    const countryLine = rendered
      .split("\n")
      .find((line) => line.includes("Country*"))!;
    expect(countryLine).toContain("opaque");
    expect(countryLine).not.toContain('answered: "345b23e4528c4432af57172241a5f5eb"');
    expect(countryLine).not.toMatch(/· empty(?: ·|$)/u);

    // Unreadable custom control must NOT be collapsed to empty
    const deviceLine = rendered
      .split("\n")
      .find((line) => line.includes("Phone Device Type*"))!;
    expect(deviceLine).toContain("unreadable");
    expect(deviceLine).not.toMatch(/· empty(?: ·|$)/u);

    // Readable select with UUID value + readable label shows the readable label
    const codeLine = rendered
      .split("\n")
      .find((line) => line.includes("Country Phone Code*"))!;
    expect(codeLine).toContain('answered: "Kosovo (+386)"');

    // reviewFilled and stepReceipts must record "Kosovo (+386)" and NOT record the raw opaque UUID
    const config = makeConfig(() =>
      makeRawPage([opaqueControl, unreadableControl, readableSelectWithUuidValue]),
    );
    const llm: LLMClient = {
      chatWithTools: () =>
        Promise.resolve({
          toolCalls: [
            {
              id: "finish",
              type: "function",
              function: {
                name: "finish",
                arguments: JSON.stringify({ reason: "Observed controls." }),
              },
            },
          ],
        }),
    };
    const result = await runApplyAgent(config, llm);
    expect(result.reviewFilled?.map((entry) => entry.answer.value)).toEqual([
      "Kosovo (+386)",
    ]);
    expect(
      result.stepReceipts?.[0]?.fields.map((field) => field.value),
    ).toEqual(["Kosovo (+386)"]);
    // Complete step receipt must NOT leak the opaque backing UUID in nativeValue or anywhere else
    expect(result.stepReceipts?.[0]?.fields[0]?.nativeValue).toBeUndefined();
    expect(JSON.stringify(result.stepReceipts)).not.toContain(
      "345b23e4528c4432af57172241a5f5eb",
    );
  });

  test("post-edit writeFacts and tool feedback report opaque/unreadable state distinct from empty and keep raw UUID out of reviewFilled", async () => {
    const control = makeControl({
      index: 0,
      tagName: "input",
      inputType: "text",
      role: "combobox",
      id: "country",
      name: "country",
      label: "Country*",
      value: "",
      selectedOptionLabel: "",
    });
    const config = makeConfig(() => makeRawPage([control]), {
      chooseOption: () => {
        control.value = "345b23e4528c4432af57172241a5f5eb";
        control.selectedOptionLabel = "";
        control.valueReadability = "opaque";
        return Promise.resolve({
          ok: true,
          observedValue: "345b23e4528c4432af57172241a5f5eb",
          controlState: {
            present: true,
            value: "345b23e4528c4432af57172241a5f5eb",
            valueReadability: "opaque",
          },
        });
      },
    });

    const toolMessages: string[] = [];
    const calls = [
      { name: "select", args: { ref: "c0", option: "Kosovo" } },
      { name: "finish", args: { reason: "Observed opaque selection." } },
    ];
    const llm: LLMClient = {
      chatWithTools: (messages) => {
        for (const msg of messages) {
          if (msg.role === "tool" && typeof msg.content === "string") {
            toolMessages.push(msg.content);
          }
        }
        const next = calls.shift();
        if (!next) throw new Error("Unexpected turn");
        return Promise.resolve({
          toolCalls: [
            {
              id: next.name,
              type: "function",
              function: {
                name: next.name,
                arguments: JSON.stringify(next.args),
              },
            },
          ],
        });
      },
    };

    const result = await runApplyAgent(config, llm);
    expect(
      toolMessages.some(
        (m) =>
          m.includes("opaque internal value") &&
          m.includes('(requested "Kosovo")') &&
          m.includes('"valueReadability":"opaque"'),
      ),
    ).toBe(true);
    expect(result.reviewFilled).toEqual([]);
  });

  test("fresh post-edit observation wins when a chip is cleared between edit result and observation", async () => {
    const control = makeControl({ selectedItems: [] });
    const config = makeConfig(() => makeRawPage([control]), {
      chooseOption: (_ref, option) => {
        // Edit result saw the chip "Kosovo", but by the time observe() runs it was cleared.
        control.value = "";
        control.selectedItems = [];
        return Promise.resolve({
          ok: true,
          observedValue: option,
          controlState: {
            present: true,
            value: "",
            selectedItems: [option],
            selectedOptions: [option],
          },
        });
      },
    });

    const outcome = await executeApplyProposal(
      { tool: "select", ref: "c0", option: "Kosovo" },
      "",
      {
        config,
        now: () => new Date("2026-12-03T12:00:00.000Z"),
        guardState: createApplyGuardState(),
      },
    );

    expect(outcome.kind).toBe("refused");
    if (outcome.kind !== "refused") return;
    expect(outcome.reason).toContain('The picker did not keep "Kosovo" selected.');
    expect(outcome.reason).toContain('"selectedItems":[]');
    expect(outcome.reason).not.toContain('"selectedItems":["Kosovo"]');
    expect(outcome.reason).not.toContain('"selectedOptions":["Kosovo"]');

    // Full agent turn must NOT claim "Kosovo" holds or store it in reviewFilled/stepReceipts
    const toolMessages: string[] = [];
    const calls = [
      { name: "select", args: { ref: "c0", option: "Kosovo" } },
      { name: "finish", args: { reason: "Chip cleared." } },
    ];
    const llm: LLMClient = {
      chatWithTools: (messages) => {
        for (const msg of messages) {
          if (msg.role === "tool" && typeof msg.content === "string") {
            toolMessages.push(msg.content);
          }
        }
        const next = calls.shift();
        if (!next) throw new Error("Unexpected turn");
        return Promise.resolve({
          toolCalls: [
            {
              id: next.name,
              type: "function",
              function: {
                name: next.name,
                arguments: JSON.stringify(next.args),
              },
            },
          ],
        });
      },
    };
    const result = await runApplyAgent(config, llm);
    expect(toolMessages.some((m) => m.includes('now holds "Kosovo"'))).toBe(
      false,
    );
    expect(
      toolMessages.some(
        (m) =>
          m.includes('The picker did not keep "Kosovo" selected.') &&
          m.includes('"selectedItems":[]'),
      ),
    ).toBe(true);
    expect(result.reviewFilled).toEqual([]);
    expect(result.stepReceipts?.[0]?.fields).toEqual([]);
  });

  test("fresh post-edit observation wins for text cleared after fillText and readability transitions", async () => {
    const textControl = makeControl({
      index: 0,
      tagName: "input",
      inputType: "text",
      role: "",
      id: "name",
      name: "name",
      label: "Legal Name*",
      value: "",
    });
    const textConfig = makeConfig(() => makeRawPage([textControl]), {
      fillText: (_ref, text) => {
        // Site cleared the input before observe() ran
        textControl.value = "";
        return Promise.resolve({
          ok: true,
          observedValue: text,
          controlState: { present: true, value: text },
        });
      },
    });
    const textOutcome = await executeApplyProposal(
      { tool: "type", ref: "c0", text: "Ada Lovelace" },
      "",
      {
        config: textConfig,
        now: () => new Date("2026-12-03T12:00:00.000Z"),
        guardState: createApplyGuardState(),
      },
    );
    expect(textOutcome.kind).toBe("filled");
    if (textOutcome.kind === "filled") {
      expect(textOutcome.filled.answer.value).toBe("");
      expect(textOutcome.stateNote).toContain('"value":""');
    }

    // Stale opaque readability in result.controlState must NOT override a clean readable after observation
    const comboControl = makeControl({ selectedItems: [] });
    const comboConfig = makeConfig(() => makeRawPage([comboControl]), {
      chooseOption: () => {
        comboControl.selectedItems = ["Kosovo (+386)"];
        comboControl.valueReadability = undefined;
        return Promise.resolve({
          ok: true,
          observedValue: "345b23e4528c4432af57172241a5f5eb",
          controlState: {
            present: true,
            value: "345b23e4528c4432af57172241a5f5eb",
            valueReadability: "opaque",
          },
        });
      },
    });
    const comboOutcome = await executeApplyProposal(
      { tool: "select", ref: "c0", option: "Kosovo" },
      "",
      {
        config: comboConfig,
        now: () => new Date("2026-12-03T12:00:00.000Z"),
        guardState: createApplyGuardState(),
      },
    );
    expect(comboOutcome.kind).toBe("filled");
    if (comboOutcome.kind === "filled") {
      expect(comboOutcome.valueReadability).toBeUndefined();
      expect(comboOutcome.filled.answer.value).toBe("Kosovo (+386)");
      expect(comboOutcome.stateNote).not.toContain('"valueReadability":"opaque"');
    }
  });

  test("preserves all selected options for native <select multiple> in writeFacts and readback", async () => {
    const multiSelect = makeControl({
      index: 0,
      tagName: "select",
      inputType: "select",
      role: "",
      id: "countries",
      name: "countries",
      label: "Countries*",
      multiple: true,
      options: ["Kosovo", "Croatia", "Germany"],
      value: "Kosovo",
      selectedOptionLabel: "Kosovo, Croatia",
      selectedItems: ["Kosovo", "Croatia"],
    });
    const config = makeConfig(() => makeRawPage([multiSelect]), {
      chooseOption: () =>
        Promise.resolve({
          ok: true,
          observedValue: "Croatia",
          controlState: {
            present: true,
            value: "Kosovo",
            selectedOptions: ["Kosovo", "Croatia"],
          },
        }),
    });

    const outcome = await executeApplyProposal(
      { tool: "select", ref: "c0", option: "Croatia" },
      "",
      {
        config,
        now: () => new Date("2026-12-03T12:00:00.000Z"),
        guardState: createApplyGuardState(),
      },
    );
    expect(outcome.kind).toBe("filled");
    if (outcome.kind !== "filled") return;
    expect(outcome.filled.answer.value).toBe('["Kosovo","Croatia"]');
    expect(outcome.stateNote).toContain('"selectedOptions":["Kosovo","Croatia"]');
    expect(outcome.stateNote).toContain('"selectedItems":["Kosovo","Croatia"]');
  });

  test("tightened isOpaqueControlValue ignores 32-digit decimal numbers and preserves visible 32-hex option labels", () => {
    expect(isOpaqueControlValue("12345678901234567890123456789012")).toBe(false);
    expect(isOpaqueControlValue("345b23e4528c4432af57172241a5f5eb")).toBe(true);
    expect(isOpaqueControlValue("12345678-1234-1234-1234-123456789012")).toBe(
      true,
    );

    const visibleHexSelect = makeControl({
      index: 0,
      tagName: "select",
      inputType: "select",
      role: "",
      id: "ref_code",
      name: "ref_code",
      label: "Reference Code*",
      value: "ref1",
      selectedOptionLabel: "345b23e4528c4432af57172241a5f5eb",
    });
    const obs = buildApplyFormObservation(
      makeRawPage([visibleHexSelect]),
      "2026-12-03T12:00:00.000Z",
    );
    expect(obs.controls[0]?.selectedOptionLabel).toBe(
      "345b23e4528c4432af57172241a5f5eb",
    );
    expect(obs.controls[0]?.valueReadability).toBeUndefined();
    expect(obs.controls[0]?.answered).toBe(true);
    expect(observedControlValue(obs.controls[0], obs.controls)).toBe(
      "345b23e4528c4432af57172241a5f5eb",
    );

    // Empty selectedItems must return "" rather than "[]"
    const emptyPrompt = makeControl({ selectedItems: [] });
    const emptyObs = buildApplyFormObservation(
      makeRawPage([emptyPrompt]),
      "2026-12-03T12:00:00.000Z",
    );
    expect(observedControlValue(emptyObs.controls[0], emptyObs.controls)).toBe(
      "",
    );
    expect(applyObservationView(emptyObs).emptyFields).toBe(1);
  });

  test("applyStepShape does not change when selectedItems or valueReadability changes", () => {
    const empty = buildApplyFormObservation(
      makeRawPage([makeControl({ selectedItems: [] })]),
      "2026-12-03T12:00:00.000Z",
    );
    const withChip = buildApplyFormObservation(
      makeRawPage([makeControl({ selectedItems: ["Kosovo (+386)"] })]),
      "2026-12-03T12:00:00.000Z",
    );
    const opaque = buildApplyFormObservation(
      makeRawPage([
        makeControl({
          value: "345b23e4528c4432af57172241a5f5eb",
          valueReadability: "opaque",
        }),
      ]),
      "2026-12-03T12:00:00.000Z",
    );
    const unreadable = buildApplyFormObservation(
      makeRawPage([makeControl({ valueReadability: "unreadable" })]),
      "2026-12-03T12:00:00.000Z",
    );

    expect(applyStepShape(withChip)).toBe(applyStepShape(empty));
    expect(applyStepShape(opaque)).toBe(applyStepShape(empty));
    expect(applyStepShape(unreadable)).toBe(applyStepShape(empty));
  });

  test("writeFacts reports committedCallingCode on tel inputs and omits it on non-phone fields, and controlValueFingerprint tracks committed values", async () => {
    const telControl = makeControl({
      index: 0,
      tagName: "input",
      inputType: "tel",
      role: "",
      id: "phone",
      name: "phone",
      label: "Phone number",
      value: "",
      phoneCallingCode: "+383",
    });
    const cityControl = makeControl({
      index: 1,
      tagName: "input",
      inputType: "text",
      role: "",
      id: "city",
      name: "city",
      label: "City",
      value: "",
    });
    const config = makeConfig(() => makeRawPage([telControl, cityControl]), {
      fillText: (ref, text) => {
        if (ref === "c0") telControl.value = text;
        if (ref === "c1") cityControl.value = text;
        return Promise.resolve({ ok: true, observedValue: text });
      },
    });

    const telOutcome = await executeApplyProposal(
      { tool: "type", ref: "c0", text: "49 123 456" },
      "",
      {
        config,
        now: () => new Date("2026-12-04T12:00:00.000Z"),
        guardState: createApplyGuardState(),
      },
    );
    expect(telOutcome.kind).toBe("filled");
    if (telOutcome.kind === "filled") {
      expect(telOutcome.stateNote).toContain('"committedCallingCode":"+383"');
    }

    const cityOutcome = await executeApplyProposal(
      { tool: "type", ref: "c1", text: "Prishtina" },
      "",
      {
        config,
        now: () => new Date("2026-12-04T12:00:00.000Z"),
        guardState: createApplyGuardState(),
      },
    );
    expect(cityOutcome.kind).toBe("filled");
    if (cityOutcome.kind === "filled") {
      expect(cityOutcome.stateNote).not.toContain("committedCallingCode");
    }

    const obs = buildApplyFormObservation(
      makeRawPage([
        makeControl({ index: 0, selectedItems: ["Kosovo (+386)"], value: "" }),
        makeControl({ index: 1, selectedItems: [], value: "+383" }),
        makeControl({
          index: 2,
          tagName: "input",
          inputType: "checkbox",
          role: "",
          label: "Consent",
          checked: true,
        }),
        makeControl({
          index: 3,
          tagName: "input",
          inputType: "file",
          role: "",
          label: "Resume",
          value: "",
          upload: {
            shown: true,
            fileName: "cv.pdf",
            described: "",
            nearby: "",
          },
        }),
        makeControl({
          index: 4,
          value: "345b23e4528c4432af57172241a5f5eb",
          valueReadability: "opaque",
        }),
      ]),
      "2026-12-04T12:00:00.000Z",
    );
    expect(controlValueFingerprint(obs.controls[0])).toBe(
      JSON.stringify(["items", ["Kosovo (+386)"]]),
    );
    expect(controlValueFingerprint(obs.controls[1])).toBe("");
    expect(controlValueFingerprint(obs.controls[2])).toBe("checked");
    expect(controlValueFingerprint(obs.controls[3])).toBe(
      JSON.stringify(["file", "cv.pdf"]),
    );
    expect(controlValueFingerprint(obs.controls[4])).toBe("");
  });

  test("file upload label redraw preserves page-prefilled provenance on newly parsed contact fields", async () => {
    let uploaded = false;
    const readPage = (): RawApplyPage => {
      const controls: RawApplyControl[] = [
        makeControl({
          index: 0,
          tagName: "input",
          inputType: "file",
          role: "",
          id: "",
          name: "",
          label: uploaded ? "synthetic-resume.pdf remove" : "Upload resume",
          value: uploaded ? "synthetic-resume.pdf" : "",
          upload: uploaded
            ? {
                shown: true,
                fileName: "synthetic-resume.pdf",
                described: "",
                nearby: "",
              }
            : undefined,
        }),
        makeControl({
          index: 1,
          tagName: "input",
          inputType: "email",
          role: "",
          id: "email",
          name: "email",
          label: "Email",
          value: uploaded ? "alexrivera@example.test" : "",
        }),
        makeControl({
          index: 2,
          tagName: "input",
          inputType: "url",
          role: "",
          id: "website",
          name: "website",
          label: "Website",
          value: uploaded ? "https://alexrivera.example.test" : "",
        }),
      ];
      return makeRawPage(controls);
    };

    const config = makeConfig(readPage);
    config.sources.documents = [
      {
        id: "doc-1",
        kind: "resume",
        label: "Resume",
        fileName: "synthetic-resume.pdf",
        mimeType: "application/pdf",
        loadBytes: () => Promise.resolve(Buffer.from("%PDF-1.4\n")),
      },
    ];
    config.hands.uploadFile = () => {
      uploaded = true;
      return Promise.resolve({
        ok: true,
        observedValue: "synthetic-resume.pdf",
      });
    };

    const toolMessages: string[] = [];
    const calls = [
      { name: "upload", args: { ref: "c0", documentId: "doc-1" } },
      { name: "finish", args: { reason: "Reviewed parsed fields." } },
    ];
    const llm: LLMClient = {
      chatWithTools: (messages) => {
        for (const msg of messages) {
          if (msg.role === "tool" && typeof msg.content === "string") {
            toolMessages.push(msg.content);
          }
        }
        const next = calls.shift();
        if (!next) throw new Error("Unexpected turn");
        return Promise.resolve({
          toolCalls: [
            {
              id: next.name,
              type: "function",
              function: {
                name: next.name,
                arguments: JSON.stringify(next.args),
              },
            },
          ],
        });
      },
    };

    await runApplyAgent(config, llm);
    const afterUpload = toolMessages.join("\n");
    expect(afterUpload).toContain(
      'answered: "alexrivera@example.test" · page-prefilled',
    );
    expect(afterUpload).toContain(
      'answered: "https://alexrivera.example.test" · page-prefilled',
    );
  });

  test("choice controls that embed their selected value or expanded state in their label keep one reviewFilled key without merging distinct unmounted pickers", async () => {
    let dialCode = "(+355)";
    let pickerLabel = "Country Phone Code — Kosovo (+386) — Minimized";
    let pickerItems = ["Kosovo (+386)"];
    let showOfficeLondon = false;

    const readPage = (): RawApplyPage =>
      makeRawPage([
        makeControl({
          index: 0,
          tagName: "button",
          inputType: "select",
          role: "combobox",
          id: "",
          name: "",
          groupLabel: "Basic Info — Mobile",
          label: dialCode,
          readOnly: true,
          value: dialCode,
          selectedOptionLabel: dialCode,
        }),
        makeControl({
          index: 1,
          tagName: "input",
          inputType: "text",
          role: "combobox",
          id: "",
          name: "",
          groupLabel: "",
          label: pickerLabel,
          value: "",
          selectedOptionLabel: "",
          selectedItems: pickerItems,
        }),
        showOfficeLondon
          ? makeControl({
              index: 2,
              tagName: "button",
              inputType: "select",
              role: "combobox",
              id: "",
              name: "",
              groupLabel: "",
              label: "Office — London",
              readOnly: true,
              value: "London",
              selectedOptionLabel: "London",
            })
          : makeControl({
              index: 2,
              tagName: "button",
              inputType: "select",
              role: "combobox",
              id: "",
              name: "",
              groupLabel: "",
              label: "Office",
              readOnly: true,
              value: "HQ",
              selectedOptionLabel: "HQ",
            }),
      ]);

    const config = makeConfig(readPage, {
      chooseOption: (ref, option) => {
        if (ref === "c0") {
          dialCode = "(+383)";
          return Promise.resolve({ ok: true, observedValue: "(+383)" });
        }
        // Combined state + value suffix update while unmounting plain "Office" and mounting "Office — London".
        pickerLabel = "Country Phone Code — Kosovo (+383) — Expanded";
        pickerItems = ["Kosovo (+383)"];
        showOfficeLondon = true;
        return Promise.resolve({ ok: true, observedValue: option });
      },
    });

    const toolMessages: string[] = [];
    const calls = [
      { name: "select", args: { ref: "c0", option: "(+383)" } },
      { name: "select", args: { ref: "c1", option: "Kosovo (+383)" } },
      { name: "finish", args: { reason: "Checked dial-code updates." } },
    ];
    const llm: LLMClient = {
      chatWithTools: (messages) => {
        for (const msg of messages) {
          if (msg.role === "tool" && typeof msg.content === "string") {
            toolMessages.push(msg.content);
          }
        }
        const next = calls.shift();
        if (!next) throw new Error("Unexpected turn");
        return Promise.resolve({
          toolCalls: [
            {
              id: `${next.name}-${calls.length}`,
              type: "function",
              function: {
                name: next.name,
                arguments: JSON.stringify(next.args),
              },
            },
          ],
        });
      },
    };

    const result = await runApplyAgent(config, llm);
    const mobileRows = (result.reviewFilled ?? []).filter((entry) =>
      entry.label.includes("Basic Info — Mobile"),
    );
    expect(mobileRows).toHaveLength(1);
    expect(mobileRows[0]?.answer.value).toBe("(+383)");
    expect(toolMessages[0]).toContain(
      'Basic Info — Mobile — (+383) · required · answered: "(+383)" · agent-set',
    );
    // Combined value + state suffix toggle stays tracked as the same control.
    const phoneCodeRows = (result.reviewFilled ?? []).filter((entry) =>
      entry.label.includes("Country Phone Code"),
    );
    expect(phoneCodeRows).toHaveLength(1);
    expect(phoneCodeRows[0]?.answer.value).toBe("Kosovo (+383)");
    // Distinct value-embedding picker "Office — London" must NOT merge into unmounted plain "Office".
    const officeRows = (result.reviewFilled ?? []).filter((entry) =>
      entry.label.startsWith("Office"),
    );
    expect(officeRows.map((entry) => entry.answer.value)).toEqual([
      "HQ",
      "London",
    ]);
  });

  test("ref-keyed multi-choice checkboxes share one reviewFieldKey and evict stale same-screen duplicate keys after rerender", async () => {
    let rerendered = false;
    let choice: "Yes" | "No" = "Yes";
    const prompt = "Do you require reasonable accommodations?";
    const readPage = () => {
      const groupKey = rerendered ? "ref:c10" : "ref:c0";
      const prefix = rerendered
        ? [
            makeControl({
              index: 0,
              tagName: "input",
              inputType: "text",
              role: "",
              id: "extra-note",
              name: "extraNote",
              label: "Extra note",
              value: "",
            }),
          ]
        : [];
      const baseIndex = prefix.length;
      return makeRawPage([
        ...prefix,
        makeControl({
          index: baseIndex,
          tagName: "input",
          inputType: "checkbox",
          role: "",
          id: rerendered ? "acc-yes-2" : "acc-yes-1",
          name: "",
          groupLabel: prompt,
          label: "Yes",
          choiceGroupKey: groupKey,
          checked: choice === "Yes",
          value: "Yes",
        }),
        makeControl({
          index: baseIndex + 1,
          tagName: "input",
          inputType: "checkbox",
          role: "",
          id: rerendered ? "acc-no-2" : "acc-no-1",
          name: "",
          groupLabel: prompt,
          label: "No",
          choiceGroupKey: groupKey,
          checked: choice === "No",
          value: "No",
        }),
        makeControl({
          index: baseIndex + 2,
          tagName: "input",
          inputType: "checkbox",
          role: "",
          id: rerendered ? "acc-prefer-2" : "acc-prefer-1",
          name: "",
          groupLabel: prompt,
          label: "Prefer not to say",
          choiceGroupKey: groupKey,
          checked: false,
          value: "Prefer not to say",
        }),
      ]);
    };

    const config = makeConfig(readPage, {
      setToggle: () => {
        choice = "No";
        rerendered = true;
        return Promise.resolve({ ok: true, observedValue: "No" });
      },
    });
    const calls = [
      { name: "set_checkbox", args: { ref: "c1", checked: true } },
      { name: "finish", args: { reason: "Done checking accommodations." } },
    ];
    const llm: LLMClient = {
      chatWithTools: () => {
        const next = calls.shift();
        if (!next) throw new Error("Unexpected turn");
        return Promise.resolve({
          toolCalls: [
            {
              id: `${next.name}-${calls.length}`,
              type: "function",
              function: {
                name: next.name,
                arguments: JSON.stringify(next.args),
              },
            },
          ],
        });
      },
    };

    const result = await runApplyAgent(config, llm);
    const accRows = (result.reviewFilled ?? []).filter(
      (entry) => entry.label === prompt,
    );
    expect(accRows).toHaveLength(1);
    expect(accRows[0]?.answer.value).toBe('["No"]');
  });

  test("preserves valid choice answers like SQL SELECT in answered state and reviewFilled while keeping hidden blank mobile selects unanswered", async () => {
    const sqlSelect = makeControl({
      index: 0,
      tagName: "select",
      inputType: "select",
      role: "",
      id: "sql_statement",
      name: "sql_statement",
      label: "Which SQL keyword retrieves rows from a table?",
      visible: true,
      required: true,
      invalid: false,
      value: "sql_select",
      selectedOptionLabel: "SELECT",
      options: ["SELECT", "INSERT", "UPDATE", "DELETE"],
    });
    const hiddenMobileFallback = makeControl({
      index: 1,
      tagName: "select",
      inputType: "select",
      role: "",
      id: "years_mobile",
      name: "years_mobile",
      label: "Years of experience",
      visible: false,
      required: false,
      invalid: false,
      value: "blank",
      selectedOptionLabel: "Select...",
      options: ["Select...", "3–5", "6+"],
    });
    const emptySelect = makeControl({
      index: 2,
      tagName: "select",
      inputType: "select",
      role: "",
      id: "country",
      name: "country",
      label: "Country",
      visible: true,
      required: true,
      invalid: false,
      value: "",
      selectedOptionLabel: "Select...",
      options: ["Select...", "United Kingdom", "Germany"],
    });

    const obs = buildApplyFormObservation(
      makeRawPage([sqlSelect, hiddenMobileFallback, emptySelect]),
      "2026-12-16T00:00:00.000Z",
    );
    expect(obs.controls[0]?.answered).toBe(true);
    expect(obs.controls[1]?.answered).toBe(false);
    expect(obs.controls[2]?.answered).toBe(false);

    const config = makeConfig(() =>
      makeRawPage([sqlSelect, hiddenMobileFallback, emptySelect]),
    );
    const llm: LLMClient = {
      chatWithTools: () =>
        Promise.resolve({
          toolCalls: [
            {
              id: "finish",
              type: "function",
              function: {
                name: "finish",
                arguments: JSON.stringify({
                  reason: "Checked SQL choice and hidden fallback.",
                }),
              },
            },
          ],
        }),
    };

    const result = await runApplyAgent(config, llm);
    expect(result.reviewFilled).toHaveLength(1);
    expect(result.reviewFilled?.[0]).toMatchObject({
      label: "Which SQL keyword retrieves rows from a table?",
      answer: { value: "SELECT" },
    });
  });
});
