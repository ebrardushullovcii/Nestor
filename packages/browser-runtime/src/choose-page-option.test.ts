import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, expect, test } from "vitest";
import { choosePageOption, inspectPagePicker } from "./choose-page-option";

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

test("dismisses a covering 'No Items.' sibling popup before clicking an adjacent picker", async () => {
  await withPage(
    `
    <style>
      body { margin: 0; padding: 40px; min-height: 500px; }
      .field { position: relative; margin-bottom: 12px; }
      #school, #degree { width: 240px; height: 32px; display: block; }
      #schoolPopup {
        position: absolute;
        left: 40px;
        top: 72px;
        width: 240px;
        height: 60px;
        background: white;
        border: 1px solid #ccc;
        z-index: 10;
      }
      #degreeList {
        position: absolute;
        left: 40px;
        top: 120px;
        width: 240px;
        background: white;
        border: 1px solid #ccc;
        z-index: 20;
      }
    </style>
    <div class="field">
      <input id="school" role="combobox" aria-label="School" value="Unknown School">
    </div>
    <div class="field">
      <button id="degree" aria-haspopup="listbox" aria-controls="degreeList" aria-expanded="false">Select One</button>
    </div>
    <div id="schoolPopup" role="listbox" aria-label="No Items.">No Items.</div>
    <div id="degreeList" role="listbox" hidden>
      <div role="option">Bachelor's Degree</div>
      <div role="option">Master's Degree</div>
    </div>
    <script>
      const school = document.getElementById("school");
      const schoolPopup = document.getElementById("schoolPopup");
      const degree = document.getElementById("degree");
      const degreeList = document.getElementById("degreeList");
      school.focus();
      // Simulate Workday's "No Items." popup ignoring Escape/blur and closing
      // only when the user clicks outside the popup container.
      document.addEventListener("mousedown", (event) => {
        if (!schoolPopup.contains(event.target) && event.target !== school) {
          schoolPopup.hidden = true;
        }
      });
      degree.onclick = () => {
        degree.setAttribute("aria-expanded", "true");
        degreeList.hidden = false;
      };
      for (const row of degreeList.querySelectorAll("[role=option]")) {
        row.onclick = () => {
          degree.textContent = row.textContent;
          degreeList.hidden = true;
          degree.setAttribute("aria-expanded", "false");
        };
      }
    </script>
  `,
    async (page) => {
      const result = await choosePageOption(
        page,
        page.locator("#degree"),
        "Bachelor's Degree",
      );
      expect(result).toMatchObject({
        ok: true,
        observedValue: "Bachelor's Degree",
        controlState: { value: "Bachelor's Degree" },
      });
      expect(await page.locator("#schoolPopup").isVisible()).toBe(false);
    },
  );
});

test("presses Enter on a searchable prompt when typing alone leaves 'No Items.' or unchanged options", async () => {
  await withPage(
    `
    <div class="prompt-shell" data-prompt="true">
      <input id="fieldOfStudy" role="combobox" aria-label="Field of Study" aria-controls="studyList" aria-expanded="true">
      <div id="studyList" role="listbox" aria-label="No Items.">No Items.</div>
    </div>
    <script>
      const input = document.getElementById("fieldOfStudy");
      const list = document.getElementById("studyList");
      window.enterCount = 0;
      const catalog = ["Computer Science", "Software Engineering", "Mathematics"];
      // Typing alone does not filter; pressing Enter triggers server-side search.
      input.addEventListener("keydown", (event) => {
        if (event.key !== "Enter") return;
        event.preventDefault();
        window.enterCount++;
        const query = input.value.trim().toLowerCase();
        list.setAttribute("aria-busy", "true");
        setTimeout(() => {
          list.removeAttribute("aria-busy");
          list.replaceChildren();
          const matches = catalog.filter((item) => item.toLowerCase().includes(query));
          if (!matches.length) {
            list.textContent = "No Items.";
            return;
          }
          for (const item of matches) {
            const row = document.createElement("div");
            row.setAttribute("role", "option");
            row.textContent = item;
            row.onmousedown = (e) => e.preventDefault();
            row.onclick = () => {
              input.value = item;
              list.hidden = true;
              input.setAttribute("aria-expanded", "false");
            };
            list.appendChild(row);
          }
        }, 120);
      });
    </script>
  `,
    async (page) => {
      const result = await choosePageOption(
        page,
        page.locator("#fieldOfStudy"),
        "Computer Science",
      );
      expect(result).toMatchObject({
        ok: true,
        observedValue: "Computer Science",
        controlState: { value: "Computer Science" },
      });
      expect(await page.evaluate("window.enterCount")).toBe(1);
    },
  );
});

