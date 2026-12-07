import type {
  ApplyWriteResult,
  RawApplyControl,
  RawApplyPage,
} from "@nestor/contracts";
import { CandidateProfileSchema } from "@nestor/contracts";
import { afterEach, describe, expect, test, vi } from "vitest";
import { runApplyAgent } from "./apply-agent";
import { buildApplyFormObservation } from "./page-hands";
import type { LLMClient } from "../agent/contracts";
import type { ApplyAgentConfig, ApplyFormObservation } from "./types";

const ORIGIN = "https://careers.example-employer.test";

function locationControl(value: string): RawApplyControl {
  return {
    index: 0,
    tagName: "input",
    inputType: "text",
    role: "combobox",
    id: "current_location",
    name: "current_location",
    label: "Current country location",
    groupLabel: "",
    placeholder: "Start typing",
    autocomplete: "",
    required: true,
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
  };
}

function rawPage(...controls: RawApplyControl[]): RawApplyPage {
  return {
    url: `${ORIGIN}/apply`,
    title: "Your details",
    bodyText: "Your details",
    headings: [{ level: 1, text: "Your details" }],
    controls,
    actions: [],
    links: [],
    clickables: [
      {
        index: 0,
        label: "Show more details",
        role: "button",
        tagName: "button",
        visible: true,
        disabled: false,
        topOffset: 0,
      },
    ],
    openedTabs: [],
    validationErrors: [],
    stepLabel: null,
    loading: false,
  };
}

interface PageHooks {
  observe?: () => Promise<ApplyFormObservation>;
  fillText?: (ref: string, text: string) => Promise<ApplyWriteResult>;
  setToggle?: (ref: string, checked: boolean) => void;
  clickElement?: () => void;
  wait?: () => void;
  closeAuxiliaryTabs?: () => Promise<void>;
}

function config(
  controls: RawApplyControl | RawApplyControl[],
  hooks: PageHooks,
): ApplyAgentConfig {
  const all = Array.isArray(controls) ? controls : [controls];
  const control = all[0];
  const observe = () =>
    Promise.resolve(
      buildApplyFormObservation(rawPage(...all), "2026-12-07T12:00:00.000Z"),
    );
  return {
    hands: {
      observe: hooks.observe ?? observe,
      readText: () => Promise.resolve(""),
      navigate: () => Promise.resolve({ ok: true, url: "" }),
      followLink: () => Promise.resolve({ ok: true, url: "" }),
      goBack: () => Promise.resolve({ ok: true, url: "" }),
      clickAction: () =>
        Promise.resolve({ ok: true, observedValue: "clicked" }),
      clickElement: () => {
        hooks.clickElement?.();
        return Promise.resolve({ ok: true, observedValue: "clicked" });
      },
      fillText:
        hooks.fillText ??
        ((_ref, text) => {
          control.value = text;
          return Promise.resolve({ ok: true, observedValue: text });
        }),
      chooseOption: () => Promise.resolve({ ok: true, observedValue: "" }),
      setToggle: (ref, checked) => {
        hooks.setToggle?.(ref, checked);
        return Promise.resolve({ ok: true, observedValue: "checked" });
      },
      uploadFile: () => Promise.resolve({ ok: true, observedValue: "cv.pdf" }),
      scroll: () => Promise.resolve({ ok: true, observedValue: "scrolled" }),
      wait: () => {
        hooks.wait?.();
        return Promise.resolve();
      },
      ...(hooks.closeAuxiliaryTabs
        ? { closeAuxiliaryTabs: hooks.closeAuxiliaryTabs }
        : {}),
    },
    authority: {
      mode: "prepare_only",
      submitAuthorized: false,
      preApprovedAttestationKinds: [],
      salaryDisclosure: "pause_for_user",
      allowedOrigins: [ORIGIN],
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
        company: "Example Employer",
        location: "Remote",
        description: "Build software.",
      },
      reusableAnswers: [],
      documents: [],
    },
    application: {
      jobId: "job-1",
      applicationId: "app-1",
      startingUrl: `${ORIGIN}/apply`,
    },
    siteLabel: "Example Careers",
  };
}

