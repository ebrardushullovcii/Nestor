import { chromium } from "playwright";
import { expect, test } from "vitest";
import {
  pickLookupList,
  heldItems,
  withListboxReader,
  withListboxesReader,
  type ListboxFacts,
} from "./listbox-relation";

const list = (
  mark: string,
  relation: ListboxFacts["relation"],
  extra: Partial<ListboxFacts> = {},
): ListboxFacts => ({
  mark,
  relation,
  signature: `${mark}-rows`,
  depth: 3,
  adjacent: false,
  items: [],
  ...extra,
});

test("a field's own pills and another field's pills are never its lookup list", () => {
  // R8 J.D. Power: "How Did You Hear About Us?" was read from the phone
  // code's pill, Skills from its own pills.
  const pills = list("pills", "own", { items: ["React (Software)"] });
  const phone = list("phone", "other", { items: ["Kosovo (+386)"] });
  const before = { pills: pills.signature, phone: phone.signature };
  expect(pickLookupList([pills, phone], before)).toBeNull();
  const results = list("results", "popup", { adjacent: true });
  expect(pickLookupList([pills, phone, results], before)).toBe("results");
  expect(heldItems([pills, phone, results])).toEqual(["React (Software)"]);
  expect(heldItems([phone, results])).toBeNull();
});

test("the list the action opened or changed comes before lists already open", () => {
  const stale = list("stale", "popup", { adjacent: true });
  const opened = list("opened", "popup");
  expect(pickLookupList([stale, opened], { stale: stale.signature })).toBe(
    "opened",
  );
  // Already open beside the field and unchanged by the keys: still its list.
  expect(pickLookupList([stale], { stale: stale.signature })).toBe("stale");
  // Open elsewhere and unchanged: not this field's.
  const far = list("far", "popup");
  expect(pickLookupList([far], { far: far.signature })).toBeNull();
  // An inline list in the field's own box counts once it appears or changes.
  const inline = list("inline", "own");
  expect(pickLookupList([inline], {})).toBe("inline");
  expect(pickLookupList([inline], { inline: "inline-old" })).toBe("inline");
  // A list the field names wins.
  expect(pickLookupList([opened, list("named", "owned")], {})).toBe("named");
  // With freshOnly + allowChanged (after searching), an already-open adjacent
  // popup that changed matches, while an unchanged stale adjacent popup OR a
  // non-adjacent unrelated popup that refreshed still stays null.
  expect(
    pickLookupList([stale], { stale: stale.signature }, true, true),
  ).toBeNull();
  expect(
    pickLookupList(
      [{ ...far, signature: "far-refreshed" }],
      { far: far.signature },
      true,
      true,
    ),
  ).toBeNull();
  expect(
    pickLookupList(
      [stale, { ...far, signature: "far-refreshed" }],
      { stale: stale.signature, far: far.signature },
      true,
      true,
    ),
  ).toBeNull();
  expect(
    pickLookupList(
      [{ ...stale, signature: "stale-updated" }],
      { stale: stale.signature },
      true,
      true,
    ),
  ).toBe("stale");
  // A brand-new popup strictly beats a pre-existing changed adjacent popup.
  expect(
    pickLookupList(
      [{ ...stale, signature: "stale-updated" }, opened],
      { stale: stale.signature },
      true,
      true,
    ),
  ).toBe("opened");
});