test("a picker searches the sibling input inside its inline menu", async () => {
  await withPage(
    `
    <div class="select-menu">
      <button id="trigger" type="button" aria-haspopup="ListBox" aria-expanded="false" aria-controls="list">Choose</button>
      <input id="search" type="search" aria-label="Search departments" hidden>
      <div id="list" role="listbox" hidden><div role="option">Engineering</div></div>
    </div>
    <script>
      const trigger = document.getElementById('trigger');
      const search = document.getElementById('search');
      const list = document.getElementById('list');
      const open = (visible) => {
        trigger.setAttribute('aria-expanded', String(visible));
        search.hidden = list.hidden = !visible;
      };
      trigger.onkeydown = (event) => {
        if (event.key === ' ') open(true);
      };
      search.oninput = () => {
        search.dataset.query = search.value;
        if (search.value !== 'Design') return;
        const row = list.firstElementChild;
        row.textContent = 'Design';
        row.onclick = () => {
          trigger.textContent = row.textContent;
          open(false);
        };
      };
    </script>
    `,
    async (page) => {
      expect(
        await choosePageOption(page, page.locator("#trigger"), "Design"),
      ).toMatchObject({ ok: true, observedValue: "Design" });
      expect(await page.locator("#search").getAttribute("data-query")).toBe(
        "Design",
      );
      expect(await page.getByRole("listbox").count()).toBe(0);
    },
  );
});

test("a picker leaves an adjacent text field in the application dialog untouched", async () => {
  await withPage(
    `
    <form role="dialog">
      <input id="name" aria-label="Name" value="Alex Example" oninput="this.dataset.edited = 'yes'">
      <button id="trigger" type="button" aria-haspopup="listbox" aria-expanded="false" aria-controls="list">Choose</button>
      <div id="list" role="listbox" hidden><div role="option">Engineering</div></div>
    </form>
    <script>
      const trigger = document.getElementById('trigger');
      const list = document.getElementById('list');
      trigger.onclick = () => {
        list.hidden = false;
        trigger.setAttribute('aria-expanded', 'true');
      };
      trigger.onkeydown = (event) => {
        if (event.key !== 'Escape') return;
        list.hidden = true;
        trigger.setAttribute('aria-expanded', 'false');
      };
    </script>
    `,
    async (page) => {
      expect(
        await choosePageOption(page, page.locator("#trigger"), "Design"),
      ).toMatchObject({ ok: false, offeredOptions: ["Engineering"] });
      const name = page.locator("#name");
      expect(await name.inputValue()).toBe("Alex Example");
      expect(await name.getAttribute("data-edited")).toBeNull();
    },
  );
});

test("option_not_offered reports matching phone country label preview without truncating offeredOptions", async () => {
  await withPage(
    `
    <label for="phoneCountry">Phone country</label>
    <select id="phoneCountry">
      <option value="">Select...</option>
      <option value="AL">Albania +355</option>
      <option value="DE">Germany +49</option>
      <option value="XK">Kosovo +383</option>
      <option value="GB">United Kingdom +44</option>
    </select>
  `,
    async (page) => {
      const result = await choosePageOption(
        page,
        page.locator("#phoneCountry"),
        "Kosovo",
      );
      expect(result).toMatchObject({
        ok: false,
        reason: "option_not_offered",
        offeredOptions: [
          "Albania +355",
          "Germany +49",
          "Kosovo +383",
          "United Kingdom +44",
        ],
      });
      if (!result.ok) {
        expect(result.error).toContain(
          'Matching offered labels: "Kosovo +383"',
        );
      }
    },
  );
});

test("readWholeList incrementally scrolls to collect lazily mounted middle rows", async () => {
  await withPage(
    `
    <button id="trigger" type="button" aria-haspopup="listbox" aria-controls="lazyList" aria-expanded="false">Choose</button>
    <div id="lazyList" role="listbox" hidden style="height:200px;overflow-y:auto;position:relative"></div>
    <script>
      const trigger = document.getElementById("trigger");
      const list = document.getElementById("lazyList");
      const total = 100;
      const rowHeight = 30;
      const mounted = new Set();
      function mountRow(i) {
        if (mounted.has(i)) return;
        mounted.add(i);
        const row = document.createElement("div");
        row.setAttribute("role", "option");
        row.textContent = "Choice " + String(i).padStart(3, "0");
        row.style.position = "absolute";
        row.style.top = ((i - 1) * rowHeight) + "px";
        row.style.left = "0";
        row.style.right = "0";
        row.style.height = rowHeight + "px";
        list.appendChild(row);
      }
      // Mount first 45 and last 45 rows up front so geometry spans the full scrollHeight,
      // while middle rows 46..55 only mount lazily when scrolled near the middle.
      for (let i = 1; i <= 45; i++) mountRow(i);
      for (let i = 56; i <= total; i++) mountRow(i);
      list.addEventListener("scroll", () => {
        if (list.scrollTop >= 1100 && list.scrollTop <= 1700) {
          for (let i = 46; i <= 55; i++) mountRow(i);
        }
      });
      trigger.onclick = () => {
        list.hidden = false;
        trigger.setAttribute("aria-expanded", "true");
      };
      trigger.onkeydown = (event) => {
        if (event.key === "Escape") {
          list.hidden = true;
          trigger.setAttribute("aria-expanded", "false");
        }
      };
    </script>
    `,
    async (page) => {
      const inspected = await inspectPagePicker(page, page.locator("#trigger"));
      expect(inspected.totalCount).toBe(100);
      expect(inspected.options).toHaveLength(100);
      expect(inspected.options).toContain("Choice 050");
      expect(inspected.options).toContain("Choice 001");
      expect(inspected.options).toContain("Choice 100");
    },
  );
}, 30_000);