type Call = { name: string; args: Record<string, unknown> };

/** A scripted model that records every tool result it was shown. */
function scriptedModel(calls: Call[]) {
  const toolResults: string[] = [];
  let seen = 0;
  const llm: LLMClient = {
    chatWithTools: (messages) => {
      for (const message of messages.slice(seen))
        if (message.role === "tool" && typeof message.content === "string")
          toolResults.push(message.content);
      seen = messages.length;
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
  return { llm, toolResults };
}

const fieldLine = (content: string) =>
  content.split("\n").find((line) => line.includes("Current country location"));

const writeChangesFact = (content: string) => {
  const line = content
    .split("\n")
    .find((l) =>
      l.startsWith("Fields on this screen that no longer hold your last write"),
    );
  return line
    ? (JSON.parse(line.slice(line.indexOf("[")).trim()) as Array<
        Record<string, unknown>
      >)
    : undefined;
};

describe("field write changes in the model's view", () => {
  test("an autocomplete that keeps putting back its old value is shown to the model, with a count", async () => {
    const control = locationControl("Madrid");
    const { llm, toolResults } = scriptedModel([
      { name: "type", args: { ref: "c0", text: "Oslo" } },
      { name: "wait", args: { milliseconds: 500 } },
      { name: "type", args: { ref: "c0", text: "Oslo" } },
      { name: "wait", args: { milliseconds: 500 } },
      {
        name: "finish",
        args: { reason: "The location field will not keep my answer." },
      },
    ]);
    // The widget commits nothing: a moment after each write it shows its
    // previous selection again.
    await runApplyAgent(
      config(control, { wait: () => (control.value = "Madrid") }),
      llm,
    );

    const [firstType, firstWait, secondType, secondWait] = toolResults;
    expect(firstType).toContain('now holds "Oslo"');
    expect(writeChangesFact(firstType)).toBeUndefined();

    expect(fieldLine(firstWait)).toContain(
      'no longer holds your last write: you set "Oslo"',
    );
    expect(writeChangesFact(firstWait)).toEqual([
      {
        field: "Current country location",
        youSet: "Oslo",
        nowShows: "Madrid",
        sameAsBeforeYourWrite: true,
        timesChangedAfterYourWrites: 1,
      },
    ]);

    // Writing again clears the report while the field holds the write.
    expect(fieldLine(secondType)).not.toContain("no longer holds");

    expect(fieldLine(secondWait)).toContain(
      'no longer holds your last write: you set "Oslo"; changed away from your writes 2 times',
    );
    expect(writeChangesFact(secondWait)?.[0]).toMatchObject({
      nowShows: "Madrid",
      timesChangedAfterYourWrites: 2,
    });
  });

  test("a click during which the page restores the old value is not credited to the model", async () => {
    const control = locationControl("Madrid");
    const { llm, toolResults } = scriptedModel([
      { name: "type", args: { ref: "c0", text: "Oslo" } },
      { name: "click", args: { ref: "e0" } },
      { name: "finish", args: { reason: "Done." } },
    ]);
    await runApplyAgent(
      config(control, { clickElement: () => (control.value = "Madrid") }),
      llm,
    );

    const afterClick = toolResults[1];
    const line = fieldLine(afterClick);
    expect(line).toContain('"Madrid"');
    expect(line).not.toContain("agent-set");
    expect(line).toContain('no longer holds your last write: you set "Oslo"');
    expect(writeChangesFact(afterClick)?.[0]).toMatchObject({
      youSet: "Oslo",
      nowShows: "Madrid",
      sameAsBeforeYourWrite: true,
    });
  });

  test("switching a choice in a group is the model's own write, not a change to report", async () => {
    const radio = (index: number, label: string): RawApplyControl => ({
      ...locationControl(""),
      index,
      inputType: "radio",
      role: "radio",
      id: `relocate_${index}`,
      name: "relocate",
      label,
      groupLabel: "Would you relocate?",
      value: label.toLowerCase(),
    });
    const yes = radio(0, "Yes");
    const no = radio(1, "No");
    const { llm, toolResults } = scriptedModel([
      { name: "set_checkbox", args: { ref: "c0", checked: true } },
      { name: "set_checkbox", args: { ref: "c1", checked: true } },
      { name: "finish", args: { reason: "Done." } },
    ]);
    await runApplyAgent(
      config([yes, no], {
        setToggle: (ref) => {
          yes.checked = ref === "c0";
          no.checked = ref === "c1";
        },
      }),
      llm,
    );

    const afterSwitch = toolResults[1];
    expect(afterSwitch).not.toContain("no longer holds");
    expect(writeChangesFact(afterSwitch)).toBeUndefined();
  });

  test("a write that leaves the field as it was says so", async () => {
    const control = locationControl("Madrid");
    const { llm, toolResults } = scriptedModel([
      { name: "type", args: { ref: "c0", text: "Oslo" } },
      { name: "finish", args: { reason: "Done." } },
    ]);
    await runApplyAgent(
      config(control, {
        // The widget swallows the typed text and keeps its selection.
        fillText: () =>
          Promise.resolve({ ok: true, observedValue: control.value }),
      }),
      llm,
    );

    expect(toolResults[0]).toContain(
      "The field showed this same value before the write; the write did not change it.",
    );
  });
});

describe("a page that stops responding", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const settle = async <T>(run: Promise<T>): Promise<T> => {
    let done = false;
    const result = run.finally(() => (done = true));
    while (!done) await vi.advanceTimersByTimeAsync(60_000);
    return result;
  };

  test("a step that went silent is followed by a fresh read of the page", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const control = locationControl("Madrid");
    const { llm, toolResults } = scriptedModel([
      { name: "type", args: { ref: "c0", text: "Oslo" } },
      { name: "finish", args: { reason: "The location field hung." } },
    ]);
    await settle(
      runApplyAgent(
        config(control, { fillText: () => new Promise(() => {}) }),
        llm,
      ),
    );

    expect(toolResults[0]).toContain(
      "That step stopped reporting progress and was given up. It may still be running in the background.",
    );
    expect(toolResults[0]).toContain("The page now:");
    expect(fieldLine(toolResults[0])).toContain('"Madrid"');
  });

  test("a page that cannot be read after a silent step ends the run as stuck with the reason", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const control = locationControl("Madrid");
    let hung = false;
    const observe = () =>
      hung
        ? new Promise<ApplyFormObservation>(() => {})
        : Promise.resolve(
            buildApplyFormObservation(
              rawPage(control),
              "2026-12-07T12:00:00.000Z",
            ),
          );
    const { llm } = scriptedModel([
      { name: "type", args: { ref: "c0", text: "Oslo" } },
    ]);
    const result = await settle(
      runApplyAgent(
        config(control, {
          observe,
          fillText: () => {
            hung = true;
            return new Promise(() => {});
          },
        }),
        llm,
      ),
    );

    expect(result.outcome).toBe("stuck");
    expect(result.reason).toContain(
      "The application page stopped responding in Nestor's browser: a step made no progress for 5 minutes",
    );
  });

  test("cleanup that hangs in a wedged browser does not hold the result back", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const control = locationControl("Madrid");
    const { llm } = scriptedModel([
      { name: "finish", args: { reason: "Nothing to do." } },
    ]);
    const result = await settle(
      runApplyAgent(
        config(control, { closeAuxiliaryTabs: () => new Promise(() => {}) }),
        llm,
      ),
    );
    expect(result.reason).toContain("Nothing to do.");
  });
});
