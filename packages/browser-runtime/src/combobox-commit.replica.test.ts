import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, expect, test } from "vitest";
import { choosePageOption } from "./choose-page-option";
import { createPlaywrightApplyPageSession } from "./apply-page-mechanics";

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
});
afterAll(async () => {
  await browser.close();
});

test.each([
  { label: "Design", enterSearch: false, behavior: "picker" },
  { label: "Engineering", enterSearch: true, behavior: "picker" },
  { label: "Design", enterSearch: false, behavior: "replacement" },
  { label: "Design", enterSearch: false, behavior: "submitter" },
  { label: "Engineering", enterSearch: true, behavior: "requestSubmit" },
  { label: "Engineering", enterSearch: true, behavior: "readOnly" },
])(
  "searching for $label ($behavior) delivers Enter without submitting the application",
  async ({ label, enterSearch, behavior }) => {
    const page = await browser.newPage();
    const origin = "http://127.0.0.1";
    const queries: (string | null)[] = [];
    const posts: string[] = [];
    try {
      await page.route(`${origin}/submit`, (route) => {
        posts.push(route.request().method());
        return route.fulfill({ status: 204 });
      });
      await page.route(`${origin}/choices?*`, (route) => {
        const query = new URL(route.request().url()).searchParams.get("q");
        queries.push(query);
        return route.fulfill({
          json: ["Engineering"].filter((name) => name === query),
        });
      });
      await page.route(`${origin}/apply`, (route) =>
        route.fulfill({
          contentType: "text/html",
          body: `<form action="/submit" method="post">
          <input role="combobox" aria-controls="choices">
          <input type="hidden" name="department">
          <div id="choices" role="listbox"><div role="option">Design Operations</div></div>
          ${behavior === "readOnly" ? "" : '<button type="submit">Submit Application</button>'}
        </form>
        <script>
          const input = document.querySelector('input');
          const list = document.querySelector('[role=listbox]');
          const behavior = ${JSON.stringify(behavior)};
          window.submits = 0;
          document.addEventListener('submit', () => window.submits++, true);
          window.enterEvents = [];
          for (const type of ['keydown', 'keypress', 'keyup']) {
            document.addEventListener(type, event => {
              if (event.key === 'Enter' && event.isTrusted && !event.defaultPrevented)
                window.enterEvents.push([type, event.target.tagName]);
            });
          }
          input.addEventListener('keydown', function onSearchEnter(event) {
            if (event.key !== 'Enter') return;
            input.removeEventListener('keydown', onSearchEnter);
            if (behavior === 'replacement') {
              const replacement = input.cloneNode();
              input.replaceWith(replacement);
              replacement.focus();
            }
            if (behavior === 'submitter') document.querySelector('button').focus();
            if (behavior === 'requestSubmit') input.form.requestSubmit();
            if (behavior === 'readOnly') {
              input.readOnly = true;
              input.addEventListener('keyup', () => { input.readOnly = false; }, { once: true });
            }
          });
          if (${enterSearch}) input.onkeydown = async event => {
            if (event.key !== 'Enter') return;
            const response = await fetch('/choices?q=' + encodeURIComponent(input.value));
            for (const name of await response.json()) {
              const row = document.createElement('div');
              row.setAttribute('role', 'option');
              row.textContent = name;
              row.onclick = () => {
                input.value = name;
                input.form.elements.department.value = name;
                list.hidden = true;
              };
              list.replaceChildren(row);
            }
          };
        </script>`,
        }),
      );
      await page.goto(`${origin}/apply`);
      const input = page.getByRole("combobox");
      const result = await choosePageOption(page, input, label);
      const focusedTag = behavior === "submitter" ? "BUTTON" : "INPUT";
      expect(await page.evaluate("window.enterEvents")).toEqual([
        ["keydown", "INPUT"],
        ["keypress", focusedTag],
        ["keyup", focusedTag],
      ]);
      expect(await page.evaluate("window.submits")).toBe(0);
      expect(posts).toEqual([]);
      expect(queries).toEqual(enterSearch ? [label] : []);
      expect(result).toMatchObject(
        enterSearch
          ? { ok: true, observedValue: label, controlState: { value: label } }
          : {
              ok: false,
              reason: "option_not_offered",
              offeredOptions: ["Design Operations"],
            },
      );
      expect(await page.locator("[name=department]").inputValue()).toBe(
        enterSearch ? label : "",
      );

      // An ordinary Enter on the same input can still submit after selection.
      await Promise.all([
        page.waitForResponse(`${origin}/submit`),
        input.press("Enter"),
      ]);
      expect(await page.evaluate("window.submits")).toBe(1);
      expect(posts).toEqual(["POST"]);
    } finally {
      await page.close();
    }
  },
  30_000,
);

