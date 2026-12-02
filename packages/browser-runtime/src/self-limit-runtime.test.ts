import { EventEmitter } from "node:events";
import { afterEach, expect, test, vi } from "vitest";
import type { BrowserContext, Locator, Page } from "playwright";
import { createHttpPageReader } from "./http-page-reader";
import { readRenderedPageHtml } from "./rendered-page-reader";
import { choosePageOption } from "./choose-page-option";
import { watchPageSelfLimits } from "./self-limit-page";

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});
function hits(log: ReturnType<typeof vi.spyOn>) {
  return log.mock.calls.flatMap(([line]) =>
    typeof line === "string" && line.startsWith("[self_limit_hit] ")
      ? [JSON.parse(line.slice(17)) as { limit: string; value: number }]
      : [],
  );
}
test("an HTTP refusal waits for the site and asks again instead of handing the read to a browser", async () => {
  vi.useFakeTimers();
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(new Response("busy", { status: 429 }))
    .mockResolvedValueOnce(
      new Response("<main>Open role</main>", { status: 200 }),
    );
  const read = createHttpPageReader({ fetch: request })(
    "https://example.test/job",
    {},
  );
  await vi.advanceTimersByTimeAsync(0);
  expect(request).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(999);
  expect(request).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  await expect(read).resolves.toMatchObject({ html: "<main>Open role</main>" });
  expect(request).toHaveBeenCalledTimes(2);
});

test("rendered snapshots do not wait for semantic readiness on a continually changing page", async () => {
  const close = vi.fn(() => Promise.resolve()),
    ready = vi.fn(() => false);
  const page = {
    goto: vi.fn(() => Promise.resolve(null)),
    content: vi.fn(() =>
      Promise.resolve("<main>Changing animation, no recognized cards</main>"),
    ),
    url: () => "https://example.test",
    locator: () => ({
      evaluate: () =>
        Promise.resolve("Changing animation, no recognized cards"),
    }),
    frames: () => [],
    close,
    on: vi.fn(),
    off: vi.fn(),
  } as unknown as Page;
  const result = await readRenderedPageHtml(
    { newPage: () => Promise.resolve(page) } as unknown as BrowserContext,
    page.url(),
    { ready },
  );
  expect(result.html).toContain("Changing animation");
  expect(ready).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledOnce();
});

test("active navigation can continue past 20 seconds with connection progress", async () => {
  vi.useFakeTimers();
  const listeners = new Map<string, (...args: unknown[]) => void>();
  let finish!: () => void;
  const close = vi.fn(() => Promise.resolve());
  const mainFrame = {};
  const goto = vi.fn(
    () =>
      new Promise<null>((resolve) => {
        finish = () => resolve(null);
      }),
  );
  const page = {
    goto,
    content: () => Promise.resolve("Complete"),
    locator: () => ({ evaluate: () => Promise.resolve("Complete") }),
    mainFrame: () => mainFrame,
    frames: () => [mainFrame],
    url: () => "https://example.test",
    close,
    on: (name: string, listener: (...args: unknown[]) => void) =>
      listeners.set(name, listener),
    off: (name: string) => listeners.delete(name),
  } as unknown as Page;
  const documentResponse = {
    status: () => 200,
    headers: () => ({ "content-type": "text/html" }),
    request: () => ({
      isNavigationRequest: () => true,
      resourceType: () => "document",
      frame: () => mainFrame,
    }),
  };
  const pending = readRenderedPageHtml(
    { newPage: () => Promise.resolve(page) } as unknown as BrowserContext,
    page.url(),
  );
  await vi.advanceTimersByTimeAsync(10_000);
  listeners.get("response")?.(documentResponse);
  await vi.advanceTimersByTimeAsync(10_000);
  listeners.get("response")?.(documentResponse);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(close).not.toHaveBeenCalled();
  expect(goto).toHaveBeenCalledWith(page.url(), {
    waitUntil: "domcontentloaded",
    timeout: 0,
  });
  finish();
  expect(await pending).toEqual({
    html: "Complete",
    finalUrl: page.url(),
    visibleText: "Complete",
  });
  expect(close).toHaveBeenCalledOnce();
});
function pickerLocator(
  evaluate: () => Promise<unknown>,
  selectOption = vi.fn(() => Promise.resolve()),
  frame = {},
): Locator {
  return {
    evaluate,
    selectOption,
    elementHandles: () =>
      Promise.resolve([
        {
          evaluate: vi
            .fn()
            .mockResolvedValueOnce(true)
            .mockImplementation(evaluate),
          ownerFrame: () => Promise.resolve(frame),
          selectOption,
          dispose: () => Promise.resolve(),
        },
      ]),
  } as unknown as Locator;
}

