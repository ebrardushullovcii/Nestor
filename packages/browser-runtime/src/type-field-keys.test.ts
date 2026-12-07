import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, expect, test } from "vitest";
import {
  buildApplyFormObservation,
  describeObservation,
} from "@nestor/browser-agent";
import { createPlaywrightApplyPageMechanics } from "./apply-page-mechanics";
import { replaceFieldText } from "./replace-field-text";
import { typeFieldKeys } from "./type-field-keys";

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
});

afterAll(async () => {
  await browser?.close();
});

test("replaceFieldText and typeFieldKeys preserve exact punctuation across email, url, tel, text, and textarea inputs", async () => {
  const page = await browser.newPage();
  try {
    await page.setContent(`
      <form>
        <input id="email" type="email" />
        <input id="url" type="url" />
        <input id="tel" type="tel" />
        <input id="text" type="text" />
        <textarea id="bio"></textarea>
        <button id="other" type="button">Other</button>
      </form>
    `);

    const cases = [
      ["#email", "alex.rivera@example.test"],
      ["#url", "https://alex-rivera.example.test/portfolio/"],
      ["#tel", "+383 49 123 456"],
      ["#text", "alex.rivera-dev/v2"],
      [
        "#bio",
        "Portfolio: https://alex-rivera.example.test — alex.rivera@example.test",
      ],
    ] as const;

    for (const [selector, expected] of cases) {
      const locator = page.locator(selector);
      const replaced = await replaceFieldText(locator, expected);
      expect(replaced).toMatchObject({ ok: true, observedValue: expected });
      expect(await locator.inputValue()).toBe(expected);

      // Replace existing value key-by-key and verify every punctuation character survives.
      const typed = await typeFieldKeys(locator, expected, { replace: true });
      expect(typed).toMatchObject({ ok: true, observedValue: expected });
      expect(await locator.inputValue()).toBe(expected);
    }

    // Appending (replace: false) on an unfocused <input type="email"> whose caret
    // was left at the start must not throw InvalidStateError and must still append at the end.
    const email = page.locator("#email");
    await replaceFieldText(email, "alex.rivera");
    await email.focus();
    await email.press("Home");
    await page.locator("#other").focus();
    const appended = await typeFieldKeys(email, "@example.test", {
      replace: false,
    });
    expect(appended).toMatchObject({
      ok: true,
      observedValue: "alex.rivera@example.test",
    });
    expect(await email.inputValue()).toBe("alex.rivera@example.test");
  } finally {
    await page.close();
  }
}, 30_000);

test("DOM observer carries aria-readonly onto custom combobox controls for committed calling-code readback", async () => {
  const page = await browser.newPage();
  try {
    await page.setContent(`
      <form>
        <div
          id="dialTrigger"
          role="combobox"
          aria-readonly="true"
          aria-label="Search country with dial code"
          tabindex="0"
        >Kosovo (+383)</div>
      </form>
    `);
    const raw = await createPlaywrightApplyPageMechanics(page).readPage();
    const obs = buildApplyFormObservation(raw, "2026-12-07T00:00:00.000Z");
    const dial = obs.controls.find(
      (c) => c.label === "Search country with dial code",
    );
    expect(dial?.readOnly).toBe(true);
    expect(describeObservation(obs)).toContain('committed calling code: "+383"');
  } finally {
    await page.close();
  }
}, 30_000);
