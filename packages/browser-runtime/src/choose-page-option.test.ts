import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, expect, test } from "vitest";
import {
  choosePageOption,
  inspectPagePicker,
  readWholeList,
} from "./choose-page-option";
import { readRawApplyPage } from "./apply-page-mechanics";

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

test("picker names keep accessibility-only distinctions and visible state words", async () => {
  await withPage(
    `<style>.announcement { position: absolute; clip-path: inset(50%); }</style>
     <div id="menu" role="listbox">
       <div role="option" aria-selected="false">Springfield<span class="announcement">Ohio</span></div>
       <div role="option" aria-selected="false">Springfield<span class="announcement">Oregon</span></div>
       <div role="option" aria-selected="false"><span class="announcement">Accessible only</span></div>
       <div role="option" aria-selected="false">Background checked<span class="announcement">unselected</span></div>
       <div role="option" aria-selected="false" aria-label="Explicit name">Compact</div>
       <div role="option" aria-selected="false">Not checked</div>
     </div>`,
    async (page) => {
      const read = await readWholeList(page.locator("#menu"), null);
      expect(read.options).toEqual([
        "Springfield Ohio",
        "Springfield Oregon",
        "Accessible only",
        "Background checked",
        "Explicit name",
        "Not checked",
      ]);
    },
  );
});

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

const floatingAjaxCatalogHtml = `
  <style>
    body { margin: 0; padding: 24px; font-family: sans-serif; }
    #catalogTrigger {
      display: inline-block;
      width: 260px;
      padding: 6px 10px;
      border: 1px solid #999;
      cursor: pointer;
    }
    .catalog-sheet {
      position: absolute;
      top: 64px;
      left: 24px;
      width: 280px;
      background: #fff;
      border: 1px solid #888;
      z-index: 50;
    }
    .catalog-results {
      list-style: none;
      margin: 0;
      padding: 0;
      height: 180px;
      overflow-y: auto;
    }
    .catalog-results li {
      height: 28px;
      line-height: 28px;
      padding: 0 8px;
    }
  </style>
  <span id="catalogTrigger" role="combobox" aria-haspopup="listbox" aria-expanded="false" tabindex="0">Select institution</span>
  <script>
    const totalItems = 5000;
    const pageSize = 20;
    const catalog = Array.from({ length: totalItems }, (_, i) =>
      i === 4321 ? "Riinvest College" : "Institution " + String(i + 1).padStart(4, "0"),
    );
    window.pagesLoaded = 0;
    window.scrollPagesLoaded = 0;
    window.searchQueries = [];
    const trigger = document.getElementById("catalogTrigger");
    let sheet = null;
    let search = null;
    let list = null;
    let currentQuery = "";
    let currentPage = 0;
    let loadingMore = false;
    let searchTimer = null;
    let pageTimer = null;

    function filteredCatalog() {
      const q = currentQuery.trim().toLowerCase();
      if (!q) return catalog;
      return catalog.filter((item) => item.toLowerCase().includes(q));
    }

    function appendOption(label) {
      const li = document.createElement("li");
      li.setAttribute("role", "option");
      li.textContent = label;
      li.onmousedown = (e) => e.preventDefault();
      li.onclick = () => {
        trigger.textContent = label;
        closeSheet();
      };
      list.appendChild(li);
    }

    function renderPage(reset) {
      const items = filteredCatalog();
      if (reset) {
        list.replaceChildren();
        currentPage = 0;
      }
      const start = currentPage * pageSize;
      const slice = items.slice(start, start + pageSize);
      for (const label of slice) appendOption(label);
      currentPage++;
      window.pagesLoaded++;
    }

    function closeSheet() {
      if (searchTimer) clearTimeout(searchTimer);
      if (pageTimer) clearTimeout(pageTimer);
      loadingMore = false;
      if (sheet) {
        sheet.remove();
        sheet = null;
        search = null;
        list = null;
      }
      trigger.setAttribute("aria-expanded", "false");
    }

    function openSheet() {
      if (sheet) return;
      sheet = document.createElement("div");
      // Intentionally non-popup/non-menu class name to verify generic floating detection.
      sheet.className = "catalog-sheet";
      const box = document.createElement("div");
      box.className = "catalog-filter";
      search = document.createElement("input");
      search.type = "search";
      search.setAttribute("aria-label", "Filter institutions");
      list = document.createElement("ul");
      list.className = "catalog-results";
      list.setAttribute("role", "listbox");
      box.appendChild(search);
      sheet.appendChild(box);
      sheet.appendChild(list);
      document.body.appendChild(sheet);
      trigger.setAttribute("aria-expanded", "true");
      currentQuery = "";
      window.pagesLoaded = 0;
      window.scrollPagesLoaded = 0;
      renderPage(true);
      search.focus();

      search.addEventListener("keydown", (event) => {
        if (event.key === "Escape") closeSheet();
      });
      search.addEventListener("input", () => {
        currentQuery = search.value;
        if (currentQuery) window.searchQueries.push(currentQuery);
        if (searchTimer) clearTimeout(searchTimer);
        if (pageTimer) clearTimeout(pageTimer);
        loadingMore = false;
        list.replaceChildren();
        const loading = document.createElement("li");
        loading.setAttribute("role", "option");
        loading.textContent = "Searching…";
        list.appendChild(loading);
        searchTimer = setTimeout(() => {
          renderPage(true);
        }, 40);
      });
      list.addEventListener("scroll", () => {
        const items = filteredCatalog();
        if (loadingMore || currentPage * pageSize >= items.length) return;
        if (list.scrollTop + list.clientHeight >= list.scrollHeight - 4) {
          loadingMore = true;
          const loading = document.createElement("li");
          loading.setAttribute("role", "option");
          loading.textContent = "Loading more results…";
          list.appendChild(loading);
          pageTimer = setTimeout(() => {
            loading.remove();
            loadingMore = false;
            window.scrollPagesLoaded++;
            renderPage(false);
          }, 80);
        }
      });
    }

    trigger.addEventListener("click", () => {
      if (sheet) closeSheet();
      else openSheet();
    });
  </script>
`;

test("floating AJAX-paginated 5,000-item catalog: query filters directly and unfiltered scan stops at remote pagination", async () => {
  await withPage(floatingAjaxCatalogHtml, async (page) => {
    const trigger = page.locator("#catalogTrigger");

    // (a) Queried inspection searches the floating auto-focused input directly without paginating.
    const queried = await inspectPagePicker(page, trigger, {
      query: "Riinvest",
    });
    expect(queried).toEqual({
      options: ["Riinvest College"],
      searchable: true,
      totalCount: null,
    });
    // Inspection restores the empty field before closing the popup.
    expect(await page.evaluate("window.searchQueries")).toContain("Riinvest");
    expect(await page.evaluate("window.scrollPagesLoaded")).toBe(0);
    expect(await page.locator(".catalog-sheet").count()).toBe(0);

    // (b) Unfiltered inspection detects remote pagination instead of chasing 250 pages.
    const unfiltered = await inspectPagePicker(page, trigger);
    expect(unfiltered.searchable).toBe(true);
    expect(unfiltered.totalCount).toBeNull();
    expect(unfiltered.options.length).toBeGreaterThanOrEqual(20);
    expect(unfiltered.options.length).toBeLessThanOrEqual(40);
    expect(unfiltered.options[0]).toBe("Institution 0001");
    expect(await page.evaluate("window.pagesLoaded")).toBeLessThanOrEqual(2);
    expect(
      await page.evaluate("window.scrollPagesLoaded"),
    ).toBeLessThanOrEqual(1);
    expect(await page.locator(".catalog-sheet").count()).toBe(0);

    // Selecting via choosePageOption also uses the floating search input.
    const chosen = await choosePageOption(page, trigger, "Riinvest College");
    expect(chosen).toMatchObject({
      ok: true,
      observedValue: "Riinvest College",
      controlState: { value: "Riinvest College" },
    });
  });
}, 30_000);

test("inline-input multi-select searchable combobox with 244 options filters directly and scans linearly under highlight churn", async () => {
  await withPage(
    `
    <style>
      #countryCombo {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 4px;
        width: 280px;
        min-height: 32px;
        padding: 4px 8px;
        border: 1px solid #999;
      }
      #countrySearch {
        border: 0;
        outline: none;
        width: 140px;
      }
      #countryList {
        list-style: none;
        margin: 0;
        padding: 0;
        width: 280px;
        height: 200px;
        overflow-y: auto;
        border: 1px solid #ccc;
      }
      #countryList li {
        height: 28px;
        line-height: 28px;
        padding: 0 8px;
      }
      #countryList li.highlighted { background: #eef; }
    </style>
    <div class="select-shell">
      <div id="countryCombo" role="combobox" aria-haspopup="listbox" aria-expanded="false" aria-controls="countryList">
        <span id="pills" role="list"></span>
        <input id="countrySearch" type="search" placeholder="Search countries">
      </div>
      <ul id="countryList" role="listbox" hidden></ul>
    </div>
    <script>
      const countries = Array.from({ length: 244 }, (_, i) =>
        i === 117 ? "Kosovo" : "Country " + String(i + 1).padStart(3, "0"),
      );
      const combo = document.getElementById("countryCombo");
      const pills = document.getElementById("pills");
      const search = document.getElementById("countrySearch");
      const list = document.getElementById("countryList");
      window.scrollEvents = 0;
      window.renderCalls = 0;

      function render(filter) {
        window.renderCalls++;
        const q = filter.trim().toLowerCase();
        list.replaceChildren();
        const matches = q
          ? countries.filter((c) => c.toLowerCase().includes(q))
          : countries;
        for (const name of matches) {
          const li = document.createElement("li");
          li.setAttribute("role", "option");
          li.textContent = name;
          li.onmousedown = (e) => e.preventDefault();
          li.onclick = () => {
            const pill = document.createElement("span");
            pill.setAttribute("role", "listitem");
            pill.textContent = name;
            pills.appendChild(pill);
            search.value = "";
            close();
          };
          list.appendChild(li);
        }
      }

      function open() {
        render(search.value);
        list.hidden = false;
        combo.setAttribute("aria-expanded", "true");
      }
      function close() {
        list.hidden = true;
        combo.setAttribute("aria-expanded", "false");
      }

      combo.addEventListener("click", () => {
        if (list.hidden) open();
        search.focus();
      });
      search.addEventListener("input", () => {
        if (list.hidden) open();
        else render(search.value);
      });
      search.addEventListener("keydown", (event) => {
        if (event.key === "Escape") close();
      });
      // Simulate highlight/active-descendant churn on every scroll step (previously caused O(N^2)).
      list.addEventListener("scroll", () => {
        window.scrollEvents++;
        const rows = list.querySelectorAll("li[role='option']");
        const idx = Math.min(rows.length - 1, Math.floor(list.scrollTop / 28));
        list.querySelector(".highlighted")?.classList.remove("highlighted");
        rows[idx]?.classList.add("highlighted");
        combo.setAttribute("aria-activedescendant", "row-" + idx);
      });
    </script>
    `,
    async (page) => {
      const combo = page.locator("#countryCombo");

      const queried = await inspectPagePicker(page, combo, { query: "Kosovo" });
      expect(queried).toEqual({
        options: ["Kosovo"],
        searchable: true,
        totalCount: null,
      });
      expect(await page.locator("#countrySearch").inputValue()).toBe("");
      expect(await page.evaluate("window.scrollEvents")).toBe(0);
      expect(await page.locator("#countryList").isHidden()).toBe(true);

      await page.evaluate("window.scrollEvents = 0; window.renderCalls = 0;");

      const full = await inspectPagePicker(page, combo);
      expect(full.searchable).toBe(true);
      expect(full.totalCount).toBe(244);
      expect(full.options).toHaveLength(244);
      expect(full.options).toContain("Country 001");
      expect(full.options).toContain("Kosovo");
      expect(full.options).toContain("Country 244");
      expect(await page.evaluate("window.renderCalls")).toBe(1);
      const scrollEvents = await page.evaluate<number>("window.scrollEvents");
      expect(scrollEvents).toBeGreaterThan(0);
      expect(scrollEvents).toBeLessThanOrEqual(120);
      expect(await page.locator("#countryList").isHidden()).toBe(true);

      const chosen = await choosePageOption(page, combo, "Kosovo");
      expect(chosen).toMatchObject({
        ok: true,
        observedValue: "Kosovo",
      });
    },
  );
}, 30_000);

