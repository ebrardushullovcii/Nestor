import { buildApplyFormObservation } from "@nestor/browser-agent";
import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import githubReplay from "../../../apps/desktop/test-fixtures/job-finder/apply-replays/github-username.json";
import menuReplay from "../../../apps/desktop/test-fixtures/job-finder/apply-replays/handover-options.json";

import {
  APPLY_PAGE_SELECTORS,
  collectApplyDocumentSnapshot,
  createPlaywrightApplyPageMechanics,
  readRawApplyPage,
} from "./apply-page-mechanics";
import { choosePageOption } from "./choose-page-option";

/**
 * Two lists the page draws itself, read one after the other.
 *
 * Shaped after a live board's form: a react-style combobox renders its choices
 * only while it is open, and every open list on the page has options sitting
 * in the DOM. Reading the nearest ones put a country list under a yes/no
 * question, so each control's choices must come from the list that control
 * itself names and only while that control says it is expanded.
 */
const PAGE = `
<!doctype html>
<html><body>
  <label for="agreements">Are you subject to any employment agreements?</label>
  <input id="agreements" role="combobox" aria-expanded="false" aria-controls="agreements-list" readonly />
  <div id="agreements-list" role="listbox" hidden></div>

  <label for="country">What is your current country of residence?</label>
  <input id="country" role="combobox" aria-expanded="false" aria-controls="country-list" readonly />
  <div id="country-list" role="listbox" hidden></div>

  <script>
    const lists = {
      "agreements": ["Yes", "No"],
      "country": ["Afghanistan", "Albania", "Algeria"],
    };
    for (const id of Object.keys(lists)) {
      const input = document.getElementById(id);
      const listbox = document.getElementById(id + "-list");
      input.addEventListener("click", () => {
        const open = input.getAttribute("aria-expanded") === "true";
        if (open) return;
        input.setAttribute("aria-expanded", "true");
        listbox.hidden = false;
        listbox.innerHTML = lists[id]
          .map((option) => '<div role="option">' + option + "</div>")
          .join("");
      });
      document.addEventListener("keydown", (event) => {
        if (event.key !== "Escape") return;
        input.setAttribute("aria-expanded", "false");
        listbox.hidden = true;
      });
    }
  </script>
</body></html>
`;

