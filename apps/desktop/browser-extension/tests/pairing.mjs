/* global chrome */
// Two Nestors on one computer: neither may cost this browser its connection to the other.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, pathToFileURL, URL } from "node:url";

const require = createRequire(new URL("../../package.json", import.meta.url));
const { chromium } = require("playwright");
const { runnerImport } = await import(
  pathToFileURL(require.resolve("vite")).href
);
async function companion(file) {
  const path = fileURLToPath(
    new URL(
      "../../src/main/services/browser/companion/" + file,
      import.meta.url,
    ),
  );
  const config = { ssr: { noExternal: [/^@nestor/] } };
  return (await runnerImport(path, config)).module;
}
const { CompanionRelay } = await companion("companion-relay.ts");
const { CompanionStore } = await companion("companion-store.ts");

/** One Nestor with its own data, which it keeps while it is closed. */
function nestor(name) {
  const store = new CompanionStore();
  let preference = { mode: "built_in_only", pinnedBrowserId: null };
  let relay;
  return {
    async open() {
      relay = await new CompanionRelay({
        store,
        preference: () => preference,
        savePreference: (next) => {
          preference = next;
        },
        // A browser that is not connected yet is only opened.
        profiles: async () => [
          {
            profile: { key: "first-setup", family: "chrome" },
            executable: "chrome",
          },
        ],
        launchProfile: async () => ({ launched: true, detail: "" }),
        copyText: async (text) => {
          copied.push(text);
        },
      }).start();
      return relay.status().relayPort;
    },
    close: () => relay?.close(),
    pair: async () => (await relay.startPairing()).pairing.code,
    openExtensions: (browser) =>
      relay.launchProfile({ ...browser, openExtensionsPage: true }),
    remove: () => relay.unpairBrowser(relay.status().pairedBrowsers[0].id),
    online: () => relay.status().pairedBrowsers.some((b) => b.connected),
    name,
  };
}
const copied = [];
async function waitFor(check, what, ms) {
  const start = Date.now();
  while (Date.now() - start < ms) {
    if (await check()) return Date.now() - start;
    await sleep(50);
  }
  assert.fail(what);
}

const profile = await mkdtemp(join(tmpdir(), "nestor-pairing-test-"));
const extension = join(profile, "extension");
await cp(fileURLToPath(new URL("../dist", import.meta.url)), extension, {
  recursive: true,
});
const a = nestor("A");
const b = nestor("B");
const port = await a.open();
assert.ok(port >= 29970, "The test relay is on Nestor's own ports");
const bg = join(extension, "background.js");
const source = await readFile(bg, "utf8");
const scoped = source.replace(
  /var RELAY_PORTS = \[.*?\];/s,
  `var RELAY_PORTS = [${port}, ${port + 1}];`,
);
assert.notEqual(scoped, source);
await writeFile(bg, scoped);

const context = await chromium.launchPersistentContext(
  join(profile, "chrome"),
  {
    headless: true,
    channel: "chromium",
    executablePath: process.env.CHROMIUM_BIN || undefined,
    args: [
      "--disable-extensions-except=" + extension,
      "--load-extension=" + extension,
    ],
  },
);
try {
  const worker =
    context.serviceWorkers()[0] ??
    (await context.waitForEvent("serviceworker"));
  const id = new URL(worker.url()).host;
  const page = await context.newPage();
  await page.goto(`chrome-extension://${id}/onboarding.html`);
  const stored = () =>
    worker.evaluate(async () => {
      const all = await chrome.storage.local.get(null);
      return [
        all["nestorCompanion.credential"],
        ...(all["nestorCompanion.otherCredentials"] ?? []),
      ]
        .filter(Boolean)
        .map((item) => item.browserId);
    });
  const enter = async (code) => {
    await worker.evaluate(
      (value) =>
        chrome.storage.local.set({ "nestorCompanion.pendingCode": value }),
      code,
    );
  };
  const took = [];
  const connects = async (to, what, ms = 40_000) => {
    took.push(
      `${what}: ${await waitFor(to.online, `${to.name} did not connect: ${what}`, ms)} ms`,
    );
  };

  await enter(await a.pair());
  await connects(a, "first pairing");
  const [first] = await stored();

  const opened = await a.openExtensions({ browserId: first });
  assert.deepEqual([opened.launched, opened.copiedAddress], [true, undefined]);
  await waitFor(
    () =>
      context.pages().some((p) => p.url().startsWith("chrome://extensions")),
    "The extension did not open the extensions page",
    5000,
  );
  assert.deepEqual(copied, []);
  const setup = await a.openExtensions({ profileKey: "first-setup" });
  assert.equal(setup.copiedAddress, "chrome://extensions");
  assert.deepEqual(copied, ["chrome://extensions"]);

  await a.close();
  assert.equal(await b.open(), port, "The stranger is not on the same port");
  // Long enough for the extension to ask the stranger, and to be refused.
  await sleep(9000);
  assert.deepEqual(await stored(), [first], "A stranger cost the pairing");
  assert.equal(b.online(), false);

  await b.close();
  assert.equal(await a.open(), port);
  await connects(a, "A came back on the stranger's port");

  assert.equal(await b.open(), port + 1);
  await a.close();
  await enter(await b.pair());
  await connects(b, "paired with B as well");
  const [second] = await stored();
  assert.deepEqual(await stored(), [second, first]);

  await a.open();
  await b.close();
  await connects(a, "back to A after B closed");

  a.remove();
  await waitFor(
    async () => (await stored()).join() === second,
    "Removing the browser in A did not forget exactly A",
    5000,
  );
  await b.open();
  await connects(b, "B after A removed this browser");
  process.stdout.write(`PASS: ${took.join(", ")}\n`);
} finally {
  await context.close();
  await a.close();
  await b.close();
  await rm(profile, { recursive: true, force: true });
}