test("AbortSignal cleanly aborts an in-flight readWholeList and leaves the page usable", async () => {
  await withPage(
    `
    <ul id="infiniteList" role="listbox" style="height:160px;overflow-y:auto;margin:0;padding:0;list-style:none"></ul>
    <script>
      const list = document.getElementById("infiniteList");
      let count = 0;
      function appendBatch() {
        for (let i = 0; i < 20; i++) {
          count++;
          const li = document.createElement("li");
          li.setAttribute("role", "option");
          li.style.height = "28px";
          li.textContent = "Row " + count;
          list.appendChild(li);
        }
        window.__onInfiniteBatch?.(count);
      }
      appendBatch();
      list.addEventListener("scroll", () => {
        if (list.scrollTop + list.clientHeight >= list.scrollHeight - 4) {
          appendBatch();
        }
      });
    </script>
    `,
    async (page) => {
      const controller = new AbortController();
      await page.exposeFunction("__onInfiniteBatch", (count: number) => {
        if (count >= 60 && !controller.signal.aborted) {
          controller.abort(new Error("cancelled"));
        }
      });

      await expect(
        readWholeList(page.locator("#infiniteList"), "Never Matches", {
          allowRemotePagination: true,
          signal: controller.signal,
        }),
      ).rejects.toThrow("cancelled");
      expect(controller.signal.aborted).toBe(true);

      // Verify the page is still immediately responsive, no cancel globals leaked,
      // and the scroll loop stopped appending new rows after abort.
      const leakedKeys = await page.evaluate(() =>
        Object.keys(globalThis).filter((key) =>
          key.startsWith("__nestorReadListCancel_"),
        ),
      );
      expect(leakedKeys).toEqual([]);
      const rowsAfterAbort = await page.evaluate(
        () => document.querySelectorAll("#infiniteList li").length,
      );
      expect(rowsAfterAbort).toBeGreaterThanOrEqual(60);
      await page.waitForTimeout(100);
      expect(
        await page.evaluate(
          () => document.querySelectorAll("#infiniteList li").length,
        ),
      ).toBe(rowsAfterAbort);
    },
  );
}, 30_000);

test("pre-populated editable and inline-input comboboxes preserve committed values and pre-typed text during inspectPagePicker", async () => {
  await withPage(
    `
    <style>
      .combo-wrap { position: relative; margin-bottom: 16px; }
      ul[role="listbox"] { list-style: none; margin: 0; padding: 0; border: 1px solid #999; width: 220px; }
      ul[role="listbox"] li { padding: 4px 8px; }
    </style>
    <div class="combo-wrap">
      <input id="singleCombo" role="combobox" aria-controls="singleList" aria-expanded="false" value="France">
      <input id="singleCode" type="hidden" value="FR">
      <ul id="singleList" role="listbox" hidden></ul>
    </div>
    <div class="combo-wrap">
      <div id="inlineSingleCombo" role="combobox" aria-controls="inlineSingleList" aria-expanded="false">
        <input id="inlineSingleInput" type="text" value="France">
      </div>
      <input id="inlineSingleCode" type="hidden" value="FR">
      <ul id="inlineSingleList" role="listbox" hidden></ul>
    </div>
    <div class="combo-wrap">
      <div id="multiCombo" role="combobox" aria-multiselectable="true" aria-controls="multiList" aria-expanded="false">
        <span id="multiPills" role="list"><span role="listitem">Albania</span></span>
        <input id="multiInput" type="search" value="Fra">
      </div>
      <ul id="multiList" role="listbox" hidden></ul>
    </div>
    <script>
      const countries = [
        { code: "AL", label: "Albania" },
        { code: "FR", label: "France" },
        { code: "DE", label: "Germany" },
        { code: "XK", label: "Kosovo" },
      ];

      function wireStrictSingle(trigger, input, hidden, list) {
        let selected = { code: "FR", label: "France" };
        function render(filter) {
          const q = filter.trim().toLowerCase();
          list.replaceChildren();
          const items = q ? countries.filter((c) => c.label.toLowerCase().includes(q)) : countries;
          for (const item of items) {
            const li = document.createElement("li");
            li.setAttribute("role", "option");
            li.textContent = item.label;
            li.onmousedown = (e) => e.preventDefault();
            li.onclick = () => {
              selected = item;
              input.value = item.label;
              hidden.value = item.code;
              close();
            };
            list.appendChild(li);
          }
        }
        function open() {
          render("");
          list.hidden = false;
          trigger.setAttribute("aria-expanded", "true");
        }
        function close() {
          list.hidden = true;
          trigger.setAttribute("aria-expanded", "false");
        }
        trigger.addEventListener("click", () => { open(); input.focus(); });
        input.addEventListener("input", () => {
          // Strict combobox clears committed selection as soon as text is edited.
          selected = null;
          hidden.value = "";
          render(input.value);
          list.hidden = false;
          trigger.setAttribute("aria-expanded", "true");
        });
        input.addEventListener("blur", () => {
          close();
          if (!selected) input.value = "";
        });
        input.addEventListener("keydown", (e) => {
          if (e.key === "Escape") close();
        });
      }

      wireStrictSingle(
        document.getElementById("singleCombo"),
        document.getElementById("singleCombo"),
        document.getElementById("singleCode"),
        document.getElementById("singleList"),
      );
      wireStrictSingle(
        document.getElementById("inlineSingleCombo"),
        document.getElementById("inlineSingleInput"),
        document.getElementById("inlineSingleCode"),
        document.getElementById("inlineSingleList"),
      );

      // Multi-select with committed pill and pre-typed search text.
      const multiCombo = document.getElementById("multiCombo");
      const multiPills = document.getElementById("multiPills");
      const multiInput = document.getElementById("multiInput");
      const multiList = document.getElementById("multiList");
      function renderMulti(filter) {
        const q = filter.trim().toLowerCase();
        multiList.replaceChildren();
        const items = q ? countries.filter((c) => c.label.toLowerCase().includes(q)) : countries;
        for (const item of items) {
          const li = document.createElement("li");
          li.setAttribute("role", "option");
          li.textContent = item.label;
          li.onmousedown = (e) => e.preventDefault();
          li.onclick = () => {
            const pill = document.createElement("span");
            pill.setAttribute("role", "listitem");
            pill.textContent = item.label;
            multiPills.appendChild(pill);
            multiInput.value = "";
            closeMulti();
          };
          multiList.appendChild(li);
        }
      }
      function openMulti() {
        renderMulti(multiInput.value);
        multiList.hidden = false;
        multiCombo.setAttribute("aria-expanded", "true");
      }
      function closeMulti() {
        multiList.hidden = true;
        multiCombo.setAttribute("aria-expanded", "false");
      }
      multiCombo.addEventListener("click", () => { openMulti(); multiInput.focus(); });
      multiInput.addEventListener("input", () => { renderMulti(multiInput.value); multiList.hidden = false; multiCombo.setAttribute("aria-expanded", "true"); });
      multiInput.addEventListener("blur", () => closeMulti());
    </script>
    `,
    async (page) => {
      // 1. Direct editable combobox with committed "France" / "FR".
      const single = await inspectPagePicker(
        page,
        page.locator("#singleCombo"),
        {
          query: "Germany",
        },
      );
      expect(single.searchable).toBe(true);
      expect(single.totalCount).toBeNull();
      expect(single.options).toContain("Germany");
      expect(await page.locator("#singleCombo").inputValue()).toBe("France");
      expect(await page.locator("#singleCode").inputValue()).toBe("FR");
      expect(await page.locator("#singleList").isHidden()).toBe(true);

      // 2. Inline-input single-select combobox with committed "France" / "FR".
      const inlineSingle = await inspectPagePicker(
        page,
        page.locator("#inlineSingleCombo"),
        { query: "Germany" },
      );
      expect(inlineSingle.searchable).toBe(true);
      expect(inlineSingle.totalCount).toBeNull();
      expect(inlineSingle.options).toContain("Germany");
      expect(await page.locator("#inlineSingleInput").inputValue()).toBe(
        "France",
      );
      expect(await page.locator("#inlineSingleCode").inputValue()).toBe("FR");
      expect(await page.locator("#inlineSingleList").isHidden()).toBe(true);

      // 3. Multi-select combobox with existing pill and pre-typed "Fra" in search box.
      const multi = await inspectPagePicker(page, page.locator("#multiCombo"), {
        query: "Kosovo",
      });
      expect(multi).toEqual({
        options: ["Kosovo"],
        searchable: true,
        totalCount: null,
      });
      expect(await page.locator("#multiInput").inputValue()).toBe("Fra");
      expect(
        await page.locator("#multiPills [role='listitem']").allTextContents(),
      ).toEqual(["Albania"]);
      expect(await page.locator("#multiList").isHidden()).toBe(true);
    },
  );
}, 30_000);

test("focus moving to an adjacent unrelated input on open never types into that unrelated field", async () => {
  await withPage(
    `
    <div class="field-row">
      <button id="deptPicker" type="button" aria-haspopup="listbox" aria-expanded="false" aria-controls="deptList">
        Choose department
      </button>
      <ul id="deptList" role="listbox" hidden>
        <li role="option">Design</li>
        <li role="option">Engineering</li>
        <li role="option">Product</li>
      </ul>
      <input id="adjacentNotes" type="text" value="Keep my notes">
    </div>
    <script>
      window.adjacentInputEvents = 0;
      const trigger = document.getElementById("deptPicker");
      const list = document.getElementById("deptList");
      const notes = document.getElementById("adjacentNotes");
      notes.addEventListener("input", () => { window.adjacentInputEvents++; });
      function close() {
        list.hidden = true;
        trigger.setAttribute("aria-expanded", "false");
      }
      trigger.addEventListener("click", () => {
        if (!list.hidden) {
          close();
          return;
        }
        list.hidden = false;
        trigger.setAttribute("aria-expanded", "true");
        // Simulate focus unexpectedly moving into an adjacent unrelated input.
        notes.focus();
      });
      trigger.addEventListener("keydown", (e) => { if (e.key === "Escape") close(); });
      for (const li of list.querySelectorAll("li")) {
        li.addEventListener("click", () => {
          trigger.textContent = li.textContent;
          close();
        });
      }
    </script>
    `,
    async (page) => {
      const trigger = page.locator("#deptPicker");
      const inspected = await inspectPagePicker(page, trigger, {
        query: "Engineering",
      });
      expect(inspected).toEqual({
        options: ["Design", "Engineering", "Product"],
        searchable: false,
        totalCount: 3,
      });
      expect(await page.locator("#adjacentNotes").inputValue()).toBe(
        "Keep my notes",
      );
      expect(await page.evaluate("window.adjacentInputEvents")).toBe(0);

      const chosen = await choosePageOption(page, trigger, "Engineering");
      expect(chosen).toMatchObject({
        ok: true,
        observedValue: "Engineering",
      });
      expect(await page.locator("#adjacentNotes").inputValue()).toBe(
        "Keep my notes",
      );
      expect(await page.evaluate("window.adjacentInputEvents")).toBe(0);
    },
  );
}, 30_000);

