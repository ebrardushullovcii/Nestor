import { JSDOM } from "jsdom";
import type { Locator, Page } from "playwright";
import { expect, test, vi } from "vitest";
import { readClosedShadowControls } from "./closed-shadow-controls";
import { controlResultState } from "./control-result-state";
import { evaluatePresent } from "./present-control";

test("evaluatePresent uses a single evaluateAll pass when available and preserves stale errors", async () => {
  const { window } = new JSDOM(`<input id="name" value="Ada">`);
  try {
    const input = window.document.querySelector("#name")!;
    const elementHandles = vi.fn(() => {
      throw new Error("should not fall back to elementHandles");
    });
    const evaluateAll = vi.fn(
      (read: (elements: Element[], arg: unknown) => unknown, arg: unknown) =>
        Promise.resolve(read([input], arg)),
    );
    const locator = {
      evaluateAll,
      elementHandles,
    } as unknown as Locator;

    const value = await evaluatePresent(
      locator,
      (el, suffix: string) => `${(el as HTMLInputElement).value}${suffix}`,
      "!",
    );
    expect(value).toBe("Ada!");
    expect(evaluateAll).toHaveBeenCalledTimes(1);
    expect(elementHandles).not.toHaveBeenCalled();

    // Missing element throws the exact stale error.
    const emptyLocator = {
      evaluateAll: (
        read: (elements: Element[], arg: unknown) => unknown,
        arg: unknown,
      ) => Promise.resolve(read([], arg)),
    } as unknown as Locator;
    await expect(
      evaluatePresent(emptyLocator, (el) => el.id, undefined),
    ).rejects.toThrow("Stale or missing control; observe again.");

    // Disconnected element throws the exact stale error.
    input.remove();
    await expect(
      evaluatePresent(locator, (el) => el.id, undefined),
    ).rejects.toThrow("Stale or missing control; observe again.");
  } finally {
    window.close();
  }
});

test("controlResultState reads a text field in a single evaluateAll round-trip", async () => {
  const { window } = new JSDOM(`<input id="email" type="email" value="ada@example.test">`, {
    runScripts: "outside-only",
  });
  try {
    const evaluateAll = vi.fn(
      (read: (elements: Element[], arg: unknown) => unknown, arg: unknown) =>
        Promise.resolve(
          window.eval(
            `(${read.toString()})([document.querySelector("#email")], ${JSON.stringify(arg)})`,
          ),
        ),
    );
    const locator = { evaluateAll } as unknown as Locator;
    const state = await controlResultState(locator);
    expect(state).toMatchObject({
      present: true,
      value: "ada@example.test",
    });
    expect(evaluateAll).toHaveBeenCalledTimes(1);
  } finally {
    window.close();
  }
});

test("readClosedShadowControls reuses its CDP session across reads, sends DOM.disable, and recovers from a stale session", async () => {
  let failNextDoc = false;
  const makeSession = () => {
    const send = vi.fn((method: string) => {
      if (method === "DOM.getDocument") {
        if (failNextDoc) {
          failNextDoc = false;
          return Promise.reject(new Error("Target closed"));
        }
        return Promise.resolve({
          root: { nodeType: 9, backendNodeId: 1, children: [] },
        });
      }
      if (method === "DOM.disable") return Promise.resolve({});
      return Promise.reject(new Error(`Unexpected method: ${method}`));
    });
    return {
      send,
      detach: vi.fn(() => Promise.resolve()),
      once: vi.fn(),
    };
  };
  const sessions = [makeSession(), makeSession()];
  let created = 0;
  const newCDPSession = vi.fn(() => Promise.resolve(sessions[created++]!));
  const mainFrame = {
    isDetached: () => false,
    parentFrame: () => null,
  };
  const page = {
    mainFrame: () => mainFrame,
    frames: () => [mainFrame],
    isClosed: () => false,
    once: vi.fn(),
    context: () => ({ newCDPSession }),
  } as unknown as Page;

  await readClosedShadowControls(page, "input");
  await readClosedShadowControls(page, "input");
  expect(newCDPSession).toHaveBeenCalledTimes(1);
  expect(sessions[0]!.detach).not.toHaveBeenCalled();
  expect(sessions[0]!.send).toHaveBeenCalledWith("DOM.disable");

  // A failure on the cached session drops it and retries once with a fresh session.
  failNextDoc = true;
  await readClosedShadowControls(page, "input");
  expect(newCDPSession).toHaveBeenCalledTimes(2);
  expect(sessions[0]!.detach).toHaveBeenCalledTimes(1);
  expect(sessions[1]!.send).toHaveBeenCalledWith("DOM.getDocument", {
    depth: -1,
    pierce: true,
  });
  expect(sessions[1]!.send).toHaveBeenCalledWith("DOM.disable");
});
