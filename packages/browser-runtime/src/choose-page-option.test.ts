import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, expect, test } from "vitest";
import { choosePageOption } from "./choose-page-option";

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
});
afterAll(async () => {
  await browser?.close();
});

async function withPage(html: string, check: (page: Page) => Promise<void>) {
  const page = await browser.newPage();
  try {
    await page.setContent(html);
    await check(page);
  } finally {
    await page.close();
  }
}

const twoPickers = (secondOpens: boolean) => `
  <button id="first" aria-haspopup="listbox" aria-controls="firstList"
    aria-expanded="false">Choose</button>
  <button id="second" aria-haspopup="listbox" aria-expanded="false">Choose</button>
  <div id="firstList" role="listbox" hidden></div>
  <div id="secondList" role="listbox" hidden></div>
  <script>
    function wire(button, list, escapeCloses, opens) {
      button.onclick = () => {
        if (!opens) return;
        button.setAttribute("aria-expanded", "true");
        list.hidden = false;
      };
      button.onkeydown = (event) => {
        if (event.key === "Escape" && escapeCloses) {
          list.hidden = true;
          button.setAttribute("aria-expanded", "false");
        }
      };
      for (const label of ["Yes", "No"]) {
        const row = document.createElement("div");
        row.setAttribute("role", "option");
        row.textContent = label;
        row.onclick = () => {
          list.querySelector("[aria-selected=true]")?.removeAttribute("aria-selected");
          row.setAttribute("aria-selected", "true");
          button.textContent = label;
        };
        list.append(row);
      }
    }
    wire(first, firstList, ${secondOpens}, true);
    wire(second, secondList, true, ${secondOpens});
  </script>
`;

test("successive sticky listboxes commit to their own controls and close", async () => {
  await withPage(twoPickers(true), async (page) => {
    expect(
      await choosePageOption(page, page.locator("#first"), "No"),
    ).toMatchObject({
      ok: true,
      controlState: { value: "No" },
      optionList: { open: false },
    });
    expect(
      await choosePageOption(page, page.locator("#second"), "Yes"),
    ).toMatchObject({
      ok: true,
      controlState: { value: "Yes" },
      optionList: { open: false },
    });
    expect(await page.locator("#first").innerText()).toBe("No");
  });
});

test("a stale popup cannot answer for the next picker even when it stays visible", async () => {
  await withPage(twoPickers(false), async (page) => {
    const first = page.locator("#first");
    expect(await choosePageOption(page, first, "No")).toMatchObject({
      ok: true,
    });
    expect(await page.locator("#firstList").isVisible()).toBe(true);
    expect(
      await choosePageOption(page, page.locator("#second"), "Yes"),
    ).toMatchObject({
      ok: false,
    });
    expect(await first.innerText()).toBe("No");
  });
}, 30_000);

test("a popup's selected row cannot replace the target's empty value", async () => {
  await withPage(
    `
    <div class="select__control">
      <input role="combobox" readonly aria-controls="options">
      <div id="options" role="listbox">
        <div role="option" onclick="this.setAttribute('aria-selected', 'true')">Yes</div>
      </div>
    </div>
  `,
    async (page) => {
      expect(
        await choosePageOption(page, page.getByRole("combobox"), "Yes"),
      ).toMatchObject({
        ok: false,
        controlState: { present: true, value: "" },
      });
    },
  );
});

test("an inline lookup's selected option is not the input's committed answer", async () => {
  await withPage(
    `
    <div class="select__control">
      <input role="combobox">
      <div id="options" hidden>
        <div role="option" onclick="this.setAttribute('aria-selected', 'true')">Yes</div>
      </div>
    </div>
    <script>
      document.querySelector("input").oninput = () => options.hidden = false;
    </script>
  `,
    async (page) => {
      expect(
        await choosePageOption(page, page.getByRole("combobox"), "Yes"),
      ).toMatchObject({ ok: false });
    },
  );
});

test.each([
  { name: "searchable", readOnly: false, truncated: false, complete: false },
  { name: "truncated", readOnly: true, truncated: true, complete: false },
  { name: "exhaustive", readOnly: true, truncated: false, complete: true },
])(
  "$name picker reports completeness as $complete",
  async ({ readOnly, truncated, complete }) => {
    await withPage(
      `
    <input role="combobox" ${readOnly ? "readonly" : ""} aria-controls="options">
    <div id="options" role="listbox">
      <div role="option" ${truncated ? 'aria-setsize="42" aria-posinset="1"' : ""}>California</div>
    </div>
  `,
      async (page) => {
        expect(
          await choosePageOption(page, page.getByRole("combobox"), "Cal"),
        ).toMatchObject({
          ok: false,
          optionList: { options: ["California"], complete },
        });
      },
    );
  },
);

test("a custom combobox whose DOM value clears right after selection does not report fabricated selectedOptions", async () => {
  await withPage(
    `
    <div class="select__control">
      <div class="select__value-container">
        <span class="select__placeholder">Select a country</span>
        <input id="country" role="combobox" aria-controls="options" aria-expanded="false">
      </div>
    </div>
    <div id="options" role="listbox" hidden></div>
    <script>
      const input = document.getElementById("country");
      const list = document.getElementById("options");
      const open = () => {
        input.setAttribute("aria-expanded", "true");
        list.hidden = false;
        list.innerHTML = '<div role="option">Kosovo +383</div>';
        list.firstChild.onmousedown = (event) => event.preventDefault();
        list.firstChild.onclick = () => {
          list.hidden = true;
          input.setAttribute("aria-expanded", "false");
          // Simulate an uncommitted custom picker that closes the popup while
          // keeping typed search text momentarily, then clears on blur/render.
          input.value = "Kosovo +383";
        };
      };
      input.onfocus = open;
      input.oninput = open;
      input.onblur = () => {
        setTimeout(() => {
          input.value = "";
        }, 0);
      };
    </script>
  `,
    async (page) => {
      const result = await choosePageOption(
        page,
        page.getByRole("combobox"),
        "Kosovo +383",
      );
      expect(result.ok).toBe(false);
      expect(result.controlState).toEqual({ present: true, value: "" });
      expect(result.controlState?.selectedOptions).toBeUndefined();
    },
  );
});
