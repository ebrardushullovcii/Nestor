import {
  applyObservationView,
  buildApplyFormObservation,
  createApplyGuardState,
  createApplyPageHands,
  describeObservation,
  executeApplyProposal,
  runApplyAgent,
  type ApplyAgentConfig,
  type LLMClient,
} from "@nestor/browser-agent";
import { CandidateProfileSchema } from "@nestor/contracts";
import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createPlaywrightApplyPageMechanics } from "./apply-page-mechanics";
import { choosePageOption } from "./choose-page-option";
import { controlResultState } from "./control-result-state";

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
}, 60_000);

afterAll(async () => {
  await browser?.close();
}, 30_000);

describe("browser reader value readback and opaque/unreadable controls", () => {
  test("distinguishes a picker query from a submitted free-text combobox, including after blur", async () => {
    const page = await browser.newPage();
    try {
      await page.setContent(`<form>
        <div>
          <label for="place">Location</label>
          <input type="hidden" name="place">
          <input id="place" role="combobox" aria-expanded="false" aria-controls="places">
          <div id="places" role="listbox" hidden>
            <div role="option" aria-selected="true">Cloud Harbor</div>
          </div>
        </div>
        <div>
          <label for="topic">Topic</label>
          <input type="hidden" name="other">
          <input id="topic" role="combobox" name="topic" value="Custom topic"
            aria-expanded="true" aria-controls="topics">
          <div id="topics" role="listbox"><div role="option">Other</div></div>
        </div>
        <script>
          const input = document.querySelector("#place");
          const popup = document.querySelector("#places");
          function toggle(open) {
            input.setAttribute("aria-expanded", String(open));
            popup.hidden = !open;
          }
          input.oninput = () => toggle(true);
          input.onblur = () => toggle(false);
          input.onkeydown = event => {
            if (event.key !== "Enter") return;
            event.preventDefault();
            input.value = popup.firstElementChild.textContent;
            document.querySelector("[name=place]").value = "internal-place-id";
            input.blur();
          };
        </script>`);
      const hands = createApplyPageHands(
        createPlaywrightApplyPageMechanics(page),
      );
      const initial = await hands.observe();
      const ref = initial.controls.find((c) => c.label === "Location")!.ref;
      const write = await hands.fillText(ref, "Clo");
      expect(write.controlState).toMatchObject({
        value: "Clo",
        selectedItems: [],
      });
      for (const focused of [true, false]) {
        if (!focused) await page.locator("#topic").focus();
        const obs = await hands.observe();
        expect(obs.controls.find((c) => c.ref === ref)).toMatchObject({
          answered: false,
          value: "Clo",
          selectedItems: [],
          interaction: { focused },
        });
        expect(describeObservation(obs)).toContain(
          'nothing selected · search text in the box: "Clo"',
        );
        expect(obs.controls.find((c) => c.label === "Topic")).toMatchObject({
          answered: true,
          value: "Custom topic",
        });
      }
      await page.locator("#place").press("Enter");
      const committed = await hands.observe();
      expect(committed.controls.find((c) => c.ref === ref)).toMatchObject({
        answered: true,
        value: "Cloud Harbor",
        interaction: { focused: false },
      });
      expect(JSON.stringify(committed)).not.toContain("internal-place-id");
    } finally {
      await page.close();
    }
  });

  test("reads back held items and composite selected labels during observation and after edits", async () => {
    const page = await browser.newPage();
    try {
      await page.setContent(`
        <main><form>
          <div class="wd-prompt" data-prompt="phone-code">
            <label for="phone-code-input">Country Phone Code *</label>
            <ul class="wd-pills" role="list">
              <li role="listitem">Kosovo (+386) <span>×</span></li>
            </ul>
            <input id="phone-code-input" type="text" placeholder="Search" autocomplete="off" value="">
          </div>

          <div class="wd-prompt-listbox">
            <label for="phone-code-lb-input">Secondary Phone Code *</label>
            <ul role="listbox" aria-label="Selected items">
              <li role="option">Kosovo (+386)</li>
            </ul>
            <input id="phone-code-lb-input" type="text" placeholder="Search" value="">
          </div>

          <div class="select-shell">
            <label for="country-text">Country *</label>
            <span class="selected-value">Kosovo (+386)</span>
            <input id="country-text" type="text" value="345b23e4528c4432af57172241a5f5eb">
          </div>

          <div class="wd-prompt" data-prompt="mismatch-picker">
            <label for="mismatch-input">Calling Code Picker *</label>
            <ul class="wd-pills" role="list"></ul>
            <input id="mismatch-input" role="combobox" aria-controls="mismatch-list" aria-expanded="false" placeholder="Search">
            <div id="mismatch-list" role="listbox" hidden>
              <div role="option">Kosovo</div>
            </div>
          </div>
        </form></main>
        <script>
          const input = document.getElementById("mismatch-input");
          const list = document.getElementById("mismatch-list");
          const pills = document.querySelector('[data-prompt="mismatch-picker"] .wd-pills');
          input.addEventListener("click", () => {
            list.hidden = false;
            input.setAttribute("aria-expanded", "true");
          });
          list.addEventListener("click", (event) => {
            const option = event.target.closest("[role=option]");
            if (!option) return;
            pills.innerHTML = '<li role="listitem">Kosovo (+386) <span>×</span></li>';
            input.value = "";
            list.hidden = true;
            input.setAttribute("aria-expanded", "false");
          });
        </script>
      `);

      const mechanics = createPlaywrightApplyPageMechanics(page);
      const raw = await mechanics.readPage();

      // 1) [data-prompt] with [role="list"] pills reports selectedItems in readPage()
      const promptControl = raw.controls.find(
        (c) => c.id === "phone-code-input",
      );
      expect(promptControl?.selectedItems).toEqual(["Kosovo (+386)"]);

      // 2) controlResultState reads back held items for both [role="list"] and own [role="listbox"] prompts
      const promptState = await controlResultState(
        page.locator("#phone-code-input"),
      );
      expect(promptState.selectedItems).toEqual(["Kosovo (+386)"]);

      const ownListboxState = await controlResultState(
        page.locator("#phone-code-lb-input"),
      );
      expect(ownListboxState.selectedItems).toEqual(["Kosovo (+386)"]);

      // 3) Custom select wrapper around plain <input type="text"> reads visible selected label instead of raw UUID
      const countryControl = raw.controls.find((c) => c.id === "country-text");
      expect(countryControl?.selectedOptionLabel).toBe("Kosovo (+386)");

      const countryState = await controlResultState(
        page.locator("#country-text"),
      );
      expect(countryState.selectedOptions).toEqual(["Kosovo (+386)"]);

      // 4) Selecting "Kosovo" where widget commits "Kosovo (+386)" fails loudly with the actual committed pill
      const mismatchResult = await choosePageOption(
        page,
        page.locator("#mismatch-input"),
        "Kosovo",
      );
      expect(mismatchResult.ok).toBe(false);
      if (!mismatchResult.ok) {
        expect(mismatchResult.error).toContain('shows "Kosovo (+386)"');
      }
      expect(mismatchResult.controlState?.selectedItems).toEqual([
        "Kosovo (+386)",
      ]);
    } finally {
      await page.close();
    }
  }, 30_000);

  test("distinguishes opaque UUID values and unreadable custom widgets from empty controls", async () => {
    const page = await browser.newPage();
    try {
      await page.setContent(`
        <main><form>
          <div>
            <label for="opaque-combo">Country *</label>
            <input id="opaque-combo" role="combobox" value="345b23e4528c4432af57172241a5f5eb">
          </div>

          <div>
            <label for="opaque-select">Phone Device Type *</label>
            <select id="opaque-select">
              <option value="345b23e4528c4432af57172241a5f5eb" selected></option>
            </select>
          </div>

          <div>
            <label for="visible-hex-select">Reference Code *</label>
            <select id="visible-hex-select">
              <option value="ref1" selected>345b23e4528c4432af57172241a5f5eb</option>
            </select>
          </div>

          <div>
            <label for="readable-select">Readable Country *</label>
            <select id="readable-select">
              <option value="345b23e4528c4432af57172241a5f5eb" selected>Kosovo (+386)</option>
            </select>
          </div>

          <div>
            <label for="icon-only-trigger">Flag Picker *</label>
            <button id="icon-only-trigger" type="button" aria-haspopup="listbox" aria-expanded="false" aria-label="Flag Picker" data-selected="true">
              <span class="country-flag"><svg width="20" height="14" viewBox="0 0 20 14"><rect width="20" height="14" fill="blue"></rect></svg></span>
            </button>
          </div>

          <div>
            <label for="chevron-empty-trigger">Blank Chevron Trigger *</label>
            <button id="chevron-empty-trigger" type="button" aria-haspopup="listbox" aria-expanded="false" aria-label="Blank Chevron Trigger">
              <svg width="16" height="16" viewBox="0 0 16 16"><path d="M4 6l4 4 4-4"></path></svg>
            </button>
          </div>

          <div>
            <label for="closed-shadow-picker">Shadow Country *</label>
            <custom-country-picker id="closed-shadow-picker" role="combobox" aria-label="Shadow Country" style="display:inline-block;width:120px;height:28px"></custom-country-picker>
          </div>

          <div class="select__control">
            <label for="icon-single-value">Icon Combobox *</label>
            <div class="select__value-container">
              <div class="select__single-value">
                <img src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" width="18" height="12" alt="">
              </div>
              <input id="icon-single-value" role="combobox" style="opacity:0">
            </div>
          </div>

          <div>
            <label for="empty-trigger">Empty Trigger *</label>
            <button id="empty-trigger" type="button" aria-haspopup="listbox" aria-expanded="false">Select One</button>
          </div>

          <div>
            <label for="empty-combo">Empty Combo *</label>
            <input id="empty-combo" role="combobox" placeholder="Select...">
          </div>
        </form></main>
        <script>
          customElements.define("custom-country-picker", class extends HTMLElement {
            constructor() {
              super();
              const root = this.attachShadow({ mode: "closed" });
              root.innerHTML = "<span>Kosovo (+386)</span>";
            }
          });
        </script>
      `);

      const mechanics = createPlaywrightApplyPageMechanics(page);
      const raw = await mechanics.readPage();
      const byId = (id: string) => raw.controls.find((c) => c.id === id);

      // Opaque controls
      expect(byId("opaque-combo")?.valueReadability).toBe("opaque");
      expect(byId("opaque-select")?.valueReadability).toBe("opaque");
      expect(byId("opaque-select")?.selectedOptionLabel).toBe("");

      expect(
        (await controlResultState(page.locator("#opaque-combo")))
          .valueReadability,
      ).toBe("opaque");

      // Visible 32-hex option label with non-opaque backing value MUST be preserved
      expect(byId("visible-hex-select")?.selectedOptionLabel).toBe(
        "345b23e4528c4432af57172241a5f5eb",
      );
      expect(byId("visible-hex-select")?.valueReadability).toBeUndefined();
      expect(
        (await controlResultState(page.locator("#visible-hex-select")))
          .selectedOptions,
      ).toEqual(["345b23e4528c4432af57172241a5f5eb"]);

      // Readable select with UUID value + human label is NOT opaque
      expect(byId("readable-select")?.selectedOptionLabel).toBe(
        "Kosovo (+386)",
      );
      expect(byId("readable-select")?.valueReadability).toBeUndefined();

      // Unreadable custom controls
      expect(byId("icon-only-trigger")?.valueReadability).toBe("unreadable");
      expect(byId("closed-shadow-picker")?.valueReadability).toBe("unreadable");
      expect(byId("icon-single-value")?.valueReadability).toBe("unreadable");

      expect(
        (await controlResultState(page.locator("#icon-only-trigger")))
          .valueReadability,
      ).toBe("unreadable");

      // Blank trigger containing only a decorative SVG chevron MUST remain readable/empty
      expect(byId("chevron-empty-trigger")?.valueReadability).toBeUndefined();
      expect(
        (await controlResultState(page.locator("#chevron-empty-trigger")))
          .valueReadability,
      ).toBeUndefined();

      // Genuinely empty readable controls stay readable (not opaque/unreadable)
      expect(byId("empty-trigger")?.valueReadability).toBeUndefined();
      expect(byId("empty-combo")?.valueReadability).toBeUndefined();

      // Confirm blank chevron trigger is counted in emptyFields (3 empty: chevron-empty-trigger, empty-trigger, empty-combo)
      const obs = buildApplyFormObservation(raw, "2026-12-03T12:00:00.000Z");
      const chevronControl = obs.controls.find((c) =>
        c.label.startsWith("Blank Chevron Trigger"),
      );
      expect(chevronControl?.answered).toBe(false);
      expect(chevronControl?.valueReadability).toBeUndefined();
      expect(applyObservationView(obs).emptyFields).toBe(3);
    } finally {
      await page.close();
    }
  }, 30_000);

  test("plain input inside .field-control with nearby help listitem remains empty", async () => {
    const page = await browser.newPage();
    try {
      await page.setContent(`
        <main><form>
          <div class="field-control">
            <label for="legal-name">Name *</label>
            <input id="legal-name" name="legal_name" type="text" value="">
            <ul role="list">
              <li role="listitem">Use your legal name</li>
            </ul>
          </div>
        </form></main>
      `);

      const mechanics = createPlaywrightApplyPageMechanics(page);
      const raw = await mechanics.readPage();
      const nameControl = raw.controls.find((c) => c.id === "legal-name");
      expect(nameControl).toBeDefined();
      expect(nameControl?.value).toBe("");
      expect(nameControl?.selectedOptionLabel).toBe("");
      expect(nameControl?.selectedItems).toBeUndefined();

      const state = await controlResultState(page.locator("#legal-name"));
      expect(state.selectedItems).toBeUndefined();
      expect(state.selectedOptions).toBeUndefined();
      expect(state.value).toBe("");

      const obs = buildApplyFormObservation(raw, "2026-12-03T12:00:00.000Z");
      expect(obs.controls[0]?.answered).toBe(false);
      expect(obs.controls[0]?.selectedItems).toBeUndefined();
      expect(applyObservationView(obs).emptyFields).toBe(1);
    } finally {
      await page.close();
    }
  }, 30_000);

  test("native <option label='...'> and <select multiple> preserve all visible labels consistently", async () => {
    const page = await browser.newPage();
    try {
      await page.setContent(`
        <main><form>
          <div>
            <label for="labeled-select">Country *</label>
            <select id="labeled-select">
              <option value="xk" label="Kosovo" selected>Raw alias</option>
              <option value="hr" label="Croatia">Raw hr</option>
            </select>
          </div>
          <div>
            <label for="multi-select">Work Locations *</label>
            <select id="multi-select" multiple>
              <option value="xk" label="Kosovo" selected>Raw xk</option>
              <option value="hr" selected>Croatia</option>
              <option value="de">Germany</option>
            </select>
          </div>
        </form></main>
      `);

      const mechanics = createPlaywrightApplyPageMechanics(page);
      const raw = await mechanics.readPage();
      const labeled = raw.controls.find((c) => c.id === "labeled-select");
      const multi = raw.controls.find((c) => c.id === "multi-select");

      expect(labeled?.options).toEqual(["Kosovo", "Croatia"]);
      expect(labeled?.selectedOptionLabel).toBe("Kosovo");
      expect(
        (await controlResultState(page.locator("#labeled-select")))
          .selectedOptions,
      ).toEqual(["Kosovo"]);

      expect(multi?.options).toEqual(["Kosovo", "Croatia", "Germany"]);
      expect(multi?.selectedItems).toEqual(["Kosovo", "Croatia"]);
      expect(multi?.selectedOptionLabel).toBe("Kosovo, Croatia");
      expect(
        (await controlResultState(page.locator("#multi-select")))
          .selectedOptions,
      ).toEqual(["Kosovo", "Croatia"]);
    } finally {
      await page.close();
    }
  }, 30_000);

  test("executor and agent through real Chromium report committed Workday chip 'Kosovo (+386)' on mismatch, exact commit, and multi-chip additions", async () => {
    const page = await browser.newPage();
    try {
      await page.setContent(`
        <main><form>
          <div class="wd-prompt" data-prompt="phone-code">
            <label for="phone-code">Country Phone Code *</label>
            <ul class="wd-pills" role="list"></ul>
            <input id="phone-code" role="combobox" aria-controls="phone-code-list" aria-expanded="false" placeholder="Search">
            <div id="phone-code-list" role="listbox" hidden>
              <div role="option" data-commit="Kosovo (+386)">Kosovo</div>
              <div role="option" data-commit="Kosovo (+386)">Kosovo (+386)</div>
            </div>
          </div>
          <div>
            <label for="phone-number">Phone Number *</label>
            <input id="phone-number" type="tel" value="">
          </div>
          <button type="button">Save and Continue</button>
        </form></main>
        <script>
          const input = document.getElementById("phone-code");
          const list = document.getElementById("phone-code-list");
          const pills = document.querySelector('[data-prompt="phone-code"] .wd-pills');
          input.addEventListener("click", () => {
            list.hidden = false;
            input.setAttribute("aria-expanded", "true");
          });
          list.addEventListener("click", (event) => {
            const option = event.target.closest("[role=option]");
            if (!option) return;
            const li = document.createElement("li");
            li.setAttribute("role", "listitem");
            li.innerHTML = (option.getAttribute("data-commit") || option.textContent) + ' <span>×</span>';
            pills.appendChild(li);
            input.value = "";
            list.hidden = true;
            input.setAttribute("aria-expanded", "false");
          });
        </script>
      `);

      const mechanics = createPlaywrightApplyPageMechanics(page);
      const hands = createApplyPageHands(mechanics);
      const config: ApplyAgentConfig = {
        hands,
        authority: {
          mode: "prepare_only",
          submitAuthorized: false,
          preApprovedAttestationKinds: [],
          salaryDisclosure: "pause_for_user",
          allowedOrigins: ["http://localhost"],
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
          startingUrl: "http://localhost/apply",
        },
        siteLabel: "Employer Careers",
      };

      // 1) Mismatch: requesting "Kosovo" when the site commits "Kosovo (+386)" fails loudly with the actual committed value
      const initial = await hands.observe();
      const ref = initial.controls[0]!.ref;
      const mismatchOutcome = await executeApplyProposal(
        { tool: "select", ref, option: "Kosovo" },
        initial.signature,
        {
          config,
          now: () => new Date("2026-12-03T12:00:00.000Z"),
          guardState: createApplyGuardState(),
        },
      );
      expect(mismatchOutcome.kind).toBe("refused");
      if (mismatchOutcome.kind === "refused") {
        expect(mismatchOutcome.reason).toContain('shows "Kosovo (+386)"');
        expect(mismatchOutcome.reason).toContain(
          '"selectedItems":["Kosovo (+386)"]',
        );
        expect(mismatchOutcome.observation.controls[0]?.selectedItems).toEqual([
          "Kosovo (+386)",
        ]);
      }

      // 2) Exact option commit through full runApplyAgent reports committed chip in tool feedback AND step receipt
      await page.evaluate(() => {
        document.querySelector('[data-prompt="phone-code"] .wd-pills')!.innerHTML =
          "";
      });
      const toolMessages: string[] = [];
      const calls = [
        { name: "select", args: { ref, option: "Kosovo (+386)" } },
        { name: "finish", args: { reason: "Verified committed chip." } },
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
            m.includes('"selectedItems":["Kosovo (+386)"]') &&
            m.includes('1 selected: "Kosovo (+386)"'),
        ),
      ).toBe(true);
      const finalReceipt = result.stepReceipts?.at(-1);
      expect(finalReceipt?.fields).toHaveLength(1);
      expect(finalReceipt?.fields[0]).toMatchObject({
        label: "Country Phone Code *",
        value: "Kosovo (+386)",
        provenance: "executor_write",
      });

      // 3) Multi-chip addition: adding "Kosovo (+386)" beside "Croatia (+385)" inside .wd-pills
      // produces exactly 2 chips (never a phantom 3rd container entry) and succeeds.
      await page.evaluate(() => {
        document.querySelector('[data-prompt="phone-code"] .wd-pills')!.innerHTML =
          '<li role="listitem">Croatia (+385) <span>×</span></li>';
      });
      const beforeSecond = await hands.observe();
      const multiOutcome = await executeApplyProposal(
        { tool: "select", ref: beforeSecond.controls[0]!.ref, option: "Kosovo (+386)" },
        beforeSecond.signature,
        {
          config,
          now: () => new Date("2026-12-03T12:00:00.000Z"),
          guardState: createApplyGuardState(),
        },
      );
      expect(multiOutcome.kind).toBe("filled");
      if (multiOutcome.kind === "filled") {
        expect(multiOutcome.observation.controls[0]?.selectedItems).toEqual([
          "Croatia (+385)",
          "Kosovo (+386)",
        ]);
      }
    } finally {
      await page.close();
    }
  }, 30_000);

  test("excludes aria-describedby help display-value hints, separates chip-picker search text, and omits search-text note on native select multiple", async () => {
    const page = await browser.newPage();
    try {
      await page.setContent(`
        <main><form>
          <div class="field-group">
            <label for="loc-box">Location *</label>
            <input id="loc-box" type="text" role="combobox" aria-describedby="loc-hint" />
            <div id="loc-hint"><span class="display-value">Example: London</span></div>
          </div>
          <div data-prompt="country-search">
            <label for="country-query">Country</label>
            <ul role="list" class="wd-pills"></ul>
            <input id="country-query" type="text" role="combobox" />
          </div>
          <div>
            <label for="regions">Regions</label>
            <select id="regions" multiple>
              <option value="345b23e4528c4432af57172241a5f5eb" selected>Kosovo</option>
              <option value="561ceab7fdf2100541b5ebb3f8740000" selected>Croatia</option>
            </select>
          </div>
        </form></main>
      `);
      const mechanics = createPlaywrightApplyPageMechanics(page);
      const hands = createApplyPageHands(mechanics);
      const obs = await hands.observe();
      const loc = obs.controls.find((c) => c.label.includes("Location"))!;
      expect(loc.selectedOptionLabel).toBe("");
      expect(loc.answered).toBe(false);

      const obsText = describeObservation(obs);
      expect(obsText).toContain('2 selected: "Kosovo", "Croatia"');
      expect(obsText).not.toContain("search text in the box");

      // Typing into an empty chip picker reports search text separately from selection
      const countryCtrl = obs.controls.find((c) => c.label === "Country")!;
      const toolMessages: string[] = [];
      const calls = [
        { name: "type", args: { ref: countryCtrl.ref, text: "Paris" } },
        { name: "finish", args: { reason: "Checked query text." } },
      ];
      const config: ApplyAgentConfig = {
        hands,
        authority: {
          mode: "prepare_only",
          submitAuthorized: false,
          allowedOrigins: [],
          salaryDisclosure: "answer_from_profile",
          preApprovedAttestationKinds: [],
        },
        sources: {
          resumeText: null,
          profile: CandidateProfileSchema.parse({
            id: "cand-2",
            fullName: "Lira Krasniqi",
            email: "lira@example.test",
            phone: "+383 44 123 456",
            currentLocation: "Prishtina, Kosovo",
            yearsExperience: 5,
            skills: ["TypeScript"],
            workEligibility: {},
            baseResume: {
              id: "res-2",
              fileName: "resume.pdf",
              uploadedAt: "2026-12-01T00:00:00.000Z",
            },
          }),
          posting: {
            title: "Engineer",
            company: "Example Corp",
            location: "Remote",
            description: "Build software.",
          },
          reusableAnswers: [],
          documents: [],
        },
        application: {
          jobId: "job-2",
          applicationId: "app-2",
          startingUrl: "http://localhost/apply",
        },
        siteLabel: "Employer Careers",
      };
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
      expect(
        toolMessages.some(
          (m) =>
            m.includes('has search text "Paris"; nothing selected yet') &&
            !m.includes('now holds "Paris"'),
        ),
      ).toBe(true);
    } finally {
      await page.close();
    }
  }, 30_000);

  test("retained search text cannot mask a mismatched chip, chip-remove buttons do not hide parent chips, and mismatch errors omit container text", async () => {
    const page = await browser.newPage();
    try {
      await page.setContent(`
        <main><form>
          <div class="wd-prompt" data-prompt="retained-search">
            <label for="retained-input">Phone Code *</label>
            <ul class="wd-pills" role="list">
              <li role="listitem">Croatia (+385) <span>×</span></li>
            </ul>
            <input id="retained-input" role="combobox" aria-controls="retained-list" aria-expanded="false" placeholder="Search">
            <div id="retained-list" role="listbox" hidden>
              <div role="option">Kosovo</div>
            </div>
          </div>

          <div class="select-shell" data-prompt="chip-remove-box">
            <label for="chip-remove-input">Selected Country *</label>
            <div class="chip">Kosovo <button type="button" class="chip-remove" aria-label="Remove Kosovo">×</button></div>
            <input id="chip-remove-input" role="combobox" value="">
          </div>
        </form></main>
        <script>
          const input = document.getElementById("retained-input");
          const list = document.getElementById("retained-list");
          const pills = document.querySelector('[data-prompt="retained-search"] .wd-pills');
          input.addEventListener("click", () => {
            list.hidden = false;
            input.setAttribute("aria-expanded", "true");
          });
          input.addEventListener("input", () => {
            list.hidden = false;
            input.setAttribute("aria-expanded", "true");
          });
          list.addEventListener("click", (event) => {
            const option = event.target.closest("[role=option]");
            if (!option) return;
            const li = document.createElement("li");
            li.setAttribute("role", "listitem");
            li.innerHTML = 'Kosovo (+386) <span>×</span>';
            pills.appendChild(li);
            // Intentionally leave "Kosovo" in the search box after committing "Kosovo (+386)"
            input.value = "Kosovo";
            list.hidden = true;
            input.setAttribute("aria-expanded", "false");
          });
        </script>
      `);

      // 1) Chip with nested button.chip-remove still reads ["Kosovo"]
      const mechanics = createPlaywrightApplyPageMechanics(page);
      const raw = await mechanics.readPage();
      const chipRemoveCtrl = raw.controls.find(
        (c) => c.id === "chip-remove-input",
      );
      expect(chipRemoveCtrl?.selectedItems).toEqual(["Kosovo"]);
      expect(
        (await controlResultState(page.locator("#chip-remove-input")))
          .selectedItems,
      ).toEqual(["Kosovo"]);

      // 2) Pressing "Kosovo" commits "Kosovo (+386)" beside "Croatia (+385)" and leaves "Kosovo" in the search box:
      // must return ok: false, report both real chips, and NOT include phantom combined container text.
      const res = await choosePageOption(
        page,
        page.locator("#retained-input"),
        "Kosovo",
      );
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error).toBe(
          'After "Kosovo" was pressed the picker shows "Croatia (+385)", "Kosovo (+386)", so "Kosovo" is not what it holds.',
        );
      }
      expect(res.controlState?.selectedItems).toEqual([
        "Croatia (+385)",
        "Kosovo (+386)",
      ]);
    } finally {
      await page.close();
    }
  }, 30_000);

  test("reads Workday native <li> chips under multiSelectContainer and marks aria-hidden flag triggers unreadable", async () => {
    const page = await browser.newPage();
    try {
      await page.setContent(`
        <main><form>
          <div data-automation-id="multiSelectContainer">
            <label for="wd-phone-code">Country Phone Code *</label>
            <ul role="list" aria-label="Country Phone Code selected items" id="wd-chips"></ul>
            <input id="wd-phone-code" role="combobox" aria-controls="wd-phone-list" aria-expanded="false" placeholder="Search" />
            <div id="wd-phone-list" role="listbox" hidden>
              <div role="option" data-commit="Kosovo (+386)">Kosovo (+386)</div>
            </div>
          </div>
          <div>
            <label for="flag-only-picker">Phone Device Type</label>
            <button id="flag-only-picker" type="button" role="combobox" aria-haspopup="listbox" aria-expanded="false">
              <span class="flag-dot" aria-hidden="true" style="display:inline-block;width:16px;height:12px;background:#0b5fff"></span>
            </button>
          </div>
          <div>
            <label for="opacity-zero-flag-picker">Empty Opacity Flag Picker</label>
            <button id="opacity-zero-flag-picker" type="button" role="combobox" aria-haspopup="listbox" aria-expanded="false">
              <span class="flag-dot" aria-hidden="true" style="display:inline-block;width:16px;height:12px;background:#0b5fff;opacity:0"></span>
            </button>
          </div>
          <div>
            <label for="hidden-svg-flag-picker">Empty Hidden SVG Flag Picker</label>
            <button id="hidden-svg-flag-picker" type="button" role="combobox" aria-haspopup="listbox" aria-expanded="false">
              <span class="flag-dot" style="display:inline-block;width:16px;height:12px"><svg style="display:none" width="16" height="12"><rect width="16" height="12" fill="blue"></rect></svg></span>
            </button>
          </div>
          <div>
            <label for="opacity-zero-img-picker">Empty Opacity Wrapper Img Picker</label>
            <button id="opacity-zero-img-picker" type="button" role="combobox" aria-haspopup="listbox" aria-expanded="false">
              <span class="flag-dot" style="display:inline-block;opacity:0"><img alt="Country flag" src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='12'%3E%3Crect width='16' height='12' fill='blue'/%3E%3C/svg%3E" width="16" height="12" /></span>
            </button>
          </div>
        </form></main>
        <script>
          const input = document.getElementById("wd-phone-code");
          const list = document.getElementById("wd-phone-list");
          const chips = document.getElementById("wd-chips");
          input.addEventListener("click", () => {
            list.hidden = false;
            input.setAttribute("aria-expanded", "true");
          });
          list.addEventListener("click", (event) => {
            const option = event.target.closest("[role=option]");
            if (!option) return;
            const li = document.createElement("li");
            li.textContent = option.getAttribute("data-commit") || option.textContent;
            chips.appendChild(li);
            input.value = "";
            list.hidden = true;
            input.setAttribute("aria-expanded", "false");
          });
        </script>
      `);

      const mechanics = createPlaywrightApplyPageMechanics(page);
      const before = await mechanics.readPage();
      const flagCtrl = before.controls.find((c) => c.id === "flag-only-picker");
      expect(flagCtrl?.valueReadability).toBe("unreadable");
      expect(
        (await controlResultState(page.locator("#flag-only-picker")))
          .valueReadability,
      ).toBe("unreadable");

      const opacityZeroCtrl = before.controls.find(
        (c) => c.id === "opacity-zero-flag-picker",
      );
      expect(opacityZeroCtrl?.valueReadability).toBeUndefined();
      expect(
        (await controlResultState(page.locator("#opacity-zero-flag-picker")))
          .valueReadability,
      ).toBeUndefined();

      const hiddenSvgCtrl = before.controls.find(
        (c) => c.id === "hidden-svg-flag-picker",
      );
      expect(hiddenSvgCtrl?.valueReadability).toBeUndefined();
      expect(
        (await controlResultState(page.locator("#hidden-svg-flag-picker")))
          .valueReadability,
      ).toBeUndefined();

      const opacityImgCtrl = before.controls.find(
        (c) => c.id === "opacity-zero-img-picker",
      );
      expect(opacityImgCtrl?.valueReadability).toBeUndefined();
      expect(
        (await controlResultState(page.locator("#opacity-zero-img-picker")))
          .valueReadability,
      ).toBeUndefined();

      const chosen = await choosePageOption(
        page,
        page.locator("#wd-phone-code"),
        "Kosovo (+386)",
      );
      expect(chosen.ok).toBe(true);
      expect(chosen.controlState?.selectedItems).toEqual(["Kosovo (+386)"]);
      expect(chosen.controlState?.selectedOptions).toEqual(["Kosovo (+386)"]);

      const after = await mechanics.readPage();
      const wdCtrl = after.controls.find((c) => c.id === "wd-phone-code");
      expect(wdCtrl?.selectedItems).toEqual(["Kosovo (+386)"]);
      expect(
        (await controlResultState(page.locator("#wd-phone-code")))
          .selectedItems,
      ).toEqual(["Kosovo (+386)"]);
    } finally {
      await page.close();
    }
  }, 30_000);

  test("strips leading and trailing close-button glyphs and child remove nodes from multi-select chips while preserving x letters", async () => {
    const page = await browser.newPage();
    try {
      await page.setContent(`
        <main><form>
          <div class="select-shell">
            <label for="multi-skills">Skills</label>
            <ul role="list" class="chip-list">
              <li role="listitem" class="chip">× React</li>
              <li role="listitem" class="chip"><span class="chip-remove">×</span> Kosovo (under UNSCR 1244/99)</li>
              <li role="listitem" class="chip">TypeScript ×</li>
              <li role="listitem" class="chip"><a class="chip-close">✕</a>x86 Architecture</li>
              <li role="listitem" class="chip">Next.js ✖</li>
            </ul>
            <input id="multi-skills" role="combobox" value="">
          </div>

          <div class="held-listbox-wrap">
            <label for="held-listbox-input">Locations</label>
            <ul role="listbox" aria-label="Selected locations">
              <li role="option">× Kosovo (under UNSCR 1244/99)</li>
              <li role="option">UX Research ×</li>
            </ul>
            <input id="held-listbox-input" type="text" value="">
          </div>
        </form></main>
      `);

      const mechanics = createPlaywrightApplyPageMechanics(page);
      const raw = await mechanics.readPage();

      const multiSkills = raw.controls.find((c) => c.id === "multi-skills");
      expect(multiSkills?.selectedItems).toEqual([
        "React",
        "Kosovo (under UNSCR 1244/99)",
        "TypeScript",
        "x86 Architecture",
        "Next.js",
      ]);

      const heldLocations = raw.controls.find(
        (c) => c.id === "held-listbox-input",
      );
      expect(heldLocations?.selectedItems).toEqual([
        "Kosovo (under UNSCR 1244/99)",
        "UX Research",
      ]);
    } finally {
      await page.close();
    }
  }, 30_000);
});
