import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, expect, test } from "vitest";
import {
  choosePageOption,
  inspectPagePicker,
  normalizeOptionLabel,
} from "./choose-page-option";

/**
 * Workday prompts the way PUMA R44421 drew them (live run 2026-12-17, 214
 * model turns): the search box names no list (no role, aria-controls or
 * aria-haspopup), each result row is named with the state a screen reader
 * hears ("Kosovo (+383) not checked"), and a chosen pill with "…, press
 * delete to clear value.". select answered that the list "did not offer"
 * "Kosovo (+383)" while quoting that very row, inspect_pickers answered "This
 * control does not identify a picker.", and a search Workday answered with
 * "No matches found" came back only as the top-level categories, so the model
 * spent about 200 turns dragging the list by screenshot.
 */

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
}, 60_000);
afterAll(async () => {
  await browser?.close();
}, 30_000);

const prompt = (id: string, label: string) => `
  <div class="wd-field">
    <label id="${id}-label" for="${id}-search">${label}</label>
    <div class="wd-prompt" data-automation-id="multiSelectContainer">
      <ul class="wd-pills" role="listbox" aria-labelledby="${id}-label" data-automation-id="selectedItemList"></ul>
      <input id="${id}-search" type="text" placeholder="Search" autocomplete="off" data-automation-id="searchBox">
    </div>
  </div>`;

const WORKDAY_PROMPTS = `
<style>
  body { font-family: sans-serif; margin: 1rem; }
  .wd-field { margin-bottom: 12rem; }
  .wd-prompt { border: 1px solid #888; padding: 4px; display: flex; gap: 4px; width: 30rem; }
  .wd-pills { list-style: none; margin: 0; padding: 0; display: flex; gap: 4px; }
  .wd-prompt input { border: 0; flex: 1; min-width: 8rem; }
  .wd-popup { position: absolute; background: #fff; border: 1px solid #555; width: 30rem; z-index: 5; }
  .wd-popup [role=option] { padding: 4px 8px; cursor: pointer; }
</style>
<main><form novalidate>
  ${prompt("source", "How Did You Hear About Us?")}
  ${prompt("code", "Country Phone Code")}
</form></main>
<script>
  const choices = {
    source: ["Career Websites", "Employee Referral", "Job Sites"],
    code: ["Kosovo (+381)", "Kosovo (+383)", "Kosovo (+386)", "Germany (+49)"],
  };
  const held = { source: [], code: [] };
  let popup = null;
  const close = () => { popup?.remove(); popup = null; };
  const commit = (id) => {
    const pills = document.getElementById(id + "-search").previousElementSibling;
    pills.replaceChildren(...held[id].map((text) => {
      const item = document.createElement("li");
      item.setAttribute("role", "presentation");
      const pill = document.createElement("div");
      pill.setAttribute("role", "option");
      pill.setAttribute("aria-selected", "false");
      pill.setAttribute("aria-label", text + ", press delete to clear value.");
      pill.textContent = text;
      item.append(pill);
      return item;
    }));
  };
  const open = (id, rows) => {
    close();
    const rect = document.getElementById(id + "-search").parentElement.getBoundingClientRect();
    popup = document.createElement("div");
    popup.className = "wd-popup";
    popup.style.left = rect.left + scrollX + "px";
    popup.style.top = rect.bottom + scrollY + 2 + "px";
    popup.addEventListener("mousedown", (event) => event.preventDefault());
    const list = document.createElement("div");
    list.setAttribute("role", "listbox");
    if (!rows.length) {
      const empty = document.createElement("div");
      empty.setAttribute("role", "option");
      empty.textContent = "No matches found";
      list.append(empty);
    }
    for (const text of rows) {
      const chosen = held[id].includes(text);
      const row = document.createElement("div");
      row.setAttribute("role", "option");
      row.setAttribute("aria-selected", String(chosen));
      row.setAttribute("aria-label", text + (chosen ? " checked" : " not checked"));
      const name = document.createElement("span");
      name.textContent = text;
      row.append(name);
      row.addEventListener("click", () => {
        held[id] = [text];
        document.getElementById(id + "-search").value = "";
        close();
        commit(id);
      });
      list.append(row);
    }
    popup.append(list);
    document.body.append(popup);
  };
  for (const id of Object.keys(choices)) {
    const input = document.getElementById(id + "-search");
    // The short list shows when the box opens; typing searches only on Enter.
    input.addEventListener("click", () => open(id, choices[id]));
    input.addEventListener("input", () => {
      if (popup && !input.value.trim()) open(id, choices[id]);
    });
    input.addEventListener("keydown", (event) => {
      if (event.key === "Escape") close();
      if (event.key !== "Enter") return;
      event.preventDefault();
      const query = input.value.trim().toLowerCase();
      setTimeout(() => open(id, choices[id].filter((text) => text.toLowerCase().includes(query))), 150);
    });
  }
  document.addEventListener("mousedown", (event) => {
    if (popup && !popup.contains(event.target) && !event.target.closest("[data-automation-id=multiSelectContainer]")) close();
  });
</script>`;

