import { spawn, type ChildProcess } from "node:child_process";
import { resolve } from "node:path";
import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, expect, test } from "vitest";
import {
  CandidateProfileSchema,
  type CandidateProfile,
} from "@nestor/contracts";
import {
  createApplyPageHands,
  describeObservation,
  questionPrompt,
  runApplyAgent,
} from "@nestor/browser-agent";
import { createPlaywrightApplyPageMechanics } from "./apply-page-mechanics";

let replica: ChildProcess;
let browser: Browser;
let origin: string;

beforeAll(async () => {
  replica = spawn(
    process.execPath,
    [
      resolve(
        import.meta.dirname,
        "../../../apps/desktop/test-fixtures/job-sites/serve.mjs",
      ),
    ],
    { env: { ...process.env, PORT: "0" } },
  );
  origin = await new Promise<string>((resolve, reject) => {
    replica.stderr!.on("data", (chunk: Buffer) => {
      const url = /http:\/\/127\.0\.0\.1:\d+/u.exec(String(chunk))?.[0];
      if (url) resolve(url);
    });
    replica.once("error", reject);
    replica.once("exit", () => reject(new Error("Replica server exited")));
  });
  browser = await chromium.launch({ headless: true });
});

afterAll(async () => {
  await browser?.close();
  replica?.kill();
});

const rightToWork = "Do you have the right to work in the UK?";
const sponsorship =
  "Do you now or will you in the future require sponsorship to work legally in the UK? Please note: proof of eligibility may be required at the time of hire.";
const tools = "Which tools have you used?";

test("reads clean radio captions and picker labels while preserving native values and genuine prefixes", async () => {
  const page = await browser.newPage();
  try {
    await page.setContent(`<form>
      <fieldset><legend>When can you start?</legend>
        <label><input type="radio" name="start" value="aImmediately" checked><span>a</span><span>Immediately</span></label>
        <label><input type="radio" name="start" value="bWithin a month"><span>b</span><span>Within a month</span></label>
      </fieldset>
      <fieldset><legend>Which document?</legend>
        <label><input type="radio" name="document" value="passport"><span>A</span><span>passport</span></label>
        <label><input type="radio" name="document" value="license">Driving license</label>
      </fieldset>
      <div><label for="country"><span>Country</span><span> — Select...</span></label>
        <input id="country" role="combobox"></div>
    </form>`);
    const hands = createApplyPageHands(
      createPlaywrightApplyPageMechanics(page),
    );
    const { controls } = await hands.observe();
    expect(
      controls
        .filter((control) => control.kind === "radio")
        .map(({ label, value }) => [label, value]),
    ).toEqual([
      ["Immediately", "aImmediately"],
      ["Within a month", "bWithin a month"],
      ["A passport", "passport"],
      ["Driving license", "license"],
    ]);
    const country = controls.find((control) => control.label === "Country");
    expect(country).toBeDefined();
    expect(country && questionPrompt(country)).toBe("Country");
  } finally {
    await page.close();
  }
});

test("binds ARIA groups and adjacent option lists to their own questions in an iframe", async () => {
  const page = await browser.newPage();
  try {
    await page.setContent('<iframe title="Application"></iframe>');
    const frame = page.locator("iframe").contentFrame();
    await frame.locator("body").evaluate((body) => {
      body.innerHTML = `<form>
        <fieldset><legend>Your preferences</legend>
          <h3 id="schedule">Which schedule works for you?</h3>
          <div role="radiogroup" aria-labelledby="schedule">
            <div role="radio" aria-checked="true">Morning</div>
            <div role="radio" aria-checked="false">Evening</div>
          </div>
          <label>Which days can you attend?</label>
          <ul><li><label><input type="checkbox" name="mon">Monday</label></li>
              <li><label><input type="checkbox" name="tue">Tuesday</label></li></ul>
          <label><input type="checkbox" name="updates">Send me updates</label>
        </fieldset>
      </form>`;
    });
    const hands = createApplyPageHands(
      createPlaywrightApplyPageMechanics(page),
    );
    const { controls } = await hands.observe();
    expect(
      controls.map(({ label, options, sectionPath }) => [
        label,
        options,
        sectionPath?.at(-1),
      ]),
    ).toEqual([
      ["Morning", ["Morning", "Evening"], "Which schedule works for you?"],
      ["Evening", ["Morning", "Evening"], "Which schedule works for you?"],
      ["Monday", ["Monday", "Tuesday"], "Which days can you attend?"],
      ["Tuesday", ["Monday", "Tuesday"], "Which days can you attend?"],
      ["Send me updates", [], "Your preferences"],
    ]);
  } finally {
    await page.close();
  }
});

