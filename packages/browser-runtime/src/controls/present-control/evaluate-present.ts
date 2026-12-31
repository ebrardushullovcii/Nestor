import type { Locator } from "playwright";

/** Resolve a single ElementHandle without auto-waiting or an extra isConnected round-trip. */
export async function resolveSingleControl(locator: Locator) {
  const elements = await locator.elementHandles();
  if (elements.length !== 1) {
    await Promise.all(elements.map((element) => element.dispose()));
    throw new Error("Stale or missing control; observe again.");
  }
  return elements[0]!;
}

/** Resolve once, without Playwright waiting for a vanished observed node to reappear. */
export async function presentControl(locator: Locator) {
  const element = await resolveSingleControl(locator);
  if (!(await element.evaluate((node) => node.isConnected))) {
    await element.dispose();
    throw new Error("Stale or missing control; observe again.");
  }
  return element;
}

const evaluatePresentWrappers = new Map<
  string,
  (
    elements: Element[],
    arg: unknown,
  ) => Promise<{ ok: true; value: unknown } | { ok: false }>
>();

function evaluatePresentWrapperFor<Arg, Result>(
  read: (element: Element, arg: Arg) => Result | Promise<Result>,
) {
  const source = read.toString();
  let wrapper = evaluatePresentWrappers.get(source);
  if (!wrapper) {
    // Only serializes our fixed in-package DOM reader, never page/model code.
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    const compile = new Function(
      `return async (elements, arg) => {
        if (elements.length !== 1) return { ok: false };
        const element = elements[0];
        if (!element || !element.isConnected) return { ok: false };
        const value = await (${source})(element, arg);
        return { ok: true, value };
      }`,
    ) as () => (
      elements: Element[],
      arg: unknown,
    ) => Promise<{ ok: true; value: unknown } | { ok: false }>;
    wrapper = compile();
    if (evaluatePresentWrappers.size >= 256) evaluatePresentWrappers.clear();
    evaluatePresentWrappers.set(source, wrapper);
  }
  return wrapper;
}

/** Fixed DOM readers use the observed element, never a selector auto-wait. */
export async function evaluatePresent<Arg, Result>(
  locator: Locator,
  read: (element: Element, arg: Arg) => Result | Promise<Result>,
  arg: Arg,
): Promise<Result> {
  if (typeof locator.evaluateAll === "function") {
    const outcome: unknown = await locator.evaluateAll(
      evaluatePresentWrapperFor(read) as Parameters<Locator["evaluateAll"]>[0],
      arg,
    );
    if (
      outcome &&
      typeof outcome === "object" &&
      "ok" in outcome &&
      typeof (outcome as { ok: unknown }).ok === "boolean"
    ) {
      if (!(outcome as { ok: boolean }).ok)
        throw new Error("Stale or missing control; observe again.");
      return (outcome as { ok: true; value: Result }).value;
    }
  }
  const element = await presentControl(locator);
  try {
    const evaluate = element.evaluate.bind(element) as (
      read: (element: Element, arg: Arg) => Result | Promise<Result>,
      arg: Arg,
    ) => Promise<Result>;
    return await evaluate(read, arg);
  } finally {
    await element.dispose();
  }
}