describe("reading the choices of lists the page draws itself", () => {
  let browser: Browser;

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true });
  }, 60_000);

  test.each([
    ["fieldset", "<legend>Security Code</legend>", ""],
    [
      "div",
      '<h2 id="verification-title">Enter the code</h2>',
      'role="group" aria-labelledby="verification-title"',
    ],
    ["div", "<p>Enter the 8-character code to confirm your email.</p>", ""],
  ])(
    "reads eight verification inputs in a %s as presence only",
    async (tag, title, attributes) => {
      const page = await browser.newPage();
      const code = "ZQ7XV9WK";
      try {
        await page.setContent(`<form>
        <label>Middle initial<input id="initial" maxlength="1" value="J"></label>
        <${tag} ${attributes}>${title}<div>
          ${Array.from(
            code,
            (_, index) =>
              `<input data-slot="${index}" maxlength="1"${index < 4 ? "" : ` aria-label="Character ${index + 1} of 8"`}>`,
          ).join("")}
        </div></${tag}>
        <div><h2>Available weekdays</h2><input id="start" inputmode="numeric" maxlength="1" value="1"><input id="end" inputmode="numeric" maxlength="1" value="5"></div>
      </form>`);
        const mechanics = createPlaywrightApplyPageMechanics(page);
        const empty = await mechanics.readPage();
        const slots = empty.controls.filter(
          ({ verificationCodeBox }) => verificationCodeBox,
        );
        expect(slots).toHaveLength(8);
        expect(
          slots.every(({ secretValuePresent }) => !secretValuePresent),
        ).toBe(true);
        for (const [index, slot] of slots.entries()) {
          expect(
            (
              await mechanics.fillText(
                slot.ref ?? `c${slot.index}`,
                code[index]!,
              )
            ).ok,
          ).toBe(true);
          const observation = buildApplyFormObservation(
            await mechanics.readPage(),
            "",
          );
          const boxes = observation.controls.filter(
            ({ credentialRole }) => credentialRole === "one_time_code",
          );
          expect(boxes.map(({ answered, value }) => [answered, value])).toEqual(
            slots.map((_, position) => [position <= index, ""]),
          );
        }
        const detached = await page.evaluate<
          ReturnType<typeof collectApplyDocumentSnapshot>
        >(
          `(${collectApplyDocumentSnapshot.toString()})(Array.from(document.querySelectorAll(${JSON.stringify(Object.values(APPLY_PAGE_SELECTORS).join(", "))})),${JSON.stringify(APPLY_PAGE_SELECTORS)},true)`,
        );
        expect(
          detached.controls
            .filter(({ verificationCodeBox }) => verificationCodeBox)
            .map(({ value }) => value),
        ).toEqual(Array(8).fill(""));
        expect(
          detached.controls
            .filter(({ id }) => ["initial", "start", "end"].includes(id))
            .map(({ value }) => value),
        ).toEqual(["J", "1", "5"]);
        expect(
          await page
            .locator("[data-slot]")
            .evaluateAll((inputs) =>
              inputs.map((input) => (input as HTMLInputElement).value).join(""),
            ),
        ).toBe(code);
      } finally {
        await page.close();
      }
    },
  );

  test("headings and alerts only include visible content before and after a send", async () => {
    const page = await browser.newPage();
    try {
      await page.setContent(`
        <h1>Application</h1>
        <div hidden><h2>All done!</h2><div role="alert">Hidden by HTML</div></div>
        <div aria-hidden="true"><h2>Already applied</h2><div aria-live="assertive">Hidden from accessibility</div></div>
        <div style="display:none"><h2>Hidden display</h2><div role="alert">Hidden display alert</div></div>
        <div style="visibility:hidden"><h2>Hidden visibility</h2><div role="alert">Hidden visibility alert</div></div>
        <div style="opacity:0"><h2>Hidden opacity</h2><div role="alert">Hidden opacity alert</div></div>
        <h2 style="width:0;height:0;overflow:hidden">No heading box</h2>
        <span role="alert">Fill the required field<span aria-hidden="true"> Hidden alert detail</span></span>
        <iframe srcdoc='<h2>Form inside a frame</h2><div aria-hidden="true"><h2>Hidden frame heading</h2><div role="alert">Hidden frame alert</div></div>'></iframe>
      `);
      const before = await readRawApplyPage(page);
      expect(before.headings.map(({ text }) => text)).toEqual([
        "Application",
        "Form inside a frame",
      ]);
      expect(before.validationErrors).toEqual(["Fill the required field"]);
      expect(before.bodyText).toContain("Form inside a frame");
      expect(before.bodyText).not.toMatch(
        /All done|Already applied|Hidden|No heading box/u,
      );

      await page
        .locator("[hidden]")
        .evaluate((element) => element.removeAttribute("hidden"));
      const after = await readRawApplyPage(page);
      expect(after.headings.map(({ text }) => text)).toContain("All done!");
      expect(after.validationErrors).toContain("Hidden by HTML");
    } finally {
      await page.close();
    }
  });

  test("uses displayed radio labels, bounds checkbox wording and marks header controls as page chrome", async () => {
    const page = await browser.newPage();
    try {
      await page.setContent(`
        <header><a href="#apply">Skip to main content</a><button aria-label="Career Site" aria-haspopup="listbox">Settings</button></header>
        <main id="apply"><form>
          <fieldset><legend>When can you start?</legend>
            <input id="start" name="start" type="radio" value="aImmediately" aria-label="aImmediately" checked>
            <label for="start"><span>Immediately</span></label>
            <label><input name="start" type="radio" value="bLater">Later</label>
          </fieldset>
          <div><div>
            <label for="default">Use this CV as my default for future applications</label>
            <input id="default" type="checkbox" checked>
            <section><h2>Personal information</h2><p>Profile content unrelated to the checkbox</p></section>
          </div></div>
        </form></main>
      `);
      const raw = await readRawApplyPage(page);
      expect(raw.controls.find(({ id }) => id === "start")).toMatchObject({
        label: "Immediately",
        value: "aImmediately",
      });
      expect(raw.controls.find(({ id }) => id === "default")).toMatchObject({
        label: "Use this CV as my default for future applications",
        hint: "",
      });
      const observation = buildApplyFormObservation(
        raw,
        "2026-10-27T10:00:00Z",
      );
      expect(
        observation.controls.find(({ label }) => label === "Career Site"),
      ).toMatchObject({
        pageChrome: true,
        selectedOptionLabel: "Settings",
      });
    } finally {
      await page.close();
    }
  });

  test("replica Application and nested history markup retains ancestry and distinct row identities", async () => {
    const page = await browser.newPage();
    try {
      await page.setContent(`<form><fieldset><legend>Application</legend>
        <section><h2>Contact details</h2><label for="email">Email *</label><input id="email" type="email" required></section>
        <section><h2>Work history (optional)</h2>
          <fieldset><legend>Work history 1</legend><label>Company<input name="work1Company" required></label><label>Job title<input name="work1Title" required></label><label>From<input name="work1From" type="month" required></label></fieldset>
          <fieldset><legend>Work history 2</legend><label>Company<input name="work2Company" required></label><label>Job title<input name="work2Title" required></label></fieldset>
        </section>
        <section><h2>Eligibility questions</h2><fieldset class="choices"><legend>Are you authorized to work in the job's country? *</legend><label><input type="radio" name="authorized" value="Yes" required>Yes</label><label><input type="radio" name="authorized" value="No" required>No</label></fieldset></section>
      </fieldset></form>`);
      const raw = await readRawApplyPage(page);
      const email = raw.controls.find((control) => control.id === "email")!;
      expect(email.sectionPath).toEqual(["Application", "Contact details"]);
      const one = raw.controls.find(
        (control) => control.name === "work1Company",
      )!;
      const title = raw.controls.find(
        (control) => control.name === "work1Title",
      )!;
      const two = raw.controls.find(
        (control) => control.name === "work2Company",
      )!;
      expect(one.sectionPath).toEqual([
        "Application",
        "Work history (optional)",
        "Work history 1",
      ]);
      expect(one.rowScopeKey).toBe(title.rowScopeKey);
      expect(one.rowScopeKey).not.toBe(two.rowScopeKey);
      expect(
        buildApplyFormObservation(raw, "2026-10-27T10:00:00Z").controls.find(
          (control) => control.label === "Email *",
        )?.credentialRole,
      ).toBeNull();
    } finally {
      await page.close();
    }
  });

  test("upload feedback changes page state without changing the field's instruction hint", async () => {
    const page = await browser.newPage();
    try {
      await page.setContent(`<form><div><p>Resume / CV *</p><button type="button">Attach resume</button>
        <input name="resume" type="file" multiple aria-label="Resume / CV"><span aria-live="polite" id="feedback">No file selected</span>
        <p id="instruction">PDF only</p></div><label>Name<input name="name"></label></form>`);
      const before = await readRawApplyPage(page);
      const hint = before.controls.find(
        (control) => control.inputType === "file",
      )!.hint;
      await page.locator("input[type=file]").setInputFiles([
        {
          name: "synthetic.pdf",
          mimeType: "application/pdf",
          buffer: Buffer.from("synthetic"),
        },
        {
          name: "appendix.pdf",
          mimeType: "application/pdf",
          buffer: Buffer.from("synthetic appendix"),
        },
      ]);
      await page.locator("#feedback").evaluate((element) => {
        element.textContent = "synthetic.pdf";
      });
      const uploaded = await readRawApplyPage(page);
      const uploadedFile = uploaded.controls.find(
        (control) => control.inputType === "file",
      );
      expect(uploadedFile?.hint).toBe(hint);
      expect(uploadedFile?.upload?.inputFiles).toEqual([
        { name: "synthetic.pdf", size: 9 },
        { name: "appendix.pdf", size: 18 },
      ]);
      expect(uploaded.bodyText).toContain("synthetic.pdf");
      await page.locator("#feedback").evaluate((element) => {
        element.textContent = "Write this in your own words";
      });
      expect((await readRawApplyPage(page)).bodyText).toContain(
        "Write this in your own words",
      );
      await page.locator("#instruction").evaluate((element) => {
        element.textContent = "Word documents only";
      });
      expect(
        (await readRawApplyPage(page)).controls.find(
          (control) => control.inputType === "file",
        )!.hint,
      ).not.toBe(hint);
    } finally {
      await page.close();
    }
  });

  test("a file input reports that its form's own submission sends it only in a named POST multipart form", async () => {
    const page = await browser.newPage();
    try {
      await page.setContent(`
        <form method="post" enctype="multipart/form-data"><label>Resume<input id="a" name="resume" type="file"></label></form>
        <form method="get" enctype="multipart/form-data"><label>Resume<input id="b" name="resume" type="file"></label></form>
        <form method="post"><label>Resume<input id="c" name="resume" type="file"></label></form>
        <form method="post" enctype="multipart/form-data"><label>Resume<input id="d" type="file"></label></form>
        <label>Resume<input id="e" name="resume" type="file"></label>`);
      for (const id of ["a", "b", "c", "d", "e"])
        await page.locator(`#${id}`).setInputFiles({
          name: "synthetic.pdf",
          mimeType: "application/pdf",
          buffer: Buffer.from("synthetic"),
        });
      const raw = await readRawApplyPage(page);
      const sends = Object.fromEntries(
        raw.controls
          .filter((control) => control.inputType === "file")
          .map((control) => [control.id, control.upload?.formSubmits === true]),
      );
      expect(sends).toEqual({
        a: true,
        b: false,
        c: false,
        d: false,
        e: false,
      });
      expect(
        raw.controls.find((control) => control.id === "a")?.upload,
      ).toMatchObject({ fileName: "synthetic.pdf", fileSize: 9 });
    } finally {
      await page.close();
    }
  });

  test("a detached native read retains a checked challenge and never reads password or one-time-code values", async () => {
    const page = await browser.newPage();
    try {
      await page.setContent(`<label>Password <input type="password" value="synthetic-secret"></label>
        <label>Verification code <input autocomplete="one-time-code" value="123456"></label>
        <label><input type="checkbox" checked>I am not a robot</label>
        <p role="alert" hidden>Please verify you are human</p><p role="alert">Visible error</p>`);
      const source = `(${collectApplyDocumentSnapshot.toString()})(Array.from(document.querySelectorAll(${JSON.stringify(Object.values(APPLY_PAGE_SELECTORS).join(", "))})),${JSON.stringify(APPLY_PAGE_SELECTORS)},true)`;
      const native =
        await page.evaluate<ReturnType<typeof collectApplyDocumentSnapshot>>(
          source,
        );
      const automated = await readRawApplyPage(page);
      expect(
        native.controls.map((control, index) => ({
          ...control,
          ref: `c${index}`,
          // Only the automated reader binds event counters to live nodes.
          interaction: { editRevision: 0, focused: false },
          scopeKey: undefined,
        })),
      ).toEqual(
        automated.controls.map((control, index) => ({
          ...control,
          scopeKey: undefined,
          ...(index < 2 ? { value: "" } : {}),
        })),
      );
      expect(
        native.controls.map((control: { value: string }) => control.value),
      ).toEqual(["", "", "on"]);
      expect(native.controls[2]!.checked).toBe(true);
      expect(native.validationErrors).toEqual(["Visible error"]);
      expect(automated.validationErrors).toEqual(["Visible error"]);
      expect(JSON.stringify(native)).not.toContain("synthetic-secret");
      expect(JSON.stringify(native)).not.toContain("123456");
    } finally {
      await page.close();
    }
  });

  test("clipped picker announcements do not enter page instructions; hidden errors and field descriptions do", async () => {
    const page = await browser.newPage();
    try {
      await page.setContent(`<style>.sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0)}</style>
        <label for="email" id="email-label" class="sr-only">Application email *</label>
        <input id="email" aria-describedby="email-help" aria-errormessage="email-error" aria-invalid="true" required>
        <span id="email-help" role="status" aria-live="polite" class="sr-only">3 results available. Use your application email.</span>
        <span id="email-error" role="status" aria-live="polite" class="sr-only">2 results available. Email is invalid.</span>
        <label for="region">Region</label><input id="region" role="combobox" aria-describedby="navigation">
        <span id="navigation" role="status" aria-live="polite" class="sr-only">7 results available. Use Up and Down to choose options.</span>
        <span role="status" class="sr-only">Option Germany selected. Press Enter to select.</span>
        <span aria-live="polite">9 results available. This status is visible.</span>
        <span role="alert" class="sr-only">11 results available. The request was refused.</span>
        <span aria-live="assertive" class="sr-only">13 results available. Please check your application.</span>
        <span aria-live="polite" class="sr-only">15 results available. Upload failed.</span>
        <span aria-live="polite" class="sr-only">An unrecognized instruction must remain readable.</span>
        <span aria-live="polite" class="sr-only">17 results available. You agree to overseas data processing.</span>`);
      const raw = await readRawApplyPage(page);
      expect(raw.bodyText).not.toMatch(/\b7 results available\b/u);
      expect(raw.bodyText).not.toContain("Option Germany selected");
      for (const kept of [
        "Application email *",
        "3 results available",
        "2 results available",
        "9 results available",
        "11 results available",
        "13 results available",
        "15 results available",
        "An unrecognized instruction",
        "You agree to overseas data processing",
      ])
        expect(raw.bodyText).toContain(kept);
      expect(raw.controls[0]).toMatchObject({
        label: "Application email *",
        required: true,
      });
      expect(raw.controls[0]?.hint).toContain("Use your application email");
      expect(raw.controls[1]?.hint).toContain("7 results available");
      expect(raw.validationErrors).toEqual(
        expect.arrayContaining([
          "11 results available. The request was refused.",
          "13 results available. Please check your application.",
        ]),
      );
      const source = `(${collectApplyDocumentSnapshot.toString()})(Array.from(document.querySelectorAll(${JSON.stringify(Object.values(APPLY_PAGE_SELECTORS).join(", "))})),${JSON.stringify(APPLY_PAGE_SELECTORS)},true)`;
      const native =
        await page.evaluate<ReturnType<typeof collectApplyDocumentSnapshot>>(
          source,
        );
      expect(native.bodyText).toBe(raw.bodyText);
    } finally {
      await page.close();
    }
  });

  test.each([
    [
      "a button the clickable selector also matches",
      `<form><label>Name <input name="name"></label><button type="submit" onclick="void 0" data-testid="apply">Apply</button></form>`,
    ],
    [
      "a label span inside the button",
      `<form><label>Name <input name="name"></label><button type="submit"><span data-testid="apply-label">Apply</span></button></form>`,
    ],
    [
      "a form inside a shadow root",
      `<role-form></role-form><script>customElements.define("role-form", class extends HTMLElement { connectedCallback() { this.attachShadow({ mode: "open" }).innerHTML = '<form><label>Name <input name="name"></label><button type="submit"><span data-testid="apply-label">Apply</span></button></form>'; } });</script>`,
    ],
    [
      "a form inside a frame",
      `<iframe srcdoc='<form><label>Name <input name="name"></label><button type="submit"><span data-testid="apply-label">Apply</span></button></form>'></iframe>`,
    ],
  ])(
    "a submit button has one ref, with its form's action: %s",
    async (_case, html) => {
      const page = await browser.newPage();
      try {
        await page.setContent(html);
        await page.waitForTimeout(200);
        const read = await readRawApplyPage(page);
        expect(
          read.clickables.filter((entry) => /apply/iu.test(entry.label)),
        ).toEqual([]);
        expect(
          read.actions.filter((action) => action.label === "Apply"),
        ).toEqual([
          expect.objectContaining({ submitsForm: true, formMethod: "GET" }),
        ]);
      } finally {
        await page.close();
      }
    },
  );

  test("the detached read gives a button and what it holds one ref too", async () => {
    const page = await browser.newPage();
    try {
      await page.setContent(
        `<form><label>Name <input name="name"></label><button type="submit" onclick="void 0"><span data-testid="apply-label">Apply</span></button><button type="button">Clear</button></form>`,
      );
      const source = `(${collectApplyDocumentSnapshot.toString()})(Array.from(document.querySelectorAll(${JSON.stringify(Object.values(APPLY_PAGE_SELECTORS).join(", "))})),${JSON.stringify(APPLY_PAGE_SELECTORS)},true)`;
      const native =
        await page.evaluate<ReturnType<typeof collectApplyDocumentSnapshot>>(
          source,
        );
      expect(
        native.clickables.filter((entry: { label: string }) =>
          /apply/iu.test(entry.label),
        ),
      ).toEqual([]);
      expect(
        native.actions.map(
          (action: { label: string; submitsForm?: boolean }) => [
            action.label,
            action.submitsForm,
          ],
        ),
      ).toEqual([
        ["Apply", true],
        ["Clear", false],
      ]);
    } finally {
      await page.close();
    }
  });

  test("a custom checkbox reads its state, never its icons' fallback text", async () => {
    // Workable's consent box: a div with the checkbox role around a hidden
    // native input and three icons, each with an SVG fallback in its desc.
    const page = await browser.newPage();
    try {
      await page.setContent(
        `<label data-ui="gdpr"><div role="checkbox" aria-checked="true" aria-labelledby="consent-label" tabindex="0"><input tabindex="-1" aria-hidden="true" type="checkbox" name="gdpr" checked style="position:absolute;opacity:0">ICON ICON ICON</div><span id="consent-label"><span>I have read and accept the Privacy Notice.</span></span></label>`.replace(
          /ICON/g,
          '<svg aria-hidden="true" viewBox="0 0 14 14" width="16" height="16"><desc aria-hidden="true"><p>SVGs not supported by this browser.</p></desc><g><path d="M1 1h12v12H1z"></path></g></svg>',
        ),
      );
      const source = `(${collectApplyDocumentSnapshot.toString()})(Array.from(document.querySelectorAll(${JSON.stringify(Object.values(APPLY_PAGE_SELECTORS).join(", "))})),${JSON.stringify(APPLY_PAGE_SELECTORS)},true)`;
      const native =
        await page.evaluate<ReturnType<typeof collectApplyDocumentSnapshot>>(
          source,
        );
      const automated = await readRawApplyPage(page);
      for (const read of [native.controls, automated.controls]) {
        const box = read.find(
          (control: { role: string }) => control.role === "checkbox",
        )!;
        expect(box).toMatchObject({ checked: true, value: "" });
        expect(read.find((control) => control.name === "gdpr")?.visible).toBe(
          false,
        );
        expect(JSON.stringify(read)).not.toContain("SVGs not supported");
      }
    } finally {
      await page.close();
    }
  });

  test("controls keep their own labels and expose a native checkbox drawn by its label", async () => {
    const page = await browser.newPage();
    try {
      await page.setContent(`<form>
        <div><input id="email" type="email" placeholder="Email"></div>
        <div><input id="password" type="password" placeholder="Contraseña"></div>
        <label><input type="checkbox">Recordar sesión</label>
      </form>
      <form>
        <div><select id="region" title="Provincia"><option value="">Seleccione</option><option>Madrid</option></select></div>
        <input type="checkbox" id="privacy" aria-hidden="true" style="position: absolute; opacity: 0; width: 0; height: 0">
        <label for="privacy"><span aria-hidden="true">□</span> Acepto la política de privacidad</label>
        <div hidden><input type="checkbox" id="concealed"><label for="concealed">Concealed</label></div>
      </form>`);
      const read = await readRawApplyPage(page);
      const byId = (id: string) =>
        read.controls.find((control) => control.id === id)!;
      expect([
        byId("email").label,
        byId("password").label,
        byId("region").label,
      ]).toEqual(["Email", "Contraseña", "Provincia"]);
      expect(byId("privacy")).toMatchObject({
        label: "Acepto la política de privacidad",
        visible: true,
        visibility: { inViewport: true, zeroSize: false, cssHidden: false },
      });
      expect(byId("concealed").visible).toBe(false);
      const result = await createPlaywrightApplyPageMechanics(page).setToggle(
        byId("privacy").ref!,
        true,
      );
      expect(result.ok).toBe(true);
      expect(await page.locator("#privacy").isChecked()).toBe(true);
    } finally {
      await page.close();
    }
  });

  test("a picker popup marks background radios hidden without losing their question", async () => {
    const page = await browser.newPage();
    try {
      await page.setContent(`
        <form id="application">
          <div>
            <div>How did you hear about this role?</div>
            <div>
              <label><input type="radio" name="source" value="board" checked>Job board</label>
              <label><input type="radio" name="source" value="referral">Referral</label>
            </div>
          </div>
        </form>
        <div id="picker" role="listbox" hidden><div role="option">Kosovo</div></div>
      `);
      const selected = async () =>
        (await readRawApplyPage(page)).controls.find(
          (control) => control.checked,
        );
      const question = "How did you hear about this role?";
      expect(await selected()).toMatchObject({
        groupLabel: question,
        visible: true,
      });
      await page
        .locator("#application")
        .evaluate((form) => form.setAttribute("aria-hidden", "true"));
      await page
        .locator("#picker")
        .evaluate((picker) => picker.removeAttribute("hidden"));
      expect(await selected()).toMatchObject({
        label: "Job board",
        groupLabel: question,
        visible: false,
        visibility: { ariaHidden: true, cssHidden: false },
      });
    } finally {
      await page.close();
    }
  });

  test("separate dropdown labels keep their common question in a plain form row", async () => {
    const page = await browser.newPage();
    try {
      await page.setContent(`<form>
        <div>
          <label>Fecha de nacimiento (DD/MM/AAAA)</label>
          <div>
            <select id="day" aria-label="Día"><option value="">Día</option><option>7</option></select>
            <select id="month" aria-label="Mes"><option value="">Mes</option><option>Octubre</option></select>
            <select id="year" aria-label="Año"><option value="">Año</option><option>2000</option></select>
          </div>
        </div>
        <label for="postal">Código postal</label><input id="postal">
      </form>`);
      const read = await readRawApplyPage(page);
      expect(
        read.controls.map(({ label, groupLabel }) => [label, groupLabel]),
      ).toEqual([
        ["Día", "Fecha de nacimiento (DD/MM/AAAA)"],
        ["Mes", "Fecha de nacimiento (DD/MM/AAAA)"],
        ["Año", "Fecha de nacimiento (DD/MM/AAAA)"],
        ["Código postal", ""],
      ]);
    } finally {
      await page.close();
    }
  });

  test("date fields keep their own captions in repeating work history rows", async () => {
    const page = await browser.newPage();
    try {
      const rows = [1, 2].map(
        (index) => `<div>
        <label>Company</label><input name="company-${index}">
        <select name="start-month-${index}"><option value="">Start Month</option><option>January</option></select>
        <input name="start-year-${index}" placeholder="Start Year">
        <select name="end-month-${index}" aria-label="End Month"><option>December</option></select>
        <label for="end-year-${index}">End Year</label><input id="end-year-${index}">
      </div>`,
      );
      await page.setContent(
        `<form><h2>Work experience</h2>${rows.join("")}</form>`,
      );
      const raw = await readRawApplyPage(page);
      expect(
        raw.controls.map(({ label, groupLabel }) => [label, groupLabel]),
      ).toEqual(
        [
          "Company",
          "Start Month",
          "Start Year",
          "End Month",
          "End Year",
          "Company",
          "Start Month",
          "Start Year",
          "End Month",
          "End Year",
        ].map((label) => [label, ""]),
      );
    } finally {
      await page.close();
    }
  });

  test("reads captions outside date-picker input wrappers on parsed work history", async () => {
    const page = await browser.newPage();
    try {
      const date = (label: string, value: string) => `
        <div class="datepicker">
          <span class="datepicker__caption">${label}</span>
          <div class="datepicker__input"><input value="${value}"></div>
        </div>`;
      const rows = Array.from(
        { length: 7 },
        (_, index) => `<div>
          <label>Company<input value="Employer ${index}"></label>
          <label>Title<input value="Engineer"></label>
          <label>Summary<textarea>Worked on the service.</textarea></label>
          ${date("Start date", "2023-07-01")}
          ${date("End date", "2025-12-01")}
        </div>`,
      );
      await page.setContent(
        `<form><h2>Work History</h2>${rows.join("")}</form>`,
      );
      const raw = await readRawApplyPage(page);
      const observed = buildApplyFormObservation(raw, new Date().toISOString());
      expect(
        observed.controls
          .filter((control) => control.kind === "date")
          .map((control) => control.label),
      ).toEqual(
        Array.from({ length: 7 }, () => ["Start date", "End date"]).flat(),
      );
    } finally {
      await page.close();
    }
  });

  test("keeps the rendered filename separate from adjacent upload guidance", async () => {
    const page = await browser.newPage();
    try {
      await page.setContent(`<form><div>
        <input type="file" hidden>
        <span>candidate-resume.pdf</span><span>A resume is required</span><span>The file attachment is limited to 50MB</span>
      </div></form>`);
      const raw = await readRawApplyPage(page);
      expect(raw.controls[0]?.upload?.nearby).toBe(
        "candidate-resume.pdf A resume is required The file attachment is limited to 50MB",
      );
    } finally {
      await page.close();
    }
  });

  test("full text and link reads retain the tail of a long listing page", async () => {
    const page = await browser.newPage();
    try {
      await page.setContent(
        `<body>${"<p>Visible listing text</p>".repeat(3000)}${Array.from({ length: 405 }, (_, index) => `<a href="https://example.test/${index}">Link ${index}</a>`).join("")}<p>Last vacancy</p></body>`,
      );
      const mechanics = createPlaywrightApplyPageMechanics(page);
      expect(await mechanics.readText()).toContain("Last vacancy");
      const raw = await mechanics.readPage();
      expect(raw.links).toHaveLength(405);
      expect(raw.links.at(-1)?.href).toBe("https://example.test/404");
      expect(await mechanics.readLinkedText?.()).toContain(
        "Link 404 → https://example.test/404",
      );
    } finally {
      await page.close();
    }
  });

  test("keeps repeated labels, their URLs and adjacent status text inside separate page items", async () => {
    const page = await browser.newPage();
    try {
      await page.setContent(
        `<article><p>First employer</p><h2><a href="https://example.test/one">Engineer</a></h2><p>Closed</p></article><article><p>Second employer</p><h2><a href="https://example.test/two">Engineer</a></h2><p>Open</p></article><p hidden>Hidden employer</p><script>const secretText='Not page evidence';</script>`,
      );
      const text =
        await createPlaywrightApplyPageMechanics(page).readLinkedText?.();
      expect(text).toContain(
        "First employer\nEngineer → https://example.test/one\nClosed\n[End page item 1]",
      );
      expect(text).toContain(
        "[Page item 2]\nSecond employer\nEngineer → https://example.test/two\nOpen",
      );
      expect(text).not.toContain("Hidden employer");
      expect(text).not.toContain("Not page evidence");
    } finally {
      await page.close();
    }
  });

  test("keeps the outer step legend on a nested skills group", async () => {
    const page = await browser.newPage();
    try {
      await page.setContent(`
        <form><fieldset><legend>Step 3 of 6: Skills</legend>
          <label>Email <input type="email" name="email"></label>
          <fieldset><legend>Select your skills</legend>
            <label><input type="checkbox" name="skills" value="Analysis">Analysis</label>
            <label><input type="checkbox" name="skills" value="Coordination">Coordination</label>
          </fieldset>
        </fieldset></form>
      `);
      const observation = await readRawApplyPage(page);
      expect(
        observation.controls
          .filter((control) => control.name === "skills")
          .map((control) => control.groupLabel),
      ).toEqual([
        "Step 3 of 6: Skills — Select your skills",
        "Step 3 of 6: Skills — Select your skills",
      ]);
      expect(
        observation.controls.find((control) => control.name === "email")
          ?.groupLabel,
      ).toBe("Step 3 of 6: Skills");
    } finally {
      await page.close();
    }
  });

  test("reads the upload format and numeric/month constraints from the actual inputs", async () => {
    const page = await browser.newPage();
    try {
      await page.setContent(
        '<form><label>Resume<input type="file" accept=".txt,.pdf"></label><label>Experience<input type="number" min="0" max="50" step="1"></label><label>From<input type="month" min="2000-01" max="2026-10"></label></form>',
      );
      const raw = await readRawApplyPage(page);
      expect(raw.controls[0]).toMatchObject({ accept: ".txt,.pdf" });
      expect(raw.controls[1]).toMatchObject({
        inputType: "number",
        min: "0",
        max: "50",
        step: "1",
      });
      expect(raw.controls[2]).toMatchObject({
        inputType: "month",
        min: "2000-01",
        max: "2026-10",
      });
    } finally {
      await page.close();
    }
  });

  test("reads what each file field itself shows, not the help text or another field beside it", async () => {
    const page = await browser.newPage();
    try {
      await page.setContent(`<form>
        <label>Name <input name="name"></label>
        <div class="upload"><p>Resume</p><button type="button">Attach</button>
          <input id="resume" type="file" aria-describedby="resume-error" style="position:absolute;width:1px;height:1px;opacity:0">
          <span>Taylor-Resume.pdf</span></div>
        <p id="resume-error">Upload rejected by server</p>
        <p><label>Cover letter <input id="letter" type="file"></label></p>
        <p id="stale" hidden>Upload failed</p>
        <p>Trouble uploading? Upload error help</p>
      </form>`);
      const source = `(${collectApplyDocumentSnapshot.toString()})(Array.from(document.querySelectorAll(${JSON.stringify(Object.values(APPLY_PAGE_SELECTORS).join(", "))})),${JSON.stringify(APPLY_PAGE_SELECTORS)},true)`;
      const native =
        await page.evaluate<ReturnType<typeof collectApplyDocumentSnapshot>>(
          source,
        );
      const automated = await readRawApplyPage(page);
      for (const controls of [native.controls, automated.controls]) {
        expect(
          controls.find((control) => control.id === "resume")?.upload,
        ).toEqual({
          ariaInvalid: false,
          described: "Upload rejected by server",
          nearby: "Resume\nAttach\nTaylor-Resume.pdf",
          shown: false,
          inputFiles: [],
        });
        expect(
          controls.find((control) => control.id === "letter")?.upload,
        ).toEqual({
          described: "",
          nearby: "Cover letter",
          shown: true,
          ariaInvalid: false,
          inputFiles: [],
        });
        expect(
          controls.find((control) => control.id === "")?.upload,
        ).toBeUndefined();
      }
    } finally {
      await page.close();
    }
  });

  test("a file on a disabled wizard step stays disabled even when the input has no disabled attribute", async () => {
    const page = await browser.newPage();
    try {
      await page.setContent(
        '<fieldset disabled hidden><input type="file" required></fieldset><button>Send application</button>',
      );
      const raw = await readRawApplyPage(page);
      expect(raw.controls[0]).toMatchObject({ disabled: true, visible: false });
    } finally {
      await page.close();
    }
  });

  test("a widget response textarea is reported as hidden and its token stays on the page", async () => {
    const page = await browser.newPage();
    try {
      await page.setContent(`
        <textarea aria-label="Cover letter">Hello</textarea>
        <textarea name="g-recaptcha-response" style="position:absolute; left:-9999px">synthetic-token</textarea>
      `);
      const raw = await readRawApplyPage(page);
      expect(raw.controls).toMatchObject([
        { label: "Cover letter", visible: true, value: "Hello" },
        {
          name: "g-recaptcha-response",
          label: "Site verification response",
          visible: false,
          value: "",
        },
      ]);
      expect(
        await page.locator('[name="g-recaptcha-response"]').inputValue(),
      ).toBe("synthetic-token");
    } finally {
      await page.close();
    }
  });

  afterAll(async () => {
    await browser?.close();
  });

  test("keeps nested choices and entered answers out of question labels in pages and frames", async () => {
    const page = await browser.newPage();
    const form = `
      <label><span>Preferred interview session</span>
        <select id="session" required><option value="">Choose a session</option><option>Thursday</option><option>Friday</option><option disabled>Unavailable</option><optgroup label="Past" disabled><option>Yesterday</option></optgroup></select>
      </label>
      <label id="note-label">Additional information <textarea id="note" aria-labelledby="note-label">A previous answer</textarea></label>
      <label><input id="updates" type="checkbox">Email me updates</label>
    `;
    await page.setContent(form + '<iframe id="embedded"></iframe>');
    const frame = page.locator("#embedded").contentFrame();
    await frame.locator("body").evaluate((body, html) => {
      body.innerHTML = html;
    }, form);

    const observation = await readRawApplyPage(page);
    const sessions = observation.controls.filter(
      (control) => control.id === "session",
    );
    expect(sessions).toHaveLength(2);
    for (const control of sessions) {
      expect(control.label).toBe("Preferred interview session");
      expect(control.options).toEqual(["Thursday", "Friday"]);
    }
    for (const control of observation.controls.filter(
      (item) => item.id === "note",
    )) {
      expect(control.label).toBe("Additional information");
      expect(control.value).toBe("A previous answer");
    }
    for (const control of observation.controls.filter(
      (item) => item.id === "updates",
    )) {
      expect(control.label).toBe("Email me updates");
    }
    await page.close();
  });

  test("GitHub replay: each field keeps the help text beside it, in pages and frames", async () => {
    const page = await browser.newPage();
    await page.setContent(
      `${githubReplay.linearPage}<iframe id="embedded"></iframe>`,
    );
    await page
      .locator("#embedded")
      .contentFrame()
      .locator("body")
      .evaluate((body, html) => {
        body.innerHTML = html;
      }, githubReplay.linearPage);
    const observation = await readRawApplyPage(page);
    const github = observation.controls.filter((item) => item.id === "gh");
    const linkedin = observation.controls.filter((item) => item.id === "li");
    expect(github).toHaveLength(2);
    expect(linkedin).toHaveLength(2);
    for (const control of github)
      expect(control.hint).toBe(githubReplay.fields[4]!.hint);
    for (const control of linkedin)
      expect(control.hint).toBe(
        "Please provide the link to your LinkedIn profile.",
      );
    await page.close();
  });

  test.each(menuReplay.cases)(
    "question-owned choices: $name",
    async (entry) => {
      const page = await browser.newPage();
      try {
        await page.setContent(`<label for="country">Country of residence</label><input id="country" role="combobox" aria-expanded="false" aria-controls="shared" readonly>
      <label for="restrictions">${menuReplay.restrictionPrompt}</label><input id="restrictions" role="combobox" aria-expanded="false" aria-controls="shared" readonly>
      <label for="previous">${menuReplay.previousEmploymentPrompt}</label><input id="previous" role="combobox" aria-expanded="false" aria-controls="shared" readonly>
      <div id="shared" role="listbox" hidden></div><script>
      const data=${JSON.stringify({ entry, countries: menuReplay.countryOptions, restrictions: menuReplay.restrictionOptions, previous: menuReplay.previousEmploymentOptions })};
      const menu=document.getElementById('shared');
      for(const id of ['country','restrictions','previous']) { const input=document.getElementById(id);
        input.onclick=()=>{input.setAttribute('aria-controls','shared');input.setAttribute('aria-expanded','true');menu.hidden=false;
          if(id!=='country' && !data.entry.settles) return;
          setTimeout(()=>{menu.innerHTML=(id==='country'?data.countries:data[id]).map(x=>'<div role="option">'+x+'</div>').join('');},data.entry.delayMs);
        };
      }
      document.addEventListener('keydown',event=>{if(event.key==='Escape'){document.querySelectorAll('input[aria-expanded=true]').forEach(x=>{x.setAttribute('aria-expanded','false');if(data.entry.releaseOwner)x.removeAttribute('aria-controls');});menu.hidden=true;}});
      </script>`);
        const initial = await readRawApplyPage(page);
        expect(
          initial.controls.every((control) => control.options.length === 0),
        ).toBe(true);
        await page.locator("#country").click();
        await page
          .getByRole("option", { name: "Afghanistan", exact: true })
          .waitFor();
        for (let read = 0; read < 2; read++) {
          const snapshot = await readRawApplyPage(page);
          expect(
            snapshot.controls.find((control) => control.id === "country")
              ?.options,
          ).toEqual(menuReplay.countryOptions);
          expect(
            snapshot.controls.find((control) => control.id === "restrictions")
              ?.options,
          ).toEqual([]);
          expect(
            snapshot.controls.find((control) => control.id === "previous")
              ?.options,
          ).toEqual([]);
          expect(snapshot.controls.every((control) => !control.value)).toBe(
            true,
          );
        }
      } finally {
        await page.close();
      }
    },
  );

  test("two lists with the same question keep separate choices on another read", async () => {
    const page = await browser.newPage();
    try {
      await page.setContent(`<label for="one">Country</label><input id="one" role="combobox" aria-controls="one-list" aria-expanded="false" readonly>
        <label for="two">Country</label><input id="two" role="combobox" aria-controls="two-list" aria-expanded="false" readonly>
        <div id="one-list" role="listbox" hidden></div><div id="two-list" role="listbox" hidden></div>
        <script>
          const choices={one:['Germany','France'],two:['United Kingdom','Ireland']};
          for (const id of Object.keys(choices)) document.getElementById(id).onclick=()=>{
            document.getElementById(id).setAttribute('aria-expanded','true');
            const menu=document.getElementById(id+'-list');menu.hidden=false;
            menu.innerHTML=choices[id].map(label=>'<div role="option">'+label+'</div>').join('');
          };
          document.addEventListener('keydown',event=>{if(event.key==='Escape'){
            document.querySelectorAll('input').forEach(input=>input.setAttribute('aria-expanded','false'));
            document.querySelectorAll('[role="listbox"]').forEach(menu=>menu.hidden=true);
          }});
        </script>`);
      await page.locator("#one").click();
      await page.locator("#two").click();
      for (let read = 0; read < 2; read++) {
        const controls = (await readRawApplyPage(page)).controls;
        expect(
          controls.find((control) => control.id === "one")?.options,
        ).toEqual(["Germany", "France"]);
        expect(
          controls.find((control) => control.id === "two")?.options,
        ).toEqual(["United Kingdom", "Ireland"]);
      }
    } finally {
      await page.close();
    }
  });

  test("a form's long choice list is preserved in order", async () => {
    const page = await browser.newPage();
    const options = Array.from(
      { length: menuReplay.longListSize },
      (_, index) => `Option ${String(index + 1).padStart(3, "0")}`,
    );
    try {
      await page.setContent(`<label for="choices">Choose a region</label><input id="choices" role="combobox" aria-expanded="false" aria-controls="choice-list" readonly><div id="choice-list" role="listbox" hidden></div><script>
        const input=document.getElementById('choices'), list=document.getElementById('choice-list');
        input.onclick=()=>{input.setAttribute('aria-expanded','true');list.hidden=false;list.innerHTML=${JSON.stringify(options)}.map(x=>'<div role="option">'+x+'</div>').join('');};
        document.addEventListener('keydown',event=>{if(event.key==='Escape'){input.setAttribute('aria-expanded','false');list.hidden=true;}});
      </script>`);
      await page.locator("#choices").click();
      const raw = await readRawApplyPage(page);
      expect(
        raw.controls.find((control) => control.id === "choices")?.options,
      ).toEqual(options);
      expect(raw.clickables.filter((entry) => entry.role === "option")).toEqual(
        [],
      );
      expect(raw.bodyText).not.toContain(options.at(-1)!);
    } finally {
      await page.close();
    }
  });

  test("each control gets its own choices, and keeps them on a second read", async () => {
    const page = await browser.newPage();
    await page.setContent(PAGE);

    const closed = await readRawApplyPage(page);
    expect(
      closed.controls.every((control) => control.options.length === 0),
    ).toBe(true);
    await page.locator("#agreements").click();
    await page.locator("#country").click();
    const first = await readRawApplyPage(page);
    const agreements = first.controls.find(
      (control) => control.id === "agreements",
    );
    const country = first.controls.find((control) => control.id === "country");

    expect(agreements?.options).toEqual(["Yes", "No"]);
    expect(country?.options).toEqual(["Afghanistan", "Albania", "Algeria"]);

    // A form is read again after every field is filled in; the same choices
    // come back without opening anything a second time.
    const second = await readRawApplyPage(page);
    expect(
      second.controls.find((control) => control.id === "agreements")?.options,
    ).toEqual(["Yes", "No"]);
    expect(
      second.controls.find((control) => control.id === "country")?.options,
    ).toEqual(["Afghanistan", "Albania", "Algeria"]);

    await page.close();
  }, 60_000);

  test("keeps person-completed fields when asked to navigate to the exact current URL", async () => {
    const page = await browser.newPage();
    await page.route("https://jobs.example.test/**", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: '<input id="person-step" value=""><p>Application</p>',
      }),
    );
    await page.goto("https://jobs.example.test/apply/1?stage=review#human");
    await page.locator("#person-step").fill("completed by person");
    const goto = vi.spyOn(page, "goto");
    const mechanics = createPlaywrightApplyPageMechanics(page);

    await expect(
      mechanics.navigate(
        "https://jobs.example.test/apply/1?stage=review#human",
      ),
    ).resolves.toEqual({
      ok: true,
      url: "https://jobs.example.test/apply/1?stage=review#human",
    });
    expect(goto).not.toHaveBeenCalled();
    expect(await page.locator("#person-step").inputValue()).toBe(
      "completed by person",
    );

    await mechanics.navigate(
      "https://jobs.example.test/apply/1?stage=questions#agent",
    );
    expect(goto).toHaveBeenCalledTimes(1);
    await page.close();
  }, 60_000);

  test("a fresh read of the same address sees a late receipt without repeating a POST", async () => {
    const page = await browser.newPage();
    const methods: string[] = [];
    try {
      await page.route("https://jobs.example.test/**", (route) => {
        const method = route.request().method();
        methods.push(method);
        return route.fulfill({
          contentType: "text/html",
          body: method === "POST" ? "Not available yet" : "Application received",
        });
      });
      const url = "https://jobs.example.test/status";
      await page.setContent(`<form method="post" action="${url}"><button>Send</button></form>`);
      await Promise.all([page.waitForURL(url), page.locator("button").click()]);
      const mechanics = createPlaywrightApplyPageMechanics(page);
      expect(await page.locator("body").innerText()).toBe("Not available yet");
      await mechanics.navigate(url);
      expect(methods).toEqual(["POST"]);
      expect(await mechanics.navigate(url, { fresh: true })).toMatchObject({ok:true});
      expect(await page.locator("body").innerText()).toBe("Application received");
      expect(methods).toEqual(["POST", "GET"]);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("reads a progress bar and notices a marker added after an earlier read", async () => {
    const page = await browser.newPage();
    try {
      await page.setContent("<p>Application form</p>");
      expect((await readRawApplyPage(page)).stepLabel).toBeNull();
      await page.setContent('<div role="progressbar">Page 2 of 3</div>');
      expect((await readRawApplyPage(page)).stepLabel).toBe("Page 2 of 3");
    } finally {
      await page.close();
    }
  });

  test("reads the current step from an accessible step list", async () => {
    const page = await browser.newPage();
    await page.setContent(`
      <ol aria-label="Application steps">
        <li>My Information</li>
        <li>My Experience</li>
        <li>Application Questions</li>
        <li aria-current="step">Review</li>
      </ol>
      <button type="button">Save and continue</button>
      <button type="submit">Submit</button>
    `);

    const observation = await readRawApplyPage(page);

    expect(observation.stepLabel).toBe("Step 4 of 4: Review");
    await page.close();
  });

  test("keeps hidden future steps in the total when the marker is nested", async () => {
    const page = await browser.newPage();
    await page.setContent(`
      <ol aria-label="Application steps">
        <li>My Information</li>
        <li><a aria-current="step">My Experience</a></li>
        <li>Application Questions</li>
        <li hidden>Review</li>
      </ol>
      <button type="button">Save and continue</button>
      <button type="submit">Submit</button>
    `);

    const observation = await readRawApplyPage(page);

    expect(observation.stepLabel).toBe("Step 2 of 4: My Experience");
    await page.close();
  });

  test("does not treat a closed prepared page as reusable", async () => {
    const page = await browser.newPage();
    await page.goto("https://example.com/apply/closed");
    const mechanics = createPlaywrightApplyPageMechanics(page);
    await page.close();

    await expect(
      mechanics.navigate("https://example.com/apply/closed"),
    ).resolves.toEqual({
      ok: false,
      error:
        "The prepared application page was closed. Prepare it again before continuing.",
    });
  }, 60_000);

  test("one task sees and closes only popups opened by its own page", async () => {
    const context = await browser.newContext();
    const taskPage = await context.newPage();
    const unrelatedTaskPage = await context.newPage();
    await unrelatedTaskPage.setContent("<title>Other task</title>");
    await taskPage.setContent(`
      <title>Current task</title>
      <button id="open">Apply</button>
      <script>
        document.getElementById("open").addEventListener("click", () => {
          const popup = window.open("about:blank", "_blank");
          if (popup) popup.document.title = "Current task popup";
        });
      </script>
    `);

    await taskPage.click("#open");
    await expect.poll(() => context.pages().length).toBe(3);

    const observation = await readRawApplyPage(taskPage);
    expect(observation.openedTabs).toHaveLength(1);
    expect(observation.openedTabs[0]?.title).toBe("Current task popup");

    const mechanics = createPlaywrightApplyPageMechanics(taskPage);
    const adoption = await mechanics.adoptOpenedTab!(0);
    expect(adoption).toEqual({
      ok: false,
      error: "That tab never loaded a web page.",
    });
    expect(unrelatedTaskPage.isClosed()).toBe(false);
    expect(await unrelatedTaskPage.title()).toBe("Other task");

    await context.close();
  }, 60_000);

  test("presses keyboard-only controls on the requested field", async () => {
    const page = await browser.newPage();
    await page.setContent(`
      <label for="city">Search mail</label>
      <input id="city" role="combobox" aria-expanded="false" />
      <p id="result">Waiting</p>
      <script>
        document.getElementById("city").addEventListener("keydown", (event) => {
          if (event.key === "Enter") {
            document.getElementById("result").textContent = "Accepted";
          }
        });
      </script>
    `);

    const mechanics = createPlaywrightApplyPageMechanics(page);
    const loadState = vi.spyOn(page.mainFrame(), "waitForLoadState");
    // A key in a field also reports what the field then holds.
    expect(await mechanics.pressKey("c0", "Enter")).toEqual({
      ok: true,
      observedValue: "Enter",
      controlState: { present: true, value: "" },
    });
    expect(await page.locator("#result").innerText()).toBe("Accepted");
    expect(loadState).not.toHaveBeenCalled();

    await page.close();
  });

  test("chooses the native country option inside a closed custom picker", async () => {
    const page = await browser.newPage();
    try {
      await page.setContent(`
        <label for="country">Calling code</label>
        <div id="wrapper" role="combobox" aria-expanded="false">
          <select id="country" style="opacity: 0">
            <option value="DE">Germany</option>
            <option value="XK">Kosovo</option>
          </select>
          <span>+49</span>
        </div>
        <input id="phone" type="tel" value="+49">
        <script>
          document.querySelector("#country").onchange = (event) => {
            const prefix = event.target.value === "XK" ? "+383" : "+49";
            document.querySelector("#wrapper span").textContent = prefix;
            document.querySelector("#phone").value = prefix;
          };
        </script>
      `);
      const result = await choosePageOption(
        page,
        page.locator("#wrapper"),
        "Kosovo",
      );
      expect(result).toMatchObject({ ok: true, observedValue: "Kosovo" });
      expect(await page.locator("#phone").inputValue()).toBe("+383");
      expect(await page.locator("#wrapper").getAttribute("aria-expanded")).toBe(
        "false",
      );
    } finally {
      await page.close();
    }
  });

  test("reads the selected native country and effective number after the phone widget redraws", async () => {
    const page = await browser.newPage();
    try {
      await page.setContent(`<form><div id="phone-widget">
        <select id="calling-code" autocomplete="tel-country-code">
          <option value="GB">United Kingdom (+44)</option><option value="XK">Kosovo (+383)</option>
        </select>
        <input type="tel" name="phone" value="+44">
      </div></form>
      <script>
        document.getElementById("calling-code").onchange = () => {
          const original = document.querySelector('[name=phone]');
          const redrawn = original.cloneNode();
          redrawn.id = 'new-phone';
          original.replaceWith(redrawn);
        };
      </script>`);
      await page.locator("#calling-code").selectOption("XK");
      const readPhone = async () => {
        const snapshot = await readRawApplyPage(page);
        return snapshot.controls.find((control) => control.id === "new-phone");
      };
      expect(await readPhone()).toMatchObject({
        nativePhoneCountry: { label: "Kosovo (+383)", value: "XK" },
        value: "+44",
      });
      await page.locator("#new-phone").fill("+38344123456");
      expect(await readPhone()).toMatchObject({
        nativePhoneCountry: { label: "Kosovo (+383)", value: "XK" },
        value: "+38344123456",
      });
    } finally {
      await page.close();
    }
  });

  test("reads untitled required consent, shortcut-free choices and a clean location label", async () => {
    const page = await browser.newPage();
    try {
      await page.setContent(`<form>
        <div role="group" aria-required="true">
          <label><input type="checkbox" id="consent">I accept the privacy policy.</label>
        </div>
        <fieldset><legend>When can you start?</legend>
          <label><input type="radio" name="start" value="immediately"><span>a</span><span>Immediately</span></label>
          <label><input type="radio" name="start" value="later"><span>b</span><span>Later</span></label>
        </fieldset>
        <div><label for="location">Current location <span role="status">No location found.</span><span aria-live="polite">Loading</span><span style="display:none">Hidden label</span></label><input id="location" role="combobox"></div>
      </form>`);
      const snapshot = await readRawApplyPage(page);
      expect(
        snapshot.controls.find(({ id }) => id === "consent"),
      ).toMatchObject({
        label: "I accept the privacy policy.",
        required: true,
      });
      expect(
        snapshot.controls
          .filter(({ name }) => name === "start")
          .map(({ label }) => label),
      ).toEqual(["Immediately", "Later"]);
      expect(snapshot.controls.find(({ id }) => id === "location")?.label).toBe(
        "Current location",
      );
    } finally {
      await page.close();
    }
  });

  test("strips nested shortcut badges from complete letter or digit sequences only", async () => {
    const page = await browser.newPage();
    try {
      await page.setContent(`<form>
        <fieldset><legend>When can you start?</legend>
          <label><input id="start-now" type="radio" value="aSofort"><div><div><div>a</div><span>Sofort</span><span aria-hidden="true"></span></div></div></label>
          <label><input id="start-later" type="radio"><div><div><div>b</div><span>Later</span></div></div></label>
        </fieldset>
        <fieldset><legend>Pick a location</legend>
          <label><input id="east" name="office" type="radio"><strong>1</strong><span>East</span></label>
          <label><input id="west" name="office" type="radio"><small>2</small><span>West</span></label>
        </fieldset>
        <fieldset><legend>How long will it take?</legend>
          <label><input id="weeks" name="duration" type="radio"><div><span>a</span><span>few weeks</span><small>at least</small></div></label>
          <label><input id="months" name="duration" type="radio"><div><span>a</span><span>few months</span></div></label>
        </fieldset>
        <fieldset><legend>How should we reach you?</legend>
          <label><input id="write" name="contact" type="radio"><div><kbd>W</kbd><span>Write</span></div></label>
          <label><input id="call" name="contact" type="radio" aria-keyshortcuts="C"><span>C</span><span>Call</span></label>
        </fieldset>
        <div role="radiogroup" aria-label="Delivery window">
          <label id="option-one"><input id="first-window" name="first-window" type="radio"><div><div>a</div><span>Morning</span></div></label>
          <label id="option-two"><input id="second-window" name="second-window" type="radio"><div><div>b</div><span>Evening</span></div></label>
        </div>
        <div role="radiogroup" aria-label="Work authorization">
          <button type="button" role="radio"><span>a</span><span>Citizen</span></button>
          <button type="button" role="radio"><span>b</span><span>Permanent residence</span></button>
          <button type="button" role="radio"><span>c</span><span>Existing permit</span></button>
          <button type="button" role="radio"><span>d</span><span>Ich benötige eine Arbeitserlaubnis</span><small>Ich bräuchte ein Unternehmen, das den Antrag unterstützt.</small></button>
        </div>
      </form>`);
      const snapshot = await readRawApplyPage(page);
      expect(snapshot.controls.map(({ label }) => label)).toEqual([
        "Sofort",
        "Later",
        "East",
        "West",
        "a few weeks at least",
        "a few months",
        "Write",
        "Call",
        "Morning",
        "Evening",
        "Citizen",
        "Permanent residence",
        "Existing permit",
        "Ich benötige eine Arbeitserlaubnis Ich bräuchte ein Unternehmen, das den Antrag unterstützt.",
      ]);
      expect(snapshot.controls[0]?.value).toBe("aSofort");
      expect(snapshot.controls[0]?.choiceGroupKey).toBe(
        snapshot.controls[1]?.choiceGroupKey,
      );
      expect(snapshot.controls[8]?.choiceGroupKey).toBe(
        snapshot.controls[9]?.choiceGroupKey,
      );
    } finally {
      await page.close();
    }
  });

  test("reads generated, sibling and ARIA required markers without borrowing from neighboring fields", async () => {
    const page = await browser.newPage();
    try {
      await page.setContent(`<style>
        .marked::after { content: "*"; }
        .leading::before { content: "* "; }
      </style><form>
        <div><label class="marked"><input id="consent" type="checkbox">I accept the terms.</label></div>
        <div><p class="marked">Do you speak French?</p><div>
          <label><input id="speak-yes" name="french" type="radio">Yes</label>
          <label><input id="speak-no" name="french" type="radio">No</label>
        </div></div>
        <div><label for="email">Email</label><span aria-hidden="true">*</span><input id="email" type="email"></div>
        <div><label for="phone">Phone <span aria-hidden="true">*</span></label><input id="phone" type="tel"></div>
        <div class="leading"><label for="portfolio">Portfolio</label><input id="portfolio"></div>
        <fieldset aria-required="true"><legend>Preferred hours</legend>
          <label><input id="morning" name="hours" type="radio">Morning</label>
          <label><input id="evening" name="hours" type="radio">Evening</label>
        </fieldset>
        <div role="radiogroup" aria-required="true" aria-label="Work location">
          <div id="office" tabindex="0" role="radio" aria-checked="false">Office</div>
          <div id="remote" tabindex="0" role="radio" aria-checked="false">Remote</div>
        </div>
        <fieldset><legend>Do you have a portfolio?</legend>
          <label><input id="portfolio-yes" name="have-portfolio" type="radio">Yes</label>
          <label><input id="portfolio-no" name="have-portfolio" type="radio">No</label>
        </fieldset>
        <div><label><input id="newsletter" type="checkbox">Send me updates.</label></div>
      </form>`);
      const snapshot = await readRawApplyPage(page);
      expect(
        snapshot.controls
          .filter(({ required }) => required)
          .map(({ id }) => id),
      ).toEqual([
        "consent",
        "speak-yes",
        "speak-no",
        "email",
        "phone",
        "portfolio",
        "morning",
        "evening",
        "office",
        "remote",
      ]);
      expect(
        snapshot.controls
          .filter(({ required }) => !required)
          .map(({ id }) => id),
      ).toEqual(["portfolio-yes", "portfolio-no", "newsletter"]);
    } finally {
      await page.close();
    }
  });

  test("does not use an OAuth promo or live status as a neighboring field’s question title", async () => {
    const page = await browser.newPage();
    try {
      await page.setContent(`<form>
        <section aria-labelledby="promo">
          <div id="promo">
            <h2>LinkedIn profile</h2>
            <button type="button">Apply with LinkedIn</button>
            <p>Authorize sharing of selected LinkedIn profile details to auto-complete this form.</p>
            <a href="/help">Learn more</a>
          </div>
          <div role="status">Loading profile</div>
          <div><label for="location">Current location</label><input id="location" role="combobox"></div>
          <div><label for="phone">Phone number</label><input id="phone" type="tel"></div>
        </section>
      </form>`);
      const { controls } = await readRawApplyPage(page);
      expect(controls.find(({ id }) => id === "location")).toMatchObject({
        label: "Current location",
        groupLabel: "",
        sectionPath: [],
      });
    } finally {
      await page.close();
    }
  });

  test("reads a question wrapped around an otherwise unlabelled select", async () => {
    const page = await browser.newPage();
    await page.setContent(`
      <li>
        <div>
          Are you currently authorized to work in this country?
          <div><select required><option>Select...</option><option>Yes</option><option>No</option></select></div>
        </div>
      </li>
    `);

    const observation = await readRawApplyPage(page);
    expect(observation.controls[0]?.label).toBe(
      "Are you currently authorized to work in this country?",
    );

    await page.close();
  });

  test("reports the actual resulting value when a controlled input clears it", async () => {
    const page = await browser.newPage();
    await page.setContent(`
      <label>Current location <input id="location" /></label>
      <script>
        document.getElementById("location").addEventListener("input", (event) => {
          event.target.value = "";
        });
      </script>
    `);

    const mechanics = createPlaywrightApplyPageMechanics(page);
    await expect(mechanics.fillText("c0", "Pristina")).resolves.toMatchObject({
      ok: true,
      observedValue: "",
    });

    await page.close();
  });

  test("generic clicks on visible toggle labels and controls execute directly", async () => {
    const page = await browser.newPage();
    await page.setContent(`
      <label for="consent">I consent to a background check</label>
      <input id="consent" type="checkbox" />
    `);
    const mechanics = createPlaywrightApplyPageMechanics(page);
    const observation = await readRawApplyPage(page);
    const label = observation.clickables.find(
      (item) => item.tagName === "label",
    );
    if (!label) throw new Error("Expected a clickable checkbox label");
    let expected = true;
    for (const ref of [`e${label.index}`, "c0"]) {
      const outcome = await mechanics.clickElement(ref);
      expect(outcome.ok).toBe(true);
      expect(await page.locator("#consent").isChecked()).toBe(expected);
      expected = !expected;
    }
    await expect(mechanics.setToggle("c0", true)).resolves.toMatchObject({
      ok: true,
    });
    expect(await page.locator("#consent").isChecked()).toBe(true);
    await page.close();
  });

  test("an option-button press never touches the form's own Submit", async () => {
    const page = await browser.newPage();
    try {
      await page.setContent(`
        <form onsubmit="event.preventDefault(); window.sent = true">
          <label class="_required_x question-title">Are you in an European time zone?</label>
          <div><button aria-pressed="false" data-option="yes">Yes</button>
            <button aria-pressed="false" data-option="no">No</button></div>
          <button>Submit Application</button>
        </form>
        <script>
          for (const option of document.querySelectorAll("[aria-pressed]"))
            option.addEventListener("click", () => option.setAttribute("aria-pressed", "true"));
        </script>
      `);
      const mechanics = createPlaywrightApplyPageMechanics(page);
      const { actions } = await readRawApplyPage(page);
      const ref = (label: string) => {
        const action = actions.find((entry) => entry.label === label)!;
        return action.ref ?? `a${action.index}`;
      };
      // A ref that went stale and now names Submit is refused untouched.
      expect(
        await mechanics.setToggle(ref("Submit Application"), true),
      ).toMatchObject({ ok: false });
      expect(
        await page
          .locator("button", { hasText: "Submit" })
          .getAttribute("type"),
      ).toBeNull();
      expect(await mechanics.setToggle(ref("Yes"), true)).toMatchObject({
        ok: true,
      });
      expect(await page.evaluate("window.sent")).toBeUndefined();
    } finally {
      await page.close();
    }
  });

  test("a bare picker is required when only its question's title says so", async () => {
    const page = await browser.newPage();
    try {
      // Ashby's location field: no required attribute, no id for its label.
      await page.setContent(`
        <div class="field-entry"><label class="_required_f7cvd_91 ashby-application-form-question-title" for="_systemfield_location">What country are you based in?</label>
          <div><input role="combobox" aria-autocomplete="list" placeholder="Start typing..."></div></div>
        <div class="field-entry"><label class="ashby-application-form-question-title" for="x">Twitter/X</label>
          <div><input id="x" type="text"></div></div>
        <div class="field-entry"><label>Pronouns *</label><div><input type="text"></div></div>
      `);
      const { controls } = await readRawApplyPage(page);
      expect(controls.map((control) => control.required)).toEqual([
        true,
        false,
        true,
      ]);
    } finally {
      await page.close();
    }
  });

  test("native activation cannot accept a disabled or rejected toggle", async () => {
    const page = await browser.newPage();
    try {
      for (const html of [
        '<fieldset disabled><input type="checkbox"></fieldset>',
        '<input type="checkbox" onclick="event.preventDefault()">',
      ]) {
        await page.setContent(html);
        const input = page.locator("input");
        const mechanics = createPlaywrightApplyPageMechanics({
          locator: () => ({ nth: () => input }),
          once: page.once.bind(page),
          isClosed: () => false,
        } as unknown as Parameters<
          typeof createPlaywrightApplyPageMechanics
        >[0]);
        expect(await mechanics.setToggle("c0", true)).toMatchObject({
          ok: false,
        });
        expect(await input.isChecked()).toBe(false);
      }
    } finally {
      await page.close();
    }
  });

  test("a native toggle uses its normal click and change events once", async () => {
    const page = await browser.newPage();
    try {
      await page.setContent(`
        <input type="checkbox" id="choice">
        <script>
          window.clicks = 0; window.changes = 0; window.trusted = [];
          const choice = document.getElementById("choice");
          choice.addEventListener("click", (event) => { window.clicks++; window.trusted.push(event.isTrusted); });
          choice.addEventListener("change", () => window.changes++);
        </script>
      `);
      const mechanics = createPlaywrightApplyPageMechanics(page);
      expect(await mechanics.setToggle("c0", true)).toMatchObject({ ok: true });
      expect(await mechanics.setToggle("c0", true)).toMatchObject({ ok: true });
      expect(await page.evaluate("[window.clicks, window.changes]")).toEqual([
        1, 1,
      ]);
      expect(await page.evaluate("window.trusted")).toEqual([true]);
      expect(await mechanics.setToggle("c0", false)).toMatchObject({
        ok: true,
      });
      expect(await page.locator("#choice").isChecked()).toBe(false);
      expect(await page.evaluate("[window.clicks, window.changes]")).toEqual([
        2, 2,
      ]);
    } finally {
      await page.close();
    }
  });

  test("checks an off-screen enabled radio even when another element covers its pointer target", async () => {
    const page = await browser.newPage();
    await page.setContent(`
      <fieldset style="margin-top:2000px">
        <legend>Are you authorized to work here?</legend>
        <label><input id="authorized" type="radio" name="authorized" required /> Yes</label>
        <label><input type="radio" name="authorized" /> No</label>
      </fieldset>
      <div style="position:fixed;inset:0;z-index:10"></div>
    `);

    const mechanics = createPlaywrightApplyPageMechanics(page);
    await expect(mechanics.setToggle("c0", true)).resolves.toMatchObject({
      ok: true,
      observedValue: "checked",
    });
    expect(await page.locator("#authorized").isChecked()).toBe(true);
    expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);

    await page.close();
  }, 15_000);

  test("keeps nearby actions reachable when scrolling an off-screen native toggle", async () => {
    const page = await browser.newPage({
      viewport: { width: 900, height: 640 },
    });
    try {
      await page.setContent(`
        <div style="height:1600px"></div>
        <label><input type="checkbox"> Confirm these synthetic answers</label>
        <button id="send" style="display:block;margin-top:20px">Send application</button>
        <div style="height:900px"></div>
        <aside style="position:fixed;bottom:0;left:0;right:0;height:180px;background:white">Page overlay</aside>
      `);
      await expect(
        createPlaywrightApplyPageMechanics(page).setToggle("c0", true),
      ).resolves.toMatchObject({ ok: true });
      expect(
        await page.evaluate(() => {
          const rect = document.getElementById("send")!.getBoundingClientRect();
          return document.elementFromPoint(
            rect.x + rect.width / 2,
            rect.y + rect.height / 2,
          )?.id;
        }),
      ).toBe("send");
    } finally {
      await page.close();
    }
  });

  test("reads and operates accessible shadow-root and iframe forms", async () => {
    const page = await browser.newPage();
    await page.setContent(`
      <h1>Application</h1>
      <div id="shadow-host"></div>
      <div id="second-shadow-host"></div>
      <iframe id="embedded" srcdoc='<form>
        <label for="email">Email in frame</label>
        <input id="email" type="email" />
        <div id="frame-code" role="combobox" aria-label="Calling code" aria-valuetext="United Kingdom +44">+44</div>
        <input id="frame-phone" type="tel" aria-label="Phone" value="7700900123" />
        <button id="continue" type="button">Continue</button>
      </form>'></iframe>
      <script>
        const root = document.getElementById("shadow-host").attachShadow({ mode: "open" });
        root.innerHTML = '<label for="name">Name in component</label><input id="name" /><input id="first-radio" type="radio" name="authorized" />';
        const secondRoot = document.getElementById("second-shadow-host").attachShadow({ mode: "open" });
        secondRoot.innerHTML = '<input id="second-radio" type="radio" name="authorized" />';
      </script>
    `);
    await expect.poll(() => page.frames().length).toBe(2);
    const childFrame = page
      .frames()
      .find((frame) => frame !== page.mainFrame())!;
    await childFrame.evaluate(() => {
      document.getElementById("continue")?.addEventListener("click", () => {
        document.body.dataset.continued = "yes";
      });
    });

    const mechanics = createPlaywrightApplyPageMechanics(page);
    const observation = await mechanics.readPage();
    const shadowControl = observation.controls.find(
      (control) => control.id === "name",
    );
    const frameControl = observation.controls.find(
      (control) => control.id === "email",
    );
    const frameAction = observation.actions.find(
      (action) => action.label === "Continue",
    );

    const shadowRef = shadowControl?.ref ?? `c${shadowControl?.index}`;
    expect(shadowRef).toMatch(/^c\d+$/u);
    expect(frameControl?.ref).toMatch(/^f0c\d+$/u);
    expect(frameAction?.ref).toMatch(/^f0a\d+$/u);
    expect(frameAction?.submitsForm).toBe(false);
    expect(
      observation.controls.find((control) => control.id === "frame-code")
        ?.scopeKey,
    ).toBe(
      observation.controls.find((control) => control.id === "frame-phone")
        ?.scopeKey,
    );
    expect(
      observation.controls.find((control) => control.id === "first-radio")
        ?.scopeKey,
    ).not.toBe(
      observation.controls.find((control) => control.id === "second-radio")
        ?.scopeKey,
    );
    expect(observation.bodyText).toContain("Email in frame");

    expect(await mechanics.fillText(shadowRef, "Ada Lovelace")).toMatchObject({
      ok: true,
      observedValue: "Ada Lovelace",
    });
    expect(
      await mechanics.fillText(frameControl!.ref!, "ada@example.test"),
    ).toMatchObject({
      ok: true,
      observedValue: "ada@example.test",
    });
    expect(await mechanics.clickAction(frameAction!.ref!)).toMatchObject({
      ok: true,
      observedValue: "clicked",
    });
    expect(
      await childFrame.locator("body").getAttribute("data-continued"),
    ).toBe("yes");

    await page.close();
  });

  test("reports a covering dialog without pressing Send, then verifies the cleared button", async () => {
    const page = await browser.newPage();
    try {
      await page.setContent(`
        <button id="send">Send application</button>
        <aside role="dialog" style="position:fixed;inset:0;z-index:2">Cookie choices <button id="close">Reject optional</button></aside>
        <script>window.sends=0;document.getElementById('send').onclick=()=>window.sends++;document.getElementById('close').onclick=()=>document.querySelector('aside').remove();</script>
      `);
      const mechanics = createPlaywrightApplyPageMechanics(page);
      const blocked = await mechanics.checkAction!("a0");
      expect(blocked.ok).toBe(false);
      if (blocked.ok)
        throw new Error("An obstructed button was reported reachable");
      expect(blocked.error).toContain("Cookie choices");
      expect(await page.evaluate("window.sends")).toBe(0);
      await page.locator("#close").click();
      await expect(mechanics.checkAction!("a0")).resolves.toMatchObject({
        ok: true,
      });
      expect(await page.evaluate("window.sends")).toBe(0);
    } finally {
      await page.close();
    }
  });

  test("excludes large (> 8 option) listbox containers and all data-testid descendants while preserving concurrent small listboxes", async () => {
    const page = await browser.newPage();
    try {
      const largeOptionsHtml = Array.from(
        { length: 105 },
        (_, i) =>
          `<div role="option" data-testid="large-opt-${i}"><span data-testid="large-opt-text-${i}">School ${String(i + 1).padStart(3, "0")}</span></div>`,
      ).join("");
      const smallListOneHtml = Array.from(
        { length: 5 },
        (_, i) => `<div role="option">Alpha ${i + 1}</div>`,
      ).join("");
      const smallListTwoHtml = Array.from(
        { length: 5 },
        (_, i) => `<div role="option">Beta ${i + 1}</div>`,
      ).join("");
      await page.setContent(`
        <form>
          <div data-testid="outside-cta">Dismiss banner</div>
          <label for="school">School</label>
          <input id="school" role="combobox" aria-expanded="true" aria-controls="school-list" />
          <div id="school-list" role="listbox" data-testid="school-listbox">
            ${largeOptionsHtml}
          </div>
          <label for="alpha">Alpha pick</label>
          <input id="alpha" role="combobox" aria-expanded="true" aria-controls="alpha-list" />
          <div id="alpha-list" role="listbox" data-testid="alpha-listbox">
            ${smallListOneHtml}
          </div>
          <label for="beta">Beta pick</label>
          <input id="beta" role="combobox" aria-expanded="true" aria-controls="beta-list" />
          <div id="beta-list" role="listbox" data-testid="beta-listbox">
            ${smallListTwoHtml}
          </div>
        </form>
      `);

      const raw = await readRawApplyPage(page);
      const clickableLabels = raw.clickables.map((entry) => entry.label);
      // Zero clickables from the 105-option listbox container or its data-testid descendants.
      expect(
        clickableLabels.filter((label) => label.includes("School 0")),
      ).toEqual([]);
      expect(clickableLabels).toContain("Dismiss banner");
      expect(raw.bodyText).not.toContain("School 050");

      // Both 5-option listboxes (10 role="option" total across two separate lists) keep all 10 handles.
      const smallOptionLabels = raw.clickables
        .filter((entry) => entry.role === "option")
        .map((entry) => entry.label);
      expect(smallOptionLabels).toEqual([
        "Alpha 1",
        "Alpha 2",
        "Alpha 3",
        "Alpha 4",
        "Alpha 5",
        "Beta 1",
        "Beta 2",
        "Beta 3",
        "Beta 4",
        "Beta 5",
      ]);
      expect(raw.bodyText).toContain("Alpha 1");
      expect(raw.bodyText).toContain("Beta 5");

      // The combobox control itself still retains all 105 options for bounded inspection.
      const schoolControl = raw.controls.find((c) => c.id === "school");
      expect(schoolControl?.options).toHaveLength(105);
    } finally {
      await page.close();
    }
  });

  test("does not count options inside hidden ancestor wrappers toward the large-listbox exclusion threshold", async () => {
    const page = await browser.newPage();
    try {
      const visibleOptions = Array.from(
        { length: 4 },
        (_, i) => `<div role="option">Visible ${i + 1}</div>`,
      ).join("");
      const hiddenWrappedOptions = Array.from(
        { length: 20 },
        (_, i) => `<div role="option">Hidden ${i + 1}</div>`,
      ).join("");
      await page.setContent(`
        <form>
          <label for="team">Team</label>
          <input id="team" role="combobox" aria-expanded="true" aria-controls="team-list" />
          <div id="team-list" role="listbox">
            ${visibleOptions}
            <div style="display: none">${hiddenWrappedOptions}</div>
          </div>
        </form>
      `);
      const raw = await readRawApplyPage(page);
      const optionLabels = raw.clickables
        .filter((entry) => entry.role === "option" && entry.visible)
        .map((entry) => entry.label);
      expect(optionLabels).toEqual([
        "Visible 1",
        "Visible 2",
        "Visible 3",
        "Visible 4",
      ]);
      expect(raw.bodyText).toContain("Visible 1");
      expect(raw.bodyText).toContain("Visible 4");
      expect(raw.bodyText).not.toContain("Hidden 1");
    } finally {
      await page.close();
    }
  });

  test("marks standalone search inputs as pageChrome while keeping searchable comboboxes and required fields as applicant controls", async () => {
    const page = await browser.newPage();
    try {
      await page.setContent(`
        <main>
          <input id="site-search" type="search" placeholder="Search jobs" value="Kotlin" />
          <input id="role-search" type="text" role="searchbox" aria-label="Filter roles" value="Android" />
          <form>
            <label for="city">City *</label>
            <input id="city" type="search" role="combobox" aria-autocomplete="list" aria-controls="city-list" value="Pristina" />
            <div id="city-list" role="listbox"><div role="option">Pristina</div></div>
            <label for="req-search">Preferred topic *</label>
            <input id="req-search" type="search" required value="Distributed systems" />
          </form>
        </main>
      `);
      const raw = await readRawApplyPage(page);
      expect(
        raw.controls.find((control) => control.id === "site-search")
          ?.pageChrome,
      ).toBe(true);
      expect(
        raw.controls.find((control) => control.id === "role-search")
          ?.pageChrome,
      ).toBe(true);
      expect(
        raw.controls.find((control) => control.id === "city")?.pageChrome,
      ).toBeUndefined();
      expect(
        raw.controls.find((control) => control.id === "req-search")?.pageChrome,
      ).toBeUndefined();
    } finally {
      await page.close();
    }
  });

  test("preserves valid native select option labeled SELECT while leaving empty and hidden blank placeholders unanswered", async () => {
    const page = await browser.newPage();
    try {
      await page.setContent(`
        <form>
          <label for="sqlClause">Which SQL clause reads rows? *</label>
          <select id="sqlClause" name="sqlClause" required>
            <option value="">Choose a clause</option>
            <option value="sql_select" selected>SELECT</option>
            <option value="sql_update">UPDATE</option>
          </select>
          <label for="emptySelect">Empty select *</label>
          <select id="emptySelect" name="emptySelect" required>
            <option value="" selected>Select...</option>
            <option value="a">Alpha</option>
          </select>
          <select id="hiddenBlank" hidden aria-hidden="true" tabindex="-1">
            <option value="blank" selected>Select...</option>
            <option value="sql_select">SELECT</option>
          </select>
        </form>
      `);
      const raw = await readRawApplyPage(page);
      const sql = raw.controls.find((control) => control.id === "sqlClause");
      const empty = raw.controls.find((control) => control.id === "emptySelect");
      const hiddenBlank = raw.controls.find(
        (control) => control.id === "hiddenBlank",
      );
      expect(sql?.value).toBe("sql_select");
      expect(sql?.selectedOptionLabel).toBe("SELECT");
      expect(empty?.value).toBe("");
      expect(empty?.selectedOptionLabel).toBe("");
      expect(hiddenBlank?.value).toBe("");
      expect(hiddenBlank?.selectedOptionLabel).toBe("");
    } finally {
      await page.close();
    }
  });

  test("retains selectedItems pills on a single-field multi-select input that shares its wrapper with a hidden backing select", async () => {
    const page = await browser.newPage();
    try {
      await page.setContent(`
        <form>
          <div class="skill-picker">
            <label for="skillInput">Skills</label>
            <ul role="listbox" aria-label="Selected skills">
              <li role="option" aria-selected="true">SQL</li>
            </ul>
            <input id="skillInput" type="text" />
            <select id="skillBacking" multiple hidden aria-hidden="true" tabindex="-1">
              <option value="sql" selected>SQL</option>
              <option value="java">Java</option>
            </select>
          </div>
          <label for="other">Other</label>
          <input id="other" type="text" />
        </form>
      `);
      const mechanics = createPlaywrightApplyPageMechanics(page);
      const raw = await mechanics.readPage();
      const skillRef = raw.controls.find((c) => c.id === "skillInput")?.ref;
      expect(skillRef).toBeTruthy();
      const written = await mechanics.fillText(skillRef!, "Java");
      expect(written.ok).toBe(true);
      expect(written.controlState?.selectedItems).toEqual(["SQL"]);
    } finally {
      await page.close();
    }
  });
});