function pickerPage() {
  const events = new EventEmitter();
  const page = Object.assign(events, {
    isClosed: () => false,
  }) as unknown as Page;
  return { page, events };
}

test("a silent native picker reports idle instead of inventing an absent option", async () => {
  vi.useFakeTimers();
  const log = vi.spyOn(console, "warn").mockImplementation(() => {});
  const evaluate = vi
    .fn()
    .mockResolvedValueOnce(true)
    .mockResolvedValue({ disabled: false, busy: true, options: [] });
  const input = pickerLocator(evaluate);
  const pending = choosePageOption(
    pickerPage().page,
    input,
    "Not available yet",
  );
  await vi.advanceTimersByTimeAsync(5200);
  expect(await pending).toMatchObject({ ok: false });
  expect(hits(log).some((hit) => hit.limit === "native_option_idle")).toBe(
    true,
  );
});
test("page console forwarding attaches once and uses the shared structured event", () => {
  const log = vi.spyOn(console, "warn").mockImplementation(() => {}),
    on = vi.fn();
  const page = { on } as unknown as Page;
  watchPageSelfLimits(page);
  watchPageSelfLimits(page);
  expect(on).toHaveBeenCalledTimes(1);
  const listener = on.mock.calls[0]![1] as (message: {
    text: () => string;
  }) => void;
  listener({
    text: () =>
      '__nestor_self_limit__ {"limit":"test","kind":"count","value":1,"where":"page"}',
  });
  expect(hits(log)).toMatchObject([{ limit: "test", value: 1 }]);
});

test("a native picker keeps progressing through DOM changes beyond its former total clock", async () => {
  vi.useFakeTimers();
  const started = Date.now();
  const selected = vi.fn(() => Promise.resolve());
  const evaluate = vi
    .fn()
    .mockResolvedValueOnce(true)
    .mockImplementation(() =>
      Promise.resolve({
        disabled: false,
        busy: true,
        options: [
          {
            text: `Loading page ${Math.floor((Date.now() - started) / 1000)}`,
            value: "",
            disabled: true,
          },
        ],
      }),
    );
  const input = pickerLocator(evaluate, selected);
  selected.mockImplementation(() => {
    evaluate.mockResolvedValue("Wanted");
    return Promise.resolve();
  });
  const pending = choosePageOption(pickerPage().page, input, "Wanted");
  await vi.advanceTimersByTimeAsync(12_000);
  expect(selected).not.toHaveBeenCalled();
  evaluate.mockResolvedValue({
    disabled: false,
    busy: false,
    options: [{ text: "Wanted", value: "wanted", disabled: false }],
  });
  await vi.advanceTimersByTimeAsync(500);
  expect(await pending).toMatchObject({ ok: true, observedValue: "Wanted" });
  expect(selected).toHaveBeenCalledWith({ index: 0 }, { force: true });
});

test("an unchanged native picker reports idle while its frame keeps polling", async () => {
  vi.useFakeTimers();
  const log = vi.spyOn(console, "warn").mockImplementation(() => {});
  const selected = vi.fn(() => Promise.resolve());
  const frame = {};
  const evaluate = vi
    .fn()
    .mockResolvedValueOnce(true)
    .mockResolvedValue({ disabled: false, busy: true, options: [] });
  const { page, events } = pickerPage();
  const settled = vi.fn();
  const pending = choosePageOption(
    page,
    pickerLocator(evaluate, selected, frame),
    "Wanted",
  ).then(settled);
  await vi.advanceTimersByTimeAsync(0);
  for (let i = 0; i < 10; i++) {
    const request = { resourceType: () => "fetch", frame: () => frame };
    events.emit("request", request);
    await vi.advanceTimersByTimeAsync(450);
    events.emit("requestfinished", request);
    await vi.advanceTimersByTimeAsync(550);
  }
  await vi.advanceTimersByTimeAsync(200);
  expect(settled).toHaveBeenCalledWith(expect.objectContaining({ ok: false }));
  expect(selected).not.toHaveBeenCalled();
  expect(hits(log)).toContainEqual(
    expect.objectContaining({ limit: "native_option_idle", value: 10_000 }),
  );
  await pending;
});
