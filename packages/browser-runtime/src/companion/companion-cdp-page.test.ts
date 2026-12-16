import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DiscoveryPageReadError } from "@nestor/contracts";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import { observeApplicationForm } from "../application-submission-browser-hands";
import { createCompanionBrowserRuntime } from "./companion-browser-runtime";
import {
  createCompanionCdpPage,
  type CompanionCdpPage,
} from "./companion-cdp-page";
import {
  observeCompanionApplicationForm,
  executeCompanionExactlyOneFinalAction,
} from "./companion-submission-hands";
import type {
  CompanionTransport,
  CompanionCdpEvent,
} from "./companion-transport";

const origin = "http://127.0.0.1:45982";
let browser: Browser;
let page: Page;
let session: CompanionCdpPage;
const files = new Set<string>();
const calls: {
  method: string;
  params?: Record<string, unknown> | undefined;
  sessionId?: string | undefined;
}[] = [];
beforeAll(async () => {
  browser = await chromium.launch({ args: ["--site-per-process"] });
});
afterAll(async () => {
  await browser?.close();
});
afterEach(async () => {
  await session?.dispose();
  await page?.context().close();
  expect(files.size).toBe(0);
  calls.length = 0;
});

async function fixture(
  html: string,
  pageOrigin = origin,
  deviceScaleFactor = 1,
) {
  page = await (await browser.newContext({ deviceScaleFactor })).newPage();
  await page.route(pageOrigin + "/**", (route) => {
    const form = route
      .request()
      .url()
      .startsWith(pageOrigin + "/form");
    return route.fulfill({
      status: form ? 200 : 201,
      contentType: "text/html; charset=utf-8",
      body: form ? html : "Received",
    });
  });
  await page.route("http://localhost:45983/**", (route) =>
    route.fulfill({
      contentType: "text/html; charset=utf-8",
      body: '<input id="other"><button onclick="this.innerText=event.isTrusted">Press</button>',
    }),
  );
  await page.goto(pageOrigin + "/form?data=private#review");
  const cdp = await page.context().newCDPSession(page);
  const child = page
    .frames()
    .find((frame) => frame.url().startsWith("http://localhost:45983/"));
  const childSession = child ? await page.context().newCDPSession(child) : null;
  let childId: string | undefined;
  const listeners = new Set<(event: CompanionCdpEvent) => void>();
  for (const method of [
    "Page.fileChooserOpened",
    "Page.javascriptDialogOpening",
    "Network.requestWillBeSent",
    "Network.responseReceived",
    "Network.loadingFailed",
  ] as const) {
    cdp.on(method, (params) => {
      for (const listener of listeners) listener({ tabId: 7, method, params });
    });
  }
  cdp.on("Target.attachedToTarget", (params) => {
    if (params.targetInfo.type !== "iframe") return;
    childId = params.sessionId;
    for (const listener of listeners)
      listener({ tabId: 7, method: "Target.attachedToTarget", params });
  });
  const noop = () => Promise.resolve();
  const transport: CompanionTransport = {
    getPinnedState: () => ({
      browserName: "Chromium",
      pinnedBrowserId: "p",
      connected: true,
      profileLabel: null,
    }),
    createTab: vi.fn(),
    closeTab: noop,
    focusTab: noop,
    attachDebugger: noop,
    detachDebugger: () => cdp.detach(),
    setPageStatus: noop,
    onCdpEvent: (_id, _tab, listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    onTabDetached: () => () => undefined,
    onPageContinue: () => () => undefined,
    waitForNetworkQuiet: () => page.waitForLoadState("networkidle"),
    async sendCdp<T>(
      _id: string,
      _tab: number,
      method: string,
      params?: Record<string, unknown>,
      sessionId?: string,
    ) {
      calls.push({ method, params, sessionId });
      if (sessionId && (sessionId !== childId || !childSession))
        throw new Error("Unknown session");
      return (await (sessionId ? childSession! : cdp).send(
        method as Parameters<typeof cdp.send>[0],
        params,
      )) as T;
    },
    async writeVerifiedTempUploadFile({ bytes, fileName, sha256 }) {
      expect(sha256).toBe(createHash("sha256").update(bytes).digest("hex"));
      const dir = await mkdtemp(join(tmpdir(), "companion-test-"));
      files.add(dir);
      const path = join(dir, fileName);
      await writeFile(path, bytes);
      return {
        path,
        dispose: async () => {
          await rm(dir, { recursive: true, force: true });
          files.delete(dir);
        },
      };
    },
  };
  session = await createCompanionCdpPage({
    transport,
    browserId: "p",
    tabId: 7,
  });
  return session;
}

test("a subframe that vanishes during discovery does not discard the surviving page", async () => {
  const hands = await fixture(
    '<h1>Open roles</h1><iframe srcdoc="<button>Temporary</button>"></iframe>',
  );
  const tab = hands.active;
  const original = tab.frameTree.bind(tab);
  const stale = await original();
  expect(stale.childFrames).toHaveLength(1);
  await page.locator("iframe").evaluate((node) => node.remove());
  vi.spyOn(tab, "frameTree").mockResolvedValueOnce(stale);
  const fresh = await hands.readPage();
  expect(fresh.headings.map(({ text }) => text)).toContain("Open roles");
  expect(fresh.embeddedFrames ?? []).toHaveLength(0);
  // A failed read in a still-present document must remain an error.
  await page.setContent('<iframe srcdoc="<button>New</button>"></iframe>');
  const current = await original();
  const child = current.childFrames?.[0]?.frame.id;
  expect(child).toBeTruthy();
  const send = tab.send.bind(tab);
  vi.spyOn(tab, "send").mockImplementation(async (method, params, sessionId) => {
    if (method === "Page.createIsolatedWorld" && params?.frameId === child)
      throw new Error("Cannot create world");
    return send(method, params, sessionId);
  });
  await expect(hands.readPage()).rejects.toThrow("Cannot create world");
});

test("isolated snapshots and stable refs across reorder, frame, closed shadow and replacement", async () => {
  const hands = await fixture(`<h1>Form</h1><label>Name<input id="name"></label>
    <input type=password value=hidden><input autocomplete=one-time-code value=123456>
    <a href="/help">Help</a><div id="host"></div><iframe srcdoc="<input id=frame>"></iframe>
    <script>
    const root=document.querySelector("#host").attachShadow({mode:"closed"});
    root.innerHTML='<input id="shadow"><button>Inside</button>';
    const originalFetch=fetch,originalXHR=XMLHttpRequest;
    </script>`);
  const raw = await hands.readPage();
  expect(raw.headings[0]?.text).toBe("Form");
  expect(raw.links[0]?.href).toBe(origin + "/help");
  expect(raw.controls.map((entry) => entry.id)).toEqual([
    "name",
    "",
    "",
    "shadow",
    "frame",
  ]);
  expect(raw.controls[1]?.value).toBe("");
  expect(raw.controls[2]?.value).toBe("");
  expect(raw.embeddedFrames?.[0]?.controlCount).toBe(1);
  const ref = raw.controls[0]!.ref!;
  await page.evaluate(() =>
    document.body.prepend(document.createElement("input")),
  );
  expect((await hands.readPage()).controls[1]?.ref).toBe(ref);
  for (const control of raw.controls.filter((entry) => entry.id))
    expect(await hands.fillText(control.ref!, control.id)).toMatchObject({
      ok: true,
      observedValue: control.id,
    });
  expect(await hands.typeKeys(ref, "Alice")).toMatchObject({
    ok: true,
    observedValue: "Alice",
  });
  expect(await page.locator("#name").inputValue()).toBe("Alice");
  expect(
    await page.evaluate(
      `fetch===originalFetch && XMLHttpRequest===originalXHR && !Object.getOwnPropertyNames(window).some(k=>k.includes("nestor")) && !document.querySelector("[data-nestor-control-ref]")`,
    ),
  ).toBe(true);
  await page.evaluate(() => {
    const node = document.querySelector("#name")!;
    node.replaceWith(node.cloneNode(true));
  });
  expect(await hands.fillText(ref, "stale")).toMatchObject({ ok: false });
  expect((await hands.readPage()).controls[1]?.ref).not.toBe(ref);
  const methods = calls.map((call) => call.method);
  expect(methods).toContain("DOM.describeNode");
  expect(methods).toContain("DOM.resolveNode");
  expect(methods).not.toContain("Runtime.enable");
  expect(
    calls
      .filter((call) => call.method === "Runtime.evaluate")
      .every((call) => typeof call.params?.contextId === "number"),
  ).toBe(true);
  expect(
    calls.find((call) => call.method === "Page.createIsolatedWorld")?.params,
  ).toMatchObject({ worldName: "nestor_isolated", grantUniveralAccess: true });
  expect(
    calls.find((call) => call.method === "Target.setAutoAttach")?.params,
  ).toEqual({ autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
});

test.each(["input", "chooser"] as const)(
  "verified %s retains lazy file contents until clean disposal",
  async (method) => {
    const hands = await fixture(
      `<input type=file id="file"><button onclick="document.getElementById('file').click()">Choose</button>`,
    );
    const raw = await hands.readPage();
    const ref = (method === "input" ? raw.controls : raw.actions)[0]!.ref!;
    const bytes = Buffer.from("local document");
    expect(
      await hands.uploadFile(ref, {
        name: "sample.txt",
        bytes,
        mimeType: "text/plain",
        method,
      }),
    ).toMatchObject({ ok: true });
    const after = await hands.readPage();
    expect(after.uploads).toEqual([
      { fileName: "sample.txt", network: "unconfirmed" },
    ]);
    expect(after.controls[0]?.upload?.inputFiles).toEqual([
      { name: "sample.txt", size: bytes.length },
    ]);
    expect(
      await page.evaluate(() =>
        document.querySelector("input")!.files![0]!.text(),
      ),
    ).toBe(bytes.toString());
    expect(
      calls.filter((call) => call.method === "DOM.setFileInputFiles"),
    ).toHaveLength(1);
    if (method === "chooser")
      expect(
        calls
          .filter(
            (call) => call.method === "Page.setInterceptFileChooserDialog",
          )
          .map((call) => call.params?.enabled),
      ).toEqual([true, false]);
    expect(files.size).toBe(1);
    await hands.dispose();
    expect(files.size).toBe(0);
  },
);

test("picker, toggle, screenshot, action and linked text use the same bound tab", async () => {
  const hands = await fixture(
    `<select><option>One<option>Two</select><input type=checkbox><a href="/details">Details</a><button>Ok</button>`,
  );
  const raw = await hands.readPage();
  expect(await hands.readOptions(raw.controls[0]!.ref!)).toEqual([
    "One",
    "Two",
  ]);
  expect(await hands.selectOption(raw.controls[0]!.ref!, "Two")).toMatchObject({
    ok: true,
    observedValue: "Two",
  });
  expect(
    await hands.chooseOption(raw.controls[0]!.ref!, "Missing"),
  ).toMatchObject({ ok: false, reason: "option_not_offered" });
  expect(await hands.setToggle(raw.controls[1]!.ref!, true)).toMatchObject({
    ok: true,
  });
  expect(await page.locator("input").isChecked()).toBe(true);
  expect((await hands.screenshot()).dataUrl).toMatch(
    /^data:image\/png;base64,/u,
  );
  expect(await hands.readLinkedText()).toContain("/details");
  expect(await hands.checkAction!(raw.actions[0]!.ref!)).toMatchObject({
    ok: true,
  });
});

const form = `<form method="post" action="/send?token=secret" onsubmit="event.preventDefault()">
<button id="send" type="submit">Send</button></form>
<script>document.querySelector("button").onclick=async e=>{
  if(e.isTrusted) document.body.dataset.presses=String(Number(document.body.dataset.presses||0)+1);
  await fetch("/send?token=secret",{method:"POST",body:"hidden"});
  history.pushState({},"","/after?token=secret");
  document.body.append("Request completed");
};</script>`;
async function action() {
  const observed = await observeCompanionApplicationForm(session);
  return {
    expectedObservation: observed.identity,
    expectedControl: observed.controls[0]!.identity,
    allowedOrigins: [origin],
    expectedPageOrigin: origin,
    veto: () => true,
    callId: "call-1",
  };
}
test("identical observation to built-in, veto and all identities checked before any press", async () => {
  await fixture(form);
  const observed = await observeCompanionApplicationForm(session);
  expect(observed).toEqual(await observeApplicationForm(page));
  const input = await action();
  for (const [change, reason] of [
    [{ expectedPageOrigin: "https://elsewhere.invalid" }, "origin_drift"],
    [{ allowedOrigins: [] }, "origin_drift"],
    [
      {
        expectedObservation: {
          ...input.expectedObservation,
          digest: "0".repeat(64),
        },
      },
      "stale_observation",
    ],
    [
      {
        expectedControl: {
          ...input.expectedControl,
          signature: "0".repeat(64),
        },
      },
      "stale_control",
    ],
    [{ veto: () => false }, "vetoed"],
    [{ signal: AbortSignal.abort() }, "aborted"],
  ] as const)
    expect(
      await executeCompanionExactlyOneFinalAction(session, {
        ...input,
        ...change,
      }),
    ).toMatchObject({
      outcome: "not_submitted",
      reason,
      facts: { actionAttempted: false },
    });
  expect(calls.some((call) => call.method === "Input.dispatchMouseEvent")).toBe(
    false,
  );
  await page
    .locator("form")
    .evaluate((form) => form.setAttribute("action", "/send?token=changed"));
  expect(
    await executeCompanionExactlyOneFinalAction(session, input),
  ).toMatchObject({ outcome: "not_submitted", reason: "stale_control" });
});

test("selected JS actions match built-in digests and fail if replaced during the veto", async () => {
  await fixture('<button type="button">Finish</button>');
  const { actions } = await session.readPage();
  const options = {
    finalActionTargets: [{ ref: actions[0]!.ref!, label: "Finish" }],
  };
  expect(await observeCompanionApplicationForm(session, options)).toEqual(
    await observeApplicationForm(page, options),
  );
  const input = await action();
  const result = await executeCompanionExactlyOneFinalAction(session, {
    ...input,
    veto: async () => {
      await page
        .locator("button")
        .evaluate((node) => node.replaceWith(node.cloneNode(true)));
      return true;
    },
  });
  expect(result.outcome).toBe("not_submitted");
  expect(calls.some((call) => call.params?.type === "mousePressed")).toBe(
    false,
  );
});

test("a trusted single click reports requests and changed URL, never replays a concurrent call", async () => {
  await fixture(form);
  const input = await action();
  const [first, second] = await Promise.all([
    executeCompanionExactlyOneFinalAction(session, input),
    executeCompanionExactlyOneFinalAction(session, input),
  ]);
  expect(first).toMatchObject({
    outcome: "outcome_uncertain",
    facts: {
      actionAttempted: true,
      actionCompleted: true,
      pageAfter: { origin, safePath: "/after" },
      urlChanged: true,
      requestsAfterClick: [
        { method: "POST", path: "/send", status: 201, finalSubmit: true },
      ],
    },
  });
  expect(JSON.stringify(first)).not.toContain("token=secret");
  expect(second.outcome).toBe("not_submitted");
  expect(await page.locator("body").getAttribute("data-presses")).toBe("1");
  expect(
    calls
      .filter((call) => call.method === "Input.dispatchMouseEvent")
      .map((call) => call.params?.type),
  ).toEqual(["mouseMoved", "mousePressed", "mouseReleased"]);
});

test("passive mutation watcher flushes one response once without query or body", async () => {
  await fixture(form);
  const watcher = session.watchFormMutations(
    origin,
    () => true,
    () => "upload",
  );
  await page.evaluate(async () => {
    await fetch("/upload?private=1", { method: "POST", body: "private" });
  });
  await page.waitForLoadState("networkidle");
  expect(await watcher.flush()).toEqual([
    {
      host: new URL(origin).host,
      method: "POST",
      status: 201,
      failure: null,
      path: "/upload",
      finalSubmit: false,
      sourceAction: "upload",
    },
  ]);
  expect(await watcher.flush()).toEqual([]);
  watcher.stop();
});

test("cross-site frame uses the attached child session for reads, writes and viewport offsets", async () => {
  await fixture(
    '<div style="height:120px"></div><iframe style="margin-left:230px" src="http://localhost:45983/frame"></iframe>',
  );
  const raw = await session.readPage();
  expect(raw.embeddedFrames?.[0]).toMatchObject({
    crossOrigin: true,
    readable: true,
    controlCount: 1,
    actionCount: 1,
  });
  expect(
    calls.some(
      (call) => call.sessionId && call.method === "Page.createIsolatedWorld",
    ),
  ).toBe(true);
  expect(await session.fillText(raw.controls[0]!.ref!, "Typed")).toMatchObject({
    ok: true,
  });
  expect(await session.clickAction(raw.actions[0]!.ref!)).toMatchObject({
    ok: true,
  });
  expect(await page.frameLocator("iframe").locator("button").innerText()).toBe(
    "true",
  );
  expect(await page.frameLocator("iframe").locator("input").inputValue()).toBe(
    "Typed",
  );
});

test("loss of the reply after mouse release is uncertain and consumes the call id", async () => {
  await fixture(form);
  const input = await action();
  const transport = session.active.options.transport;
  const send = transport.sendCdp.bind(transport);
  transport.sendCdp = async <T>(
    ...args: Parameters<CompanionTransport["sendCdp"]>
  ) => {
    const result = await send<T>(...args);
    if (args[3]?.type === "mouseReleased") throw new Error("Reply lost");
    return result;
  };
  expect(
    await executeCompanionExactlyOneFinalAction(session, input),
  ).toMatchObject({
    outcome: "outcome_uncertain",
    reason: "action_error",
    facts: { actionAttempted: true, actionCompleted: false },
  });
  expect(
    (await executeCompanionExactlyOneFinalAction(session, input)).outcome,
  ).toBe("not_submitted");
  expect(
    calls.filter((call) => call.params?.type === "mousePressed"),
  ).toHaveLength(1);
});

test("a cleared FileList alone is never evidence of upload acceptance", async () => {
  const hands = await fixture(`<input type=file onchange="this.value=''">`);
  const raw = await hands.readPage();
  expect(
    await hands.uploadFile(raw.controls[0]!.ref!, {
      name: "sample.txt",
      bytes: Buffer.from("sample"),
      mimeType: "text/plain",
    }),
  ).toMatchObject({ ok: true });
  const observed = await hands.readPage();
  expect(observed.uploads).toEqual([
    { fileName: "sample.txt", network: "unconfirmed" },
  ]);
  expect(observed.controls[0]?.upload?.inputFiles ?? []).toEqual([]);
  expect(files.size).toBe(1);
  await hands.dispose(true);
  expect(files.size).toBe(0);
});
test("hover replacement cannot redirect an authorized press to another control", async () => {
  await fixture(form);
  const input = await action();
  await page
    .locator("button")
    .evaluate((node) =>
      node.addEventListener("mouseenter", () =>
        node.replaceWith(node.cloneNode(true)),
      ),
    );
  expect(
    await executeCompanionExactlyOneFinalAction(session, input),
  ).toMatchObject({ outcome: "not_submitted", reason: "stale_control" });
  expect(calls.some((call) => call.params?.type === "mousePressed")).toBe(
    false,
  );
});

test.each(["chooseOption", "selectOption"] as const)(
  "%s replaces the filter and selects the delayed match in the bound list",
  async (method) => {
    const hands = await fixture(`
      <input id="city" role="combobox" value="old" aria-controls="cities" aria-expanded="false">
      <div id="cities" role="listbox" hidden></div>
      <div role="listbox"><div role="option" onclick="document.body.dataset.wrong='1'">Madrid</div></div>
      <script>
        city.onclick=()=>{city.setAttribute("aria-expanded","true");cities.hidden=false};
        city.oninput=e=>{
          if(!e.isTrusted || city.value!=="Madrid") return;
          setTimeout(()=>{
            cities.innerHTML='<div role="option">Madrid Norte</div><div role="option"> Madrid </div>';
            cities.lastChild.onclick=()=>{
              city.value="Madrid";
              city.dataset.selected="committed";
              city.setAttribute("aria-expanded","false");
              cities.hidden=true;
            };
          },150);
        };
      </script>`);
    const ref = (await hands.readPage()).controls[0]!.ref!;
    expect(await hands[method](ref, "Madrid")).toMatchObject({
      ok: true,
      observedValue: "Madrid",
      controlState: { selectedOptions: ["Madrid"] },
    });
    expect(await page.locator("#city").getAttribute("data-selected")).toBe(
      "committed",
    );
    expect(await page.locator("body").getAttribute("data-wrong")).toBeNull();
  },
);

test("native, datalist and open options need no opening click or search", async () => {
  const hands = await fixture(`
    <select><option>Choose</option><option value="ca">Canada</option></select>
    <input list="cities"><datalist id="cities"><option value="Ottawa"></datalist>
    <input id="city" role="combobox" aria-controls="choices" aria-expanded="true">
    <div role="listbox" id="choices"><div role="option" onclick="city.value='Ottawa'"> Ottawa </div></div>`);
  const { controls } = await hands.readPage();
  for (const [index, query, expected] of [
    [0, " canada ", "ca"],
    [1, "OTTAWA", "Ottawa"],
    [2, " otTAwa ", "Ottawa"],
  ] as const) {
    expect(
      await hands.chooseOption(controls[index]!.ref!, query),
    ).toMatchObject({ ok: true, observedValue: expected });
  }
  expect(calls.filter(({ method }) => method.startsWith("Input."))).toEqual([]);
});

test("contenteditable search can commit a chip and clear the filter", async () => {
  const hands = await fixture(`
    <div>
      <span id="chip"></span><div id="city" role="combobox" contenteditable="true" aria-expanded="true">old</div>
      <div id="results"></div>
    </div>
    <script>
      city.oninput=()=>{
        if (city.innerText !== 'Zürich') return;
        results.innerHTML='<div role="option">Zürich</div>';
        results.firstChild.onclick=()=>{
          chip.innerText='Zürich';
          city.innerText='';
          results.replaceChildren();
        };
      };
    </script>`);
  const ref = (await hands.readPage()).controls[0]!.ref!;
  expect(await hands.chooseOption(ref, "Zürich")).toMatchObject({
    ok: true,
    observedValue: "Zürich",
    controlState: { value: "", selectedOptions: ["Zürich"] },
  });
  expect(await page.locator("#chip").innerText()).toBe("Zürich");
});

test.each([
  ["linked", 'aria-controls="popup"'],
  ["unlinked", ""],
] as const)(
  "%s popup can require Enter without submitting its form",
  async (_, binding) => {
    const hands = await fixture(`
    <form onsubmit="event.preventDefault();this.dataset.submitted='yes'">
      <button type="button" role="combobox" ${binding} aria-expanded="false" id="country"
        onclick="popup.hidden=false;this.setAttribute('aria-expanded','true')">Country</button>
      <div role="dialog" id="popup" hidden>
        <input type="search" value="old" id="query" aria-controls="results"><div id="results" role="listbox"></div>
      </div>
    </form>
    <script>
      query.onkeydown=e=>{
        if (e.key!=="Enter" || query.value!=="Canada") return;
        results.innerHTML='<div role="option">Canada</div>';
        results.firstChild.onclick=()=>{
          country.innerText='Canada';
          country.setAttribute('aria-expanded','false');
          popup.hidden=true;
        };
      };
    </script>`);
    const ref = (await hands.readPage()).controls[0]!.ref!;
    expect(await hands.selectOption(ref, "Canada")).toMatchObject({
      ok: true,
      observedValue: "Canada",
    });
    expect(
      await page.locator("form").getAttribute("data-submitted"),
    ).toBeNull();
  },
);

test("typing the filter alone never verifies a rejected choice", async () => {
  const hands = await fixture(`
    <input role="combobox" aria-expanded="true" aria-controls="choices"
      oninput="choices.innerHTML='&lt;div role=option&gt;Paris&lt;/div&gt;'">
    <div role="listbox" id="choices"></div>`);
  const ref = (await hands.readPage()).controls[0]!.ref!;
  expect(await hands.chooseOption(ref, "Paris")).toMatchObject({
    ok: false,
    controlState: { value: "Paris" },
  });
});

test("an aborted lookup never selects a late option", async () => {
  const hands = await fixture(`
    <input role="combobox" aria-expanded="true" aria-controls="choices">
    <div role="listbox" id="choices"></div>`);
  const ref = (await hands.readPage()).controls[0]!.ref!;
  const controller = new AbortController();
  expect(
    await hands.selectOption(ref, "Paris", {
      signal: controller.signal,
      onProgress: () => {
        if (calls.some(({ method }) => method === "Input.insertText"))
          controller.abort();
      },
    }),
  ).toMatchObject({ ok: false });
  expect(controller.signal.aborted).toBe(true);
});

test("React-Select v5 dummy-input combobox is visible, inspectable, selectable and enriched", async () => {
  const hands = await fixture(`
    <style>
      .react-select__control { position:relative; display:flex; align-items:center; min-height:48px; width:320px; border:1px solid #888 }
      .react-select__value-container { flex:1; display:grid; align-items:center }
      .react-select__value-container > * { grid-area:1/1 }
      .react-select__placeholder { z-index:2 }
      .react-select__input-container { z-index:1 }
      .react-select__control input.css-1hac4vs-dummyInput { opacity:0; position:relative; left:-100px; width:1px; padding:0; transform:scale(.01) }
    </style>
    <div class="field" data-picker="fixed" data-name="years">
      <label for="react-select-years-input">Years of Rails experience *</label>
      <div class="react-select__control" data-control id="ctrl">
        <div class="react-select__value-container">
          <div data-chips id="chips"></div>
          <div class="react-select__placeholder" id="ph">Select...</div>
          <div class="react-select__input-container">
            <input type="text" id="react-select-years-input" role="combobox" aria-autocomplete="none"
              aria-expanded="false" aria-controls="years-menu" aria-readonly="true" class="css-1hac4vs-dummyInput">
          </div>
        </div>
      </div>
      <div hidden id="years-menu" class="react-select__menu"></div>
    </div>
    <script>
      const input = document.getElementById("react-select-years-input");
      const menu = document.getElementById("years-menu");
      const chips = document.getElementById("chips");
      const ph = document.getElementById("ph");
      const close = () => { menu.hidden = true; input.setAttribute("aria-expanded", "false"); };
      ctrl.onclick = () => {
        input.focus();
        menu.replaceChildren();
        menu.hidden = false;
        input.setAttribute("aria-expanded", "true");
        ["0–2", "3–5", "6+"].forEach((val, idx) => {
          const row = document.createElement("div");
          row.id = "react-select-years-option-" + idx;
          row.className = "react-select__option";
          row.textContent = val;
          row.onclick = () => {
            chips.innerHTML = '<span class="react-select__single-value">' + val + '</span><button type="button" aria-label="Remove ' + val + '">×</button>';
            ph.hidden = true;
            close();
          };
          menu.append(row);
        });
      };
      input.onkeydown = (e) => { if (e.key === "Escape") close(); };
    </script>`);
  const before = await hands.readPage();
  const years = before.controls.find(
    (c) => c.id === "react-select-years-input",
  );
  expect(years?.visible).toBe(true);
  expect(await hands.inspectPicker(years!.ref!)).toEqual({
    options: ["0–2", "3–5", "6+"],
    searchable: false,
    totalCount: null,
  });
  expect(await hands.selectOption(years!.ref!, "3–5")).toMatchObject({
    ok: true,
    observedValue: "3–5",
    controlState: { selectedOptions: ["3–5"] },
  });
  const after = await hands.readPage();
  const yearsAfter = after.controls.find(
    (c) => c.id === "react-select-years-input",
  );
  expect(yearsAfter?.selectedOptionLabel).toBe("3–5");
});

test("Workday chip pills with remove glyphs verify selections and populate selectedItems", async () => {
  const hands = await fixture(`
    <style>
      .wd__control { display:flex; align-items:center; min-height:48px; width:400px; border:1px solid #888 }
      .wd__value-container { flex:1; display:flex; align-items:center; flex-wrap:wrap; gap:4px }
    </style>
    <div class="field" data-picker="multi">
      <label for="country">Country of residence *</label>
      <div class="wd__control" id="cctrl">
        <div class="wd__value-container">
          <div data-chips data-automation-id="selectedItemList" id="cchips"></div>
          <div class="wd__input-container">
            <input type="text" id="country" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="cmenu">
          </div>
        </div>
      </div>
      <div hidden id="cmenu" role="listbox"></div>
    </div>
    <div class="field" data-picker="multi">
      <label for="skills">Skills *</label>
      <div class="wd__control" id="sctrl">
        <div class="wd__value-container">
          <div data-chips data-automation-id="selectedItemList" id="schips"></div>
          <div class="wd__input-container">
            <input type="text" id="skills" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="smenu">
          </div>
        </div>
      </div>
      <div hidden id="smenu" role="listbox"></div>
    </div>
    <script>
      function wire(inputId, ctrlId, chipsId, menuId, choices, multi) {
        const input = document.getElementById(inputId);
        const ctrl = document.getElementById(ctrlId);
        const chips = document.getElementById(chipsId);
        const menu = document.getElementById(menuId);
        const selected = [];
        ctrl.onclick = () => {
          menu.replaceChildren();
          menu.hidden = false;
          input.setAttribute("aria-expanded", "true");
          for (const val of choices) {
            if (selected.includes(val)) continue;
            const row = document.createElement("div");
            row.setAttribute("role", "option");
            row.textContent = val;
            row.onclick = () => {
              if (!multi) selected.length = 0;
              selected.push(val);
              chips.replaceChildren();
              for (const item of selected) {
                const pill = document.createElement("span");
                pill.className = "wd-pill";
                pill.textContent = item;
                const rm = document.createElement("button");
                rm.type = "button";
                rm.setAttribute("aria-label", "Remove " + item);
                rm.textContent = "×";
                chips.append(pill, rm);
              }
              menu.hidden = true;
              input.value = "";
              input.setAttribute("aria-expanded", "false");
            };
            menu.append(row);
          }
        };
      }
      wire("country", "cctrl", "cchips", "cmenu", ["Germany", "United Kingdom"], false);
      wire("skills", "sctrl", "schips", "smenu", ["React", "TypeScript", "SQL"], true);
    </script>`);
  const before = await hands.readPage();
  const countryRef = before.controls.find((c) => c.id === "country")!.ref!;
  const skillsRef = before.controls.find((c) => c.id === "skills")!.ref!;
  expect(await hands.selectOption(countryRef, "United Kingdom")).toMatchObject({
    ok: true,
    observedValue: "United Kingdom",
    controlState: { selectedOptions: ["United Kingdom"] },
  });
  expect(await hands.selectOption(skillsRef, "React")).toMatchObject({
    ok: true,
    observedValue: "React",
    controlState: { selectedOptions: ["React"] },
  });
  expect(await hands.selectOption(skillsRef, "TypeScript")).toMatchObject({
    ok: true,
    observedValue: "TypeScript",
    controlState: { selectedOptions: ["TypeScript"] },
  });
  const after = await hands.readPage();
  expect(after.controls.find((c) => c.id === "country")?.selectedItems).toEqual(
    ["United Kingdom"],
  );
  expect(after.controls.find((c) => c.id === "skills")?.selectedItems).toEqual([
    "React",
    "TypeScript",
  ]);
});

test("mailbox probe skips opening tabs on local loopback pages and when Google session cookies are absent", async () => {
  // 1. Loopback URL with Google session cookies present -> still ZERO tab opens!
  const localHands = await fixture("<input value='local'>");
  await page.context().addCookies([
    {
      name: "SID",
      value: "session-token",
      domain: ".google.com",
      path: "/",
      secure: true,
    },
  ]);
  const localCreateTab = vi.spyOn(
    localHands.primary.options.transport,
    "createTab",
  );
  expect(await localHands.readMailboxSession()).toEqual({ status: "unknown" });
  expect(await localHands.readProviderSessions()).toEqual([
    { provider: "google", status: "unknown" },
  ]);
  expect(localCreateTab).not.toHaveBeenCalled();
  await localHands.dispose();
  await page.context().close();

  // 2. Non-loopback HTTPS URL with NO Google session cookies -> ZERO tab opens!
  const remoteHands = await fixture(
    "<input value='remote'>",
    "https://jobs.example.test",
  );
  const remoteCreateTab = vi.spyOn(
    remoteHands.primary.options.transport,
    "createTab",
  );
  expect(await remoteHands.readMailboxSession()).toEqual({ status: "unknown" });
  expect(remoteCreateTab).not.toHaveBeenCalled();
});

test("mailbox reads an already-open mail.google.com tab directly without creating a probe tab", async () => {
  const hands = await fixture(
    '<button aria-label="Google Account: Owner (owner@example.org)"></button>',
    "https://mail.google.com",
  );
  const createTab = vi.spyOn(hands.primary.options.transport, "createTab");
  expect(await hands.readMailboxSession()).toEqual({
    status: "signed_in",
    accounts: [
      { email: "owner@example.org", url: "https://mail.google.com/mail/" },
    ],
  });
  expect(createTab).not.toHaveBeenCalled();
});

test.each([
  ["header", "https://mail.google.com/mail/u/2/?private=1#inbox", "signed_in"],
  ["title", "https://mail.google.com/mail/u/2/", "signed_in"],
  [
    "redirect",
    "https://accounts.google.com/signin",
    "google_accounts_redirect",
  ],
  ["other", "https://mail.google.com.example.org/mail/u/2/", "unknown"],
  ["failure", "https://mail.google.com/mail/u/2/", "unknown"],
] as const)(
  "mailbox %s shares a private probe with Google when Google session cookies exist on a non-loopback page and closes only that tab",
  async (kind, url, status) => {
    const hands = await fixture(
      "<input value='unchanged'>",
      "https://jobs.example.test",
    );
    await page.context().addCookies([
      {
        name: "__Secure-1PSID",
        value: "session-token",
        domain: ".google.com",
        path: "/",
        secure: true,
      },
    ]);
    const transport = hands.primary.options.transport;
    const probe = await page.context().newPage();
    await probe.route("**/*", (route) =>
      route.fulfill({
        contentType: "text/html; charset=utf-8",
        body: `<title>Inbox - ${kind === "title" ? "owner" : "ignored"}@example.org - Gmail</title>
      ${kind === "title" ? "" : '<button aria-label="Google Account: Example (owner@example.org)"></button>'}
      <main>another@example.org</main>`,
      }),
    );
    await probe.goto(url);
    const cdp = await probe.context().newCDPSession(probe);
    const createTab = vi
      .spyOn(transport, "createTab")
      .mockResolvedValue({ tabId: 9, windowId: 1 });
    const originalSend = transport.sendCdp.bind(transport);
    const methods: string[] = [];
    transport.sendCdp = async <T>(
      ...args: Parameters<CompanionTransport["sendCdp"]>
    ) => {
      const [, id, method, params] = args;
      if (id !== 9) return originalSend<T>(...args);
      methods.push(method);
      if (kind === "failure") throw Error("Disconnected");
      return (await cdp.send(
        method as Parameters<typeof cdp.send>[0],
        params,
      )) as T;
    };
    const detach = vi
      .spyOn(transport, "detachDebugger")
      .mockImplementationOnce(() => cdp.detach());
    const close = vi
      .spyOn(transport, "closeTab")
      .mockImplementation(() => probe.close());
    const [mailbox, providers] = await Promise.all([
      hands.readMailboxSession(),
      hands.readProviderSessions(),
    ]);
    expect(mailbox).toEqual(
      status === "signed_in"
        ? {
            status,
            accounts: [
              {
                email: "owner@example.org",
                url: "https://mail.google.com/mail/u/2/",
              },
            ],
          }
        : { status },
    );
    expect(providers).toEqual([
      {
        provider: "google",
        status: status === "signed_in" ? status : "unknown",
      },
    ]);
    expect(await hands.readMailboxSession()).toEqual(mailbox);
    expect(createTab).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        url: "https://mail.google.com/mail/u/0/",
        windowOf: 7,
      }),
    );
    expect(detach).toHaveBeenCalledExactlyOnceWith("p", 9);
    expect(close).toHaveBeenCalledExactlyOnceWith("p", 9);
    expect(probe.isClosed()).toBe(true);
    expect(hands.active).toBe(hands.primary);
    expect((await hands.readPage()).tabs).toHaveLength(1);
    expect(methods).toEqual(
      status === "signed_in"
        ? ["Page.getFrameTree", "Page.createIsolatedWorld", "Runtime.evaluate"]
        : ["Page.getFrameTree"],
    );
  },
);

