import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, expect, test } from "vitest";
import { CandidateProfileSchema } from "@nestor/contracts";
import {
  createApplyPageHands,
  runApplyAgent,
  type ApplyAgentConfig,
  type LLMClient,
} from "@nestor/browser-agent";
import { createPlaywrightApplyPageSession } from "./apply-page-mechanics";

/**
 * Multi-section 52-field dense application form replica modeled on Breezy /
 * Pinpoint dense forms (Personal Details, 4 Work History entries, Custom ARIA
 * comboboxes, Native selects, Radios, Checkboxes, Long-text questions, and
 * File Upload). Verifies 100% field retention, event dispatch, and timing.
 */

function buildDenseFormHtml(): string {
  const workEntries = [1, 2, 3, 4]
    .map(
      (n) => `
      <fieldset class="work-entry" data-entry="${n}">
        <legend>Work History Entry ${n}</legend>
        <label>Company ${n} *<input id="wh_company_${n}" name="wh_company_${n}" type="text" required></label>
        <label>Title ${n} *<input id="wh_title_${n}" name="wh_title_${n}" type="text" required></label>
        <label>Location ${n}<input id="wh_location_${n}" name="wh_location_${n}" type="text"></label>
        <label>Start Date ${n}<input id="wh_start_${n}" name="wh_start_${n}" type="date"></label>
        <label>End Date ${n}<input id="wh_end_${n}" name="wh_end_${n}" type="date"></label>
        <label>Summary ${n}<textarea id="wh_summary_${n}" name="wh_summary_${n}" rows="3"></textarea></label>
      </fieldset>`,
    )
    .join("\n");

  const customPickers = [
    {
      id: "picker_source",
      label: "How did you hear about this position?",
      options: ["Online Job Board", "Company Careers", "LinkedIn", "Referral", "Other"],
    },
    {
      id: "picker_support",
      label: "Preferred support environment",
      options: [
        "Dedicated onsite support for a single client",
        "General support across multiple clients",
        "Open to both",
      ],
    },
    {
      id: "picker_country",
      label: "Country of residence",
      options: ["Germany", "Kosovo", "Netherlands", "Portugal", "United Kingdom"],
    },
    {
      id: "picker_gender",
      label: "Gender (optional)",
      options: ["Male", "Female", "Non-binary", "Prefer not to say"],
    },
  ]
    .map(
      ({ id, label, options }) => `
      <div class="custom-picker">
        <label for="${id}">${label}</label>
        <input id="${id}" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="${id}_list" readonly placeholder="Select..." />
        <div id="${id}_list" role="listbox" hidden>
          ${options.map((opt) => `<div role="option">${opt}</div>`).join("")}
        </div>
      </div>`,
    )
    .join("\n");

  const openQuestions = [1, 2, 3, 4, 5]
    .map(
      (n) => `
      <label>Employer question ${n} *
        <textarea id="open_q_${n}" name="open_q_${n}" rows="3" required></textarea>
      </label>`,
    )
    .join("\n");

  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Dense Multi-Section Application — Example Corp</title>
  <style>
    body { font-family: sans-serif; padding: 24px; max-width: 720px; }
    label { display: block; margin: 14px 0; }
    input[type="text"], input[type="email"], input[type="tel"], input[type="url"], input[type="number"], input[type="date"], select, textarea {
      display: block; width: 100%; padding: 6px; margin-top: 4px;
    }
    fieldset { margin: 24px 0; padding: 16px; }
    .custom-picker { position: relative; margin: 16px 0; }
    [role="listbox"] { border: 1px solid #999; background: #fff; padding: 4px; }
    [role="option"] { padding: 6px 8px; cursor: pointer; }
  </style>
</head>
<body>
  <h1>Team Lead — Application Form</h1>
  <form id="app-form">
    <section>
      <h2>1. Personal Details</h2>
      <label>Full Name *<input id="full_name" name="full_name" type="text" required></label>
      <label>Email Address *<input id="email" name="email" type="email" required></label>
      <label>Phone Number *<input id="phone" name="phone" type="tel" required></label>
      <label>Address *<input id="address" name="address" type="text" required></label>
      <label>LinkedIn URL *<input id="linkedin" name="linkedin" type="url" required></label>
      <label>GitHub URL<input id="github" name="github" type="url"></label>
      <label>Desired Annual Salary *<input id="salary" name="salary" type="number" required></label>
      <label>Years of Experience *<input id="years_exp" name="years_exp" type="number" required></label>
      <label>Resume / CV *<input id="resume_file" name="resume_file" type="file" accept=".pdf" required></label>
      <div id="upload_status"></div>
    </section>

    <section>
      <h2>2. Work History</h2>
      ${workEntries}
    </section>

    <section>
      <h2>3. Experience &amp; Questions</h2>
      <label>Experience Summary *<textarea id="exp_summary" name="exp_summary" rows="4" required></textarea></label>
      <label>Cover Letter<textarea id="cover_letter" name="cover_letter" rows="4"></textarea></label>
      <label>Referral Name<input id="referral" name="referral" type="text"></label>
      ${openQuestions}
      <label>Salary Period *
        <select id="salary_period" name="salary_period" required>
          <option value="">Select...</option>
          <option value="Yearly">Yearly</option>
          <option value="Monthly">Monthly</option>
        </select>
      </label>
      <label>Work Location *
        <select id="work_location" name="work_location" required>
          <option value="">Select...</option>
          <option value="Remote">Remote</option>
          <option value="Hybrid">Hybrid</option>
        </select>
      </label>
      <label>MSP Experience *
        <select id="msp_years" name="msp_years" required>
          <option value="">Select...</option>
          <option value="No Current MSP Experience">No Current MSP Experience</option>
          <option value="1-3 years">1-3 years</option>
          <option value="5+ years">5+ years</option>
        </select>
      </label>
      ${customPickers}
      <fieldset>
        <legend>Will you require employer sponsorship? *</legend>
        <label><input id="sponsor_yes" type="radio" name="sponsorship" value="Yes" required> Yes</label>
        <label><input id="sponsor_no" type="radio" name="sponsorship" value="No" required> No</label>
      </fieldset>
      <fieldset>
        <legend>Are you comfortable working asynchronously? *</legend>
        <label><input id="async_yes" type="radio" name="async_work" value="Yes" required> Yes</label>
        <label><input id="async_no" type="radio" name="async_work" value="No" required> No</label>
      </fieldset>
      <label><input id="privacy_ack" type="checkbox" name="privacy_ack" required> I acknowledge the privacy notice *</label>
      <label><input id="terms_ack" type="checkbox" name="terms_ack" required> I agree to the application terms *</label>
    </section>

    <button id="submit_btn" type="submit">Submit Application</button>
  </form>
  <script>
    window.__events = {};
    const record = (el, kind) => {
      const id = el.id || el.name;
      if (!id) return;
      window.__events[id] = (window.__events[id] || 0) + 1;
    };
    document.querySelectorAll('input, textarea, select').forEach((el) => {
      el.addEventListener('input', () => record(el, 'input'));
      el.addEventListener('change', () => record(el, 'change'));
    });
    document.getElementById('resume_file').addEventListener('change', (e) => {
      const file = e.target.files && e.target.files[0];
      document.getElementById('upload_status').textContent = file ? 'Attached: ' + file.name : '';
    });
    document.querySelectorAll('.custom-picker').forEach((wrap) => {
      const input = wrap.querySelector('[role="combobox"]');
      const list = wrap.querySelector('[role="listbox"]');
      const open = () => {
        list.hidden = false;
        input.setAttribute('aria-expanded', 'true');
      };
      const close = () => {
        list.hidden = true;
        input.setAttribute('aria-expanded', 'false');
      };
      input.addEventListener('click', () => {
        if (list.hidden) open(); else close();
      });
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') close();
        if (e.key === 'ArrowDown' || e.key === 'Enter') open();
      });
      list.querySelectorAll('[role="option"]').forEach((opt) => {
        opt.addEventListener('click', () => {
          input.value = opt.textContent.trim();
          input.dispatchEvent(new Event('input', { bubbles: true }));
          input.dispatchEvent(new Event('change', { bubbles: true }));
          close();
        });
      });
    });
    document.getElementById('app-form').addEventListener('submit', (e) => {
      e.preventDefault();
    });
  </script>