test("Escape only fires while list is confirmed open so enclosing modals stay open after inspectPagePicker and choosePageOption", async () => {
  await withPage(
    `
    <dialog id="appModal" open>
      <h2>Application Modal</h2>
      <div>
        <input id="blurPicker" role="combobox" aria-controls="blurList" aria-expanded="false" placeholder="Blur-closing picker">
        <ul id="blurList" role="listbox" hidden>
          <li role="option">Alpha</li>
          <li role="option">Beta</li>
        </ul>
      </div>
      <div>
        <div id="escPicker" role="combobox" aria-controls="escList" aria-expanded="false" tabindex="0">
          <input id="escSearch" type="search" placeholder="Escape-closing picker">
        </div>
        <ul id="escList" role="listbox" hidden>
          <li role="option">Gamma</li>
          <li role="option">Delta</li>
        </ul>
      </div>
    </dialog>
    <script>
      window.modalEscapes = 0;
      const modal = document.getElementById("appModal");
      document.addEventListener("keydown", (e) => {
        if (e.key === "Escape") {
          window.modalEscapes++;
          modal.close();
        }
      });

      // Picker 1: closes on blur & option click; does NOT handle Escape.
      const blurInput = document.getElementById("blurPicker");
      const blurList = document.getElementById("blurList");
      blurInput.addEventListener("focus", () => {
        blurList.hidden = false;
        blurInput.setAttribute("aria-expanded", "true");
      });
      blurInput.addEventListener("click", () => {
        blurList.hidden = false;
        blurInput.setAttribute("aria-expanded", "true");
      });
      blurInput.addEventListener("blur", () => {
        blurList.hidden = true;
        blurInput.setAttribute("aria-expanded", "false");
      });
      for (const li of blurList.querySelectorAll("li")) {
        li.onmousedown = (e) => e.preventDefault();
        li.onclick = () => {
          blurInput.value = li.textContent;
          blurList.hidden = true;
          blurInput.setAttribute("aria-expanded", "false");
        };
      }

      // Picker 2: does NOT close on blur; closes on Escape with stopPropagation ONLY while open.
      const escCombo = document.getElementById("escPicker");
      const escSearch = document.getElementById("escSearch");
      const escList = document.getElementById("escList");
      const escOptions = ["Gamma", "Delta"];
      function renderEsc(q) {
        escList.replaceChildren();
        const matches = q.trim()
          ? escOptions.filter((o) => o.toLowerCase().includes(q.trim().toLowerCase()))
          : escOptions;
        for (const label of matches) {
          const li = document.createElement("li");
          li.setAttribute("role", "option");
          li.textContent = label;
          li.onmousedown = (e) => e.preventDefault();
          li.onclick = () => {
            escSearch.value = label;
            escCombo.setAttribute("aria-valuetext", label);
            escList.hidden = true;
            escCombo.setAttribute("aria-expanded", "false");
          };
          escList.appendChild(li);
        }
      }
      escCombo.addEventListener("click", () => {
        renderEsc(escSearch.value);
        escList.hidden = false;
        escCombo.setAttribute("aria-expanded", "true");
        escSearch.focus();
      });
      escSearch.addEventListener("input", () => {
        renderEsc(escSearch.value);
        escList.hidden = false;
        escCombo.setAttribute("aria-expanded", "true");
      });
      escSearch.addEventListener("keydown", (e) => {
        if (e.key === "Escape" && !escList.hidden) {
          e.stopPropagation();
          escList.hidden = true;
          escCombo.setAttribute("aria-expanded", "false");
        }
      });
    </script>
    `,
    async (page) => {
      const modal = page.locator("#appModal");
      const blurPicker = page.locator("#blurPicker");
      const escPicker = page.locator("#escPicker");

      expect(await inspectPagePicker(page, blurPicker)).toMatchObject({
        options: ["Alpha", "Beta"],
        searchable: true,
      });
      expect(await modal.evaluate((el) => (el as HTMLDialogElement).open)).toBe(
        true,
      );
      expect(await page.evaluate("window.modalEscapes")).toBe(0);

      expect(await choosePageOption(page, blurPicker, "Beta")).toMatchObject({
        ok: true,
        observedValue: "Beta",
      });
      expect(await modal.evaluate((el) => (el as HTMLDialogElement).open)).toBe(
        true,
      );
      expect(await page.evaluate("window.modalEscapes")).toBe(0);

      expect(
        await inspectPagePicker(page, escPicker, { query: "Del" }),
      ).toEqual({
        options: ["Delta"],
        searchable: true,
        totalCount: null,
      });
      expect(await modal.evaluate((el) => (el as HTMLDialogElement).open)).toBe(
        true,
      );
      expect(await page.evaluate("window.modalEscapes")).toBe(0);

      expect(await choosePageOption(page, escPicker, "Gamma")).toMatchObject({
        ok: true,
        observedValue: "Gamma",
      });
      expect(await modal.evaluate((el) => (el as HTMLDialogElement).open)).toBe(
        true,
      );
      expect(await page.evaluate("window.modalEscapes")).toBe(0);

      // Even a failing choosePageOption (missing option) must leave the modal open.
      expect(await choosePageOption(page, blurPicker, "Missing")).toMatchObject(
        {
          ok: false,
        },
      );
      expect(await modal.evaluate((el) => (el as HTMLDialogElement).open)).toBe(
        true,
      );
      expect(await page.evaluate("window.modalEscapes")).toBe(0);
    },
  );
}, 30_000);

test("readWholeList recovers 100% of rows with honest complete:true on local dynamic-height virtualized and non-virtualized lists", async () => {
  await withPage(
    `
    <style>
      .scroller { width: 280px; height: 180px; overflow-y: auto; border: 1px solid #999; position: relative; }
      #dynVirtualSpacer { position: relative; width: 100%; }
      .vrow { position: absolute; left: 0; right: 0; box-sizing: border-box; padding: 4px 8px; }
      #dynLocalList { list-style: none; margin: 0; padding: 0; }
      #dynLocalList li { box-sizing: border-box; padding: 4px 8px; height: 28px; }
    </style>
    <div id="dynVirtual" class="scroller" role="listbox">
      <div id="dynVirtualSpacer"></div>
    </div>
    <ul id="dynLocalList" class="scroller" role="listbox"></ul>
    <script>
      // (1) Client-side dynamic-height virtualized list: 90 items, estimated 28px -> measured 28..76px.
      const total = 90;
      const estimated = 28;
      const actualHeights = Array.from({ length: total }, (_, i) => 28 + (i % 4) * 16);
      const measured = new Array(total).fill(estimated);
      const vScroller = document.getElementById("dynVirtual");
      const vSpacer = document.getElementById("dynVirtualSpacer");

      function offsets() {
        const starts = new Array(total);
        let y = 0;
        for (let i = 0; i < total; i++) {
          starts[i] = y;
          y += measured[i];
        }
        return { starts, totalHeight: y };
      }

      function renderVirtual() {
        let { starts, totalHeight } = offsets();
        const top = vScroller.scrollTop;
        const bottom = top + vScroller.clientHeight;
        let changed = false;
        let first = 0;
        while (first < total && starts[first] + measured[first] < top - 40) first++;
        let last = first;
        while (last < total && starts[last] < bottom + 40) {
          if (measured[last] !== actualHeights[last]) {
            measured[last] = actualHeights[last];
            changed = true;
          }
          last++;
        }
        if (changed) ({ starts, totalHeight } = offsets());
        vSpacer.style.height = totalHeight + "px";
        vSpacer.replaceChildren();
        for (let i = first; i < Math.min(last + 1, total); i++) {
          const row = document.createElement("div");
          row.className = "vrow";
          row.setAttribute("role", "option");
          row.style.top = starts[i] + "px";
          row.style.height = measured[i] + "px";
          row.textContent = "Dynamic Item " + String(i + 1).padStart(3, "0");
          vSpacer.appendChild(row);
        }
      }
      renderVirtual();
      vScroller.addEventListener("scroll", renderVirtual);

      // (2) Non-virtualized list whose row heights expand dynamically on scroll (e.g. accordion/measure).
      const localList = document.getElementById("dynLocalList");
      for (let i = 0; i < 60; i++) {
        const li = document.createElement("li");
        li.setAttribute("role", "option");
        li.textContent = "Expandable Row " + String(i + 1).padStart(3, "0");
        localList.appendChild(li);
      }
      localList.addEventListener("scroll", () => {
        const vr = localList.getBoundingClientRect();
        for (const li of localList.querySelectorAll("li")) {
          const r = li.getBoundingClientRect();
          if (r.bottom >= vr.top && r.top <= vr.bottom) {
            li.style.height = "64px";
          }
        }
      });
    </script>
    `,
    async (page) => {
      const virtualRead = await readWholeList(
        page.locator("#dynVirtual"),
        null,
        {
          allowRemotePagination: false,
        },
      );
      expect(virtualRead.complete).toBe(true);
      expect(virtualRead.options).toHaveLength(90);
      expect(virtualRead.options[0]).toBe("Dynamic Item 001");
      expect(virtualRead.options[44]).toBe("Dynamic Item 045");
      expect(virtualRead.options[89]).toBe("Dynamic Item 090");

      const localRead = await readWholeList(
        page.locator("#dynLocalList"),
        null,
        {
          allowRemotePagination: false,
        },
      );
      expect(localRead.complete).toBe(true);
      expect(localRead.options).toHaveLength(60);
      expect(localRead.options[0]).toBe("Expandable Row 001");
      expect(localRead.options[59]).toBe("Expandable Row 060");
    },
  );
}, 30_000);

test("readWholeList recovers 100% of rows with honest complete:true on a 150ms debounced virtual list", async () => {
  await withPage(
    `
    <style>
      #debouncedList { width: 280px; height: 180px; overflow-y: auto; border: 1px solid #999; position: relative; }
      #debouncedSpacer { position: relative; width: 100%; }
      .drow { position: absolute; left: 0; right: 0; height: 28px; line-height: 28px; padding: 0 8px; }
    </style>
    <div id="debouncedList" role="listbox">
      <div id="debouncedSpacer"></div>
    </div>
    <script>
      const total = 60;
      const rowHeight = 28;
      const scroller = document.getElementById("debouncedList");
      const spacer = document.getElementById("debouncedSpacer");
      spacer.style.height = total * rowHeight + "px";

      function renderWindow() {
        const start = Math.max(0, Math.floor(scroller.scrollTop / rowHeight));
        const end = Math.min(total, Math.ceil((scroller.scrollTop + scroller.clientHeight) / rowHeight) + 1);
        spacer.replaceChildren();
        for (let i = start; i < end; i++) {
          const row = document.createElement("div");
          row.className = "drow";
          row.setAttribute("role", "option");
          row.style.top = i * rowHeight + "px";
          row.textContent = "Debounced " + String(i + 1).padStart(3, "0");
          spacer.appendChild(row);
        }
      }
      renderWindow();
      let debounceTimer = null;
      scroller.addEventListener("scroll", () => {
        if (debounceTimer) clearTimeout(debounceTimer);
        debounceTimer = setTimeout(renderWindow, 150);
      });
    </script>
    `,
    async (page) => {
      const read = await readWholeList(page.locator("#debouncedList"), null, {
        allowRemotePagination: false,
      });
      expect(read.complete).toBe(true);
      expect(read.options).toHaveLength(60);
      for (let i = 1; i <= 60; i++) {
        expect(read.options).toContain(
          `Debounced ${String(i).padStart(3, "0")}`,
        );
      }
    },
  );
}, 30_000);