test("withListboxesReader hoists per-frame DOM discovery and matches per-control withListboxReader semantics", async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    try {
      const fillerFields = Array.from(
        { length: 40 },
        (_, i) =>
          `<div class="field-row"><label for="f${i}">Field ${i}</label><input id="f${i}" type="text" /></div>`,
      ).join("");
      await page.setContent(`
        <main><form>
          <div class="field-box">
            <label for="owned-input">Country</label>
            <input id="owned-input" role="combobox" aria-controls="owned-list" aria-expanded="true" />
            <ul id="owned-list" role="listbox" style="position:absolute">
              <li role="option">Kosovo</li>
              <li role="option">Germany</li>
            </ul>
          </div>

          <div class="field-box">
            <label for="held-input">Skills</label>
            <ul id="held-list" role="listbox">
              <li role="option">React</li>
              <li role="option">TypeScript</li>
            </ul>
            <input id="held-input" type="text" />
          </div>

          <div class="field-box">
            <button id="trigger-btn" type="button" aria-haspopup="listbox" aria-expanded="true">Select</button>
            <ul id="labelled-list" role="listbox" aria-labelledby="trigger-btn" style="position:absolute">
              <li role="option">Option A</li>
            </ul>
          </div>

          <div id="floating-popup" role="listbox" style="position:fixed; top:10px; left:10px;">
            <div role="option">Floating Item</div>
          </div>

          <div id="shadow-host"></div>
          ${fillerFields}
        </form></main>
        <script>
          const host = document.getElementById("shadow-host");
          const shadow = host.attachShadow({ mode: "open" });
          shadow.innerHTML = \`
            <div class="shadow-wrap">
              <ul id="shadow-held" role="listbox"><li role="option">Shadow Pill</li></ul>
              <input id="shadow-input" type="text" />
            </div>
          \`;
        </script>
      `);

      const selector = "input, button[aria-haspopup='listbox']";
      const batchReader = withListboxesReader(
        (elements, mark: string, facts) =>
          elements.map((element) => ({
            id: element.id,
            facts: facts(element, mark),
          })),
      );
      const singleReader = withListboxReader((element, mark: string, facts) =>
        facts(element, mark),
      );

      // Measure full-DOM wildcard querySelectorAll("*") count during a single batched pass.
      await page.evaluate(() => {
        const win = window as Window & {
          __wildcardScans?: number;
          __restoreQsa?: () => void;
        };
        win.__wildcardScans = 0;
        const proto = Document.prototype;
        const orig = proto.querySelectorAll.bind(document);
        const rawDescriptor = Object.getOwnPropertyDescriptor(
          proto,
          "querySelectorAll",
        );
        const origFn = rawDescriptor?.value as typeof Document.prototype.querySelectorAll;
        proto.querySelectorAll = function (
          this: Document,
          sel: string,
        ): NodeListOf<Element> {
          if (sel === "*") win.__wildcardScans = (win.__wildcardScans ?? 0) + 1;
          return this === document ? orig(sel) : origFn.call(this, sel);
        };
        win.__restoreQsa = () => {
          proto.querySelectorAll = origFn;
        };
      });
      let batchResults: Array<{ id: string; facts: ListboxFacts[] }>;
      let wildcardScans: number;
      try {
        // Measure Playwright's own locator-resolution baseline, then measure batchReader.
        await page.locator(selector).evaluateAll(() => {});
        const baselineScans = await page.evaluate(
          () => (window as Window & { __wildcardScans?: number }).__wildcardScans ?? 0,
        );
        await page.evaluate(() => {
          (window as Window & { __wildcardScans?: number }).__wildcardScans = 0;
        });
        batchResults = await page
          .locator(selector)
          .evaluateAll(batchReader, "data-nestor-test-mark");
        const totalScans = await page.evaluate(
          () => (window as Window & { __wildcardScans?: number }).__wildcardScans ?? 0,
        );
        wildcardScans = totalScans - baselineScans;
      } finally {
        await page.evaluate(() => {
          const win = window as Window & { __restoreQsa?: () => void };
          win.__restoreQsa?.();
          delete win.__restoreQsa;
        });
      }

      // Full-DOM wildcard scan happens ONCE for all 40+ controls, never O(N).
      expect(wildcardScans).toBe(1);

      // Verify exact equivalence against per-control withListboxReader on key controls.
      for (const id of ["owned-input", "held-input", "trigger-btn", "f0", "f39"]) {
        const single = await page
          .locator(`#${id}`)
          .evaluate(singleReader, "data-nestor-test-mark");
        const batched = batchResults.find((r) => r.id === id)?.facts;
        expect(batched).toEqual(single);
      }

      // Verify expected semantic relations.
      const byId = (id: string) =>
        batchResults.find((r) => r.id === id)!.facts;
      expect(
        byId("owned-input").find((f) => f.items.includes("Kosovo"))?.relation,
      ).toBe("owned");
      expect(
        byId("held-input").find((f) => f.items.includes("React"))?.relation,
      ).toBe("own");
      expect(
        byId("owned-input").find((f) => f.items.includes("React"))?.relation,
      ).toBe("other");
      expect(
        byId("trigger-btn").find((f) => f.items.includes("Option A"))?.relation,
      ).toBe("owned");
      expect(
        byId("f0").find((f) => f.items.includes("Floating Item"))?.relation,
      ).toBe("popup");
      expect(
        byId("f0").find((f) => f.items.includes("Shadow Pill"))?.relation,
      ).toBe("other");
    } finally {
      await page.close();
    }
  } finally {
    await browser.close();
  }
}, 30_000);

