import { CandidateProfileSchema } from "@nestor/contracts";
import type { RawApplyControl, RawApplyPage } from "@nestor/contracts";
import { expect, test, vi } from "vitest";
import type { LLMClient } from "../agent/contracts";
import { runApplyAgent } from "./apply-agent";
import { buildApplyFormObservation } from "./page-hands";
import type { ApplyAgentConfig, ApplyPageHands } from "./types";

function makeControl(
  index: number,
  overrides: Partial<RawApplyControl>,
): RawApplyControl {
  return {
    index,
    ref: `c${index}`,
    tagName: "input",
    inputType: "text",
    role: "",
    id: `field_${index}`,
    name: `field_${index}`,
    label: "",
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
    ...overrides,
  };
}

function makeHands(page: RawApplyPage) {
  const unexpected = () => Promise.reject(new Error("Unexpected browser action"));
  const fillText = vi.fn((ref: string, value: string) => {
    page.controls.find((control) => control.ref === ref)!.value = value;
    return Promise.resolve({ ok: true as const, observedValue: value });
  });
  const chooseOption = vi.fn((ref: string, option: string) => {
    const control = page.controls.find((entry) => entry.ref === ref)!;
    control.value = option;
    control.selectedOptionLabel = option;
    return Promise.resolve({ ok: true as const, observedValue: option });
  });
  const setToggle = vi.fn((ref: string, checked: boolean) => {
    page.controls.find((entry) => entry.ref === ref)!.checked = checked;
    return Promise.resolve({
      ok: true as const,
      observedValue: String(checked),
    });
  });
  const hands: ApplyPageHands = {
    observe: () =>
      Promise.resolve(buildApplyFormObservation(page, "2026-12-13T10:00:00Z")),
    readText: () => Promise.resolve(page.bodyText),
    fillText,
    wait: () => Promise.resolve(),
    navigate: unexpected,
    goBack: unexpected,
    followLink: unexpected,
    chooseOption,
    setToggle,
    clickElement: unexpected,
    clickAction: unexpected,
    uploadFile: unexpected,
    scroll: unexpected,
  };
  return { hands, fillText, chooseOption, setToggle };
}

test("fills profile timezone, split calling-code phone, and required arbitration agreement without asking, pausing only for a genuinely missing fact", async () => {
  const controls: RawApplyControl[] = [
    makeControl(0, {
      tagName: "select",
      inputType: "select-one",
      label: "Current time zone",
      options: ["UTC", "Europe/Berlin", "America/New_York"],
    }),
    makeControl(1, {
      tagName: "select",
      inputType: "select-one",
      label: "Phone country code",
      options: ["+1", "+44", "+49"],
    }),
    makeControl(2, {
      inputType: "tel",
      label: "Phone number",
    }),
    makeControl(3, {
      inputType: "checkbox",
      label: "I agree to the employer's required arbitration and privacy terms",
      value: "agreed",
    }),
    makeControl(4, {
      label: "Active government security clearance level",
    }),
  ];
  const page: RawApplyPage = {
    url: "https://replica-employer.example.test/jobs/42/apply",
    title: "Application — Synthetic Role",
    bodyText: "Complete all required application fields and terms.",
    controls,
    actions: [
      {
        index: 0,
        label: "Submit application",
        visible: true,
        disabled: false,
        inForm: true,
        submitsForm: true,
      },
    ],
    links: [],
    headings: [],
    clickables: [],
    openedTabs: [],
    loading: false,
    validationErrors: [],
    stepLabel: null,
  };
  const { hands, fillText, chooseOption, setToggle } = makeHands(page);
  const config: ApplyAgentConfig = {
    hands,
    siteLabel: "Replica Employer",
    now: () => new Date("2026-12-13T10:00:00Z"),
    application: {
      jobId: "42",
      applicationId: "app_synthetic_42",
      startingUrl: page.url!,
    },
    authority: {
      mode: "autonomous_submit",
      submitAuthorized: true,
      salaryDisclosure: "answer_from_profile",
      preApprovedAttestationKinds: ["terms_acceptance"],
      allowedOrigins: ["https://replica-employer.example.test"],
    },
    sources: {
      profile: CandidateProfileSchema.parse({
        id: "synthetic_candidate",
        fullName: "Jordan Synthetic",
        email: "jordan@example.test",
        phone: "+49 30 5550199",
        currentCity: "Berlin",
        currentCountry: "Germany",
        timeZone: "Europe/Berlin",
        yearsExperience: 6,
        skills: ["TypeScript"],
        baseResume: {
          id: "synthetic_resume",
          fileName: "jordan-synthetic.pdf",
          uploadedAt: "2026-12-01T00:00:00Z",
          textContent: "Jordan Synthetic — Staff TypeScript Engineer in Berlin.",
        },
      }),
      resumeText: null,
      documents: [],
      posting: {
        title: "Staff Engineer",
        company: "Replica Employer",
        location: "Remote (Europe)",
        description: "Build reliable web applications.",
      },
      reusableAnswers: [],
    },
  };

  let turn = 0;
  const seenContexts: string[] = [];
  const client: LLMClient = {
    chatWithTools: (messages) => {
      seenContexts.push(messages.map((m) => String(m.content ?? "")).join("\n"));
      const reply = (name: string, args: unknown) =>
        Promise.resolve({
          toolCalls: [
            {
              id: `call_${turn}_${name}`,
              type: "function" as const,
              function: { name, arguments: JSON.stringify(args) },
            },
          ],
        });
      if (turn++ === 0) {
        return reply("fill_fields", {
          fields: [
            { tool: "select", ref: "c0", option: "Europe/Berlin" },
            { tool: "select", ref: "c1", option: "+49" },
            { tool: "type", ref: "c2", text: "30 5550199" },
            { tool: "set_checkbox", ref: "c3", checked: true },
          ],
        });
      }
      return reply("finish", {
        reason: "Security clearance level is not in the candidate profile or resume.",
        needsPerson: true,
        forPerson: ["c4"],
      });
    },
  };

  const result = await runApplyAgent(config, client);
  expect(seenContexts[0]).toContain("Europe/Berlin");
  expect(seenContexts[0]).toContain("+49 30 5550199");
  expect(seenContexts[0]).toContain("including arbitration");
  expect(chooseOption).toHaveBeenCalledTimes(2);
  expect(fillText).toHaveBeenCalledTimes(1);
  expect(setToggle).toHaveBeenCalledTimes(1);
  expect(controls[0].value).toBe("Europe/Berlin");
  expect(controls[1].value).toBe("+49");
  expect(controls[2].value).toBe("30 5550199");
  expect(controls[3].checked).toBe(true);
  const questions = result.pauses.flatMap(
    (pause) => pause.questions ?? (pause.question ? [pause.question] : []),
  );
  expect(questions).toHaveLength(1);
  expect(questions[0]).toMatchObject({
    prompt: "Active government security clearance level",
    askReason: { kind: "no_source" },
  });
  expect(turn).toBe(2);
});