test("mid-settle AbortSignal exits with AbortError and cleans up listeners/globals", async () => {
  await withPage(
    `
    <button id="slowTrigger" type="button" aria-haspopup="listbox" aria-expanded="false" aria-controls="slowList">
      Choose slow option
    </button>
    <ul id="slowList" role="listbox" aria-busy="true" hidden>
      <li role="option">Loading…</li>
    </ul>
    <script>
      const trigger = document.getElementById("slowTrigger");
      const list = document.getElementById("slowList");
      window.openCount = 0;
      trigger.onclick = () => {
        window.openCount++;
        list.hidden = false;
        trigger.setAttribute("aria-expanded", "true");
        if (list.getAttribute("aria-busy") === "true") {
          setTimeout(() => window.__onSlowListSettling?.(), 50);
        }
      };
      trigger.onkeydown = (e) => {
        if (e.key === "Escape") {
          list.hidden = true;
          trigger.setAttribute("aria-expanded", "false");
        }
      };
    </script>
    `,
    async (page) => {
      const trigger = page.locator("#slowTrigger");
      let onSettling: (() => void) | null = null;
      await page.exposeFunction("__onSlowListSettling", () => {
        onSettling?.();
      });

      // (1) Abort during inspectPagePicker -> settle()
      const inspectController = new AbortController();
      onSettling = () => inspectController.abort();
      let inspectErr: unknown;
      try {
        await inspectPagePicker(page, trigger, {
          signal: inspectController.signal,
        });
      } catch (err) {
        inspectErr = err;
      } finally {
        onSettling = null;
      }
      expect(inspectErr).toBeInstanceOf(Error);
      expect((inspectErr as Error).name).toBe("AbortError");
      expect(inspectController.signal.aborted).toBe(true);
      expect(await page.evaluate("window.openCount")).toBe(1);
      expect(await page.locator("#slowList").isHidden()).toBe(true);
      expect(await trigger.getAttribute("aria-expanded")).toBe("false");

      // (2) Abort during choosePageOption -> settle()
      const chooseController = new AbortController();
      onSettling = () => chooseController.abort();
      let chooseErr: unknown;
      try {
        await choosePageOption(page, trigger, "Never Arrives", {
          signal: chooseController.signal,
        });
      } catch (err) {
        chooseErr = err;
      } finally {
        onSettling = null;
      }
      expect(chooseErr).toBeInstanceOf(Error);
      expect((chooseErr as Error).name).toBe("AbortError");
      expect(chooseController.signal.aborted).toBe(true);
      expect(await page.evaluate("window.openCount")).toBe(2);

      // Page stays usable and clean.
      const leakedKeys = await page.evaluate(() =>
        Object.keys(globalThis).filter((key) =>
          key.startsWith("__nestorReadListCancel_"),
        ),
      );
      expect(leakedKeys).toEqual([]);
      expect(await page.locator("#slowList").isHidden()).toBe(true);
      expect(await trigger.getAttribute("aria-expanded")).toBe("false");

      await page.evaluate(() => {
        const list = document.getElementById("slowList")!;
        const button = document.getElementById("slowTrigger")!;
        list.removeAttribute("aria-busy");
        list.replaceChildren();
        const row = document.createElement("li");
        row.setAttribute("role", "option");
        row.textContent = "Ready Option";
        row.onclick = () => {
          button.textContent = "Ready Option";
          list.hidden = true;
          button.setAttribute("aria-expanded", "false");
        };
        list.appendChild(row);
      });
      expect(
        await choosePageOption(page, trigger, "Ready Option"),
      ).toMatchObject({
        ok: true,
        observedValue: "Ready Option",
      });
    },
  );
}, 30_000);

test("delayed no-match + post-clear select fallback on a remote paginated catalog keeps optionList.complete false", async () => {
  await withPage(
    floatingAjaxCatalogHtml
      .replace(
        `window.pagesLoaded = 0;`,
        `window.pagesLoaded = 0; window.paginationAppends = 0;`,
      )
      .replace(
        `const slice = items.slice(start, start + pageSize);
      for (const label of slice) appendOption(label);`,
        `const slice = items.slice(start, start + pageSize);
      if (reset && slice.length === 0) {
        const empty = document.createElement("li");
        empty.textContent = "No results found";
        list.appendChild(empty);
      } else {
        for (const label of slice) appendOption(label);
      }`,
      )
      .replace(
        `renderPage(false);`,
        `window.paginationAppends++; renderPage(false);`,
      ),
    async (page) => {
      const trigger = page.locator("#catalogTrigger");
      const result = await choosePageOption(
        page,
        trigger,
        "Atlantis University",
      );
      expect(result.ok).toBe(false);
      expect(result.optionList?.complete).toBe(false);
      expect(
        await page.evaluate("window.paginationAppends"),
      ).toBeLessThanOrEqual(1);
      expect(await page.locator(".catalog-sheet").count()).toBe(0);
    },
  );
}, 30_000);

test("choosePageOption reports per-page onProgress during long multi-page scans", async () => {
  await withPage(
    `
    <style>
      #pagedList { list-style: none; margin: 0; padding: 0; width: 260px; height: 160px; overflow-y: auto; border: 1px solid #999; }
      #pagedList li { height: 28px; line-height: 28px; padding: 0 8px; }
    </style>
    <button id="pagedTrigger" type="button" aria-haspopup="listbox" aria-expanded="false" aria-controls="pagedList">
      Select item
    </button>
    <ul id="pagedList" role="listbox" hidden></ul>
    <script>
      const trigger = document.getElementById("pagedTrigger");
      const list = document.getElementById("pagedList");
      const totalPages = 5;
      const pageSize = 20;
      let loadedPages = 0;
      let loading = false;

      function appendPage() {
        const start = loadedPages * pageSize;
        for (let i = 0; i < pageSize; i++) {
          const li = document.createElement("li");
          li.setAttribute("role", "option");
          const label = "Item " + String(start + i + 1).padStart(3, "0");
          li.textContent = label;
          li.onclick = () => {
            trigger.textContent = label;
            list.hidden = true;
            trigger.setAttribute("aria-expanded", "false");
          };
          list.appendChild(li);
        }
        loadedPages++;
      }

      trigger.onclick = () => {
        if (loadedPages === 0) appendPage();
        list.hidden = false;
        trigger.setAttribute("aria-expanded", "true");
      };
      list.addEventListener("scroll", () => {
        if (loading || loadedPages >= totalPages) return;
        if (list.scrollTop + list.clientHeight >= list.scrollHeight - 4) {
          loading = true;
          setTimeout(() => {
            appendPage();
            loading = false;
          }, 50);
        }
      });
    </script>
    `,
    async (page) => {
      let progressCalls = 0;
      const result = await choosePageOption(
        page,
        page.locator("#pagedTrigger"),
        "Item 095",
        {
          onProgress: () => {
            progressCalls++;
          },
        },
      );
      expect(result).toMatchObject({
        ok: true,
        observedValue: "Item 095",
      });
      expect(progressCalls).toBeGreaterThanOrEqual(4);
    },
  );
}, 30_000);

test("inspectPagePicker never treats pre-existing inputs in a sibling dropdown-layout wrapper as the picker search box", async () => {
  await withPage(
    `
    <div class="dropdown-layout">
      <input id="coverLetter" type="text" aria-label="Cover letter" value="My cover note" />
      <ul id="roleList" role="listbox" hidden>
        <li role="option">Alpha</li>
        <li role="option">Beta</li>
      </ul>
    </div>
    <div class="dropdown-wrapper">
      <button id="roleTrigger" type="button" aria-haspopup="listbox" aria-expanded="false" aria-controls="roleList">
        Pick option
      </button>
      <input id="pageSearch" type="search" aria-label="Site search" value="keep me" />
    </div>
    <script>
      window.coverLetterInputs = 0;
      window.pageSearchInputs = 0;
      document.getElementById("coverLetter").addEventListener("input", () => {
        window.coverLetterInputs++;
      });
      document.getElementById("pageSearch").addEventListener("input", () => {
        window.pageSearchInputs++;
      });
      const trigger = document.getElementById("roleTrigger");
      const list = document.getElementById("roleList");
      trigger.onclick = () => {
        const open = list.hidden;
        list.hidden = !open;
        trigger.setAttribute("aria-expanded", open ? "true" : "false");
      };
      trigger.onkeydown = (e) => {
        if (e.key === "Escape") {
          list.hidden = true;
          trigger.setAttribute("aria-expanded", "false");
        }
      };
    </script>
    `,
    async (page) => {
      const inspected = await inspectPagePicker(
        page,
        page.locator("#roleTrigger"),
        { query: "Beta" },
      );
      expect(inspected).toEqual({
        options: ["Alpha", "Beta"],
        searchable: false,
        totalCount: 2,
      });
      expect(await page.evaluate("window.coverLetterInputs")).toBe(0);
      expect(await page.evaluate("window.pageSearchInputs")).toBe(0);
      expect(await page.locator("#coverLetter").inputValue()).toBe(
        "My cover note",
      );
      expect(await page.locator("#pageSearch").inputValue()).toBe("keep me");
    },
  );
}, 30_000);

test("choosePageOption restores a pre-populated combobox's committed value when the requested label is not offered", async () => {
  await withPage(
    `
    <label for="countryCombo">Country</label>
    <input id="countryCombo" role="combobox" aria-expanded="false" aria-controls="countryList" value="Kosovo" />
    <ul id="countryList" role="listbox" hidden></ul>
    <script>
      const items = ["Kosovo", "Germany", "Albania"];
      const input = document.getElementById("countryCombo");
      const list = document.getElementById("countryList");
      window.committedValue = "Kosovo";

      function render(filter) {
        const needle = (filter || "").trim().toLowerCase();
        list.innerHTML = "";
        const matches = items.filter((item) => !needle || item.toLowerCase().includes(needle));
        for (const label of matches) {
          const li = document.createElement("li");
          li.setAttribute("role", "option");
          li.textContent = label;
          if (label === window.committedValue) li.setAttribute("aria-selected", "true");
          li.onclick = () => {
            window.committedValue = label;
            input.value = label;
            list.hidden = true;
            input.setAttribute("aria-expanded", "false");
          };
          list.appendChild(li);
        }
      }

      input.addEventListener("click", () => {
        render("");
        list.hidden = false;
        input.setAttribute("aria-expanded", "true");
      });
      input.addEventListener("input", () => {
        window.committedValue = "";
        render(input.value);
        list.hidden = false;
        input.setAttribute("aria-expanded", "true");
      });
      input.addEventListener("keydown", (e) => {
        if (e.key === "Escape") {
          list.hidden = true;
          input.setAttribute("aria-expanded", "false");
        }
      });
    </script>
    `,
    async (page) => {
      const result = await choosePageOption(
        page,
        page.locator("#countryCombo"),
        "Mars",
      );
      expect(result).toMatchObject({
        ok: false,
        reason: "option_not_offered",
      });
      expect(await page.locator("#countryCombo").inputValue()).toBe("Kosovo");
      expect(await page.evaluate("window.committedValue")).toBe("Kosovo");
    },
  );
}, 30_000);

