/* global chrome, document, Image, AudioContext, innerWidth, innerHeight */
import { checkSources } from "./meeting-sources.mjs";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtemp, rm, cp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { fileURLToPath, pathToFileURL, URL } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { randomUUID } from "node:crypto";
import process from "node:process";
const require = createRequire(new URL("../../package.json", import.meta.url));
const { chromium } = require("playwright");
const { runnerImport } = await import(
  pathToFileURL(require.resolve("vite")).href
);
async function desktopModule(file) {
  const path = fileURLToPath(
    new URL("../../src/main/live-assistant/" + file, import.meta.url),
  );
  const config = { ssr: { noExternal: [/^@nestor/] } };
  return (await runnerImport(path, config)).module;
}
const { callLink } = await desktopModule("meeting/call-link.ts");
const { meetingTab } = await desktopModule("meeting/meeting-tab.ts");
const { CompanionRelay } = await desktopModule(
  "../services/browser/companion/companion-relay.ts",
);
const { CompanionStore } = await desktopModule(
  "../services/browser/companion/companion-store.ts",
);
let preference = { mode: "built_in_only", pinnedBrowserId: null };
const relay = await new CompanionRelay({
  store: new CompanionStore(),
  preference: () => preference,
  savePreference: (next) => {
    preference = next;
  },
}).start();
const profile = await mkdtemp(join(tmpdir(), "nestor-tab-test-"));
const extension = join(profile, "extension");
await cp(fileURLToPath(new URL("../dist", import.meta.url)), extension, {
  recursive: true,
});
// Discover only our isolated test relay, even if a desktop build is open.
const port = relay.status().relayPort;
assert.ok(port >= 29970, "The test relay is on Nestor's own ports");
const bg = join(extension, "background.js");
const source = await readFile(bg, "utf8");
const scoped = source.replace(
  /var RELAY_PORTS = \[.*?\];/s,
  "var RELAY_PORTS = [" + port + "];",
);
assert.notEqual(scoped, source);
await writeFile(bg, scoped);
const { pairing } = await relay.startPairing();
const context = await chromium
  .launchPersistentContext(join(profile, "chrome"), {
    headless: true,
    // Tab capture uses the real compositor surface, not an emulated viewport.
    viewport: null,
    channel: "chromium",
    executablePath: process.env.CHROMIUM_BIN || undefined,
    ignoreDefaultArgs: ["--mute-audio"],
    args: [
      "--autoplay-policy=no-user-gesture-required",
      "--enable-unsafe-extension-debugging",
      "--disable-extensions-except=" + extension,
      "--load-extension=" + extension,
    ],
  })
  .catch(async (error) => {
    await relay.close();
    await rm(profile, { recursive: true, force: true });
    throw error;
  });
const settings = {
  paused: false,
  speakerNames: true,
  detectSharing: true,
};
const packets = [];
let client, bridge, cancel, connectedTab;
let peak = 0,
  chunks = 0,
  disconnected = false;
