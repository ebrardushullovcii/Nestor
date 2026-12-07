import { createContextParts } from "@nestor/agent-runtime";
import {
  CandidateProfileSchema,
  type ApplyWriteResult,
} from "@nestor/contracts";
import { describe, expect, it, vi } from "vitest";
import type { LLMClient } from "../agent/contracts";
import { createKeyboardTools } from "../keyboard-tools";
import { runApplyAgent } from "./apply-agent";
import { buildApplyFormObservation } from "./page-hands";
import {
  formatBoundedOptionList,
  LARGE_PICKER_OPTION_LIMIT,
} from "./picker-options";
import { createApplyGuardState, executeApplyProposal } from "./policy-executor";
import type { ApplyAgentConfig, ApplyFormObservation } from "./types";

const GIANT_SCHOOLS = [
  "Aalborg University",
  "Aalto University",
  "Oxford Brookes University",
  "University of Oxford",
  "University of Cambridge",
  "University of Pristina",
  ...Array.from(
    { length: 2814 },
    (_, index) =>
      `Institute of Technology ${String(index + 1).padStart(4, "0")}`,
  ),
];

function schoolObservation(value = ""): ApplyFormObservation {
  return buildApplyFormObservation(
    {
      url: "https://job-boards.greenhouse.io/example/jobs/225",
      title: "Apply",
      bodyText: "Education\nSchool",
      controls: [
        {
          index: 0,
          tagName: "input",
          inputType: "text",
          role: "combobox",
          id: "school",
          name: "school",
          label: "School",
          groupLabel: "Education",
          placeholder: "Select...",
          autocomplete: "",
          required: false,
          invalid: false,
          validationMessage: "",
          disabled: false,
          readOnly: false,
          visible: true,
          value,
          checked: false,
          multiple: false,
          options: [],
          selectedOptionLabel: "",
        },
      ],
      actions: [],
      links: [],
      headings: [],
      clickables: [],
      openedTabs: [],
      loading: false,
      validationErrors: [],
      stepLabel: null,
    },
    "2026-12-03T12:00:00.000Z",
  );
}

function makeConfig(overrides: {
  fillText?: (ref: string, text: string) => Promise<ApplyWriteResult>;
  chooseOption?: (ref: string, option: string) => Promise<ApplyWriteResult>;
  selectOption?: ApplyAgentConfig["hands"]["selectOption"];
  inspectPicker?: ApplyAgentConfig["hands"]["inspectPicker"];
  value?: () => string;
  signal?: AbortSignal;
}): ApplyAgentConfig {
  const observe = () =>
    Promise.resolve(schoolObservation(overrides.value?.() ?? ""));
  return {
    ...(overrides.signal ? { signal: overrides.signal } : {}),
    hands: {
      observe,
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
      ...(overrides.selectOption
        ? { selectOption: overrides.selectOption }
        : {}),
      setToggle: () => Promise.resolve({ ok: true, observedValue: "checked" }),
      uploadFile: () => Promise.resolve({ ok: true, observedValue: "cv.pdf" }),
      scroll: () => Promise.resolve({ ok: true, observedValue: "scrolled" }),
      wait: () => Promise.resolve(),
      inspectPicker: overrides.inspectPicker,
    },
    authority: {
      mode: "autonomous_submit",
      submitAuthorized: true,
      preApprovedAttestationKinds: [],
      salaryDisclosure: "answer_from_profile",
      allowedOrigins: ["https://job-boards.greenhouse.io"],
    },
    sources: {
      profile: {} as ApplyAgentConfig["sources"]["profile"],
      resumeText: null,
      posting: {
        title: "Engineer",
        company: "Example",
        location: "Remote",
        description: "Test",
      },
      reusableAnswers: [],
      documents: [],
    },
    application: {
      jobId: "225",
      applicationId: "app-225",
      startingUrl: "https://job-boards.greenhouse.io/example/jobs/225",
    },
    siteLabel: "Greenhouse",
  };
}