test("mid-operation AbortSignal cleanup never hangs when requestAnimationFrame is suspended", async () => {
  await withPage(
    `
    <button id="rafTrigger" type="button" aria-haspopup="listbox" aria-expanded="false" aria-controls="rafList">
      Select
    </button>
    <ul id="rafList" role="listbox" aria-busy="true" hidden>
      <li role="option">Loading…</li>
    </ul>
    <script>
      // Simulate a background/throttled tab where requestAnimationFrame never fires.
      window.rafCallbacksRun = 0;
      window.openCount = 0;
      window.requestAnimationFrame = () => 0;
      const trigger = document.getElementById("rafTrigger");
      const list = document.getElementById("rafList");
      trigger.onclick = () => {
        window.openCount++;
        list.hidden = false;
        trigger.setAttribute("aria-expanded", "true");
        setTimeout(() => window.__onRafListSettling?.(), 50);
      };
      trigger.onkeydown = (e) => {
        if (e.key === "Escape") {
          list.hidden = true;
          trigger.setAttribute("aria-expanded", "false");
        }
      };
    </script>
    `,
    async (page) => {
      const trigger = page.locator("#rafTrigger");
      const controller = new AbortController();
      await page.exposeFunction("__onRafListSettling", () => {
        controller.abort();
      });
      let err: unknown;
      try {
        await inspectPagePicker(page, trigger, { signal: controller.signal });
      } catch (caught) {
        err = caught;
      }
      expect(err).toBeInstanceOf(Error);
      expect((err as Error).name).toBe("AbortError");
      expect(controller.signal.aborted).toBe(true);
      expect(await page.evaluate("window.openCount")).toBe(1);
      expect(await page.evaluate("window.rafCallbacksRun")).toBe(0);
      expect(await page.locator("#rafList").isHidden()).toBe(true);
      expect(await trigger.getAttribute("aria-expanded")).toBe("false");
      const leakedKeys = await page.evaluate(() =>
        Object.keys(globalThis).filter((key) =>
          key.startsWith("__nestorReadListCancel_"),
        ),
      );
      expect(leakedKeys).toEqual([]);
    },
  );
}, 30_000);

test("small 3-row debounced virtual list with 2-row viewport reads every row without claiming false early completeness", async () => {
  await withPage(
    `
    <style>
      #smallVirt { list-style: none; margin: 0; padding: 0; width: 220px; height: 80px; overflow-y: auto; position: relative; border: 1px solid #999; }
      #smallVirtSpacer { height: 120px; position: relative; }
      .vrow { position: absolute; left: 0; right: 0; height: 40px; line-height: 40px; padding: 0 8px; box-sizing: border-box; }
    </style>
    <button id="smallVirtTrigger" type="button" aria-haspopup="listbox" aria-expanded="false" aria-controls="smallVirt">
      Select
    </button>
    <div id="smallVirt" role="listbox" hidden>
      <div id="smallVirtSpacer"></div>
    </div>
    <script>
      const trigger = document.getElementById("smallVirtTrigger");
      const list = document.getElementById("smallVirt");
      const spacer = document.getElementById("smallVirtSpacer");
      const items = ["Option One", "Option Two", "Option Three"];
      let debounceTimer = null;

      function renderWindow() {
        const start = Math.floor(list.scrollTop / 40);
        const end = Math.min(items.length, start + 2);
        spacer.innerHTML = "";
        for (let i = start; i < end; i++) {
          const row = document.createElement("div");
          row.className = "vrow";
          row.setAttribute("role", "option");
          row.style.top = (i * 40) + "px";
          row.textContent = items[i];
          spacer.appendChild(row);
        }
      }

      trigger.onclick = () => {
        list.hidden = false;
        trigger.setAttribute("aria-expanded", "true");
        renderWindow();
      };
      list.addEventListener("scroll", () => {
        clearTimeout(debounceTimer);
        debounceTimer = setTimeout(renderWindow, 150);
      });
      trigger.onkeydown = (e) => {
        if (e.key === "Escape") {
          list.hidden = true;
          trigger.setAttribute("aria-expanded", "false");
        }
      };
    </script>
    `,
    async (page) => {
      const inspected = await inspectPagePicker(
        page,
        page.locator("#smallVirtTrigger"),
      );
      expect(inspected).toEqual({
        options: ["Option One", "Option Two", "Option Three"],
        searchable: false,
        totalCount: 3,
      });
    },
  );
}, 30_000);

test("compact 3-row 16px debounced virtual list with 40px viewport reads all 3 rows", async () => {
  await withPage(
    `
    <style>
      #compactVirt { list-style: none; margin: 0; padding: 0; width: 220px; height: 40px; overflow-y: auto; position: relative; border: 1px solid #999; box-sizing: content-box; }
      #compactVirtSpacer { height: 48px; position: relative; }
      .cvrow { position: absolute; left: 0; right: 0; height: 16px; line-height: 16px; font-size: 12px; padding: 0 6px; box-sizing: border-box; }
    </style>
    <button id="compactVirtTrigger" type="button" aria-haspopup="listbox" aria-expanded="false" aria-controls="compactVirt">
      Select
    </button>
    <div id="compactVirt" role="listbox" hidden>
      <div id="compactVirtSpacer"></div>
    </div>
    <script>
      const trigger = document.getElementById("compactVirtTrigger");
      const list = document.getElementById("compactVirt");
      const spacer = document.getElementById("compactVirtSpacer");
      const items = ["Tiny One", "Tiny Two", "Tiny Three"];
      let debounceTimer = null;

      function renderWindow() {
        const start = list.scrollTop > 0 ? 1 : 0;
        const end = Math.min(items.length, start + 2);
        spacer.innerHTML = "";
        for (let i = start; i < end; i++) {
          const row = document.createElement("div");
          row.className = "cvrow";
          row.setAttribute("role", "option");
          row.style.top = (i * 16) + "px";
          row.textContent = items[i];
          spacer.appendChild(row);
        }
      }

      trigger.onclick = () => {
        list.hidden = false;
        trigger.setAttribute("aria-expanded", "true");
        renderWindow();
      };
      list.addEventListener("scroll", () => {
        clearTimeout(debounceTimer);
        debounceTimer = setTimeout(renderWindow, 150);
      });
      trigger.onkeydown = (e) => {
        if (e.key === "Escape") {
          list.hidden = true;
          trigger.setAttribute("aria-expanded", "false");
        }
      };
    </script>
    `,
    async (page) => {
      const inspected = await inspectPagePicker(
        page,
        page.locator("#compactVirtTrigger"),
      );
      expect(inspected).toEqual({
        options: ["Tiny One", "Tiny Two", "Tiny Three"],
        searchable: false,
        totalCount: 3,
      });
    },
  );
}, 30_000);

test("choosePageOption retry after picker search input unmounts keeps pre-open ownership context and never types into an unrelated site search field", async () => {
  await withPage(
    `
    <div class="dropdown-host">
      <button id="swapTrigger" type="button" aria-haspopup="listbox" aria-expanded="false" aria-controls="swapList">
        Pick role
      </button>
      <input id="unrelatedSiteSearch" type="search" aria-label="Site search" value="keep untouched" />
      <div id="swapSheet" class="dropdown-sheet" hidden>
        <div id="searchSlot"></div>
        <ul id="swapList" role="listbox"></ul>
      </div>
    </div>
    <script>
      window.unrelatedInputs = 0;
      document.getElementById("unrelatedSiteSearch").addEventListener("input", () => {
        window.unrelatedInputs++;
      });
      const trigger = document.getElementById("swapTrigger");
      const sheet = document.getElementById("swapSheet");
      const slot = document.getElementById("searchSlot");
      const list = document.getElementById("swapList");

      trigger.onclick = () => {
        sheet.hidden = false;
        trigger.setAttribute("aria-expanded", "true");
        if (!slot.firstChild) {
          const inp = document.createElement("input");
          inp.type = "text";
          inp.setAttribute("aria-label", "Filter roles");
          inp.addEventListener("input", () => {
            if (inp.value === "") {
              // Simulate picker replacing/removing its search box on clear.
              inp.remove();
            }
            list.innerHTML = "<li>No results found</li>";
          });
          slot.appendChild(inp);
        }
      };
      trigger.onkeydown = (e) => {
        if (e.key === "Escape") {
          sheet.hidden = true;
          trigger.setAttribute("aria-expanded", "false");
        }
      };
    </script>
    `,
    async (page) => {
      const result = await choosePageOption(
        page,
        page.locator("#swapTrigger"),
        "Unicorn Architect",
      );
      expect(result.ok).toBe(false);
      expect(await page.evaluate("window.unrelatedInputs")).toBe(0);
      expect(await page.locator("#unrelatedSiteSearch").inputValue()).toBe(
        "keep untouched",
      );
    },
  );
}, 30_000);

test("choosePageOption rollback re-commits a pre-populated combobox even when its option list reloads asynchronously (200ms)", async () => {
  await withPage(
    `
    <label for="asyncCountry">Country</label>
    <input id="asyncCountry" role="combobox" aria-expanded="false" aria-controls="asyncCountryList" value="Kosovo" />
    <ul id="asyncCountryList" role="listbox" hidden></ul>
    <script>
      const items = ["Kosovo", "Germany", "Albania"];
      const input = document.getElementById("asyncCountry");
      const list = document.getElementById("asyncCountryList");
      window.committedAsyncCountry = "Kosovo";
      let timer = null;

      function scheduleRender(filter) {
        clearTimeout(timer);
        list.setAttribute("aria-busy", "true");
        list.innerHTML = "<li role='option'>Loading…</li>";
        list.hidden = false;
        input.setAttribute("aria-expanded", "true");
        timer = setTimeout(() => {
          list.removeAttribute("aria-busy");
          list.innerHTML = "";
          const needle = (filter || "").trim().toLowerCase();
          const matches = items.filter((item) => !needle || item.toLowerCase().includes(needle));
          if (matches.length === 0) {
            const empty = document.createElement("li");
            empty.textContent = "No results found";
            list.appendChild(empty);
            return;
          }
          for (const label of matches) {
            const li = document.createElement("li");
            li.setAttribute("role", "option");
            li.textContent = label;
            if (label === window.committedAsyncCountry) li.setAttribute("aria-selected", "true");
            li.onclick = () => {
              window.committedAsyncCountry = label;
              input.value = label;
              list.hidden = true;
              input.setAttribute("aria-expanded", "false");
            };
            list.appendChild(li);
          }
        }, 200);
      }

      input.addEventListener("click", () => scheduleRender(""));
      input.addEventListener("input", () => {
        window.committedAsyncCountry = "";
        scheduleRender(input.value);
      });
      input.addEventListener("keydown", (e) => {
        if (e.key === "Escape") {
          list.hidden = true;
          input.setAttribute("aria-expanded", "false");
        }
      });
    </script>
    `,
    async (page) => {
      const result = await choosePageOption(
        page,
        page.locator("#asyncCountry"),
        "Mars",
      );
      expect(result).toMatchObject({
        ok: false,
        reason: "option_not_offered",
      });
      expect(await page.locator("#asyncCountry").inputValue()).toBe("Kosovo");
      expect(await page.evaluate("window.committedAsyncCountry")).toBe(
        "Kosovo",
      );
    },
  );
}, 30_000);

