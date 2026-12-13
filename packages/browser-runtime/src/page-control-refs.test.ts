import { JSDOM } from "jsdom";
import type { Locator, Page } from "playwright";
import { expect, test } from "vitest";
import type { RawApplyControl } from "@nestor/contracts";
import { controlSnapshot } from "./page-control-refs";

test("serialized snapshots bind focus and edit events to the DOM node without retaining key or input data", async () => {
  const { window } = new JSDOM(
    `<form>
      <input id="city" role="combobox" aria-controls="choices">
      <div id="choices" role="listbox"><span role="option">London</span></div>
      <label for="updates">Updates</label><input id="updates" type="checkbox" checked>
      <input id="other">
      <input id="private" type="password">
    </form>`,
    { runScripts: "outside-only" },
  );
  try {
    const { document, KeyboardEvent, InputEvent } = window;
    const page = {
      context: () => ({ newCDPSession: () => {} }),
      mainFrame: () => ({}),
    } as unknown as Page;
    const locator = {
      evaluateAll: (read: (elements: Element[]) => unknown) =>
        window.eval(
          `(${read.toString()})(Array.from(document.querySelectorAll("input")))`,
        ),
    } as unknown as Locator;
    const snapshot = () =>
      controlSnapshot(page, locator, { c: "input" }).evaluateAll(
        (elements) =>
          elements.map(
            (
              _,
              index,
            ): Pick<RawApplyControl, "index" | "interaction" | "ref"> => ({
              index,
            }),
          ),
        undefined,
      );
    const initial = await snapshot();
    await snapshot(); // Repeated observations must not install duplicate listeners.
    const city = document.querySelector<HTMLInputElement>("#city")!;
    city.focus();
    city.value = "Lon";
    city.dispatchEvent(new InputEvent("input", { bubbles: true, data: "Lon" }));
    city.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        city.value = "London";
        city.dispatchEvent(new window.Event("change", { bubbles: true }));
      }
    });
    city.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    document.querySelector<HTMLLabelElement>("label")!.click();
    document.querySelector<HTMLInputElement>("#other")!.value = "Autofill";
    const privateInput = document.querySelector<HTMLInputElement>("#private")!;
    privateInput.value = "synthetic-private";
    privateInput.dispatchEvent(
      new InputEvent("input", { bubbles: true, data: privateInput.value }),
    );
    const updated = await snapshot();
    expect(updated[0]?.interaction).toEqual({ focused: true, editRevision: 2 });
    expect(updated[1]?.interaction?.editRevision).toBeGreaterThan(0);
    expect(updated[2]?.interaction?.editRevision).toBe(0);
    expect(updated[3]?.interaction?.editRevision).toBe(1);
    expect(JSON.stringify(updated)).not.toMatch(
      /synthetic-private|London|Enter/u,
    );
    expect(updated.map((c) => c.ref)).toEqual(initial.map((c) => c.ref));
    const option = document.querySelector<HTMLElement>("[role=option]")!;
    option.addEventListener("pointerdown", () => {
      option.parentElement?.remove();
      city.value = "London, UK";
    });
    option.dispatchEvent(
      new window.MouseEvent("pointerdown", { bubbles: true }),
    );
    expect((await snapshot())[0]?.interaction?.editRevision).toBe(3);
    city.replaceWith(city.cloneNode());
    const replacement = (await snapshot())[0];
    expect(replacement?.ref).not.toBe(initial[0]?.ref);
    expect(replacement?.interaction?.editRevision).toBe(0);
  } finally {
    window.close();
  }
});