test("the apply model can tell apart and answer the questions in a Lever-shaped replica", async () => {
  const page = await browser.newPage();
  const url = origin + "/lever-questions/apply/1";
  try {
    await page.goto(url);
    const hands = createApplyPageHands(
      createPlaywrightApplyPageMechanics(page),
    );
    let turn = 0;
    let modelFailure: Error | undefined;
    const call = (name: string, args: object) =>
      Promise.resolve({
        toolCalls: [
          {
            id: `turn_${++turn}`,
            type: "function" as const,
            function: { name, arguments: JSON.stringify(args) },
          },
        ],
      });
    const result = await runApplyAgent(
      {
        hands,
        application: {
          jobId: "synthetic",
          applicationId: "synthetic",
          startingUrl: url,
        },
        siteLabel: "Replica",
        authority: {
          mode: "prepare_only",
          submitAuthorized: false,
          allowedOrigins: [],
          preApprovedAttestationKinds: [],
          salaryDisclosure: "answer_from_profile",
        },
        sources: {
          profile: CandidateProfileSchema.parse({
            id: "synthetic",
            fullName: "Alex Synthetic",
            yearsExperience: 3,
            baseResume: {
              id: "resume",
              fileName: "resume.txt",
              uploadedAt: "2026-10-01T00:00:00Z",
            },
            skills: ["Git", "Linux"],
            workEligibility: {
              authorizedWorkCountries: ["United Kingdom"],
              requiresVisaSponsorship: false,
            },
          }),
          posting: {
            title: "Engineer",
            company: "Replica",
            location: "London, United Kingdom",
            description: "Synthetic listing",
          },
          resumeText: "",
          reusableAnswers: [
            {
              id: "gender",
              kind: "other",
              question: "Gender",
              label: "Gender",
              answer: "Female",
              roleFamilies: [],
              proofEntryIds: [],
            },
          ],
          documents: [],
        },
      },
      {
        chatWithTools: (messages) => {
          try {
            if (turn > 0)
              return call("finish", { reason: "The form is filled." });
            const inputs = messages.map((message) => message.content ?? "");
            const profile = inputs.find((input) =>
              input.startsWith("The person's facts "),
            )!;
            const facts = JSON.parse(
              profile.slice(profile.indexOf("\n") + 1),
            ) as Pick<CandidateProfile, "workEligibility" | "skills">;
            const library = inputs.find((input) =>
              input.startsWith("The person's saved answers "),
            )!;
            const savedAnswers = JSON.parse(
              library.slice(library.indexOf("\n") + 1),
            ) as { question: string; answer: string }[];
            const view = inputs.find((input) =>
              input.includes(`\nPage: ${url}\n`),
            )!;
            const fields = view.split("Fields:\n")[1]!.split("\n\n")[0]!;
            const groups = [
              ...fields.matchAll(
                /^- \[(radio|checkbox) group\] · ([^\n]+)\n((?: {2}- [^\n]+\n?)+)/gmu,
              ),
            ];
            expect(groups.map(([, , label]) => label!.split(" · ")[0])).toEqual(
              [rightToWork, sponsorship, "Gender", tools],
            );
            const wanted = new Map([
              [
                rightToWork,
                [
                  facts.workEligibility.authorizedWorkCountries.includes(
                    "United Kingdom",
                  )
                    ? "Yes"
                    : "No",
                ],
              ],
              [
                sponsorship,
                [facts.workEligibility.requiresVisaSponsorship ? "Yes" : "No"],
              ],
              [
                "Gender",
                [
                  savedAnswers.find((answer) => answer.question === "Gender")!
                    .answer,
                ],
              ],
              [tools, facts.skills],
            ]);
            const choices = groups.map(([, , , options]) =>
              [
                ...options!.matchAll(/^ {2}- (\S+) \[\w+\] · ([^·]+) · /gmu),
              ].map(([, ref, label]) => ({
                ref,
                label: label!.trim(),
              })),
            );
            expect(
              choices.map((group) => group.map((option) => option.label)),
            ).toEqual([
              ["Yes", "No"],
              ["Yes", "No"],
              ["Female", "Male"],
              ["Git", "Linux", "Excel"],
            ]);
            return call("fill_fields", {
              fields: choices.flatMap((group, index) => {
                const question = groups[index]![2]!.split(" · ")[0]!;
                return group
                  .filter((option) =>
                    wanted.get(question)?.includes(option.label),
                  )
                  .map(({ ref }) => ({
                    tool: "set_checkbox",
                    ref,
                    checked: true,
                  }));
              }),
            });
          } catch (error) {
            modelFailure =
              error instanceof Error ? error : new Error(String(error));
            return call("finish", { stuck: true, reason: String(error) });
          }
        },
      },
    );

    if (modelFailure) throw modelFailure;
    expect(result.outcome).toBe("prepared");
    expect(result.pauses).toEqual([]);
    expect(
      await page
        .locator("input:checked")
        .evaluateAll((fields) =>
          fields.map((element) => (element as HTMLInputElement).id),
        ),
    ).toEqual([
      "authorization-0",
      "sponsorship-1",
      "gender-0",
      "tools-0",
      "tools-1",
    ]);
    const observed = describeObservation(await hands.observe());
    expect(observed).toMatch(/\[radio\] · No · required · answered: "chosen"/u);
    expect(observed).toContain('Linux · optional · answered: "ticked"');
    expect(observed).toMatch(
      /^- \S+ \[checkbox\] · Email me future roles · optional · empty/mu,
    );
  } finally {
    await page.close();
  }
});