test("companion runtime readRenderedPage reads local loopback HTML, linked visibleText, settles ready, enforces HTTP status, and closes tabs without Runtime.enable", async () => {
  const server = createServer((req, res) => {
    const path = req.url ?? "/";
    if (path === "/forbidden") {
      res.statusCode = 403;
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.end("<title>Access Denied</title><h1>Forbidden</h1>");
      return;
    }
    if (path === "/delayed") {
      res.statusCode = 200;
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.end(
        `<title>Loading</title><main id="app">Pending</main><script>setTimeout(() => { document.getElementById("app").innerHTML = '<h1>Delayed Role</h1><a href="/apply/2">Apply now</a>'; }, 180);</script>`,
      );
      return;
    }
    res.statusCode = 200;
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.end(
      `<title>Jobs</title><main><h1>Staff Engineer</h1><a href="/jobs/42">View role</a></main>`,
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("Missing server port");
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  const context = await browser.newContext();
  const cdpMethods: string[] = [];
  const openTabs = new Map<
    number,
    { page: Page; cdp: Awaited<ReturnType<typeof context.newCDPSession>> }
  >();
  let nextTabId = 100;
  let connected = true;
  const listenersByTab = new Map<
    number,
    Set<(event: CompanionCdpEvent) => void>
  >();
  const closeTab = vi.fn(async (_browserId: string, tabId: number) => {
    const entry = openTabs.get(tabId);
    if (!entry) return;
    openTabs.delete(tabId);
    await entry.page.close().catch(() => undefined);
  });
  const detachDebugger = vi.fn(async (_browserId: string, tabId: number) => {
    const entry = openTabs.get(tabId);
    if (!entry) return;
    await entry.cdp.detach().catch(() => undefined);
  });
  const createTab = vi.fn(
    async ({ url }: { browserId: string; url?: string }) => {
      const tabId = ++nextTabId;
      const tabPage = await context.newPage();
      const cdp = await context.newCDPSession(tabPage);
      for (const method of [
        "Network.requestWillBeSent",
        "Network.responseReceived",
        "Network.loadingFailed",
        "Page.frameStartedLoading",
        "Page.frameNavigated",
        "Page.frameStoppedLoading",
        "Page.loadEventFired",
      ] as const) {
        cdp.on(method, (params) => {
          for (const listener of listenersByTab.get(tabId) ?? []) {
            listener({ tabId, method, params });
          }
        });
      }
      if (url) {
        await tabPage.goto(url, { waitUntil: "domcontentloaded" });
      }
      openTabs.set(tabId, { page: tabPage, cdp });
      return { tabId, windowId: 1 };
    },
  );
  const transport: CompanionTransport = {
    getPinnedState: () => ({
      pinnedBrowserId: "pinned-profile",
      browserName: "Chromium",
      profileLabel: "Personal",
      connected,
    }),
    createTab,
    closeTab,
    focusTab: () => Promise.resolve(),
    attachDebugger: () => Promise.resolve(),
    detachDebugger,
    setPageStatus: () => Promise.resolve(),
    waitForNetworkQuiet: async (_browserId, tabId) => {
      const entry = openTabs.get(tabId);
      if (entry && !entry.page.isClosed()) {
        await entry.page.waitForLoadState("networkidle");
      }
    },
    writeVerifiedTempUploadFile: vi.fn(),
    onCdpEvent: (_browserId, tabId, listener) => {
      const set = listenersByTab.get(tabId) ?? new Set();
      set.add(listener);
      listenersByTab.set(tabId, set);
      return () => {
        set.delete(listener);
        if (!set.size) listenersByTab.delete(tabId);
      };
    },
    onTabDetached: () => () => undefined,
    onPageContinue: () => () => undefined,
    async sendCdp<T>(
      _browserId: string,
      tabId: number,
      method: string,
      params?: Record<string, unknown>,
    ) {
      cdpMethods.push(method);
      const entry = openTabs.get(tabId);
      if (!entry) throw new Error("Tab closed");
      return (await entry.cdp.send(
        method as Parameters<typeof entry.cdp.send>[0],
        params,
      )) as T;
    },
  };
  const runtime = createCompanionBrowserRuntime({ transport });
  try {
    // 1. Reads HTML, finalUrl, and linked visibleText on local loopback page, closing tab afterwards.
    const rendered = await runtime.readRenderedPage!(`${baseUrl}/jobs`);
    expect(rendered.finalUrl).toBe(`${baseUrl}/jobs`);
    expect(rendered.html).toContain("<h1>Staff Engineer</h1>");
    expect(rendered.visibleText).toContain("Staff Engineer");
    expect(rendered.visibleText).toContain(`${baseUrl}/jobs/42`);
    expect(cdpMethods).toContain("Runtime.callFunctionOn");
    expect(cdpMethods).not.toContain("Runtime.enable");
    expect(cdpMethods).not.toContain("DOM.getDocument");
    expect(openTabs.size).toBe(0);
    expect(context.pages()).toHaveLength(0);

    // 2. Waits briefly for options.ready to settle dynamically rendered content.
    const delayed = await runtime.readRenderedPage!(`${baseUrl}/delayed`, {
      ready: (html) => html.includes("Delayed Role"),
    });
    expect(delayed.html).toContain("Delayed Role");
    expect(delayed.visibleText).toContain(`${baseUrl}/apply/2`);
    expect(openTabs.size).toBe(0);

    // 3. Throws DiscoveryPageReadError(403, finalUrl) on HTTP >= 400 and cleans up tab.
    await expect(
      runtime.readRenderedPage!(`${baseUrl}/forbidden`),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof DiscoveryPageReadError &&
        error.status === 403 &&
        error.finalUrl === `${baseUrl}/forbidden`,
    );
    expect(openTabs.size).toBe(0);

    // 4. Rejects non-http(s) and credentialed URLs without opening any tab.
    const createsBefore = createTab.mock.calls.length;
    await expect(
      runtime.readRenderedPage!("file:///tmp/secret.html"),
    ).rejects.toThrow("Only website pages can be read.");
    await expect(
      runtime.readRenderedPage!("https://user:pass@example.invalid/jobs"),
    ).rejects.toThrow("Only website pages can be read.");
    expect(createTab).toHaveBeenCalledTimes(createsBefore);

    // 5. Fails closed when pinned browser is offline.
    connected = false;
    await expect(runtime.readRenderedPage!(`${baseUrl}/jobs`)).rejects.toThrow(
      "closed or disconnected",
    );
    expect(createTab).toHaveBeenCalledTimes(createsBefore);
  } finally {
    await context.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("text and image reads skip the full DOM transfer while controls retain closed roots", async () => {
  const hands = await fixture(`<a href="/info">Details</a><div id="host"></div>
    <script>document.querySelector('#host').attachShadow({mode:'closed'}).innerHTML = '<button>Continue</button>'</script>`);
  const scans = () =>
    calls.filter((c) => c.method === "DOM.getDocument").length;
  expect(await hands.readLinkedText()).toContain("Details");
  await hands.screenshot();
  expect(scans()).toBe(0);
  expect(
    (await hands.readPage()).actions.some(
      (action) => action.label === "Continue",
    ),
  ).toBe(true);
  expect(scans()).toBe(1);
});

test("a trusted blank-link click leaves opening and cleanup to the background transport", async () => {
  const hands =
    await fixture(`<a target="_blank" href="/details"><span>Details</span></a>
    <script>document.addEventListener("click", e => document.title += e.isTrusted ? "trusted" : "synthetic")</script>`);
  const transport = hands.active.options.transport;
  const create = vi
    .spyOn(transport, "createTab")
    .mockResolvedValue({ tabId: 89, windowId: 1 });
  const close = vi.spyOn(transport, "closeTab");
  const ref = (await hands.readPage()).links[0]!.ref!;
  expect(await hands.clickElement(ref)).toMatchObject({ ok: true });
  expect(await page.title()).toBe("trusted");
  expect(page.context().pages()).toHaveLength(1);
  expect(create).toHaveBeenCalledExactlyOnceWith({
    browserId: "p",
    windowOf: 7,
    url: origin + "/details",
  });
  expect((await hands.readPage()).openedTabs).toEqual([
    { index: 0, url: origin + "/details", title: "" },
  ]);
  await hands.closeAuxiliaryTabs();
  expect(close).toHaveBeenCalledExactlyOnceWith("p", 89);
  expect((await hands.readPage()).openedTabs).toEqual([]);
});

test("the site can cancel a new-tab link, and the listener cannot affect a later click", async () => {
  const hands = await fixture(`<a href="/info" target="_blank">Info</a>
    <script>window.addEventListener("click", e => e.preventDefault(), { once: true })</script>`);
  const create = vi.spyOn(hands.active.options.transport, "createTab");
  const ref = (await hands.readPage()).links[0]!.ref!;
  expect(await hands.clickElement(ref)).toMatchObject({ ok: true });
  expect(create).not.toHaveBeenCalled();
  expect(page.context().pages()).toHaveLength(1);
  await page
    .context()
    .route(origin + "/info", (route) => route.fulfill({ body: "Info" }));
  const next = page.context().waitForEvent("page", { timeout: 2000 });
  await page.locator("a").click({ modifiers: ["ControlOrMeta"] });
  await (await next).close();
});

test("a link that explicitly needs its opener is left to Chrome", async () => {
  const hands = await fixture(
    `<a target="_blank" href="/info" rel="opener">Info</a>`,
  );
  const create = vi.spyOn(hands.active.options.transport, "createTab");
  const ref = (await hands.readPage()).links[0]!.ref!;
  await page
    .context()
    .route(origin + "/info", (route) => route.fulfill({ body: "Info" }));
  const next = page.context().waitForEvent("page", { timeout: 2000 });
  expect(await hands.clickElement(ref)).toMatchObject({ ok: true });
  expect(create).not.toHaveBeenCalled();
  await (await next).close();
});

test("only explicit new-tab controls get Chrome's background gesture", async () => {
  const hands = await fixture(`<a href="/a" target="_blank">New tab</a>
    <a href="/b">Same tab</a><button>Next</button>
    <button type="button" onclick="window.open('/help','_blank')">Details</button>
    <form><button type="submit" onclick="window.open('/submit')">Submit</button></form>
    <script>document.addEventListener("click",e=>e.preventDefault())</script>`);
  const raw = await hands.readPage();
  for (const ref of [
    raw.links[0]!.ref!,
    raw.links[1]!.ref!,
    ...raw.actions.map((a) => a.ref!),
  ])
    expect(await hands.clickElement(ref)).toMatchObject({ ok: true });
  expect(
    calls
      .filter(
        (c) =>
          c.method === "Input.dispatchMouseEvent" &&
          c.params?.type === "mousePressed",
      )
      .map((c) => c.params?.modifiers ?? 0),
  ).toEqual([
    process.platform === "darwin" ? 4 : 2,
    0,
    0,
    process.platform === "darwin" ? 4 : 2,
    0,
  ]);
});

test.each(["input", "chooser"] as const)(
  "%s retains the bytes while the site reads a File after clearing its input",
  async (method) => {
    const hands = await fixture(`<input type=file id="file">
      <button onclick="document.getElementById('file').click()">Choose</button>
      <script>
        document.querySelector("input").onchange = event => {
          const [file] = event.target.files;
          event.target.value = "";
          document.querySelector("button").onclick = async () => {
            document.querySelector("button").textContent = await file.text();
          };
        };
      </script>`);
    const raw = await hands.readPage();
    const ref = (method === "input" ? raw.controls : raw.actions)[0]!.ref!;
    const result = await hands.uploadFile(ref, {
      name: "sample.txt",
      bytes: Buffer.from("delayed read succeeded"),
      mimeType: "text/plain",
      method,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.error);
    expect(result.observedValue).toContain("cleared the input");
    const after = await hands.readPage();
    expect(after.uploads).toEqual([
      { fileName: "sample.txt", network: "unconfirmed" },
    ]);
    expect(after.controls[0]?.upload?.inputFiles ?? []).toEqual([]);
    await page.getByRole("button", { name: "Choose", exact: true }).click();
    await page.getByText("delayed read succeeded").waitFor();
  },
);

test("a locked temporary file cannot replace the result or prevent sibling cleanup", async () => {
  const hands = await fixture("<input type=file>");
  const cleanup = vi.fn(async () => {});
  hands.active.uploads.add({
    path: "one",
    dispose: () => Promise.reject(new Error("EBUSY sensitive path")),
  });
  hands.active.uploads.add({ path: "two", dispose: cleanup });
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    await expect(hands.dispose(true)).resolves.toBeUndefined();
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      "Unable to remove a temporary Companion upload after tab disposal.",
    );
  } finally {
    warn.mockRestore();
  }
});

test.each([
  ["start", 1],
  ["end", 1],
  ["nested", 1],
  ["covered", 1],
  ["end", 2],
  ["nested", 2],
  ["end", 1.25],
  ["covered", 2],
] as const)(
  "the actual press point inside a tall cross-site frame is scrolled into view: %s at DPR %d",
  async (position, scale) => {
    const frame =
      '<iframe style="display:block;height:3000px;width:650px" src="http://localhost:45983/frame"></iframe>';
    const wrapped =
      position === "nested"
        ? '<div style="height:520px;overflow:auto">' + frame + "</div>"
        : frame;
    await fixture(
      '<div style="height:210px"></div>' +
        wrapped +
        '<div style="height:500px"></div>',
      origin,
      scale,
    );
    if (position !== "start") {
      await page
        .frameLocator("iframe")
        .locator("button")
        .evaluate((button) => {
          button.style.marginTop = "2750px";
          button.style.display = "block";
        });
    }
    if (position === "covered")
      await page.evaluate(() => {
        const cover = document.createElement("div");
        cover.style.cssText =
          "position:fixed;inset:0;background:white;z-index:3";
        document.body.append(cover);
      });
    const { actions } = await session.readPage();
    const ref = actions[0]!.ref!;
    await observeCompanionApplicationForm(session, {
      finalActionTargets: [{ ref, label: "Press" }],
    });
    const input = await action();
    const result = await executeCompanionExactlyOneFinalAction(session, input);
    const expected = position !== "covered";
    expect(result.facts.actionIssued).toBe(expected);
    // The control has already scrolled its ancestors in CSS coordinates.
    // Re-scrolling the frame's local rect in CDP displaced the click on Retina.
    expect(
      calls.some((call) => call.method === "DOM.scrollIntoViewIfNeeded"),
    ).toBe(false);
    if (!expected) expect(result.reason).toBe("control_unreachable");
    expect(
      calls.filter((call) => call.params?.type === "mousePressed"),
    ).toHaveLength(expected ? 1 : 0);
    expect(
      await page.frameLocator("iframe").locator("button").innerText(),
    ).toBe(expected ? "true" : "Press");
  },
);