async function withPrompts(check: (page: Page) => Promise<void>) {
  const page = await browser.newPage();
  try {
    await page.setContent(WORKDAY_PROMPTS);
    await check(page);
  } finally {
    await page.close();
  }
}

test("a row's announced state is not part of the choice", () => {
  expect(normalizeOptionLabel("Kosovo (+383) not checked")).toBe(
    normalizeOptionLabel("Kosovo (+383)"),
  );
  expect(
    normalizeOptionLabel("Kosovo (+383), press delete to clear value."),
  ).toBe(normalizeOptionLabel("Kosovo (+383)"));
  // A whole label is never reduced to nothing or to "Not".
  expect(normalizeOptionLabel("Not checked")).toBe("not checked");
  expect(normalizeOptionLabel("Kosovo (+386)")).not.toBe(
    normalizeOptionLabel("Kosovo (+383) not checked"),
  );
});

test("select picks a Workday row named with its state and sees it held", async () => {
  await withPrompts(async (page) => {
    const code = page.locator("#code-search");
    const picked = await choosePageOption(page, code, "Kosovo (+383)");
    expect(picked).toMatchObject({ ok: true, observedValue: "Kosovo (+383)" });
    expect(
      await page.locator("#code-label + .wd-prompt .wd-pills").innerText(),
    ).toBe("Kosovo (+383)");

    // Already held: the pill's "press delete" announcement does not make it
    // a different choice, and nothing is pressed again.
    expect(await choosePageOption(page, code, "Kosovo (+383)")).toMatchObject({
      ok: true,
      observedValue: "Kosovo (+383)",
    });
    expect(
      await page.locator("#code-label + .wd-prompt .wd-pills").innerText(),
    ).toBe("Kosovo (+383)");
  });
}, 60_000);

test("inspect_pickers reads a Workday search box's list without the announced state", async () => {
  await withPrompts(async (page) => {
    const inspected = await inspectPagePicker(
      page,
      page.locator("#source-search"),
      { verifyPicker: true },
    );
    expect(inspected.options).toEqual([
      "Career Websites",
      "Employee Referral",
      "Job Sites",
    ]);
    expect(inspected.searchable).toBe(true);
  });
}, 60_000);

test("a choice the list's own search cannot find says so, with the top-level choices", async () => {
  await withPrompts(async (page) => {
    const result = await choosePageOption(
      page,
      page.locator("#source-search"),
      "Built In",
    );
    expect(result).toMatchObject({
      ok: false,
      reason: "option_not_offered",
    });
    expect(result.ok ? "" : result.error).toContain(
      `The list's own search for "Built In" showed no matches.`,
    );
    expect(result.ok ? "" : result.error).toContain('"Job Sites"');
    expect(result.ok ? "" : result.error).not.toContain("not checked");
  });
}, 90_000);