test.each([
  [
    "/greenhouse/apply/1",
    "radio",
    "Are you legally authorized to work in this country? *",
  ],
  ["/ashby-shape/apply/1", "radio", "Are you over the age of 18?"],
  [
    "/workday-prompts/apply/1",
    "radio",
    "Are you legally authorized to work in the country of this role?*",
  ],
  [
    "/contact-form-shape/apply/1",
    "checkbox",
    "The company can contact me about this role. I have read the privacy policy.",
  ],
])("keeps the existing choice labels on %s", async (path, kind, label) => {
  const page = await browser.newPage();
  try {
    await page.goto(origin + path);
    const hands = createApplyPageHands(
      createPlaywrightApplyPageMechanics(page),
    );
    const observation = await hands.observe();
    const choices = observation.controls.filter(
      (control) =>
        control.kind === kind &&
        (kind === "radio"
          ? control.groupLabel === label
          : control.label === label),
    );
    expect(choices).toHaveLength(kind === "radio" ? 2 : 1);
    if (kind === "radio") {
      expect(choices[0]!.options).toEqual(["Yes", "No"]);
      expect(choices[0]!.choiceGroupKey).toBe(choices[1]!.choiceGroupKey);
      expect(describeObservation(observation)).toContain(
        `[radio group] · ${label}`,
      );
    } else {
      expect(choices[0]!.options).toEqual([]);
      expect(describeObservation(observation)).toContain(
        `[checkbox] · ${label}`,
      );
    }
  } finally {
    await page.close();
  }
});

test("setToggle clicks the visible associated label when a custom hidden radio input ignores synthetic clicks (Workable pill pattern)", async () => {
  const page = await browser.newPage();
  try {
    await page.setContent(`<style>
      .pill { display: inline-flex; padding: 8px 16px; border: 1px solid #ccc; cursor: pointer; position: relative; }
      .pill input[type="radio"] { opacity: 0; position: absolute; width: 0; height: 0; pointer-events: none; }
    </style>
    <form>
      <fieldset>
        <legend>Is your CV in English?</legend>
        <label class="pill" id="yes-pill"><input id="cv-yes" type="radio" name="cv_english" value="YES"><span>YES</span></label>
        <label class="pill" id="no-pill"><input id="cv-no" type="radio" name="cv_english" value="NO"><span>NO</span></label>
      </fieldset>
    </form>
    <script>
      const input = document.getElementById("cv-yes");
      const pill = document.getElementById("yes-pill");
      // Emulate a custom controlled React radio where direct untrusted input.click() is cancelled
      // and only a trusted click on the visible label commits the checked state.
      input.addEventListener("click", (event) => {
        if (!event.isTrusted) event.preventDefault();
      });
      pill.addEventListener("click", (event) => {
        if (event.isTrusted) input.checked = true;
      });
    </script>`);
    const mechanics = createPlaywrightApplyPageMechanics(page);
    const hands = createApplyPageHands(mechanics);
    const { controls } = await hands.observe();
    const yesRadio = controls.find(
      (control) => control.kind === "radio" && control.label === "YES",
    );
    expect(yesRadio).toBeDefined();
    const res = await mechanics.setToggle(yesRadio!.ref, true);
    expect(res.ok).toBe(true);
    expect(
      await page.evaluate(
        () => (document.getElementById("cv-yes") as HTMLInputElement).checked,
      ),
    ).toBe(true);
  } finally {
    await page.close();
  }
});