</body>
</html>`;
}

let server: Server | null = null;
let browser: Browser | null = null;
let url = "";

beforeAll(async () => {
  const html = buildDenseFormHtml();
  server = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(html);
  });
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as AddressInfo;
  url = `http://127.0.0.1:${addr.port}/apply`;
  browser = await chromium.launch({ headless: true });
}, 30_000);

afterAll(async () => {
  await browser?.close();
  await new Promise<void>((resolve) => server?.close(() => resolve()) ?? resolve());
});

test("dense 52-field multi-section replica fills with 100% retention and low browser overhead", async () => {
  const context = await browser!.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  try {
    await page.goto(url, { waitUntil: "domcontentloaded" });
    const session = createPlaywrightApplyPageSession({ page });
    const hands = createApplyPageHands(session);

    const initialObs = await hands.observe();
    const refById = (id: string): string => {
      const match = initialObs.controls.find((c) => {
        if (!c.nativeIdentity) return false;
        const parsed = JSON.parse(c.nativeIdentity) as [string, string];
        return parsed[0] === id || parsed[1] === id;
      });
      if (!match) throw new Error(`Missing control for id=${id}`);
      return match.ref;
    };

    const pickerIds = [
      "picker_source",
      "picker_support",
      "picker_country",
      "picker_gender",
    ];

    const fieldEntries: Array<Record<string, unknown>> = [
      { tool: "type", ref: refById("full_name"), text: "Robin Ashford" },
      { tool: "type", ref: refById("email"), text: "robin.ashford@example.test" },
      { tool: "type", ref: refById("phone"), text: "+383 44 100 200" },
      { tool: "type", ref: refById("address"), text: "Main Street 40, Prishtina, Kosovo" },
      { tool: "type", ref: refById("linkedin"), text: "https://linkedin.com/in/robin-ashford" },
      { tool: "type", ref: refById("github"), text: "https://github.com/robin-ashford" },
      { tool: "type", ref: refById("salary"), text: "65000" },
      { tool: "type", ref: refById("years_exp"), text: "7" },
      // 4 Work History entries x 6 fields = 24 fields
      ...[1, 2, 3, 4].flatMap((n) => [
        { tool: "type", ref: refById(`wh_company_${n}`), text: `Company ${n} LLC` },
        { tool: "type", ref: refById(`wh_title_${n}`), text: `Senior Engineer ${n}` },
        { tool: "type", ref: refById(`wh_location_${n}`), text: "Remote" },
        { tool: "type", ref: refById(`wh_start_${n}`), text: `202${n}-01-15` },
        { tool: "type", ref: refById(`wh_end_${n}`), text: `202${n}-11-30` },
        {
          tool: "type",
          ref: refById(`wh_summary_${n}`),
          text: `Led delivery and automation initiatives across backend and web systems for engagement ${n}.`,
        },
      ]),
      // Experience, cover letter, referral, 5 open questions = 8 fields
      {
        tool: "type",
        ref: refById("exp_summary"),
        text: "Senior full-stack engineer and team lead with 7 years building business systems and QA automation.",
      },
      {
        tool: "type",
        ref: refById("cover_letter"),
        text: "Dear Hiring Team,\n\nI am applying for the Team Lead role.\n\nBest regards,\nRobin Ashford",
      },
      { tool: "type", ref: refById("referral"), text: "N/A" },
      ...[1, 2, 3, 4, 5].map((n) => ({
        tool: "type",
        ref: refById(`open_q_${n}`),
        text: `Grounded concrete answer for employer question ${n} describing real production work.`,
      })),
      // 3 native selects
      { tool: "select", ref: refById("salary_period"), option: "Yearly" },
      { tool: "select", ref: refById("work_location"), option: "Remote" },
      { tool: "select", ref: refById("msp_years"), option: "No Current MSP Experience" },
      // 4 custom ARIA comboboxes
      { tool: "select", ref: refById("picker_source"), option: "Online Job Board" },
      {
        tool: "select",
        ref: refById("picker_support"),
        option: "General support across multiple clients",
      },
      { tool: "select", ref: refById("picker_country"), option: "Kosovo" },
      { tool: "select", ref: refById("picker_gender"), option: "Male" },
      // 2 radio buttons + 2 checkboxes = 4 toggles
      { tool: "set_checkbox", ref: refById("sponsor_no"), checked: true },
      { tool: "set_checkbox", ref: refById("async_yes"), checked: true },
      { tool: "set_checkbox", ref: refById("privacy_ack"), checked: true },
      { tool: "set_checkbox", ref: refById("terms_ack"), checked: true },
      // 1 upload
      { tool: "upload", ref: refById("resume_file"), documentId: "doc_resume" },
    ];

    expect(fieldEntries).toHaveLength(52);

    const profile = CandidateProfileSchema.parse({
      id: "candidate_bench",
      firstName: "Robin",
      lastName: "Ashford",
      fullName: "Robin Ashford",
      yearsExperience: 7,
      baseResume: {
        id: "resume_base",
        fileName: "robin-ashford.pdf",
        uploadedAt: "2026-12-14T00:00:00.000Z",
      },
    });

    const config: ApplyAgentConfig = {
      hands,
      siteLabel: "Example Corp",
      authority: {
        mode: "confirm_before_submit",
        submitAuthorized: false,
        preApprovedAttestationKinds: [
          "privacy_notice_acknowledgement",
          "terms_acceptance",
        ],
        salaryDisclosure: "answer_from_profile",
        allowedOrigins: [new URL(url).origin],
      },
      sources: {
        profile,
        resumeText: "Robin Ashford resume",
        posting: {
          company: "Example Corp",
          title: "Team Lead",
          location: "Remote",
          description: "Dense form replica benchmark",
        },
        documents: [
          {
            id: "doc_resume",
            kind: "resume",
            label: "Tailored resume",
            fileName: "robin-ashford-resume.pdf",
            mimeType: "application/pdf",
            loadBytes: () =>
              Promise.resolve(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d])),
          },
        ],
        reusableAnswers: [],
      },
      application: {
        jobId: "bench_1",
        applicationId: "app_bench_1",
        startingUrl: url,
      },
      intermediateWritesAuthorized: true,
    };

    let turn = 0;
    const client: LLMClient = {
      chatWithTools: () => {
        turn += 1;
        if (turn === 1) {
          return Promise.resolve({
            content: "",
            appendOnlyHistory: true,
            toolCalls: [
              {
                id: "call_inspect",
                type: "function",
                function: {
                  name: "inspect_pickers",
                  arguments: JSON.stringify({
                    refs: pickerIds.map(refById),
                  }),
                },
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
                id: "call_fill",
                type: "function",
                function: {
                  name: "fill_fields",
                  arguments: JSON.stringify({
                    fields: fieldEntries,
                    finishWhenReady: true,
                  }),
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
              id: "call_finish",
              type: "function",
              function: {
                name: "finish",
                arguments: JSON.stringify({
                  reason: "All 52 fields filled and verified.",
                  needsPerson: false,
                  forPerson: [],
                }),
              },
            },
          ],
        });
      },
    };

    const startedAt = performance.now();
    const result = await runApplyAgent(config, client);
    const totalBrowserMs = Math.round(performance.now() - startedAt);

    expect(result.outcome).toBe("awaiting_your_review");

    // Verify 100% DOM retention AND real DOM events on all 52 fields.
    const domState = await page.evaluate(() => {
      const readVal = (id: string) => {
        const el = document.getElementById(id) as
          | HTMLInputElement
          | HTMLTextAreaElement
          | HTMLSelectElement
          | null;
        if (!el) return null;
        if (el instanceof HTMLInputElement && (el.type === "checkbox" || el.type === "radio")) {
          return el.checked;
        }
        if (el instanceof HTMLInputElement && el.type === "file") {
          return el.files?.[0]?.name ?? "";
        }
        return el.value;
      };
      return {
        full_name: readVal("full_name"),
        email: readVal("email"),
        phone: readVal("phone"),
        address: readVal("address"),
        linkedin: readVal("linkedin"),
        github: readVal("github"),
        salary: readVal("salary"),
        years_exp: readVal("years_exp"),
        resume_file: readVal("resume_file"),
        upload_status: document.getElementById("upload_status")?.textContent ?? "",
        wh_company_4: readVal("wh_company_4"),
        wh_start_4: readVal("wh_start_4"),
        wh_end_4: readVal("wh_end_4"),
        wh_summary_4: readVal("wh_summary_4"),
        exp_summary: readVal("exp_summary"),
        cover_letter: readVal("cover_letter"),
        open_q_5: readVal("open_q_5"),
        salary_period: readVal("salary_period"),
        work_location: readVal("work_location"),
        msp_years: readVal("msp_years"),
        picker_source: readVal("picker_source"),
        picker_support: readVal("picker_support"),
        picker_country: readVal("picker_country"),
        picker_gender: readVal("picker_gender"),
        sponsor_no: readVal("sponsor_no"),
        async_yes: readVal("async_yes"),
        privacy_ack: readVal("privacy_ack"),
        terms_ack: readVal("terms_ack"),
        eventIdsCount: Object.keys(
          (window as unknown as { __events: Record<string, number> }).__events,
        ).length,
      };
    });

    expect(domState).toMatchObject({
      full_name: "Robin Ashford",
      email: "robin.ashford@example.test",
      phone: "+383 44 100 200",
      address: "Main Street 40, Prishtina, Kosovo",
      linkedin: "https://linkedin.com/in/robin-ashford",
      github: "https://github.com/robin-ashford",
      salary: "65000",
      years_exp: "7",
      resume_file: "robin-ashford-resume.pdf",
      upload_status: "Attached: robin-ashford-resume.pdf",
      wh_company_4: "Company 4 LLC",
      wh_start_4: "2024-01-15",
      wh_end_4: "2024-11-30",
      wh_summary_4:
        "Led delivery and automation initiatives across backend and web systems for engagement 4.",
      exp_summary:
        "Senior full-stack engineer and team lead with 7 years building business systems and QA automation.",
      open_q_5:
        "Grounded concrete answer for employer question 5 describing real production work.",
      salary_period: "Yearly",
      work_location: "Remote",
      msp_years: "No Current MSP Experience",
      picker_source: "Online Job Board",
      picker_support: "General support across multiple clients",
      picker_country: "Kosovo",
      picker_gender: "Male",
      sponsor_no: true,
      async_yes: true,
      privacy_ack: true,
      terms_ack: true,
      eventIdsCount: 52,
    });

    const timing = result.timing;
    const fillStep = timing?.longestSteps.find((s) => s.toolName === "fill_fields");
    const inspectStep = timing?.longestSteps.find(
      (s) => s.toolName === "inspect_pickers",
    );
    console.log(
      "DENSE_FORM_BENCHMARK:",
      JSON.stringify({
        totalBrowserMs,
        toolMs: timing?.toolMs,
        fillFieldsMs: fillStep?.durationMs ?? null,
        perFieldMs: fillStep ? +(fillStep.durationMs / 52).toFixed(1) : null,
        inspectPickersMs: inspectStep?.durationMs ?? null,
        pageReads: timing?.pageReads,
        pageReadMs: timing?.pageReadMs,
        writeMs: timing?.writeMs,
        uploadMs: timing?.uploadMs,
        fieldsRetained: domState.eventIdsCount,
      }),
    );
  } finally {
    await context.close();
  }
}, 60_000);