test("withListboxesReader preserves own ShadowRoot precedence for colliding ids and strips remove buttons from held rows", async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    try {
      await page.setContent(`
        <div id="comp-a"></div>
        <div id="comp-b"></div>
        <div id="held-box">
          <input id="skill-input" role="combobox" />
          <div role="listbox">
            <div role="option">
              <span>TypeScript</span>
              <button type="button" aria-label="Remove TypeScript">Remove TypeScript</button>
            </div>
            <div role="option">
              <span class="chip-close">×</span><span>React</span>
            </div>
          </div>
        </div>
        <div id="popup-box">
          <input id="popup-input" role="combobox" aria-controls="popup-list" />
          <ul id="popup-list" role="listbox" style="position:absolute">
            <li role="option">Remove background <span class="badge">Beta</span></li>
          </ul>
        </div>
        <script>
          function attachPicker(hostId, label) {
            const host = document.getElementById(hostId);
            const shadow = host.attachShadow({ mode: "open" });
            shadow.innerHTML =
              '<input id="inp" role="combobox" aria-controls="choices" />' +
              '<ul id="choices" role="listbox" style="position:absolute">' +
                '<li role="option">' + label + '</li>' +
              '</ul>';
          }
          attachPicker("comp-a", "Alpha Shadow Choice");
          attachPicker("comp-b", "Beta Shadow Choice");
        </script>
      `);

      const batchRead = withListboxesReader((elements, mark: string, facts) =>
        elements.map((el) => facts(el, mark)),
      );
      const inputs = page.locator("input[role='combobox']");
      const allFacts = await inputs.evaluateAll(batchRead, "data-test-lb");
      expect(allFacts).toHaveLength(4);

      // Held-list row strips child remove button text & close glyph.
      const held = heldItems(allFacts[0]!);
      expect(held).toEqual(["TypeScript", "React"]);

      // Popup option label is NOT stripped of legitimate words.
      const popupOwned = allFacts[1]!.find((f) => f.relation === "owned");
      expect(popupOwned?.items).toEqual(["Remove background Beta"]);

      // Both shadow components share id="choices"; each picks its OWN shadow root's list.
      const compA = allFacts[2]!;
      const compB = allFacts[3]!;
      const markA = pickLookupList(compA, null);
      const markB = pickLookupList(compB, null);
      expect(compA.find((f) => f.mark === markA)?.items).toEqual([
        "Alpha Shadow Choice",
      ]);
      expect(compB.find((f) => f.mark === markB)?.items).toEqual([
        "Beta Shadow Choice",
      ]);
      expect(markA).not.toBe(markB);

      // Hidden same-root shadow listbox with id="doc-shared" must prevent a visible
      // floating document listbox with colliding id="doc-shared" (even when unowned
      // by any document control) from matching via either "owned" or floating "popup" fallback.
      await page.setContent(`
        <div id="doc-wrapper">
          <ul id="doc-shared" role="listbox" style="position:absolute; top:10px; left:10px;">
            <li role="option">Document Choice</li>
          </ul>
        </div>
        <div id="shadow-hidden-host" style="margin-top:10px;"></div>
        <script>
          const host = document.getElementById("shadow-hidden-host");
          const shadow = host.attachShadow({ mode: "open" });
          shadow.innerHTML =
            '<input id="shadow-inp" role="combobox" aria-controls="doc-shared" />' +
            '<ul id="doc-shared" role="listbox" hidden style="position:absolute">' +
              '<li role="option">Hidden Shadow Choice</li>' +
            '</ul>';
        </script>
      `);
      const shadowHiddenFacts = await page
        .locator("input[role='combobox']")
        .evaluateAll(batchRead, "data-test-lb2");
      expect(shadowHiddenFacts).toHaveLength(1);
      const docFact = shadowHiddenFacts[0]!.find((f) =>
        f.items.includes("Document Choice"),
      );
      expect(docFact?.relation).toBe("other");
      expect(pickLookupList(shadowHiddenFacts[0]!, null)).toBeNull();
    } finally {
      await page.close();
    }
  } finally {
    await browser.close();
  }
}, 30_000);