test("aborting choosePageOption mid-search still re-commits a pre-populated async combobox while throwing AbortError", async () => {
  await withPage(
    `
    <label for="abortAsyncCountry">Country</label>
    <input id="abortAsyncCountry" role="combobox" aria-expanded="false" aria-controls="abortAsyncCountryList" value="Kosovo" />
    <ul id="abortAsyncCountryList" role="listbox" hidden></ul>
    <script>
      const items = ["Kosovo", "Germany", "Albania"];
      const input = document.getElementById("abortAsyncCountry");
      const list = document.getElementById("abortAsyncCountryList");
      window.committedAbortAsyncCountry = "Kosovo";
      let timer = null;

      function scheduleRender(filter) {
        clearTimeout(timer);
        list.setAttribute("aria-busy", "true");
        list.innerHTML = "<li role='option'>Loading…</li>";
        list.hidden = false;
        input.setAttribute("aria-expanded", "true");
        const delay = (filter || "").trim().toLowerCase() === "mars" ? 2_500 : 180;
        timer = setTimeout(() => {
          list.removeAttribute("aria-busy");
          list.innerHTML = "";
          const needle = (filter || "").trim().toLowerCase();
          const matches = items.filter((item) => !needle || item.toLowerCase().includes(needle));
          for (const label of matches) {
            const li = document.createElement("li");
            li.setAttribute("role", "option");
            li.textContent = label;
            if (label === window.committedAbortAsyncCountry) li.setAttribute("aria-selected", "true");
            li.onclick = () => {
              window.committedAbortAsyncCountry = label;
              input.value = label;
              list.hidden = true;
              input.setAttribute("aria-expanded", "false");
            };
            list.appendChild(li);
          }
        }, delay);
      }

      input.addEventListener("click", () => scheduleRender(""));
      input.addEventListener("input", () => {
        window.committedAbortAsyncCountry = "";
        scheduleRender(input.value);
      });
      input.addEventListener("keydown", (e) => {
        if (e.key === "Escape") {
          list.hidden = true;
          input.setAttribute("aria-expanded", "false");
        }
      });
    </script>
    `,
    async (page) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 500);
      let caught: unknown;
      try {
        await choosePageOption(
          page,
          page.locator("#abortAsyncCountry"),
          "Mars",
          { signal: controller.signal },
        );
      } catch (err) {
        caught = err;
      } finally {
        clearTimeout(timer);
      }
      expect(caught).toBeInstanceOf(Error);
      expect((caught as Error).name).toBe("AbortError");
      expect(await page.locator("#abortAsyncCountry").inputValue()).toBe(
        "Kosovo",
      );
      expect(await page.evaluate("window.committedAbortAsyncCountry")).toBe(
        "Kosovo",
      );
    },
  );
}, 30_000);

test("inspectPagePicker and choosePageOption treat non-disabled empty sentinel rows as empty results while preserving real options", async () => {
  await withPage(
    `
    <label for="sentinelSearch">Skills</label>
    <input id="sentinelSearch" role="combobox" aria-expanded="false" aria-controls="sentinelList" />
    <ul id="sentinelList" role="listbox" hidden></ul>

    <label for="alwaysEmpty">Empty Picker</label>
    <input id="alwaysEmpty" role="combobox" aria-expanded="false" aria-controls="alwaysEmptyList" />
    <ul id="alwaysEmptyList" role="listbox" hidden>
      <li role="option">No results found</li>
    </ul>

    <script>
      const catalog = [
        "No preference",
        "None of the above",
        "I have no results yet",
        "No options trading experience",
        "Searching for a job",
        "No match",
        "No matches",
        "TypeScript",
      ];
      const sentinelMessages = {
        "zzz1": "No results found",
        "zzz2": "No options available",
        "zzz3": "No matches found",
        "zzz4": "No matching options",
        "zzz5": "Nothing found",
        "zzz6": "0 results",
      };
      const input = document.getElementById("sentinelSearch");
      const list = document.getElementById("sentinelList");

      function render(filter) {
        const needle = (filter || "").trim().toLowerCase();
        list.innerHTML = "";
        const sentinel = sentinelMessages[needle];
        const matches = sentinel
          ? []
          : catalog.filter((item) => !needle || item.toLowerCase().includes(needle));
        if (matches.length === 0) {
          const li = document.createElement("li");
          li.setAttribute("role", "option");
          li.textContent = sentinel || "No results found";
          list.appendChild(li);
          return;
        }
        for (const label of matches) {
          const li = document.createElement("li");
          li.setAttribute("role", "option");
          li.textContent = label;
          li.onclick = () => {
            input.value = label;
            list.hidden = true;
            input.setAttribute("aria-expanded", "false");
          };
          list.appendChild(li);
        }
      }

      input.addEventListener("click", () => {
        list.hidden = false;
        input.setAttribute("aria-expanded", "true");
        render(input.value);
      });
      input.addEventListener("input", () => {
        list.hidden = false;
        input.setAttribute("aria-expanded", "true");
        render(input.value);
      });
      input.addEventListener("keydown", (e) => {
        if (e.key === "Escape") {
          list.hidden = true;
          input.setAttribute("aria-expanded", "false");
        }
      });

      const emptyInput = document.getElementById("alwaysEmpty");
      const emptyList = document.getElementById("alwaysEmptyList");
      emptyInput.addEventListener("click", () => {
        emptyList.hidden = false;
        emptyInput.setAttribute("aria-expanded", "true");
      });
      emptyInput.addEventListener("input", () => {
        emptyList.hidden = false;
        emptyInput.setAttribute("aria-expanded", "true");
      });
      emptyInput.addEventListener("keydown", (e) => {
        if (e.key === "Escape") {
          emptyList.hidden = true;
          emptyInput.setAttribute("aria-expanded", "false");
        }
      });
    </script>
    `,
    async (page) => {
      // Unfiltered inspection preserves genuine labels containing "no", "no results", "no options".
      const full = await inspectPagePicker(
        page,
        page.locator("#sentinelSearch"),
      );
      expect(full.options).toEqual([
        "No preference",
        "None of the above",
        "I have no results yet",
        "No options trading experience",
        "Searching for a job",
        "No match",
        "No matches",
        "TypeScript",
      ]);

      // Filtered queries rendering non-disabled <li role="option"> sentinel rows report options: [].
      for (const query of ["zzz1", "zzz2", "zzz3", "zzz4", "zzz5", "zzz6"]) {
        const inspected = await inspectPagePicker(
          page,
          page.locator("#sentinelSearch"),
          { query },
        );
        expect(inspected).toEqual({
          options: [],
          searchable: true,
          totalCount: null,
        });
      }

      // Opening a picker whose only row is a non-disabled <li role="option">No results found</li> reports 0 options.
      const emptyInspected = await inspectPagePicker(
        page,
        page.locator("#alwaysEmpty"),
      );
      expect(emptyInspected.options).toEqual([]);

      // choosePageOption never reports "No results found" as an offered choice.
      const missingResult = await choosePageOption(
        page,
        page.locator("#sentinelSearch"),
        "UnicornLang",
      );
      expect(missingResult.ok).toBe(false);
      if (!missingResult.ok) {
        expect(missingResult.offeredOptions).not.toContain("No results found");
        expect(missingResult.offeredOptions).toContain("TypeScript");
      }
      expect(missingResult.optionList?.options).not.toContain(
        "No results found",
      );

      // Selecting a genuinely offered "No match" or "No matches" option works
      // end-to-end even when filtering leaves it as the sole enabled row.
      const noMatchChoice = await choosePageOption(
        page,
        page.locator("#sentinelSearch"),
        "No match",
      );
      expect(noMatchChoice.ok).toBe(true);
      if (noMatchChoice.ok) {
        expect(noMatchChoice.observedValue).toBe("No match");
      }
      const noMatchesChoice = await choosePageOption(
        page,
        page.locator("#sentinelSearch"),
        "No matches",
      );
      expect(noMatchesChoice.ok).toBe(true);
      if (noMatchesChoice.ok) {
        expect(noMatchesChoice.observedValue).toBe("No matches");
      }

      // On a picker that only ever shows "No results found", choosePageOption reports 0 options.
      const emptyChoice = await choosePageOption(
        page,
        page.locator("#alwaysEmpty"),
        "UnicornLang",
      );
      expect(emptyChoice.ok).toBe(false);
      expect(emptyChoice.optionList?.options).toEqual([]);
    },
  );
}, 30_000);

test("choosePageOption strips leading and trailing close-button glyphs and child remove nodes from multi-select chips", async () => {
  await withPage(
    `
    <div class="select-shell" id="chipShell">
      <label for="skillCombo">Skills</label>
      <ul class="selected-chips" role="list" id="skillChips"></ul>
      <input id="skillCombo" role="combobox" aria-expanded="false" aria-controls="skillList" aria-multiselectable="true" />
      <ul id="skillList" role="listbox" aria-multiselectable="true" hidden>
        <li role="option" data-style="leading-glyph">React</li>
        <li role="option" data-style="leading-remove-span">Kosovo (under UNSCR 1244/99)</li>
        <li role="option" data-style="trailing-glyph">TypeScript</li>
        <li role="option" data-style="leading-close-anchor">x86 Architecture</li>
        <li role="option" data-style="leading-glyph">Next.js</li>
      </ul>
    </div>

    <div class="held-listbox-shell">
      <label for="heldCombo">Frameworks</label>
      <ul role="listbox" aria-label="Selected frameworks" id="heldListbox"></ul>
      <input id="heldCombo" role="combobox" aria-expanded="false" aria-controls="frameworkPopup" />
      <ul id="frameworkPopup" role="listbox" style="position:absolute" hidden>
        <li role="option">React</li>
      </ul>
    </div>

    <script>
      const input = document.getElementById("skillCombo");
      const list = document.getElementById("skillList");
      const chips = document.getElementById("skillChips");
      input.addEventListener("click", () => {
        list.hidden = false;
        input.setAttribute("aria-expanded", "true");
      });
      input.addEventListener("keydown", (e) => {
        if (e.key === "Escape") {
          list.hidden = true;
          input.setAttribute("aria-expanded", "false");
        }
      });
      list.addEventListener("click", (event) => {
        const option = event.target.closest("[role=option]");
        if (!option) return;
        const label = option.textContent.trim();
        const style = option.getAttribute("data-style");
        const li = document.createElement("li");
        li.setAttribute("role", "listitem");
        li.className = "chip";
        if (style === "leading-glyph") {
          li.textContent = "× " + label;
        } else if (style === "leading-remove-span") {
          li.innerHTML = '<span class="chip-remove">×</span> ' + label;
        } else if (style === "trailing-glyph") {
          li.textContent = label + " ×";
        } else if (style === "leading-close-anchor") {
          li.innerHTML = '<a class="chip-close">✕</a>' + label;
        }
        chips.appendChild(li);
        input.value = "";
        list.hidden = true;
        input.setAttribute("aria-expanded", "false");
      });

      const heldInput = document.getElementById("heldCombo");
      const heldPopup = document.getElementById("frameworkPopup");
      const heldListbox = document.getElementById("heldListbox");
      heldInput.addEventListener("click", () => {
        heldPopup.hidden = false;
        heldInput.setAttribute("aria-expanded", "true");
      });
      heldInput.addEventListener("keydown", (e) => {
        if (e.key === "Escape") {
          heldPopup.hidden = true;
          heldInput.setAttribute("aria-expanded", "false");
        }
      });
      heldPopup.addEventListener("click", (event) => {
        const option = event.target.closest("[role=option]");
        if (!option) return;
        const li = document.createElement("li");
        li.setAttribute("role", "option");
        li.textContent = "× " + option.textContent.trim();
        heldListbox.appendChild(li);
        heldInput.value = "";
        heldPopup.hidden = true;
        heldInput.setAttribute("aria-expanded", "false");
      });
    </script>
    `,
    async (page) => {
      for (const label of [
        "React",
        "Kosovo (under UNSCR 1244/99)",
        "TypeScript",
        "x86 Architecture",
        "Next.js",
      ]) {
        const chosen = await choosePageOption(
          page,
          page.locator("#skillCombo"),
          label,
        );
        expect(chosen.ok).toBe(true);
        if (chosen.ok) {
          expect(chosen.observedValue).toBe(label);
        }
      }

      // Inline held [role="listbox"] chip with leading "× " also commits cleanly in shownChoices.
      const heldChosen = await choosePageOption(
        page,
        page.locator("#heldCombo"),
        "React",
      );
      expect(heldChosen.ok).toBe(true);
      if (heldChosen.ok) {
        expect(heldChosen.observedValue).toBe("React");
      }
    },
  );
}, 30_000);