test("surfaces an uncertain prior send ledger fact in model context so the model can verify before resending", async () => {
  const page: RawApplyPage = {
    url: "https://replica-employer.example.test/jobs/99/apply",
    title: "Application — Synthetic Role 99",
    bodyText: "Apply for Platform Engineer.",
    controls: [makeControl(0, { label: "Full name" })],
    actions: [
      {
        index: 0,
        label: "Submit application",
        visible: true,
        disabled: false,
        inForm: true,
        submitsForm: true,
      },
    ],
    links: [],
    headings: [],
    clickables: [],
    openedTabs: [],
    loading: false,
    validationErrors: [],
    stepLabel: null,
  };
  const { hands } = makeHands(page);
  const priorAt = "2026-12-13T09:42:00.000Z";
  const config: ApplyAgentConfig = {
    hands,
    siteLabel: "Replica Employer",
    now: () => new Date("2026-12-13T10:00:00Z"),
    application: {
      jobId: "99",
      applicationId: "app_synthetic_99",
      startingUrl: page.url!,
    },
    authority: {
      mode: "autonomous_submit",
      submitAuthorized: true,
      salaryDisclosure: "answer_from_profile",
      preApprovedAttestationKinds: ["terms_acceptance"],
      allowedOrigins: ["https://replica-employer.example.test"],
    },
    sources: {
      profile: CandidateProfileSchema.parse({
        id: "synthetic_candidate",
        fullName: "Jordan Synthetic",
        email: "jordan@example.test",
        yearsExperience: 6,
        baseResume: {
          id: "synthetic_resume",
          fileName: "jordan-synthetic.pdf",
          uploadedAt: "2026-12-01T00:00:00Z",
          textContent: "Jordan Synthetic resume.",
        },
      }),
      resumeText: null,
      documents: [],
      posting: {
        title: "Platform Engineer",
        company: "Replica Employer",
        location: "Remote",
        description: "Platform reliability.",
      },
      reusableAnswers: [],
      history: {
        applications: [
          {
            source: "applications",
            id: 99,
            jobId: 99,
            mode: "autonomous_submit",
            title: "Platform Engineer",
            company: "Replica Employer",
            location: "Remote",
            state: "uncertain",
            attempt: 1,
            queuedAt: priorAt,
            updatedAt: priorAt,
            submittedAt: null,
            error: null,
            url: page.url!,
            applyUrl: page.url!,
            submissionOutcome: {
              outcome: "outcome_uncertain",
              attemptedAt: priorAt,
              verifiedAt: null,
              evidence: [],
            },
          },
        ],
        tracker: [],
      },
    },
  };

  let firstContext = "";
  const client: LLMClient = {
    chatWithTools: (messages) => {
      firstContext = messages.map((m) => String(m.content ?? "")).join("\n");
      return Promise.resolve({
        toolCalls: [
          {
            id: "finish_uncertain_check",
            type: "function" as const,
            function: {
              name: "finish",
              arguments: JSON.stringify({
                reason:
                  "Prior send at 09:42 is uncertain; stopped without re-sending.",
                needsPerson: false,
              }),
            },
          },
        ],
      });
    },
  };

  const result = await runApplyAgent(config, client);
  expect(firstContext).toContain("outcome_uncertain");
  expect(firstContext).toContain("Platform Engineer");
  expect(firstContext).toContain(priorAt);
  expect(result.pauses).toEqual([]);
});