test("Workable composite div[role=radio] > label > hidden input[type=radio] deduplicates options and fills in one fill_fields batch without pointer fallback", async () => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const testUrl = "https://workable.replica.test/apply/";
  try {
    const html = `<style>
      .spacer { height: 1100px; }
      fieldset[role="radiogroup"] { display: grid; grid-template-columns: 1fr 1fr; width: 120px; gap: 6px; border: 0; padding: 0; }
      div[role="radio"] { display: flex; align-items: center; justify-content: center; width: 50px; height: 30px; border: 1px solid #ccc; }
      div[role="radio"] label { display: flex; align-items: center; justify-content: center; width: 48px; height: 28px; cursor: pointer; position: relative; }
      div[role="radio"] input[type="radio"] { opacity: 0; position: absolute; width: 13px; height: 13px; left: 0; top: 0; }
    </style>
    <form>
      <label for="first_name">First name</label>
      <input id="first_name" type="text" required />
      <label for="email">Email</label>
      <input id="email" type="email" required />
      <div class="spacer"></div>
      <div id="q1_label">Have you ever been employed by UniSystems or Quest Group?</div>
      <fieldset role="radiogroup" aria-labelledby="q1_label">
        <div role="radio" id="q1_yes_wrap" aria-checked="false" aria-labelledby="q1_label q1_yes_txt" tabindex="0">
          <label><input id="q1_yes_in" type="radio" name="QA_1" value="true" aria-hidden="true" tabindex="-1"><div><span id="q1_yes_txt">YES</span></div></label>
        </div>
        <div role="radio" id="q1_no_wrap" aria-checked="false" aria-labelledby="q1_label q1_no_txt" tabindex="-1">
          <label><input id="q1_no_in" type="radio" name="QA_1" value="false" aria-hidden="true" tabindex="-1"><div><span id="q1_no_txt">NO</span></div></label>
        </div>
      </fieldset>
      <div id="q2_label">Do you have an EU Nationality / passport?</div>
      <fieldset role="radiogroup" aria-labelledby="q2_label">
        <div role="radio" id="q2_yes_wrap" aria-checked="false" aria-labelledby="q2_label q2_yes_txt" tabindex="0">
          <label><input id="q2_yes_in" type="radio" name="QA_2" value="true" aria-hidden="true" tabindex="-1"><div><span id="q2_yes_txt">YES</span></div></label>
        </div>
        <div role="radio" id="q2_no_wrap" aria-checked="false" aria-labelledby="q2_label q2_no_txt" tabindex="-1">
          <label><input id="q2_no_in" type="radio" name="QA_2" value="false" aria-hidden="true" tabindex="-1"><div><span id="q2_no_txt">NO</span></div></label>
        </div>
      </fieldset>
    </form>
    <script>
      // Reproduce real Workable React behavior:
      // - clicking the outer div[role=radio] directly does nothing
      // - clicking the inner <label> or <input> sets aria-checked="true" on div[role=radio]
      //   while keeping native input.checked === false (React controlled radio pill)
      for (const fs of document.querySelectorAll("fieldset[role=radiogroup]")) {
        const wraps = Array.from(fs.querySelectorAll("div[role=radio]"));
        for (const wrap of wraps) {
          const label = wrap.querySelector("label");
          const input = wrap.querySelector("input");
          input.addEventListener("click", (event) => {
            event.preventDefault();
          });
          label.addEventListener("click", () => {
            for (const peer of wraps) {
              peer.setAttribute("aria-checked", peer === wrap ? "true" : "false");
              peer.querySelector("input").checked = false;
            }
          });
        }
      }
    </script>`;
    await page.route(testUrl, (route) =>
      route.fulfill({ status: 200, contentType: "text/html", body: html }),
    );
    await page.goto(testUrl);

    const mechanics = createPlaywrightApplyPageMechanics(page);
    const hands = createApplyPageHands(mechanics);
    const obs = await hands.observe();
    const visibleRadios = obs.controls.filter(
      (control) => control.kind === "radio" && control.visible,
    );
    expect(visibleRadios).toHaveLength(4);
    // Hidden mirror <input type="radio" aria-hidden="true"> must not duplicate choices into ['YES', 'YES', 'NO'].
    for (const radio of visibleRadios) {
      expect(radio.options).toEqual(["YES", "NO"]);
    }

    const firstName = obs.controls.find((c) => c.label === "First name")!;
    const email = obs.controls.find((c) => c.label === "Email")!;
    const q1No = visibleRadios.find(
      (c) => c.groupLabel.includes("UniSystems") && c.label === "NO",
    )!;
    const q2No = visibleRadios.find(
      (c) => c.groupLabel.includes("EU Nationality") && c.label === "NO",
    )!;

    let turn = 0;
    const result = await runApplyAgent(
      {
        hands,
        authority: {
          mode: "prepare_only",
          submitAuthorized: false,
          preApprovedAttestationKinds: [],
          salaryDisclosure: "answer_from_profile",
          allowedOrigins: ["https://workable.replica.test"],
        },
        sources: {
          profile: CandidateProfileSchema.parse({
            id: "candidate_workable",
            fullName: "Alex Synthetic",
            email: "alex@example.test",
            yearsExperience: 5,
            baseResume: {
              id: "resume",
              fileName: "resume.txt",
              uploadedAt: "2026-10-01T00:00:00Z",
            },
          }),
          posting: {
            title: "Full-Stack Software Engineer",
            company: "Uni Systems",
            location: "Warsaw",
            description: "Apply",
          },
          resumeText: null,
          documents: [],
          reusableAnswers: [],
        },
        application: {
          jobId: "10207",
          applicationId: "738",
          startingUrl: testUrl,
        },
        siteLabel: "Workable",
      },
      {
        chatWithTools: () => {
          turn += 1;
          if (turn === 1) {
            return Promise.resolve({
              content: "",
              appendOnlyHistory: true,
              toolCalls: [
                {
                  id: "call_batch",
                  type: "function",
                  function: {
                    name: "fill_fields",
                    arguments: JSON.stringify({
                      fields: [
                        {
                          tool: "type",
                          ref: firstName.ref,
                          text: "Alex",
                        },
                        {
                          tool: "type",
                          ref: email.ref,
                          text: "alex@example.test",
                        },
                        {
                          tool: "set_checkbox",
                          ref: q1No.ref,
                          checked: true,
                        },
                        {
                          tool: "set_checkbox",
                          ref: q2No.ref,
                          checked: true,
                        },
                      ],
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
                    reason: "Filled all fields in one batch.",
                    forPerson: [],
                  }),
                },
              },
            ],
          });
        },
      },
    );

    expect(result.timing?.requests[0]).toMatchObject({
      fieldsAttempted: 4,
      fieldsFilled: 4,
      toolNames: ["fill_fields"],
      toolStatuses: ["done"],
    });
    expect(
      await page.evaluate(() => ({
        q1No: document.getElementById("q1_no_wrap")?.getAttribute("aria-checked"),
        q2No: document.getElementById("q2_no_wrap")?.getAttribute("aria-checked"),
      })),
    ).toEqual({ q1No: "true", q2No: "true" });

    // Even targeting the hidden native mirror <input type="radio"> directly reports checked from its ARIA wrapper.
    const hiddenQ1Yes = obs.controls.find(
      (c) =>
        c.kind === "radio" &&
        !c.visible &&
        c.groupLabel.includes("UniSystems") &&
        c.label === "YES",
    );
    if (hiddenQ1Yes) {
      const mirrorRes = await mechanics.setToggle(hiddenQ1Yes.ref, true);
      expect(mirrorRes.ok).toBe(true);
      expect(
        await page.evaluate(() =>
          document.getElementById("q1_yes_wrap")?.getAttribute("aria-checked"),
        ),
      ).toBe("true");
    }
  } finally {
    await page.close();
  }
});