test("inspectPagePicker treats 'Searching for results…' as a loading notice rather than a selectable option", async () => {
  await withPage(
    `
    <label for="asyncSearch">School</label>
    <input id="asyncSearch" role="combobox" aria-expanded="false" aria-controls="asyncList" />
    <ul id="asyncList" role="listbox" hidden></ul>
    <script>
      const input = document.getElementById("asyncSearch");
      const list = document.getElementById("asyncList");
      input.addEventListener("click", () => {
        list.hidden = false;
        input.setAttribute("aria-expanded", "true");
        list.innerHTML = '<li role="option">Searching for results…</li>';
        setTimeout(() => {
          list.innerHTML = '<li role="option">MIT</li><li role="option">Stanford</li>';
        }, 180);
      });
      input.addEventListener("keydown", (event) => {
        if (event.key === "Escape") {
          list.hidden = true;
          input.setAttribute("aria-expanded", "false");
        }
      });
    </script>
    `,
    async (page) => {
      const inspected = await inspectPagePicker(
        page,
        page.locator("#asyncSearch"),
      );
      expect(inspected.options).toEqual(["MIT", "Stanford"]);
    },
  );
}, 30_000);

test("inspectPagePicker returns options from an already-expanded wrapper picker even when dismissal leaves it open", async () => {
  await withPage(
    `
    <div id="codeWrap" role="combobox" aria-expanded="true" style="position:relative">
      <input id="codeInput" type="text" placeholder="Search" />
    </div>
    <ul id="codeList" role="listbox" style="position:absolute;top:40px;left:8px;margin:0;padding:0;list-style:none">
      <li role="option">Kosovo (+383)</li>
      <li role="option">Kosovo (+386)</li>
      <li role="option">Albania (+355)</li>
    </ul>
    `,
    async (page) => {
      const inspected = await inspectPagePicker(
        page,
        page.locator("#codeInput"),
      );
      expect(inspected.options).toEqual([
        "Kosovo (+383)",
        "Kosovo (+386)",
        "Albania (+355)",
      ]);
    },
  );
}, 30_000);

test("choosePageOption searches dialing-code tokens on a nonempty-default popup, preserves a committed chip, and never mistakes an unmarked inline option row for a selection", async () => {
  await withPage(
    `
    <div style="position:relative;margin-bottom:120px">
      <label for="dialInput">Country Phone Code</label>
      <div id="dialWrap" data-prompt="phoneCode">
        <ul id="dialPills" role="listbox" aria-label="Selected phone code" style="position:static;margin:0;padding:0;list-style:none"></ul>
        <input id="dialInput" role="combobox" aria-controls="dialPopup" type="text" />
      </div>
      <ul id="dialPopup" role="listbox" style="position:absolute;top:52px;left:0;margin:0;padding:0;list-style:none">
        <li role="option">Albania (+355)</li>
        <li role="option">Germany (+49)</li>
      </ul>
    </div>
    <div id="inlineOfferWrap" style="margin-top:40px">
      <label for="inlineOfferInput">Unselected Inline Field</label>
      <input id="inlineOfferInput" role="combobox" type="text" value="" />
      <ul id="inlineOfferList" role="listbox" style="position:static;margin:0;padding:0;list-style:none">
        <li role="option">Kosovo (+383)</li>
      </ul>
    </div>
    <script>
      const catalog = [
        { label: "Albania (+355)", keys: ["355", "+355"] },
        { label: "Germany (+49)", keys: ["49", "+49"] },
        { label: "Kosovo (+383)", keys: ["383", "+383"] },
        { label: "Kosovo (+386)", keys: ["386", "+386"] },
      ];
      const input = document.getElementById("dialInput");
      const popup = document.getElementById("dialPopup");
      const pills = document.getElementById("dialPills");
      let chosen = null;

      function renderPills() {
        pills.replaceChildren();
        if (!chosen) return;
        const li = document.createElement("li");
        li.setAttribute("role", "option");
        li.setAttribute("aria-selected", "true");
        li.innerHTML = chosen + ' <button type="button" aria-label="Remove">×</button>';
        pills.appendChild(li);
      }

      function renderPopup(query) {
        const q = query.trim().toLowerCase();
        popup.replaceChildren();
        // Default empty query shows only 2 suggested rows; catalog matches ONLY code tokens (+383 / 383), never full label or country name.
        const rows = !q
          ? catalog.slice(0, 2)
          : catalog.filter((entry) => entry.keys.some((key) => key === q));
        for (const row of rows) {
          const li = document.createElement("li");
          li.setAttribute("role", "option");
          li.textContent = row.label;
          li.addEventListener("click", () => {
            // Single-select chip widget toggles off if the already-selected chip is clicked again.
            chosen = chosen === row.label ? null : row.label;
            renderPills();
            input.value = "";
            popup.hidden = true;
          });
          popup.appendChild(li);
        }
      }

      input.addEventListener("click", () => {
        popup.hidden = false;
      });
      input.addEventListener("input", () => {
        popup.hidden = false;
        renderPopup(input.value);
      });
      input.addEventListener("keydown", (event) => {
        if (event.key === "Escape") popup.hidden = true;
      });
    </script>
    `,
    async (page) => {
      // Popup is explicitly bound via aria-controls, shows a nonempty default list on clear,
      // and rejects both "Kosovo (+383)" and "Kosovo" — only "+383"/"383" finds the option.
      const first = await choosePageOption(
        page,
        page.locator("#dialInput"),
        "Kosovo (+383)",
      );
      expect(first).toMatchObject({ ok: true, observedValue: "Kosovo (+383)" });
      expect(await page.locator("#dialPills [role='option']").count()).toBe(1);

      // Re-selecting the already-committed single chip keeps it selected instead of toggling it off.
      const second = await choosePageOption(
        page,
        page.locator("#dialInput"),
        "Kosovo (+383)",
      );
      expect(second).toMatchObject({
        ok: true,
        observedValue: "Kosovo (+383)",
      });
      expect(await page.locator("#dialPills [role='option']").count()).toBe(1);

      // An inline non-floating listbox offering one unselected row with no selection
      // evidence must NOT be mistaken for an already-committed chip.
      const unselectedOffer = await choosePageOption(
        page,
        page.locator("#inlineOfferInput"),
        "Kosovo (+383)",
      );
      expect(unselectedOffer.ok).toBe(false);
    },
  );
}, 30_000);

test("react-select placeholder-covered searchable input and 0-opacity dummyInput both observe visible, open via control box, commit choices, and leave hidden mobile placeholder selects unanswered", async () => {
  await withPage(
    `
    <style>
      .react-select__control {
        display: flex;
        align-items: center;
        width: 320px;
        height: 44px;
        border: 1px solid #888;
        padding: 0 8px;
        position: relative;
        box-sizing: border-box;
      }
      .react-select__value-container {
        display: grid;
        flex: 1;
        align-items: center;
      }
      .react-select__placeholder,
      .react-select__single-value {
        grid-area: 1 / 1 / 2 / 3;
        z-index: 2;
      }
      .react-select__input-container {
        grid-area: 1 / 2;
        z-index: 1;
      }
      .react-select__input {
        width: 4px;
        height: 24px;
        border: 0;
        padding: 0;
      }
      .css-1hac4vs-dummyInput {
        width: 1px;
        opacity: 0;
        position: relative;
        left: -100px;
        transform: scale(0.01);
      }
      .hide-at-sm-block {
        display: none;
      }
      .modal-cover {
        position: fixed;
        inset: 0;
        background: rgba(0, 0, 0, 0.4);
        z-index: 999;
      }
    </style>
    <form>
      <label for="expInput">Years of professional software engineering experience:</label>
      <div class="react-select css-b62m3t-container">
        <div class="react-select__control css-1s2u09g-control" id="expCtrl">
          <div class="react-select__value-container">
            <div class="react-select__placeholder" id="expPlaceholder">Select...</div>
            <div class="react-select__input-container">
              <input id="expInput" class="react-select__input" type="text" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="expList" value="" />
            </div>
          </div>
        </div>
      </div>
      <select class="hide-at-sm-block" id="expMobile">
        <option value="blank">Select...</option>
        <option value="5-8 years">5-8 years</option>
        <option value="8-12 years">8-12 years</option>
      </select>

      <label for="genderDummy">Gender Identity</label>
      <div class="react-select css-b62m3t-container">
        <div class="react-select__control css-1s2u09g-control" id="genderCtrl">
          <div class="react-select__value-container">
            <div class="react-select__placeholder" id="genderPlaceholder">Select...</div>
            <input id="genderDummy" class="css-1hac4vs-dummyInput" inputmode="none" role="combobox" aria-autocomplete="list" aria-readonly="true" aria-expanded="false" aria-controls="genderList" value="" />
          </div>
        </div>
      </div>
      <select class="hide-at-sm-block" id="genderMobile" required>
        <option value="blank">Select...</option>
        <option value="746938">Man</option>
        <option value="746943">Prefer Not To Say</option>
      </select>
    </form>

    <div id="expList" class="react-select__menu" hidden>
      <div class="react-select__menu-list">
        <div class="react-select__option css-yt9ioa-option" id="react-select-1-option-0" tabindex="-1">5-8 years</div>
        <div class="react-select__option css-yt9ioa-option" id="react-select-1-option-1" tabindex="-1">8-12 years</div>
      </div>
    </div>
    <div id="genderList" class="react-select__menu" hidden>
      <div class="react-select__menu-list">
        <div class="react-select__option css-yt9ioa-option" id="react-select-2-option-0" tabindex="-1">Man</div>
        <div class="react-select__option css-yt9ioa-option" id="react-select-2-option-1" tabindex="-1">Prefer Not To Say</div>
      </div>
    </div>
    <div id="blockerModal" class="modal-cover" role="dialog" aria-modal="true" hidden>Cookie settings</div>

    <script>
      function wire(ctrlId, inputId, listId, placeholderId) {
        const ctrl = document.getElementById(ctrlId);
        const input = document.getElementById(inputId);
        const list = document.getElementById(listId);
        const holder = document.getElementById(placeholderId);
        ctrl.addEventListener("click", () => {
          list.hidden = false;
          input.setAttribute("aria-expanded", "true");
        });
        list.addEventListener("click", (event) => {
          const opt = event.target.closest(".react-select__option");
          if (!opt) return;
          holder.className = "react-select__single-value";
          holder.textContent = opt.textContent.trim();
          list.hidden = true;
          input.setAttribute("aria-expanded", "false");
        });
        input.addEventListener("keydown", (event) => {
          if (event.key === "Escape") {
            list.hidden = true;
            input.setAttribute("aria-expanded", "false");
          }
        });
      }
      wire("expCtrl", "expInput", "expList", "expPlaceholder");
      wire("genderCtrl", "genderDummy", "genderList", "genderPlaceholder");
    </script>
    `,
    async (page) => {
      const initial = await readRawApplyPage(page);
      const expCombo = initial.controls.find((c) => c.id === "expInput");
      const genderCombo = initial.controls.find((c) => c.id === "genderDummy");
      const expMobile = initial.controls.find((c) => c.id === "expMobile");
      const genderMobile = initial.controls.find(
        (c) => c.id === "genderMobile",
      );

      expect(expCombo?.visible).toBe(true);
      expect(genderCombo?.visible).toBe(true);
      // Hidden mobile <select><option value="blank">Select...</option></select> must read empty, never "Select...".
      expect(expMobile?.selectedOptionLabel).toBe("");
      expect(expMobile?.value).toBe("");
      expect(genderMobile?.selectedOptionLabel).toBe("");
      expect(genderMobile?.value).toBe("");

      const expChosen = await choosePageOption(
        page,
        page.locator("#expInput"),
        "8-12 years",
      );
      expect(expChosen).toMatchObject({
        ok: true,
        observedValue: "8-12 years",
      });

      const genderChosen = await choosePageOption(
        page,
        page.locator("#genderDummy"),
        "Prefer Not To Say",
      );
      expect(genderChosen).toMatchObject({
        ok: true,
        observedValue: "Prefer Not To Say",
      });

      // A genuine modal overlay covering .react-select__control is still rejected as covered.
      await page.evaluate(() => {
        const modal = document.getElementById("blockerModal");
        if (modal) modal.hidden = false;
      });
      const blocked = await choosePageOption(
        page,
        page.locator("#genderDummy"),
        "Man",
      );
      expect(blocked.ok).toBe(false);
    },
  );
}, 30_000);

