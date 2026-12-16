// Only the model is scripted. The application service runs runApplyAgent,
// including its real send ledger, browser hands, review and Needs you storage.
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { devNull, tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import { beforeAll, expect, test, vi } from "vitest";
import { createDeterministicJobFinderAiClient } from "@nestor/ai-providers";
import {
  createApplyPageHands,
  isControlAnswered,
  type ApplyFormObservation,
} from "@nestor/browser-agent";
import {
  createBrowserAgentRuntime,
  createPlaywrightApplyPageMechanics,
  readRawApplyPage,
} from "@nestor/browser-runtime";
import {
  ApplicationAuthorityEnvelopeSchema,
  serializeApplicationAuthorityDecisionPolicyForDigest,
} from "@nestor/contracts";
import { createApplicationStore } from "@nestor/db/applications";
import {
  approveOriginalResumesForTests,
  createProfileStore,
  createSendGuards,
  openJobStore,
} from "@nestor/db/job-store";
import { createSeed } from "../test-fixtures";
import { createApplicationService } from "./application-service";

const contact = { name: "Alex Vanguard", email: "alex@example.com" };
const filename = "Alex Vanguard.pdf";
const resumeText = `${contact.name} · ${contact.email}
London, UK. Platform engineer. Four years on Rails 7. Led the billing migration and halved query latency with new indexes. React, TypeScript.`;
let bytes: Buffer;
let browser: Browser;
let base: string;
beforeAll(async () => {
  const script = fileURLToPath(
    new URL(
      "../../../../apps/desktop/test-fixtures/job-sites/serve.mjs",
      import.meta.url,
    ),
  );
  const server = spawn(process.execPath, [script], {
    env: { ...process.env, PORT: "0", NESTOR_FIXTURE_SUBMISSIONS_LOG: devNull },
    stdio: ["ignore", "ignore", "pipe"],
  });
  const exited = once(server, "exit");
  const close = async () => {
    server.kill();
    await Promise.all([exited, browser?.close()]);
  };
  try {
    const lines = createInterface({ input: server.stderr });
    const startup: unknown[] = await once(lines, "line", {
      signal: AbortSignal.timeout(8000),
    });
    const line = startup[0];
    const origin = String(line).match(/http:\/\/127\.0\.0\.1:\d+/u)?.[0];
    if (!origin) throw new Error(String(line));
    base = origin;
    browser = await chromium.launch({ headless: true });
    const pdf = await browser.newPage();
    await pdf.setContent(`<meta charset="utf-8"><p>${resumeText}</p>`);
    bytes = await pdf.pdf();
    await pdf.close();
    return close;
  } catch (error) {
    await close();
    throw error;
  }
});

const eligibility = {
  assessment: "compatible" as const,
  kind: "remote",
  countries: ["GB", "DE"],
  quote: "We offer relocation assistance and visa sponsorship in Germany.",
  explanation: "Eligible from home in the UK or with sponsorship in Germany.",
};
const eur = "Expected gross annual salary in EUR";
const inr = "Expected CTC in INR Lacs per annum";
const roles = {
  pinpoint: ["Backend Engineer", "Birch Workshop"],
  workable: ["Platform Engineer", "Cedar Harbor"],
  workday: ["Web Engineer", "Iris Labs"],
  compensation: ["Software Engineer", "Fern Systems"],
} as const;

function createAutonomousEnvelope(
  jobId: number,
  sha256: string,
  allowedOrigins: string[],
) {
  const content = {
    version: 1 as const,
    answerPolicy: {
      approvedAnswerSnapshot: { revision: 1, digest: "b".repeat(64) },
      unknownRequiredQuestion: "pause_for_user" as const,
      unknownEligibility: "pause_for_user" as const,
      unknownLegalRequirement: "pause_for_user" as const,
      preApprovedAttestationKinds: [],
      salaryDisclosure: "pause_for_user" as const,
    },
    stopConditions: {
      unavailableCredentials: "pause_for_user" as const,
      loginRequired: "pause_for_user" as const,
      mfaRequired: "pause_for_user" as const,
      captcha: "pause_for_user" as const,
      antiBot: "pause_for_user" as const,
      accountCreation: "pause_for_user" as const,
      staleObservation: "pause_for_user" as const,
      ambiguousFinalControl: "pause_for_user" as const,
      originDrift: "pause_for_user" as const,
      outcomeUncertain: "stop_no_retry" as const,
    },
  };
  return ApplicationAuthorityEnvelopeSchema.parse({
    id: `authority_${jobId}_${sha256.slice(0, 8)}`,
    mode: "autonomous_submit",
    status: "active",
    revision: 1,
    scope: { campaignId: null, jobIds: [String(jobId)] },
    maxApplicationsPerRun: 1,
    intermediateMutationsAuthorized: true,
    accountCreationAuthorized: false,
    revokedAt: null,
    allowedResumeSha256: [sha256],
    allowedOrigins,
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    decisionPolicy: {
      ...content,
      revision: 1,
      digest: createHash("sha256")
        .update(serializeApplicationAuthorityDecisionPolicyForDigest(content))
        .digest("hex"),
    },
  });
}

function view(
  page: Page,
  observation: ApplyFormObservation,
  prompt: string,
  output: string,
) {
  const { controls, actions } = observation;
  const field = (label: string, group = "") => {
    const matches = controls.filter(
      (c) =>
        c.visible && c.label.includes(label) && c.groupLabel.includes(group),
    );
    expect(
      matches,
      `Visible field "${label}" in "${group}": ${JSON.stringify(controls.map((c) => [c.label, c.groupLabel, c.visible]))}`,
    ).toHaveLength(1);
    return matches[0]!;
  };
  const action = (label: string) => {
    const matches = actions.filter((a) => a.visible && a.label === label);
    expect(
      matches,
      `Action "${label}" on ${observation.bodyTextExcerpt}`,
    ).toHaveLength(1);
    return matches[0]!.ref;
  };
  const type = (label: string, text: string) => ({
    tool: "type",
    ref: field(label).ref,
    text,
  });
  const check = (label: string, group?: string) => ({
    tool: "set_checkbox",
    ref: field(label, group).ref,
    checked: true,
  });
  const select = (label: string, option: string) => ({
    tool: "select",
    ref: field(label).ref,
    option,
  });
  const upload = () => {
    const documentId = prompt.match(/document_resume_[\w-]+/u)?.[0];
    expect(documentId).toBeTruthy();
    return { tool: "upload", ref: field("Resume / CV").ref, documentId };
  };
  return {
    page,
    observation,
    prompt,
    output,
    field,
    action,
    type,
    select,
    check,
    upload,
    contactFields: () => [
      type("Full name", contact.name),
      type("Email", contact.email),
    ],
  };
}
type Call = { name: string; args: object };
type Turn = (state: ReturnType<typeof view>) => Call | Promise<Call>;
const fill = (fields: object[], thenContinue?: string) => ({
  name: "fill_fields",
  args: { fields, thenContinue },
});
const click =
  (label: string): Turn =>
  ({ action }) => ({ name: "click", args: { ref: action(label) } });
const submit: Turn = ({ action }) => ({
  name: "submit_application",
  args: { ref: action("Submit application") },
});
const finish: Turn = ({ output }) => {
  const evidence = "Thank you! Your application has been received.";
  expect(output).toContain(evidence);
  const sendCallId = output.match(/sendCallId=([^\s,."\\]+)/u)?.[1];
  expect(sendCallId).toBeTruthy();
  return {
    name: "finish",
    args: {
      reason: evidence,
      sendOutcome: { sendCallId, outcome: "confirmed", evidence },
    },
  };
};

async function apply(
  site: keyof typeof roles,
  turns: Turn[],
  fields: Record<string, string | string[]> | null,
) {
  const scenario = fields ? site : "missing-inr";
  const run = `${scenario}-${randomUUID()}`;
  const url = `${base}/multi-ats/apply/${site}?run=${run}`;
  const [title, company] = roles[site];
  const directory = await mkdtemp(join(tmpdir(), "nestor-multi-ats-"));
  const context = await browser.newContext();
  const jobs = openJobStore(join(directory, "jobs.sqlite"));
  const applications = createApplicationStore(jobs);
  const guards = createSendGuards(jobs);
  let service: ReturnType<typeof createApplicationService> | undefined;
  try {
    const seed = createSeed();
    seed.settings.applicationAutomationMode = "autonomous_submit";
    Object.assign(seed.profile.workEligibility, {
      willingToRelocate: true,
      preferredRelocationRegions: ["Germany"],
      remoteEligible: true,
      requiresVisaSponsorship: true,
    });
    seed.searchPreferences.minimumSalaryUsd = null;
    seed.searchPreferences.compensation.minimum = null;
    const resume = {
      filename,
      type: "application/pdf",
      size: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    };
    const storagePath = join(directory, filename);
    await writeFile(storagePath, bytes);
    Object.assign(seed.profile.baseResume, {
      textContent: resumeText,
      fileName: filename,
      sha256: resume.sha256,
      storagePath,
    });
    createProfileStore(jobs).replace(seed.profile);
    const ids = jobs.saveFoundJobs({
      searchId: null,
      jobs: [
        {
          title,
          company,
          location: "Remote, UK",
          workModes: ["remote"],
          url,
          applyUrl: url,
          sourceId: "replica",
          sourceLabel: "Replica",
          sourceJobId: run,
          postedAt: null,
          salaryText: null,
          salaryMin: null,
          salaryMax: null,
          salaryCurrency: null,
          seniority: null,
          employmentType: null,
          summary: null,
          description:
            site === "compensation"
              ? `Work remotely from your home country or move to Germany. ${eligibility.quote}`
              : "Remote worldwide.",
        },
      ],
    }).added;
    const jobId = ids[0]!;
    if (site === "compensation") {
      const save = (key: string, prompt: string, answer: string) =>
        applications.needsYou.remember({
          key,
          scope: {},
          prompt,
          answer,
          input: "text",
          options: [],
          kind: "salary_expectation",
        });
      save("gross_eur", eur, "EUR 85000");
      if (fields) save("ctc_inr", inr, "78.25 INR Lacs");
      jobs.setFit([
        {
          id: jobId,
          score: 90,
          summary: "Compatible",
          reasons: [],
          gaps: [],
          eligibility,
        },
      ]);
    }
    approveOriginalResumesForTests(jobs, ids);
    let index = 0;
    const errors: unknown[] = [];
    const script = fields ? [...turns, finish] : turns;
    service = createApplicationService({
      jobs,
      applications,
      concurrency: 1,
      browser: createBrowserAgentRuntime({
        userDataDir: directory,
        browserHost: {
          connect: () => Promise.resolve(browser),
          getOpenBrowser: () => Promise.resolve(browser),
          close: async () => {},
          assertAutomationSafe: () => undefined,
        },
      }),
      aiClient: {
        ...createDeterministicJobFinderAiClient(),
        chatWithTools: async (messages, tools, options) => {
          if (options?.conversationKey?.startsWith("facts-recheck:"))
            return { content: JSON.stringify({ reopen: [] }) };
          const prompt = messages
            .map((m) =>
              typeof m.content === "string"
                ? m.content
                : JSON.stringify(m.content),
            )
            .join("\n");
          const output = String(
            messages.findLast((m) => m.role === "tool")?.content ?? "",
          );
          const turn = script[index++];
          let call: Call;
          try {
            if (!turn) throw new Error(`Unexpected turn ${index}: ${output}`);
            const page = context.pages().find((p) => p.url() === url);
            if (!page)
              throw new Error(
                `No page at ${url}: ${context
                  .pages()
                  .map((p) => p.url())
                  .join(", ")}`,
              );
            const observation = await createApplyPageHands(
              createPlaywrightApplyPageMechanics(page),
            ).observe();
            call = await turn(view(page, observation, prompt, output));
            expect(tools.some((tool) => tool.function.name === call.name)).toBe(
              true,
            );
          } catch (error) {
            errors.push(error);
            call = {
              name: "finish",
              args: { stuck: true, reason: "Replica assertion failed." },
            };
          }
          return {
            toolCalls: [
              {
                id: `${scenario}_turn_${index}`,
                type: "function" as const,
                function: {
                  name: call.name,
                  arguments: JSON.stringify(call.args),
                },
              },
            ],
          };
        },
      },
      documentManager: {
        listResumeTemplates: () => [],
        renderResumePreview: () =>
          Promise.reject(new Error("Unexpected resume preview")),
        renderResumeArtifact: () =>
          Promise.reject(new Error("Unexpected resume render")),
      },
      authorityRepository: guards,
      readInputs: () =>
        Promise.resolve({
          profile: createProfileStore(jobs).read(),
          settings: seed.settings,
          searchPreferences: seed.searchPreferences,
        }),
      isPaused: () => Promise.resolve(false),
      isHoldingCurrent: () => Promise.resolve(false),
      authorizeSending: async ({ application, artifact }) => {
        const envelope = createAutonomousEnvelope(
          application.jobId,
          artifact.sha256!,
          [base],
        );
        await guards.commitApplicationAuthorityEnvelope({
          envelope,
          expectedRevision: null,
        });
        return envelope;
      },
      onError: (error) => {
        errors.push(error);
      },
    });
    await service.start();
    const started = performance.now();
    applications.applyJobs({ selection: { ids } }, "autonomous_submit");
    const row = () => applications.forJobs(ids)[0]!;
    await vi.waitFor(
      () => {
        const current = row();
        if (!["queued", "running", "submitting"].includes(current.state))
          return;
        if (errors[0] instanceof Error) throw errors[0];
        throw new Error(
          `Waiting for ${scenario} turn ${index}, state ${current.state}: ${current.error ?? "in progress"}`,
        );
      },
      { timeout: 25000, interval: 25 },
    );
    const elapsed = Math.round(performance.now() - started);
    if (errors.length) throw errors[0];
    const work = applications.getWork(row().id)!;
    expect(
      row().state,
      JSON.stringify([row().error, work?.execution.detail]),
    ).toBe(fields ? "submitted" : "needs_you");
    expect(index).toBe(script.length);
    const response = await fetch(`${base}/multi-ats/audit?run=${run}`);
    expect(response.ok).toBe(true);
    const expected = fields ? { ...contact, ...fields, resume } : null;
    expect(await response.json()).toEqual({
      run,
      attempts: expected
        ? [
            {
              id: expect.any(Number) as unknown,
              run,
              site,
              fields: expected,
              accepted: true,
              invalid: [],
            },
          ]
        : [],
    });
    if (!fields) {
      const tasks = applications.needsYou.openFactQuestions(row().id);
      expect(tasks.map(({ task }) => task.prompt)).toEqual([
        expect.stringMatching(/INR.*Lacs/u),
      ]);
    }
    const timing = work.execution.agentTiming!;
    // A committed DOM value alone can hide a failed picker readback.
    expect(timing.requests.map((t) => t.toolStatuses)).toEqual(
      script.map((_, i) => [i === script.length - 1 ? "finished" : "done"]),
    );
    expect(timing.requests.flatMap((t) => t.toolNames).slice(-2)).toEqual(
      fields ? ["submit_application", "finish"] : ["fill_fields", "finish"],
    );
    expect(timing.modelTurns).toBe(index);
    // The pause verifies the two pay controls directly on the still-open form.
    const count = expected ? Object.values(expected).flat().length : 2;
    console.info(
      `[multi-ats] ${scenario} wall=${elapsed}ms browser=${timing.toolMs}ms turns=${timing.modelTurns} verified=${count}`,
    );
    return work.reviewCard;
  } finally {
    service?.stop();
    await context.close();
    jobs.close();
    await rm(directory, { recursive: true, force: true });
  }
}

test("Pinpoint commits covered and transparent React Select controls, never their mobile placeholders", async () => {
  const railsEssay =
    "Four years on Rails 7. I led the billing migration and halved query latency with new indexes.";
  const review = await apply(
    "pinpoint",
    [
      async ({ page, observation, field, prompt }) => {
        const raw = await readRawApplyPage(page);
        expect(
          raw.controls
            .filter((c) => c.role === "combobox" && c.visible)
            .map((c) => c.id),
        ).toEqual(["react-select-country-input", "react-select-years-input"]);
        expect(
          await page.locator(".react-select__input").evaluate((node) => {
            const box = node.getBoundingClientRect();
            return document
              .elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
              ?.hasAttribute("data-placeholder");
          }),
        ).toBe(true);
        expect(
          await page
            .locator('[class$="dummyInput"]')
            .evaluate((node) => getComputedStyle(node).opacity),
        ).toBe("0");
        const pickers = [
          field("Country of residence"),
          field("Years of Rails"),
        ];
        for (const picker of pickers) {
          expect(picker.kind).toBe("combobox");
          expect(isControlAnswered(picker)).toBe(false);
          expect(prompt).toContain(picker.label);
        }
        const mobile = observation.controls.filter((c) => c.kind === "select");
        expect(mobile).toHaveLength(2);
        for (const fallback of mobile) {
          expect(fallback.visible).toBe(false);
          expect(isControlAnswered(fallback)).toBe(false);
        }
        return {
          name: "inspect_pickers",
          args: { refs: pickers.map((c) => c.ref) },
        };
      },
      ({ output, contactFields, select, type, upload }) => {
        // The picker JSON is followed by the agent's page notes.
        expect(JSON.parse(output.split("\n", 1)[0]!)).toMatchObject({
          pickers: [
            {
              searchable: true,
              totalCount: 5,
              options: [
                "Germany",
                "India",
                "Kosovo",
                "United Kingdom",
                "United States",
              ],
            },
            { searchable: false, totalCount: 3, options: ["0–2", "3–5", "6+"] },
          ],
        });
        return fill([
          ...contactFields(),
          select("Country of residence", "United Kingdom"),
          select("Years of Rails", "3–5"),
          type("Describe your Rails", railsEssay),
          upload(),
        ]);
      },
      async (state) => {
        const { page, output } = state;
        expect(output).toContain(filename);
        expect(
          await page
            .locator("[data-chips] input")
            .evaluateAll((nodes) => nodes.map((n) => n.getAttribute("value"))),
        ).toEqual(["United Kingdom", "3–5"]);
        expect(
          await page.locator(".mobile-select").evaluateAll((nodes) =>
            nodes.map((n) => {
              const select = n as HTMLSelectElement;
              return [select.value, select.selectedOptions[0]?.text];
            }),
          ),
        ).toEqual([
          ["blank", "Select..."],
          ["blank", "Select..."],
        ]);
        return submit(state);
      },
    ],
    { country: "United Kingdom", years: "3–5", railsEssay },
  );
  expect(review?.answers.map((a) => a.answer)).toEqual([
    contact.name,
    contact.email,
    "United Kingdom",
    "3–5",
    railsEssay,
  ]);
  expect(JSON.stringify(review?.answers)).not.toMatch(/Select\.\.\.|Select…/iu);
}, 30000);

test("Workable saves two experience and two education dialogs with independent dates", async () => {
  const turns: Turn[] = [];
  const expected: Record<string, string> = {};
  const history = {
    experience: [
      {
        title: "Staff Engineer",
        employer: "Ocean Works",
        city: "Leeds",
        description: "Led service migrations",
        start: "2023-03",
        current: "yes",
      },
      {
        title: "Engineer",
        employer: "Alder Group",
        city: "London",
        description: "Built cloud tools",
        start: "2020-02",
        end: "2023-02",
      },
    ],
    education: [
      {
        degree: "MSc",
        school: "Kingston College",
        subject: "Computing",
        description: "Distributed systems",
        start: "2018-09",
        end: "2019-10",
      },
      {
        degree: "BSc",
        school: "West College",
        subject: "Maths",
        description: "Applied statistics",
        start: "2015-09",
        end: "2018-06",
      },
    ],
  } as const;
  const labels: Record<string, string> = {
    title: "Job title",
    employer: "Company",
    city: "Location",
    degree: "Degree",
    school: "School",
    subject: "Field of study",
    start: "Start month",
    end: "End month",
  };
  for (const kind of ["experience", "education"] as const) {
    for (const [index, record] of history[kind].entries()) {
      const entries = Object.entries(record);
      for (const [name, value] of entries)
        expected[`${kind}[${index}].${name}`] = value;
      turns.push(
        click("Add " + kind),
        ({ type, check }) =>
          fill(
            entries.map(([key, value]) =>
              key === "current"
                ? check("Currently here")
                : type(
                    labels[key] ??
                      (kind === "experience" ? "Responsibilities" : "Summary"),
                    value,
                  ),
            ),
          ),
        click("Save " + kind),
        ({ output, observation, action }) => {
          expect(output).toContain(record.description);
          expect(observation.bodyTextExcerpt).toContain(
            Object.values(record).join(" · "),
          );
          action(`Edit ${kind} ${index + 1}`);
          return { name: "observe", args: {} };
        },
      );
    }
  }
  turns.push(
    ({ contactFields, upload }) => fill([...contactFields(), upload()]),
    submit,
  );
  await apply("workable", turns, expected);
}, 30000);

test("Workday retains both skills and the selected resume across the wizard review", async () => {
  const skills = ["React", "TypeScript"];
  const country = "United Kingdom";
  await apply(
    "workday",
    [
      ({ observation, contactFields, select, action }) => {
        expect(observation.bodyTextExcerpt).toContain(
          "Step 1 of 3 · My information",
        );
        return fill(
          [...contactFields(), select("Country of residence", country)],
          action("Save and continue"),
        );
      },
      ({ output, select, upload }) => {
        expect(output).toContain("Step 2 of 3 · My experience");
        return fill([
          ...skills.map((skill) => select("Skills", skill)),
          upload(),
        ]);
      },
      async (state) => {
        expect(state.field("Skills").selectedItems).toEqual(skills);
        expect(state.output).not.toContain("is now empty");
        expect(state.output).toContain(
          'Skills (select at least two) * now holds "React, TypeScript"',
        );
        expect(state.output).toContain(
          '"selectedItems":["React","TypeScript"]',
        );
        expect(
          await state.page
            .locator('[name="skills"]')
            .evaluateAll((nodes) => nodes.map((n) => n.getAttribute("value"))),
        ).toEqual(skills);
        return click("Save and continue")(state);
      },
      ({ output, observation, check }) => {
        expect(output).toContain("Step 3 of 3 · Review");
        expect(observation.summaryRows).toEqual([
          { label: "name", value: contact.name },
          { label: "email", value: contact.email },
          { label: "country", value: country },
          ...skills.map((value) => ({ label: "skills", value })),
          { label: "resume", value: filename },
        ]);
        return fill([check("I agree to the terms")]);
      },
      submit,
    ],
    { country, skills, terms: "yes" },
  );
}, 30000);

const answers = {
  remoteHome: "Yes",
  authorizedDE: "No",
  relocateDE: "Yes",
  sponsorDE: "Yes",
};
const compensation =
  (hasINR: boolean): Turn =>
  async ({ page, prompt, contactFields, type, check, upload }) => {
    expect(prompt).toContain('"answer":"EUR 85000"');
    expect(prompt).toMatch(
      /never paste a foreign-currency answer like EUR .*INR\/Lacs/u,
    );
    expect(prompt).toContain("leave it blank and ask once");

    const fit = prompt
      .replaceAll('\\"', '"')
      .match(/fitEligibility=(\{[^}]+\})/u)?.[1];
    expect(JSON.parse(fit ?? "null")).toEqual(eligibility);
    expect(prompt).toContain('"preferredRelocationRegions":["Germany"]');
    expect(prompt).toContain('"authorizedWorkCountries":["United Kingdom"]');
    expect(prompt).toContain('"requiresVisaSponsorship":true');
    expect(prompt).toContain('"willingToRelocate":true');
    expect(prompt).toContain("visa sponsorship and/or relocation support");
    expect(prompt).toContain("remote option covers home");
    if (hasINR) expect(prompt).toContain('"answer":"78.25 INR Lacs"');
    else {
      expect(prompt).not.toContain("78.25 INR Lacs");
      await page.locator("#annualINRLacs").evaluate((node) => {
        node.addEventListener("input", () =>
          node.setAttribute("data-edited", "true"),
        );
      });
    }
    return fill([
      ...contactFields(),
      type(eur, "85000"),
      ...(hasINR ? [type(inr, "78.25")] : []),
      check(answers.remoteHome, "work remotely"),
      check(answers.authorizedDE, "currently authorized"),
      check(answers.relocateDE, "relocate to Germany"),
      check(answers.sponsorDE, "need visa sponsorship"),
      upload(),
    ]);
  };

test("Compensation with EUR alone leaves INR untouched and asks once without a send", async () => {
  await apply(
    "compensation",
    [
      compensation(false),
      async ({ page, field, output }) => {
        expect(output).toContain("85000");
        expect(await page.locator("#annualEUR").inputValue()).toBe("85000");
        expect(await page.locator("#annualINRLacs").inputValue()).toBe("");
        expect(
          await page.locator("#annualINRLacs").getAttribute("data-edited"),
        ).toBeNull();
        return {
          name: "finish",
          args: {
            needsPerson: true,
            reason: "Only the EUR figure is saved.",
            forPerson: [
              {
                ref: field(inr).ref,
                question: "What is your expected annual CTC in INR Lacs?",
              },
            ],
          },
        };
      },
    ],
    null,
  );
}, 30000);

test("Compensation keeps home eligibility separate from German relocation and visa sponsorship", async () => {
  await apply("compensation", [compensation(true), submit], {
    annualEUR: "85000",
    annualINRLacs: "78.25",
    ...answers,
  });
}, 30000);