// Search text is cleared on commit, while the rendered value may abbreviate
// the menu label. This is the observed public phone/experience widget shape.
function picker(label: string, value: string, invalid = false) {
  return `<form><label for="answer">Question</label>
    <div class="select__control"><div class="select__value-container">
      <span class="select__placeholder">Select...</span>
      <input id="answer" role="combobox" aria-controls="options" aria-invalid="${invalid}">
    </div></div><div id="options" role="listbox" hidden></div></form>
    <script>
      const input = document.querySelector('input'), list = document.querySelector('[role=listbox]');
      const open = () => { list.hidden = false; list.innerHTML = '<div role="option"></div>';
        const row = list.firstChild; row.textContent = ${JSON.stringify(label)};
        row.onmousedown = event => event.preventDefault();
        row.onclick = () => {
          document.querySelector('.select__placeholder')?.remove();
          const selected = document.createElement('div'); selected.className = 'select__single-value';
          selected.innerHTML = ${JSON.stringify(value)}; input.before(selected);
          input.value = ''; input.style.opacity = '0'; list.hidden = true;
        };
      };
      input.onfocus = open; input.oninput = open;
      input.onkeydown = event => { if (event.key === 'ArrowDown') open(); if (event.key === 'Escape') list.hidden = true; };
    </script>`;
}

test.each([
  ["Kosovo +383", '<div class="iti__flag iti__xk"></div><span>+383</span>'],
  ["Yes", "Yes"],
])(
  "a committed %s uses the same evidence as the next page read",
  async (label, value) => {
    const page = await browser.newPage();
    try {
      await page.setContent(picker(label, value));
      const result = await choosePageOption(
        page,
        page.getByRole("combobox"),
        label,
      );
      expect(result).toMatchObject({ ok: true, observedValue: label });
      const observation = await createPlaywrightApplyPageSession({
        page,
      }).readPage();
      expect(
        observation.controls.find((control) => control.id === "answer"),
      ).toMatchObject({
        selectedOptionLabel: label,
        visible: true,
        invalid: false,
      });
      expect(await page.locator("input").inputValue()).toBe("");
    } finally {
      await page.close();
    }
  },
);

test.each([
  // The flag says Canada: "United States +1" is not what the widget holds.
  [
    "United States +1",
    '<div class="iti__flag iti__ca"></div><span>+1</span>',
    false,
    '"Canada +1"',
  ],
  ["Kosovo +383", "<span>+383</span>", false, '"+383"'],
  ["Yes", "<span hidden>Yes</span>", false, "shows no choice"],
])(
  "a widget that shows something other than the pressed row reports what it shows: %s",
  async (label, value, invalid, shown) => {
    const page = await browser.newPage();
    try {
      await page.setContent(picker(label, value, invalid));
      const result = await choosePageOption(
        page,
        page.getByRole("combobox"),
        label,
      );
      expect(result.ok).toBe(false);
      expect(result.ok || result.error).toContain(shown);
    } finally {
      await page.close();
    }
  },
);

test("an invalid mark stays a page fact beside the chosen value", async () => {
  const page = await browser.newPage();
  try {
    await page.setContent(picker("Yes", "Yes", true));
    const result = await choosePageOption(
      page,
      page.getByRole("combobox"),
      "Yes",
    );
    const control = (
      await createPlaywrightApplyPageSession({ page }).readPage()
    ).controls.find((entry) => entry.id === "answer")!;
    expect(result).toMatchObject({ ok: true, observedValue: "Yes" });
    expect(control.invalid).toBe(true);
  } finally {
    await page.close();
  }
});