test("inspectPagePicker re-reads a static list that redraws its rows shortly after opening, with no network", async () => {
  await withPage(
    `
    <label for="redrawInput">Office</label>
    <input id="redrawInput" role="combobox" aria-expanded="false" aria-controls="redrawList" />
    <ul id="redrawList" role="listbox" hidden></ul>
    <script>
      const input = document.getElementById("redrawInput");
      const list = document.getElementById("redrawList");
      input.addEventListener("click", () => {
        list.hidden = false;
        input.setAttribute("aria-expanded", "true");
        list.innerHTML = '<li role="option">Cached A</li><li role="option">Cached B</li>';
        setTimeout(() => {
          list.innerHTML = '<li role="option">Berlin</li><li role="option">Lisbon</li><li role="option">Prishtina</li>';
        }, 70);
      });
      input.addEventListener("blur", () => {
        setTimeout(() => {
          list.hidden = true;
          input.setAttribute("aria-expanded", "false");
        }, 0);
      });
    </script>
    `,
    async (page) => {
      const inspected = await inspectPagePicker(
        page,
        page.locator("#redrawInput"),
      );
      expect(inspected.options).toEqual(["Berlin", "Lisbon", "Prishtina"]);
      expect(inspected.totalCount).toBe(3);
      expect(
        await page.locator("#redrawInput").getAttribute("aria-expanded"),
      ).toBe("false");
    },
  );
}, 30_000);

test("inspectPagePicker waits for a lookup that starts after a static list is already drawn", async () => {
  await withPage(
    `
    <label for="lateInput">School</label>
    <input id="lateInput" role="combobox" aria-expanded="false" aria-controls="lateList" />
    <ul id="lateList" role="listbox" hidden></ul>
    <script>
      const input = document.getElementById("lateInput");
      const list = document.getElementById("lateList");
      input.addEventListener("click", () => {
        list.hidden = false;
        input.setAttribute("aria-expanded", "true");
        list.innerHTML = '<li role="option">Recent 1</li><li role="option">Recent 2</li>';
        setTimeout(async () => {
          const response = await fetch("https://picker.test/schools");
          const names = await response.json();
          list.innerHTML = names.map((name) => '<li role="option">' + name + '</li>').join("");
        }, 60);
      });
      input.addEventListener("keydown", (event) => {
        if (event.key === "Escape") {
          list.hidden = true;
          input.setAttribute("aria-expanded", "false");
        }
      });
    </script>
    `,
    async (page) => {
      await page.route("https://picker.test/schools", async (route) => {
        await new Promise((resolve) => setTimeout(resolve, 250));
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          headers: { "access-control-allow-origin": "*" },
          body: JSON.stringify(["MIT", "Stanford", "ETH Zurich"]),
        });
      });
      const inspected = await inspectPagePicker(
        page,
        page.locator("#lateInput"),
      );
      // Not the rows drawn before the lookup answered.
      expect(inspected.options).toEqual(["MIT", "Stanford", "ETH Zurich"]);
    },
  );
}, 30_000);

test("inspectPagePicker reads a static custom list in few page round trips and leaves it closed", async () => {
  await withPage(
    `
    <label for="fastInput">Country</label>
    <input id="fastInput" role="combobox" aria-expanded="false" aria-autocomplete="list" />
    <script>
      const input = document.getElementById("fastInput");
      let menu = null;
      input.addEventListener("click", () => {
        if (menu) return;
        menu = document.createElement("div");
        menu.id = "fastMenu";
        menu.setAttribute("role", "listbox");
        menu.style.position = "absolute";
        menu.innerHTML = ["Germany", "Kosovo", "Norway"].map((name) => '<div role="option">' + name + '</div>').join("");
        document.body.appendChild(menu);
        input.setAttribute("aria-expanded", "true");
        input.setAttribute("aria-controls", "fastMenu");
      });
      input.addEventListener("blur", () => {
        setTimeout(() => {
          menu?.remove();
          menu = null;
          input.setAttribute("aria-expanded", "false");
          input.removeAttribute("aria-controls");
        }, 0);
      });
    </script>
    `,
    async (page) => {
      const locator = page.locator("#fastInput");
      const proto = Object.getPrototypeOf(locator) as {
        evaluateAll: (...args: unknown[]) => Promise<unknown>;
      };
      const original = proto.evaluateAll;
      let evaluations = 0;
      proto.evaluateAll = function (this: unknown, ...args: unknown[]) {
        evaluations += 1;
        return original.apply(this, args);
      };
      let inspected;
      try {
        inspected = await inspectPagePicker(page, locator);
      } finally {
        proto.evaluateAll = original;
      }
      expect(inspected.options).toEqual(["Germany", "Kosovo", "Norway"]);
      expect(inspected.totalCount).toBe(3);
      expect(await page.locator("[role='listbox']").count()).toBe(0);
      // Intro, open check, one in-page stability wait, the whole-list read,
      // and dismissal: no per-25ms polling round trips.
      expect(evaluations).toBeLessThanOrEqual(8);
    },
  );
}, 30_000);

test("inspectPagePicker preserves enabled native select option labeled SELECT", async () => {
  await withPage(
    `
    <label for="sqlSel">SQL clause</label>
    <select id="sqlSel">
      <option value="">Choose a clause</option>
      <option value="sql_select">SELECT</option>
      <option value="sql_insert">INSERT</option>
    </select>
    `,
    async (page) => {
      const inspected = await inspectPagePicker(page, page.locator("#sqlSel"));
      expect(inspected.options).toEqual(["SELECT", "INSERT"]);
      expect(inspected.totalCount).toBe(2);
    },
  );
}, 30_000);

test("choosePageOption still presses Enter when typing clears a non-empty list on an Enter-to-search picker", async () => {
  await withPage(
    `
    <label for="enterCombo">Skill</label>
    <input id="enterCombo" role="combobox" aria-expanded="false" aria-controls="enterList" />
    <ul id="enterList" role="listbox" hidden>
      <li role="option">East</li>
    </ul>
    <script>
      const input = document.getElementById("enterCombo");
      const list = document.getElementById("enterList");
      input.addEventListener("click", () => {
        list.hidden = false;
        input.setAttribute("aria-expanded", "true");
        list.innerHTML = '<li role="option">East</li>';
      });
      input.addEventListener("input", () => {
        list.hidden = false;
        input.setAttribute("aria-expanded", "true");
        list.innerHTML = "";
      });
      input.addEventListener("keydown", (event) => {
        if (event.key === "Enter" && input.value.trim() === "SQL") {
          event.preventDefault();
          list.innerHTML = '<li role="option">SQL</li>';
          list.querySelector("li").addEventListener("click", () => {
            input.value = "SQL";
            list.hidden = true;
            input.setAttribute("aria-expanded", "false");
          });
        }
      });
    </script>
    `,
    async (page) => {
      const chosen = await choosePageOption(
        page,
        page.locator("#enterCombo"),
        "SQL",
      );
      expect(chosen).toMatchObject({ ok: true, observedValue: "SQL" });
    },
  );
}, 30_000);

test("choosePageOption waits for a requested option added 350ms after opening a non-empty list", async () => {
  await withPage(
    `
    <label for="lateOptBtn">Region</label>
    <button id="lateOptBtn" type="button" aria-haspopup="listbox" aria-expanded="false" aria-controls="lateOptList">Select region</button>
    <ul id="lateOptList" role="listbox" hidden></ul>
    <script>
      const btn = document.getElementById("lateOptBtn");
      const list = document.getElementById("lateOptList");
      const bindOption = (li) => {
        li.addEventListener("click", () => {
          btn.textContent = li.textContent.trim();
          list.hidden = true;
          btn.setAttribute("aria-expanded", "false");
        });
      };
      btn.addEventListener("click", () => {
        list.hidden = false;
        btn.setAttribute("aria-expanded", "true");
        list.innerHTML = '<li role="option">East</li>';
        bindOption(list.querySelector("li"));
        setTimeout(() => {
          const west = document.createElement("li");
          west.setAttribute("role", "option");
          west.textContent = "West";
          bindOption(west);
          list.appendChild(west);
        }, 350);
      });
    </script>
    `,
    async (page) => {
      const chosen = await choosePageOption(
        page,
        page.locator("#lateOptBtn"),
        "West",
      );
      expect(chosen).toMatchObject({ ok: true, observedValue: "West" });
    },
  );
}, 30_000);