const observations = [];
const showing = [];
async function openCall(audio, app, everywhere) {
  cancel?.();
  disconnected = false;
  connectedTab = undefined;
  const call = callLink(relay, audio, {
    connected(link, tab) {
      assert.equal(tab.app, app);
      assert.equal(tab.everywhere, everywhere.shift());
      client = link;
      connectedTab = tab;
      bridge = meetingTab(
        {
          ...link,
          listen(receive) {
            link.listen((data) => {
              if (data.type !== "audio") packets.push(data);
              receive(data);
            });
          },
        },
        {
          read: (value) => observations.push(value),
          audio: (samples) => {
            chunks++;
            peak = Math.max(peak, ...samples.map(Math.abs));
          },
          showing: (value) => showing.push(value.showing),
          disconnected: () => {
            disconnected = true;
          },
        },
      );
      bridge.configure(settings);
    },
    closed() {},
    ended() {
      disconnected = true;
    },
  });
  cancel = call.close;
  await call.ready;
  return call;
}
const NOW = { sample: false, whole: false };
const SAMPLE = { sample: true, whole: false };
const waitFor = async (fn, reason, ms = 5500) => {
  const start = Date.now();
  while (Date.now() - start < ms) {
    const result = await fn();
    if (result) return result;
    await sleep(80);
  }
  throw new Error(reason);
};
try {
  // Never navigate to a real service. The synthetic meeting and decoy are isolated fixtures.
  await context.route("**/*", (route) => {
    const url = route.request().url();
    if (
      url.startsWith("chrome-extension:") ||
      url.startsWith("http://127.0.0.1:" + port + "/")
    )
      return route.continue();
    if (
      ["meet.google.com", "teams.microsoft.com", "app.zoom.us"].includes(
        new URL(url).hostname,
      )
    )
      return route.fulfill({
        contentType: "text/html",
        body: '<body style="background:#108735"><button aria-label="Ria is speaking">Ria</button><button aria-label="Priya is sharing their screen">Share</button><div data-caption-speaker="Asha" hidden>fake caption words</div><span data-participant-id="1" data-participant-name="Jana" style="outline:4px solid blue">Jana</span><span data-participant-id="2" data-participant-name="Ivan">Ivan</span><p>private fixture</p></body>',
      });
    return route.abort();
  });
  const worker =
    context.serviceWorkers()[0] ??
    (await context.waitForEvent("serviceworker", { timeout: 5000 }));
  const id = worker.url().split("/")[2];
  const page = context.pages()[0];
  const setup = await context.newCDPSession(page);
  const { windowId, bounds } = await setup.send("Browser.getWindowForTarget");
  const [width, height] = await page.evaluate(() => [innerWidth, innerHeight]);
  await setup.send("Browser.setWindowBounds", {
    windowId,
    bounds: {
      width: 1280 + bounds.width - width,
      height: 720 + bounds.height - height,
    },
  });
  await page.waitForFunction(
    () => innerWidth === 1280 && innerHeight === 720,
    undefined,
    { timeout: 5000 },
  );
  await setup.detach();
  const onboarding = await context.newPage();
  await onboarding.goto("chrome-extension://" + id + "/onboarding.html");
  await onboarding.locator("#pair-code").fill(pairing.code);
  await onboarding.locator("#pair-button").click();
  await onboarding
    .locator("#done-section")
    .waitFor({ state: "visible", timeout: 5000 });
  assert.equal((await relay.testConnection()).ok, true);
  const browserId = relay.getPinnedState().pinnedBrowserId;
  const events = [];
  relay.onEvent(browserId, (name) => events.push(name));
  await page.bringToFront();
  await page.goto("https://meet.google.com/abc-defg-hij");
  const browserCDP = await context.browser().newBrowserCDPSession();
  async function connect(audio = false, app = "Meet") {
    await openCall(audio, app, [true, true]);
    await clickToolbar();
  }
  // One button in Nestor and no toolbar click: pictures work while the meeting
  // is the tab showing, and no other tab is ever sent in its place.
  async function checkWithoutClick() {
    const call = await openCall(false, "Meet", [false, true]);
    await call.connect({});
    await waitFor(() => showing.at(-1) === true, "Tab not reported as showing");
    const capture = () => bridge.capture(NOW);
    const picture = await capture();
    assert.equal(picture.subarray(0, 2).toString("hex"), "ffd8");
    assert.equal(
      await worker.evaluate(() => chrome.offscreen.hasDocument()),
      false,
    );
    const other = await context.newPage();
    await other.setContent('<body style="background:red">Decoy</body>');
    await other.bringToFront();
    await waitFor(() => showing.at(-1) === false, "Switch was not reported");
    await assert.rejects(capture, {
      why: "tab-not-showing",
      message: /Return to the meeting tab.*Extensions menu/,
    });
    await page.bringToFront();
    await waitFor(() => showing.at(-1) === true, "Return was not reported");
    await sleep(600);
    await capture();
    await checkPause(capture);
    // The toolbar click upgrades the same call, with nothing pressed in Nestor.
    await clickToolbar();
    await waitFor(
      () => worker.evaluate(() => chrome.offscreen.hasDocument()),
      "The click did not start tab capture",
    );
    await other.bringToFront();
    await waitFor(
      () => capture().catch(() => false),
      "No picture from behind another tab after the click",
    );
    await other.close();
    await page.bringToFront();
    packets.length = observations.length = 0;
    call.close();
    await waitFor(
      async () =>
        !(await worker.evaluate(() => chrome.offscreen.hasDocument())),
      "Tab capture survived the end of the call",
    );
  }
  // While paused, nothing is run in the meeting's page.
  async function checkPause(capture) {
    await worker.evaluate(() => {
      const { scripting } = chrome;
      const run = scripting.executeScript.bind(scripting);
      globalThis.scripts = 0;
      scripting.executeScript = (...args) => (
        globalThis.scripts++,
        run(...args)
      );
    });
    const count = () => worker.evaluate(() => globalThis.scripts);
    await waitFor(count, "The page is not looked at");
    bridge.configure({ ...settings, paused: true });
    await sleep(1200);
    const before = await count();
    await sleep(2500);
    assert.equal(await count(), before, "Scripts run in the page while paused");
    bridge.configure({ ...settings, paused: false });
    await waitFor(
      async () => (await count()) > before,
      "The page is not looked at after the pause",
    );
    await capture();
  }
  const discovered = async () =>
    (
      await relay.rpc(browserId, "meeting.control", {
        command: { type: "discover" },
      })
    ).counts;
  // Teams keeps one address for its chat, its calendar and the call. Only the
  // call has a button to leave it, and a click works on any of them.
  async function checkTeamsApp() {
    const address = "https://teams.microsoft.com/v2/";
    const call = (add) =>
      page.evaluate((add) => {
        document.title = "Weekly meeting | Chat | Microsoft Teams";
        const id = "hangup-button";
        document.getElementById(id)?.remove();
        const leave = Object.assign(document.createElement("button"), { id });
        if (add) document.body.append(leave);
      }, add);
    await page.goto(address);
    await call(false);
    assert.equal((await discovered()).Teams, undefined);
    const clicked = await openCall(false, "Teams", [true]);
    await clickToolbar();
    await waitFor(() => connectedTab, "A click on Teams did not connect it");
    assert.equal(
      (await bridge.capture(NOW)).subarray(0, 2).toString("hex"),
      "ffd8",
    );
    clicked.close();
    await call(true);
    assert.equal((await discovered()).Teams, 1);
    const pressed = await openCall(false, "Teams", [false]);
    await pressed.connect({ app: "Teams" });
    await waitFor(() => connectedTab, "The Teams call did not connect");
    pressed.close();
    await page.goto("https://meet.google.com/abc-defg-hij");
    packets.length = observations.length = showing.length = 0;
  }
  // Zoom's pages before and after a call stay open, and are not the call.
  async function checkStartPage() {
    const discover = async () => (await discovered()).Zoom;
    const zoom = await context.newPage();
    await zoom.goto("https://app.zoom.us/j/81234567890");
    assert.equal(await discover(), undefined);
    await zoom.goto("https://app.zoom.us/wc/81234567890/join");
    assert.equal(await discover(), 1);
    // Where Zoom goes after they leave the call.
    await zoom.goto("https://app.zoom.us/wc/leave?meetingNumber=81234567890");
    assert.equal(await discover(), undefined);
    await zoom.close();
    await page.bringToFront();
  }
  async function clickToolbar() {
    const { targetInfos } = await browserCDP.send("Target.getTargets", {
      filter: [{ type: "tab" }],
    });
    const targetInfo = targetInfos.find((i) => i.url === page.url());
    await browserCDP.send("Extensions.triggerAction", {
      id,
      targetId: targetInfo.targetId,
    });
  }
  // Without a press only the one meeting that is open, and only during its call.
  async function checkAlone(call, wanted, again) {
    const button = (icon) =>
      again.evaluate(
        (icon) => (document.body.innerHTML = `<button><i>${icon}</i></button>`),
        icon,
      );
    await button("call_end");
    await assert.rejects(call.connect(wanted), "Took one of two meetings");
    const { href } = new URL(page.url());
    await page.goto("about:blank");
    await button("videocam");
    await assert.rejects(call.connect(wanted), "Took a call they are not in");
    await button("call_end");
    connectedTab = undefined;
    await call.connect(wanted);
    await waitFor(() => connectedTab, "The only running call did not connect");
    await page.goto(href);
  }
  // Only the meeting that was lost comes back by itself, never another one.
  async function checkLostMeeting() {
    const call = await openCall(false, "Meet", [
      false,
      false,
      false,
      false,
      false,
    ]);
    await call.connect({ app: "Meet" });
    const { meeting } = await waitFor(() => connectedTab, "No meeting tab");
    assert.match(meeting, /^[0-9a-f]{64}$/);
    const lost = { lost: { meeting } };
    await page.goto("https://meet.google.com/xyz-abcd-xyz");
    await waitFor(() => disconnected, "A new address kept the connection");
    connectedTab = undefined;
    await assert.rejects(call.connect(lost), "Took another meeting's tab");
    const again = await context.newPage();
    await again.goto("https://meet.google.com/abc-defg-hij?authuser=1");
    await call.connect(lost);
    await waitFor(() => connectedTab, "The same meeting did not come back");
    assert.equal(connectedTab.meeting, meeting);
    await checkAlone(call, { ...lost, app: "Meet", alone: true }, again);
    // Both are listed by name, and the one behind can be chosen from there.
    await page.evaluate(() => (document.title = "Weekly"));
    await again.evaluate(() => (document.title = "Interview"));
    const listed = async () => {
      const command = { type: "list" };
      return (await relay.rpc(browserId, "meeting.control", { command })).tabs;
    };
    const named = async (title) =>
      (await listed()).find((tab) => tab.title === title);
    assert.equal(
      (await waitFor(() => named("Interview"), "Not listed")).app,
      "Meet",
    );
    const behind = await waitFor(() => named("Weekly"), "Not listed");
    connectedTab = undefined;
    await call.connect({ app: "Meet", tab: behind.id });
    await waitFor(() => connectedTab, "The chosen tab did not connect");
    assert.notEqual(connectedTab.meeting, meeting);
    await again.close();
    connectedTab = undefined;
    // Asked for by hand, the other one is fine.
    await call.connect({ app: "Meet" });
    await waitFor(() => connectedTab, "The other meeting did not connect");
    assert.notEqual(connectedTab.meeting, meeting);
    call.close();
    await page.bringToFront();
    await page.goto("https://meet.google.com/abc-defg-hij");
    packets.length = observations.length = showing.length = 0;
  }
  // Its pictures stop but the call is still heard: a click brings both back.
  async function checkBrokenPictures() {
    const capture = () => bridge.capture(NOW);
    const heard = async (reason) => {
      const before = chunks;
      await waitFor(() => chunks > before, reason);
    };
    const { targetInfos } = await browserCDP.send("Target.getTargets");
    const { targetId } = targetInfos.find((i) =>
      i.url.endsWith("/offscreen.html"),
    );
    const { sessionId } = await browserCDP.send("Target.attachToTarget", {
      targetId,
      flatten: false,
    });
    const expression = "Worker.prototype.postMessage = () => {}";
    await browserCDP.send("Target.sendMessageToTarget", {
      sessionId,
      message: JSON.stringify({
        id: 1,
        method: "Runtime.evaluate",
        params: { expression },
      }),
    });
    await assert.rejects(capture, /sent no picture/);
    assert.equal(disconnected, false, "No picture disconnected the tab");
    await heard("No picture ended the sound");
    connectedTab = undefined;
    await clickToolbar();
    await waitFor(() => connectedTab, "The click did not connect it anew");
    await waitFor(capture, "No picture after the click");
    await heard("No sound after the click");
  }
  await checkWithoutClick();
  await checkLostMeeting();
  await checkStartPage();
  await checkTeamsApp();
  await connect();
  const first = await waitFor(
    () => packets.find((i) => i.type === "signals"),
    "No meeting signals",
  );
  assert.deepEqual(first, {
    type: "signals",
    labels: ["Remote presenter is presenting", "Active speaker: Ria"],
    presenter: "Priya",
    shareId: 1,
  });
  const decoy = await context.newPage();
  await decoy.setContent('<body style="background:red">Decoy</body>');
  await decoy.bringToFront();
  assert.equal(
    await worker.evaluate(async () => {
      const [meeting] = await chrome.tabCapture.getCapturedTabs();
      return (await chrome.tabs.get(meeting.tabId)).active;
    }),
    false,
  );
  assert.deepEqual(observations[0], {
    labels: first.labels,
    presenter: "Priya",
    shareId: 1,
  });
  const request = (value) => bridge.configure(value);
  const capture = async () => (await bridge.capture(NOW)).toString("base64");
  const shot = await capture();
  assert.equal(packets.find((item) => item.type === "image").sample, undefined);
  const frame = await bridge.capture(SAMPLE);
  const sample = bridge.sampleFor(frame);
  assert.equal(sample.length, 160 * 96);
  assert.ok(sample[48 * 160 + 80] > 0);
  assert.equal(bridge.sampleFor(new Uint8Array()), undefined);
  // A still view is not encoded again: the tab answers "unchanged" and the
  // app reuses the frame it kept, along with its sample.
  const again = await bridge.capture(SAMPLE);
  assert.equal(again, frame);
  assert.ok(packets.some((item) => item.type === "unchanged"));

  const pixelOf = (shot) =>
    decoy.evaluate(async (jpeg) => {
      const image = new Image();
      image.src = "data:image/jpeg;base64," + jpeg;
      await image.decode();
      const canvas = document.createElement("canvas");
      const ctx = canvas.getContext("2d");
      ctx.drawImage(image, -image.width / 2, -image.height / 2);
      return Array.from(ctx.getImageData(0, 0, 1, 1).data);
    }, shot);
  const pixel = await pixelOf(shot);
  assert.ok(pixel[1] > pixel[0] && pixel[1] > pixel[2]);
  // Any visible change is encoded again: a color of the same brightness, or
  // one short line of text, such as code typed in a shared editor.
  let kept = frame;
  for (const change of [
    '<div style="position:fixed;inset:0;background:#c81e1e"></div>',
    '<p style="position:fixed;top:300px;left:560px;margin:0;font:16px monospace;color:#fff">const answer = 42;</p>',
  ]) {
    await page.evaluate(
      (html) =>
        document.body.insertAdjacentHTML(
          "beforeend",
          '<div id="view-change">' + html + "</div>",
        ),
      change,
    );
    const next = await bridge.capture(SAMPLE);
    assert.notEqual(next, kept);
    kept = next;
    await page.evaluate(() => document.getElementById("view-change").remove());
  }
  await page.evaluate(() => {
    document.body.insertAdjacentHTML(
      "beforeend",
      '<span aria-label="Ivan is speaking">Ivan</span>',
    );
  });
  await waitFor(
    () =>
      observations.some(
        (item) =>
          item.mixed &&
          !item.labels.some((s) => s.startsWith("Active speaker")),
      ),
    "Overlap was attributed to one participant",
  );
  await page.evaluate(() => {
    document.querySelector('[aria-label="Ivan is speaking"]').remove();
    document.body.insertAdjacentHTML(
      "beforeend",
      '<span data-caption-speaker="">fake caption words</span>',
    );
    document.querySelector("[data-caption-speaker]").hidden = false;
    document.querySelector("button").remove();
  });
  await waitFor(
    () => packets.some((item) => item.captionName === "Asha"),
    "No caption speaker",
  );
  request({ ...settings, paused: true });
  await assert.rejects(bridge.capture(NOW));
  const blocked = randomUUID();
  client.send({ type: "capture", id: blocked, sample: false });
  await waitFor(
    () => packets.some((msg) => msg.id === blocked && msg.type === "failed"),
    "Paused tab allowed a direct capture",
  );
  const count = packets.length;
  await sleep(1150);
  assert.equal(packets.length, count);
  await page.evaluate(() => (document.body.style.background = "blue"));
  // Pictures are at most a frame old, so the page gets the time to paint one.
  await sleep(100);
  request(settings);
  const resumed = await capture();

  const updated = await pixelOf(resumed);
  assert.ok(
    updated[2] > updated[0] && updated[2] > updated[1],
    "Stale or blank image after resume",
  );
  assert.equal(
    packets.some(
      (packet) =>
        packet.type === "signals" &&
        /private fixture|google.com|fake caption words/.test(
          JSON.stringify(packet),
        ),
    ),
    false,
  );
  request({ ...settings, speakerNames: false, detectSharing: false });
  const before = packets.length;
  await sleep(1100);
  assert.equal(packets.length, before);
  assert.ok((await capture()).startsWith("/9j/"));
  assert.equal(chunks, 0);
  await page.goto("https://meet.google.com/xyz-abcd-xyz");
  await waitFor(() => disconnected, "Navigation did not disconnect");
  await waitFor(
    async () => !(await worker.evaluate(() => chrome.offscreen.hasDocument())),
    "Offscreen document still running",
  );
  await checkSources({
    page,
    connect,
    settings,
    waitFor,
    packets,
    request,
    capture,
    disconnected: () => disconnected,
    discover: () =>
      relay.rpc(browserId, "meeting.control", {
        command: { type: "discover" },
      }),
    closed: async () =>
      !(await worker.evaluate(() => chrome.offscreen.hasDocument())),
  });
  await page.goto("https://meet.google.com/abc-defg-hij");
  await page.bringToFront();
  packets.length = 0;
  // Isolate these measurements from the calls before it.
  peak = chunks = 0;
  await connect(true);
  await waitFor(
    () => packets.some((i) => i.type === "signals"),
    "Reconnect failed",
  );
  // User-owned meeting stays outside the job tab registry. An independent
  // Job Finder tab can be created and removed while meeting media is live.
  const job = await relay.rpc(browserId, "tabs.create", {
    group: false,
    url: "about:blank",
  });
  await relay.rpc(browserId, "tabs.remove", { tabId: job.tabId });
  const createTone = (frequency) => {
    const ctx = new AudioContext();
    const wave = ctx.createOscillator();
    const gain = ctx.createGain();
    wave.frequency.value = frequency;
    gain.gain.value = 0.01;
    wave.connect(gain).connect(ctx.destination);
    wave.start();
    wave.stop(ctx.currentTime + 1);
  };
  await waitFor(() => chunks > 0, "No tab audio packets");
  await decoy.evaluate(createTone, 710);
  const base = chunks;
  await waitFor(() => chunks >= base + 12, "Silent tab stopped");
  assert.ok(peak < 0.0001, "Unselected tab leaked audio");
  await page.evaluate(createTone, 440);
  await waitFor(() => peak > 0.002, "No generated tab audio");
  request({ ...settings, paused: true });
  await sleep(250);
  const held = chunks;
  await sleep(350);
  assert.equal(chunks, held);
  request(settings);
  await waitFor(() => chunks > held, "No audio on resume");
  assert.equal(
    events.some((name) => name.startsWith("meeting")),
    false,
  );
  assert.deepEqual(
    await worker.evaluate(async () => {
      const [meeting] = await chrome.tabCapture.getCapturedTabs();
      const tab = await chrome.tabs.get(meeting.tabId);
      return { muted: tab.mutedInfo.muted, group: tab.groupId };
    }),
    { muted: false, group: -1 },
  );
  // A second click is easily made by mistake, so it never ends the connection.
  await page.bringToFront();
  await clickToolbar();
  await sleep(600);
  assert.equal(disconnected, false, "A second click disconnected");
  assert.ok(await worker.evaluate(() => chrome.offscreen.hasDocument()));
  await checkBrokenPictures();
  packets.length = 0;
  // No step in Nestor first: the call is still open, so the click is enough.
  disconnected = false;
  await openCall(false, "Meet", [true]);
  await clickToolbar();
  await waitFor(
    () => packets.some((i) => i.type === "signals"),
    "A new call did not connect",
  );
  relay.pinBrowser(null);
  await waitFor(() => disconnected, "Unpin did not disconnect");
  assert.equal(page.isClosed(), false);
  await waitFor(
    async () => !(await worker.evaluate(() => chrome.offscreen.hasDocument())),
    "Offscreen did not close after desktop disconnected",
  );
  process.stdout.write(
    "PASS: no-click pictures, other tab refused, selected inactive tab, role labels, captions, pause/resume, tab sound, Job Finder concurrency, unpin & cleanup\n",
  );
} finally {
  bridge?.close();
  cancel?.();
  await context.close();
  await relay.close();
  await rm(profile, { recursive: true, force: true });
}