describe("bounded giant combobox serialization", () => {
  it("bounds Option list on type/clear for a 2,820-option picker and archives full choices in read_context_part", async () => {
    const contextParts = createContextParts();
    contextParts.prepare([], 100_000);
    let typed = "";
    const config = makeConfig({
      value: () => typed,
      fillText: (_ref, text) => {
        typed = text;
        return Promise.resolve({
          ok: true,
          observedValue: text,
          controlState: { present: true, value: text },
          optionList: {
            open: true,
            busy: false,
            complete: true,
            options: GIANT_SCHOOLS,
          },
        });
      },
    });

    // Clearing the combobox (empty query) returns a bounded preview instead of 82KB+.
    const cleared = await executeApplyProposal(
      { tool: "type", ref: "c0", text: "" },
      "",
      {
        config,
        now: () => new Date("2026-12-03T12:00:00.000Z"),
        guardState: createApplyGuardState(),
        storeContextPart: (text, pageChars = 16_000) =>
          contextParts.store(text, pageChars),
      },
    );
    expect(cleared.kind).toBe("filled");
    const clearedNote =
      cleared.kind === "filled" ? (cleared.stateNote ?? "") : "";
    expect(clearedNote.length).toBeLessThan(3500);
    expect(clearedNote).toContain('"totalOptionCount":2820');
    expect(clearedNote).toContain('"truncated":true');
    const clearMatch = clearedNote.match(/"id":"(context-\d+)"/u);
    expect(clearMatch?.[1]).toBeTruthy();

    // Typing a specific query filters directly to matching/nearest options.
    const matched = await executeApplyProposal(
      { tool: "type", ref: "c0", text: "Oxford" },
      "",
      {
        config,
        now: () => new Date("2026-12-03T12:00:01.000Z"),
        guardState: createApplyGuardState(),
        storeContextPart: (text, pageChars = 16_000) =>
          contextParts.store(text, pageChars),
      },
    );
    expect(matched.kind).toBe("filled");
    const matchedNote =
      matched.kind === "filled" ? (matched.stateNote ?? "") : "";
    const optionListJson = matchedNote
      .split("Option list: ")[1]
      ?.replace(/\.$/u, "");
    const parsed = JSON.parse(optionListJson ?? "{}") as {
      totalOptionCount: number;
      truncated: boolean;
      query: string;
      matchCount: number;
      options: string[];
      fullOptionsContextPart: { tool: string; id: string; offset: number };
    };
    expect(parsed.totalOptionCount).toBe(2820);
    expect(parsed.truncated).toBe(true);
    expect(parsed.query).toBe("Oxford");
    expect(parsed.options).toEqual([
      "Oxford Brookes University",
      "University of Oxford",
    ]);
    expect(parsed.matchCount).toBe(2);

    // Every single option remains reachable on demand via read_context_part.
    let offset: number | null = parsed.fullOptionsContextPart.offset;
    let combined = "";
    while (offset !== null) {
      const part = await contextParts.tool.execute(
        JSON.stringify({ id: parsed.fullOptionsContextPart.id, offset }),
        { step: 1 },
      );
      expect(part.kind).toBe("ok");
      const chunk = JSON.parse(part.kind === "ok" ? part.content : "{}") as {
        text: string;
        nextOffset: number | null;
      };
      combined += chunk.text;
      offset = chunk.nextOffset;
    }
    const archived = JSON.parse(combined) as {
      totalOptionCount: number;
      options: string[];
    };
    expect(archived.totalOptionCount).toBe(2820);
    expect(archived.options).toEqual(GIANT_SCHOOLS);
    contextParts.dispose();
  });

  it("filters and bounds inspect_pickers for large pickers (> 40 options) while keeping small pickers full", async () => {
    const contextParts = createContextParts();
    const inspectPicker = vi.fn<
      NonNullable<ApplyAgentConfig["hands"]["inspectPicker"]>
    >(() =>
      Promise.resolve({
        searchable: true,
        totalCount: GIANT_SCHOOLS.length,
        options: GIANT_SCHOOLS,
      }),
    );
    const config = makeConfig({ inspectPicker });

    const unfiltered = await executeApplyProposal(
      { tool: "inspect_pickers", refs: ["c0"] },
      "",
      {
        config,
        now: () => new Date("2026-12-03T12:00:00.000Z"),
        guardState: createApplyGuardState(),
        storeContextPart: (text, pageChars = 16_000) =>
          contextParts.store(text, pageChars),
      },
    );
    expect(unfiltered.kind).toBe("read");
    const unfilteredPayload = JSON.parse(
      unfiltered.kind === "read" ? unfiltered.text : "{}",
    ) as {
      pickers: Array<{
        ref: string;
        totalOptionCount: number;
        truncated: boolean;
        options: string[];
        fullOptionsContextPart?: { id: string };
      }>;
    };
    expect(unfilteredPayload.pickers[0]?.totalOptionCount).toBe(2820);
    expect(unfilteredPayload.pickers[0]?.truncated).toBe(true);
    expect(unfilteredPayload.pickers[0]?.options).toHaveLength(
      LARGE_PICKER_OPTION_LIMIT,
    );
    expect(unfilteredPayload.pickers[0]?.fullOptionsContextPart?.id).toMatch(
      /^context-\d+$/u,
    );

    const queried = await executeApplyProposal(
      { tool: "inspect_pickers", refs: ["c0"], query: "Prishtina" },
      "",
      {
        config,
        now: () => new Date("2026-12-03T12:00:01.000Z"),
        guardState: createApplyGuardState(),
        storeContextPart: (text, pageChars = 16_000) =>
          contextParts.store(text, pageChars),
      },
    );
    expect(queried.kind).toBe("read");
    const queriedPayload = JSON.parse(
      queried.kind === "read" ? queried.text : "{}",
    ) as {
      pickers: Array<{
        query: string;
        options: string[];
        totalOptionCount: number;
      }>;
    };
    expect(queriedPayload.pickers[0]?.query).toBe("Prishtina");
    expect(queriedPayload.pickers[0]?.totalOptionCount).toBe(2820);
    expect(queriedPayload.pickers[0]?.options).toContain(
      "University of Pristina",
    );

    // Small picker (<= 40 options) returns all options un-truncated.
    const smallOptions = Array.from(
      { length: 12 },
      (_, index) => `Choice ${index + 1}`,
    );
    inspectPicker.mockResolvedValueOnce({
      searchable: false,
      totalCount: 12,
      options: smallOptions,
    });
    const small = await executeApplyProposal(
      { tool: "inspect_pickers", refs: ["c0"] },
      "",
      {
        config,
        now: () => new Date("2026-12-03T12:00:02.000Z"),
        guardState: createApplyGuardState(),
        storeContextPart: (text, pageChars = 16_000) =>
          contextParts.store(text, pageChars),
      },
    );
    expect(small.kind).toBe("read");
    const smallPayload = JSON.parse(
      small.kind === "read" ? small.text : "{}",
    ) as {
      pickers: Array<{ options: string[]; truncated?: boolean }>;
    };
    expect(smallPayload.pickers[0]?.options).toEqual(smallOptions);
    expect(smallPayload.pickers[0]?.truncated).toBeUndefined();
    contextParts.dispose();
  });

  it("does not double-dump Offered options when select fails on a large picker, and bounds type_keys optionList", async () => {
    const contextParts = createContextParts();
    const storeContextPart = (text: string, pageChars = 16_000) =>
      contextParts.store(text, pageChars);
    const config = makeConfig({
      chooseOption: () =>
        Promise.resolve({
          ok: false,
          reason: "option_not_offered",
          error: 'The list did not offer "Riinvest College".',
          offeredOptions: GIANT_SCHOOLS,
          optionList: {
            open: false,
            busy: false,
            complete: true,
            options: GIANT_SCHOOLS,
          },
        }),
    });

    const missed = await executeApplyProposal(
      { tool: "select", ref: "c0", option: "Riinvest College" },
      "",
      {
        config,
        now: () => new Date("2026-12-03T12:00:00.000Z"),
        guardState: createApplyGuardState(),
        storeContextPart,
      },
    );
    expect(missed.kind).toBe("refused");
    const reason = missed.kind === "refused" ? missed.reason : "";
    expect(reason).toContain('"totalOptionCount":2820');
    expect(reason).not.toContain("Offered options:");
    expect(reason.length).toBeLessThan(3000);

    // type_keys uses the same bounded optionList formatting.
    const keyboardTools = createKeyboardTools(
      {
        typeKeys: () =>
          Promise.resolve({
            ok: true,
            observedValue: "Oxford",
            optionList: {
              open: true,
              busy: false,
              complete: false,
              options: GIANT_SCHOOLS,
            },
          }),
        pressKey: () => Promise.resolve({ ok: true, observedValue: "Enter" }),
      },
      () => Promise.resolve(schoolObservation("Oxford")),
      () => "Page summary",
      storeContextPart,
    );
    const typeKeys = keyboardTools.find(
      (tool) => tool.definition.function.name === "type_keys",
    )!;
    const typedResult = await typeKeys.execute(
      JSON.stringify({ ref: "c0", text: "Oxford" }),
      { step: 1 },
    );
    expect(typedResult.kind).toBe("ok");
    const typedContent = typedResult.kind === "ok" ? typedResult.content : "";
    expect(typedContent).toContain('"totalOptionCount":null');
    expect(typedContent).toContain('"observedOptionCount":2820');
    expect(typedContent).toContain("University of Oxford");
    expect(typedContent).not.toContain("Institute of Technology 1500");
    contextParts.dispose();
  });

  it("preserves null totalOptionCount and totalCount when optionList is incomplete or inspect_pickers totalCount is null", async () => {
    const contextParts = createContextParts();
    contextParts.prepare([], 100_000);
    const storeContextPart = (text: string, pageChars = 16_000) =>
      contextParts.store(text, pageChars);
    const partialOptions = GIANT_SCHOOLS.slice(0, 90);
    const config = makeConfig({
      fillText: (_ref, text) =>
        Promise.resolve({
          ok: true,
          observedValue: text,
          controlState: { present: true, value: text },
          optionList: {
            open: true,
            busy: false,
            complete: false,
            options: partialOptions,
          },
        }),
      inspectPicker: () =>
        Promise.resolve({
          searchable: true,
          totalCount: null,
          options: partialOptions,
        }),
    });

    const typed = await executeApplyProposal(
      { tool: "type", ref: "c0", text: "" },
      "",
      {
        config,
        now: () => new Date("2026-12-03T12:00:00.000Z"),
        guardState: createApplyGuardState(),
        storeContextPart,
      },
    );
    expect(typed.kind).toBe("filled");
    const optionListJson = (
      typed.kind === "filled" ? (typed.stateNote ?? "") : ""
    )
      .split("Option list: ")[1]
      ?.replace(/\.$/u, "");
    const parsedList = JSON.parse(optionListJson ?? "{}") as {
      complete: boolean;
      totalOptionCount: number | null;
      observedOptionCount: number;
      note: string;
      fullOptionsContextPart: { id: string; offset: number };
    };
    expect(parsedList.complete).toBe(false);
    expect(parsedList.totalOptionCount).toBeNull();
    expect(parsedList.observedOptionCount).toBe(90);
    expect(parsedList.note).toContain("observed options");

    const archiveChunk = await contextParts.tool.execute(
      JSON.stringify({
        id: parsedList.fullOptionsContextPart.id,
        offset: 0,
      }),
      { step: 1 },
    );
    expect(archiveChunk.kind).toBe("ok");
    const archivePayload = JSON.parse(
      (
        JSON.parse(
          archiveChunk.kind === "ok" ? archiveChunk.content : "{}",
        ) as {
          text: string;
        }
      ).text,
    ) as {
      complete: boolean;
      totalOptionCount: number | null;
      observedOptionCount: number;
    };
    expect(archivePayload.complete).toBe(false);
    expect(archivePayload.totalOptionCount).toBeNull();
    expect(archivePayload.observedOptionCount).toBe(90);

    const inspected = await executeApplyProposal(
      { tool: "inspect_pickers", refs: ["c0"] },
      "",
      {
        config,
        now: () => new Date("2026-12-03T12:00:01.000Z"),
        guardState: createApplyGuardState(),
        storeContextPart,
      },
    );
    expect(inspected.kind).toBe("read");
    const parsedInspected = JSON.parse(
      inspected.kind === "read" ? inspected.text : "{}",
    ) as {
      pickers: Array<{
        totalCount: number | null;
        totalOptionCount: number | null;
        observedOptionCount: number;
        note: string;
      }>;
    };
    expect(parsedInspected.pickers[0]?.totalCount).toBeNull();
    expect(parsedInspected.pickers[0]?.totalOptionCount).toBeNull();
    expect(parsedInspected.pickers[0]?.observedOptionCount).toBe(90);
    expect(parsedInspected.pickers[0]?.note).toContain("total unknown");
    contextParts.dispose();
  });

  it("preserves explicit totalOptionCount: null on short incomplete option lists", () => {
    const view = formatBoundedOptionList({
      open: true,
      busy: false,
      complete: false,
      options: ["Only Observed Option"],
    });
    expect(view.complete).toBe(false);
    expect(view.totalOptionCount).toBeNull();
    expect(view.observedOptionCount).toBe(1);
    expect(view.options).toEqual(["Only Observed Option"]);
  });

  it("forwards proposal.query and signal to inspectPicker and reports onProgress per inspected ref", async () => {
    const controller = new AbortController();
    const inspectPicker = vi.fn<
      NonNullable<ApplyAgentConfig["hands"]["inspectPicker"]>
    >(() =>
      Promise.resolve({
        searchable: true,
        totalCount: null,
        options: ["Riinvest College"],
      }),
    );
    const onProgress = vi.fn();
    const config = makeConfig({ inspectPicker, signal: controller.signal });

    const outcome = await executeApplyProposal(
      {
        tool: "inspect_pickers",
        refs: ["c0", "c999"],
        query: "  Riinvest  ",
      },
      "",
      {
        config,
        now: () => new Date("2026-12-03T12:00:00.000Z"),
        guardState: createApplyGuardState(),
        onProgress,
      },
    );

    expect(outcome.kind).toBe("read");
    expect(inspectPicker).toHaveBeenCalledTimes(1);
    expect(inspectPicker).toHaveBeenCalledWith("c0", {
      query: "Riinvest",
      signal: controller.signal,
      onProgress,
    });
    expect(onProgress).toHaveBeenCalledTimes(2);
    const parsed = JSON.parse(outcome.kind === "read" ? outcome.text : "{}") as {
      pickers: Array<{
        ref: string;
        options?: string[];
        searchable?: boolean;
        totalCount?: number | null;
        error?: string;
      }>;
    };
    expect(parsed.pickers).toEqual([
      {
        ref: "c0",
        label: "Education — School",
        options: ["Riinvest College"],
        searchable: true,
        totalCount: null,
      },
      {
        ref: "c999",
        error: "Stale or missing control; observe again.",
      },
    ]);
  });

  it("threads tool context signal and proposal.query through runApplyAgent into inspectPicker", async () => {
    let abortedDuringCall: boolean | undefined;
    const inspectPicker = vi.fn<
      NonNullable<ApplyAgentConfig["hands"]["inspectPicker"]>
    >((_ref, options) => {
      abortedDuringCall = options?.signal?.aborted;
      return Promise.resolve({
        searchable: true,
        totalCount: null,
        options: ["Riinvest College"],
      });
    });
    const config = makeConfig({ inspectPicker });
    config.sources.profile = CandidateProfileSchema.parse({
      id: "candidate_test",
      firstName: "Robin",
      lastName: "Ashford",
      fullName: "Robin Ashford",
      headline: "Engineer",
      summary: "Builds internal tools.",
      currentLocation: "Remote",
      yearsExperience: 5,
      baseResume: {
        id: "resume_test",
        fileName: "resume.txt",
        uploadedAt: "2026-09-01T09:00:00.000Z",
        textContent: "Engineer resume.",
        textUpdatedAt: "2026-09-01T09:00:00.000Z",
        extractionStatus: "ready",
      },
    });
    let turn = 0;
    const client: LLMClient = {
      chatWithTools: () => {
        turn += 1;
        if (turn === 1) {
          return Promise.resolve({
            content: "",
            toolCalls: [
              {
                id: "call-inspect",
                type: "function",
                function: {
                  name: "inspect_pickers",
                  arguments: JSON.stringify({
                    refs: ["c0"],
                    query: "Riinvest",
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
              id: "call-finish",
              type: "function",
              function: {
                name: "finish",
                arguments: JSON.stringify({
                  reason: "Inspected picker.",
                }),
              },
            },
          ],
        });
      },
    };

    const result = await runApplyAgent(config, client);
    expect(result.reason).toBe("Inspected picker.");
    expect(inspectPicker).toHaveBeenCalledTimes(1);
    const [ref, opts] = inspectPicker.mock.calls[0];
    expect(ref).toBe("c0");
    expect(opts?.query).toBe("Riinvest");
    expect(opts?.signal).toBeInstanceOf(AbortSignal);
    expect(typeof opts?.onProgress).toBe("function");
    expect(abortedDuringCall).toBe(false);
  });

  it("threads signal and onProgress through executeApplyProposal and runApplyAgent into selectOption", async () => {
    const controller = new AbortController();
    const onProgress = vi.fn();
    let selected = "";
    const selectOption = vi.fn<
      NonNullable<ApplyAgentConfig["hands"]["selectOption"]>
    >((_ref, option, options) => {
      options?.onProgress?.();
      selected = option;
      return Promise.resolve({ ok: true, observedValue: option });
    });
    const config = makeConfig({
      selectOption,
      value: () => selected,
      signal: controller.signal,
    });

    const outcome = await executeApplyProposal(
      { tool: "select", ref: "c0", option: "University of Oxford" },
      "",
      {
        config,
        now: () => new Date("2026-12-03T12:00:00.000Z"),
        guardState: createApplyGuardState(),
        onProgress,
      },
    );
    expect(outcome.kind).toBe("filled");
    expect(selectOption).toHaveBeenCalledWith("c0", "University of Oxford", {
      signal: controller.signal,
      onProgress,
    });
    expect(onProgress).toHaveBeenCalledTimes(1);

    // Also verify runApplyAgent wires its tool-context signal + onProgress into selectOption.
    selected = "";
    const agentSelectOption = vi.fn<
      NonNullable<ApplyAgentConfig["hands"]["selectOption"]>
    >((_ref, option, options) => {
      options?.onProgress?.();
      selected = option;
      return Promise.resolve({ ok: true, observedValue: option });
    });
    const agentConfig = makeConfig({
      selectOption: agentSelectOption,
      value: () => selected,
    });
    agentConfig.sources.profile = CandidateProfileSchema.parse({
      id: "candidate_test",
      firstName: "Robin",
      lastName: "Ashford",
      fullName: "Robin Ashford",
      headline: "Engineer",
      summary: "Builds internal tools.",
      currentLocation: "Remote",
      yearsExperience: 5,
      baseResume: {
        id: "resume_test",
        fileName: "resume.txt",
        uploadedAt: "2026-09-01T09:00:00.000Z",
        textContent: "Engineer resume.",
        textUpdatedAt: "2026-09-01T09:00:00.000Z",
        extractionStatus: "ready",
      },
    });
    let turn = 0;
    const client: LLMClient = {
      chatWithTools: () => {
        turn += 1;
        if (turn === 1) {
          return Promise.resolve({
            content: "",
            toolCalls: [
              {
                id: "call-select",
                type: "function",
                function: {
                  name: "select",
                  arguments: JSON.stringify({
                    ref: "c0",
                    option: "University of Oxford",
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
              id: "call-finish",
              type: "function",
              function: {
                name: "finish",
                arguments: JSON.stringify({ reason: "Selected school." }),
              },
            },
          ],
        });
      },
    };
    const result = await runApplyAgent(agentConfig, client);
    expect(result.reason).toBe("Selected school.");
    expect(agentSelectOption).toHaveBeenCalledTimes(1);
    const [ref, option, opts] = agentSelectOption.mock.calls[0];
    expect(ref).toBe("c0");
    expect(option).toBe("University of Oxford");
    expect(opts?.signal).toBeInstanceOf(AbortSignal);
    expect(typeof opts?.onProgress).toBe("function");
  });

  it("ranks exact dialing-code matches ahead of longer prefix matches in large country-code pickers", () => {
    const countryCodes = [
      "Bahamas (+1242)",
      "Barbados (+1246)",
      "Bermuda (+1441)",
      "Canada (+1)",
      "Jamaica (+1876)",
      "Kosovo (+383)",
      "Kosovo (+386)",
      "Slovenia (+386)",
      "United States (+1)",
      ...Array.from(
        { length: 45 },
        (_, index) => `Territory ${index + 1} (+${200 + index})`,
      ),
    ];

    const plusOne = formatBoundedOptionList(
      { open: true, busy: false, complete: true, options: countryCodes },
      { query: "+1" },
    );
    expect(plusOne.options.slice(0, 2)).toEqual([
      "Canada (+1)",
      "United States (+1)",
    ]);

    const plus383 = formatBoundedOptionList(
      { open: true, busy: false, complete: true, options: countryCodes },
      { query: "+383" },
    );
    expect(plus383.options[0]).toBe("Kosovo (+383)");
    expect(plus383.options).not.toContain("Kosovo (+386)");
  });
});
