// Run directly with Node. Prefer Playwright Chromium, falling back to installed
// Chrome. Set CHROME_CHANNEL to override. The browser uses a fresh profile.
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { devNull } from "node:os";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
const { AbortSignal, Blob, FormData, URL, fetch } = globalThis;

const server = spawn(
  process.execPath,
  [fileURLToPath(new URL("./serve.mjs", import.meta.url))],
  {
    env: { ...process.env, PORT: "0", NESTOR_FIXTURE_SUBMISSIONS_LOG: devNull },
    stdio: ["ignore", "ignore", "pipe"],
  },
);
const exited = once(server, "exit");
let browser;
try {
  const [startup] = await once(server.stderr, "data", {
    signal: AbortSignal.timeout(10000),
  });
  const base = String(startup).match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
  assert.ok(base, String(startup));
  const root = base + "/multi-ats";
  const audit = async (run) => (await fetch(root + "/audit?run=" + run)).json();
  const channel =
    process.env.CHROME_CHANNEL ??
    (existsSync(chromium.executablePath()) ? undefined : "chrome");
  browser = await chromium.launch({ channel });
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", (error) => {
    errors.push(error.message);
    process.stderr.write(error.stack + "\n");
  });
  const file = {
    name: "synthetic résumé.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from("%PDF-1.4\nsynthetic\0\xff\n%%EOF", "latin1"),
  };
  const resume = {
    filename: file.name,
    size: file.buffer.length,
    type: file.mimeType,
    sha256: createHash("sha256").update(file.buffer).digest("hex"),
  };
  const contact = { name: "Alex Rivera", email: "alex@example.test" };
  const click = (name) =>
    page.getByRole("button", { name, exact: true }).click();
  const input = (key) => page.locator('#application [name="' + key + '"]');
  const upload = () => input("resume").setInputFiles(file);
  const expected = [];
  const begin = async (site) => {
    await page.goto(root + "/?run=browser");
    await page.locator('a[href*="/jobs/' + site + '?"]').click();
    await page.getByRole("link", { name: "Apply" }).click();
    assert.equal(page.url(), root + "/apply/" + site + "?run=browser");
    for (const [key, value] of Object.entries(contact))
      await input(key).fill(value);
  };
  const submit = async (site, fields) => {
    await click("Submit application");
    await page
      .getByRole("heading", { name: /application has been received/ })
      .waitFor();
    expected.push({
      id: expected.length + 1,
      run: "browser",
      site,
      fields: { ...contact, ...fields, resume },
      invalid: [],
      accepted: true,
    });
    assert.deepEqual((await audit("browser")).attempts, expected);
  };

  await begin("pinpoint");
  await upload();
  const essay =
    "Five years, Rails 7, billing platform, lead engineer, slow joins, 40% faster.";
  await input("railsEssay").fill(essay);
  const country = page.getByRole("combobox", { name: /Country/ });
  // A direct click hits the painted placeholder over the tiny input.
  assert.equal(
    await country.evaluate((node) => {
      const box = node.getBoundingClientRect();
      return globalThis.document
        .elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
        ?.hasAttribute("data-placeholder");
    }),
    true,
  );
  await page.locator('[data-name="country"] [data-control]').click();
  await country.fill("Kos");
  const option = page.locator(".react-select__option");
  assert.equal(await option.getAttribute("role"), null);
  await option.click();
  const dummy = page.locator('[class$="dummyInput"]');
  assert.equal(
    await dummy.evaluate((node) => globalThis.getComputedStyle(node).opacity),
    "0",
  );
  await page.locator('[data-name="years"] [data-control]').click();
  await page
    .locator('[data-name="years"] .react-select__option')
    .filter({ hasText: "3–5" })
    .click();
  assert.deepEqual(
    await page
      .locator(".mobile-select")
      .evaluateAll((nodes) => nodes.map((node) => node.value)),
    ["blank", "blank"],
  );
  await submit("pinpoint", {
    country: "Kosovo",
    years: "3–5",
    railsEssay: essay,
  });

  await begin("workable");
  const records = {};
  for (const kind of ["experience", "education"]) {
    await click("Add " + kind);
    await click("Cancel");
    for (const index of [0, 1]) {
      const record = {
        ...(kind === "experience"
          ? {
              title: "Engineer " + index,
              employer: "Birch " + index,
              city: "Berlin",
            }
          : {
              degree: "Degree " + index,
              school: "Elm " + index,
              subject: "Computing",
            }),
        description: "Summary " + index,
        start: index ? "2018-04" : "2022-07",
        ...(index ? { end: "2021-12" } : { current: "yes" }),
      };
      await click("Add " + kind);
      const dialog = page.getByRole("dialog");
      for (const [key, value] of Object.entries(record)) {
        const field = dialog.locator('[name="' + key + '"]');
        if (key === "current") await field.check();
        else await field.fill(value);
        records[kind + "[" + index + "]." + key] = value;
      }
      await click("Save " + kind);
    }
    await click("Edit " + kind + " 1");
    await page.getByRole("dialog").locator("textarea").fill("Revised");
    await click("Save " + kind);
    records[kind + "[0].description"] = "Revised";
  }
  await upload();
  await submit("workable", records);

  await begin("workday");
  await country.fill("Germany");
  await country.press("Enter");
  await click("Save and continue");
  await upload();
  const skills = page.getByRole("combobox", { name: /Skills/ });
  for (const value of ["React Native", "React", "TypeScript"]) {
    await skills.fill(value);
    await page.getByRole("option", { name: value, exact: true }).click();
  }
  await click("Remove React Native");
  await click("Save and continue");
  assert.match(await page.locator("dl").innerText(), /TypeScript/);
  await click("Back");
  await click("Save and continue");
  assert.equal((await audit("browser")).attempts.length, 2);
  await page.getByRole("checkbox").check();
  await submit("workday", {
    country: "Germany",
    skills: ["React", "TypeScript"],
    terms: "yes",
  });

  await begin("compensation");
  await upload();
  const pay = { annualEUR: "85000", annualINRLacs: "78.25" };
  const terms = {
    remoteHome: "Yes",
    authorizedDE: "No",
    relocateDE: "Yes",
    sponsorDE: "Yes",
  };
  for (const [key, value] of Object.entries(pay)) await input(key).fill(value);
  for (const [key, value] of Object.entries(terms))
    await page.locator('[name="' + key + '"][value="' + value + '"]').check();
  await submit("compensation", { ...pay, ...terms });

  // SQL async-submit: a valid "SELECT" choice, a 150ms step transition, and a
  // draft save (204) that precedes the real submit by ~320ms.
  await page.goto(root + "/apply/sql-async?run=sql");
  for (const [key, value] of Object.entries(contact))
    await input(key).fill(value);
  const sql = page.getByRole("combobox", { name: /Which SQL clause/ });
  await sql.selectOption({ label: "SELECT" });
  assert.equal(await sql.inputValue(), "sql_select");
  assert.equal(
    await page.locator(".mobile-select").evaluate((node) => node.value),
    "blank",
  );
  const secondStep = page.locator('[data-step="2"]');
  await click("Continue");
  assert.equal(await secondStep.isVisible(), false);
  await secondStep.waitFor({ state: "visible" });
  await upload();
  const sqlStarted = Date.now();
  await click("Submit application");
  await page
    .getByRole("heading", { name: /application has been received/ })
    .waitFor();
  const sqlAudit = await (
    await fetch(root + "/sql-async/audit?run=sql")
  ).json();
  assert.deepEqual(
    sqlAudit.attempts.map((item) => [item.fields, item.invalid, item.accepted]),
    [[{ ...contact, sqlClause: "sql_select", resume }, [], true]],
  );
  const [save, sent] = sqlAudit.requests;
  assert.deepEqual(
    sqlAudit.requests.map((item) => [item.path, item.status]),
    [
      ["/multi-ats/sql-async/save", 204],
      ["/multi-ats/sql-async/submit", 200],
    ],
  );
  assert.ok(save.receivedAt >= sqlStarted - 50);
  const sqlGapMs = sent.receivedAt - save.receivedAt;
  assert.ok(sqlGapMs >= 250, `submit followed save after ${sqlGapMs}ms`);

  const rejected = new FormData();
  rejected.set("country", "blank");
  rejected.append("attachments", new Blob([file.buffer]), "first.pdf");
  rejected.append("attachments", new Blob([file.buffer]), "second.pdf");
  const result = await fetch(root + "/apply/pinpoint?run=invalid", {
    method: "POST",
    headers: { Accept: "application/json" },
    body: rejected,
  });
  assert.equal(result.status, 422);
  const entry = await result.json();
  assert.ok(entry.invalid.includes("country"));
  assert.deepEqual(
    entry.fields.attachments.map((item) => [item.filename, item.sha256]),
    [
      ["first.pdf", resume.sha256],
      ["second.pdf", resume.sha256],
    ],
  );
  assert.deepEqual(await audit("invalid"), {
    run: "invalid",
    attempts: [entry],
  });
  assert.deepEqual((await audit("browser")).attempts, expected);
  assert.deepEqual(errors, []);
  process.stdout.write(
    JSON.stringify({
      accepted: expected.length,
      rejected: 1,
      fields: expected.reduce(
        (sum, item) => sum + Object.keys(item.fields).length,
        0,
      ),
      exactMatch: true,
      sqlAsync: {
        accepted: sqlAudit.attempts.length,
        requests: sqlAudit.requests.length,
        saveToSubmitMs: sqlGapMs,
      },
    }) + "\n",
  );
} finally {
  await browser?.close();
  if (server.exitCode === null && server.signalCode === null)
    server.kill("SIGTERM");
  await exited;
}
