import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, expect, test } from "vitest";
import { attachFile, readUploadTargetSnapshot } from "./file-attachment";

let browser: Browser;
const pdf = {
  name: "synthetic-resume.pdf",
  mimeType: "application/pdf",
  bytes: new TextEncoder().encode("%PDF-1.4 synthetic"),
};
beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
});
afterAll(async () => {
  await browser?.close();
});

test.each([".pdf,.doc,.docx", "application/pdf", "application/*", ""])(
  'sets PDF on a hidden input accepting "%s"',
  async (accept) => {
    const page = await browser.newPage();
    await page.setContent(
      `<label>Resume Choose file<input hidden type="file" accept="${accept}"></label>`,
    );
    await attachFile(page, page.locator("input"), pdf);
    expect(
      await page
        .locator("input")
        .evaluate((node: HTMLInputElement) => [
          node.files?.[0]?.name,
          node.files?.[0]?.type,
        ]),
    ).toEqual([pdf.name, pdf.mimeType]);
    await page.close();
  },
);

test("passes the selected file to the site's validator even when the accept hint differs", async () => {
  const page = await browser.newPage();
  await page.setContent(
    '<input hidden type="file" accept=".pdf,.doc,.docx" onchange="this.setCustomValidity(this.files[0].name)">',
  );
  await attachFile(page, page.locator("input"), {
    name: "resume.txt",
    mimeType: "text/plain",
    bytes: new TextEncoder().encode("Synthetic document"),
  });
  expect(
    await page
      .locator("input")
      .evaluate((node: HTMLInputElement) => node.validationMessage),
  ).toBe("resume.txt");
  await page.close();
});

test.each(["hidden", ""])(
  "the %s native input opens its own chooser without an external trigger",
  async (visibility) => {
    const page = await browser.newPage();
    try {
      await page.setContent(`<form><input ${visibility} type="file" name="resume"
      onchange="if (!event.isTrusted) this.value = ''"></form>`);
      await attachFile(page, page.locator("input"), {
        ...pdf,
        method: "chooser",
      });
      expect(
        await page
          .locator("input")
          .evaluate(async (input: HTMLInputElement) =>
            input.files?.[0]?.text(),
          ),
      ).toBe(new TextDecoder().decode(pdf.bytes));
    } finally {
      await page.close();
    }
  },
);

test.each(["button", "label", "frame"])(
  "opens the hidden input's own %s chooser",
  async (shape) => {
    const page = await browser.newPage();
    const html =
      shape === "label"
        ? '<label for="resume">Choose file</label><input hidden type="file" id="resume" accept=".pdf">'
        : '<div><button onclick="document.getElementById(\'resume\').click()">Choose file</button><input hidden type="file" id="resume" accept=".pdf"></div>';
    await page.setContent(
      shape === "frame"
        ? `<iframe srcdoc="${html.replaceAll('"', "&quot;")}"></iframe>`
        : html,
    );
    const input =
      shape === "frame"
        ? page.frameLocator("iframe").locator("input")
        : page.locator("input");
    await attachFile(page, input, { ...pdf, method: "chooser" });
    expect(
      await input.evaluate((node: HTMLInputElement) => node.files?.[0]?.name),
    ).toBe(pdf.name);
    await page.close();
  },
);

test("drops on the field's own zone without touching the neighboring cover-letter upload", async () => {
  const page = await browser.newPage();
  await page.setContent(
    `<form><div role="button" id="zone" ondrop="event.preventDefault(); this.dataset.file = event.dataTransfer.files[0].name"><p>Upload CV</p><input hidden type="file" accept=".pdf"></div><div><input type="file" id="letter"></div><button>Send</button></form>`,
  );
  await attachFile(page, page.locator("#zone input"), {
    ...pdf,
    method: "drop",
  });
  expect(await page.locator("#zone").getAttribute("data-file")).toBe(pdf.name);
  expect(await page.locator("#letter").inputValue()).toBe("");
  await page.close();
});

test("never presses an implicit form submit as a chooser", async () => {
  const page = await browser.newPage();
  await page.setContent(
    '<form onsubmit="event.preventDefault(); document.body.dataset.sent = 1"><div><input hidden type="file" accept=".pdf"><button>Send application</button></div></form>',
  );
  await attachFile(page, page.locator("input"), { ...pdf, method: "chooser" });
  expect(await page.locator("input").inputValue()).toContain(pdf.name);
  expect(await page.locator("body").getAttribute("data-sent")).toBeNull();
  await page.close();
});

test("never presses a JavaScript send outside a form as a chooser", async () => {
  const page = await browser.newPage();
  await page.setContent(
    '<div><input hidden type="file" accept=".pdf"><button onclick="document.body.dataset.sent = 1">Send application</button></div>',
  );
  await attachFile(page, page.locator("input"), { ...pdf, method: "chooser" });
  expect(await page.locator("input").inputValue()).toContain(pdf.name);
  expect(await page.locator("body").getAttribute("data-sent")).toBeNull();
  await page.close();
});

test("a chooser that selects nothing can recover by dropping on the same field", async () => {
  const page = await browser.newPage();
  await page.setContent(
    `<div id="zone" data-dropzone ondrop="event.preventDefault(); this.dataset.file = event.dataTransfer.files[0].name"><label for="resume">Resume</label><input hidden type="file" id="resume" accept=".pdf" onchange="this.value = ''"><button type="button" onclick="document.getElementById('resume').click()">Choose file or drop here</button></div>`,
  );
  await attachFile(page, page.locator("input"), { ...pdf, method: "chooser" });
  expect(await page.locator("input").inputValue()).toBe("");
  expect(await page.locator("#zone").getAttribute("data-file")).toBeNull();
  await attachFile(page, page.locator("input"), { ...pdf, method: "drop" });
  expect(await page.locator("#zone").getAttribute("data-file")).toBe(pdf.name);
  await page.close();
});

test("the add-file chooser skips Personio-shaped remove-file buttons", async () => {
  const page = await browser.newPage();
  await page.setContent(
    `<div><button type="button" aria-label="Remove CV" onclick="document.body.dataset.removed = 1">×</button><label for="cv">CV</label><input hidden type="file" id="cv" accept=".pdf"><button type="button" onclick="document.getElementById('cv').click()">Add file</button></div>`,
  );
  await attachFile(page, page.locator("input"), { ...pdf, method: "chooser" });
  expect(
    await page
      .locator("input")
      .evaluate((node: HTMLInputElement) => node.files?.[0]?.name),
  ).toBe(pdf.name);
  expect(await page.locator("body").getAttribute("data-removed")).toBeNull();
  await page.close();
});

test("attaches through a custom dropzone button that creates a detached programmatic file input on click", async () => {
  const page = await browser.newPage();
  await page.setContent(`
    <div id="dropzone">
      <button type="button" id="upload-btn">Upload Resume</button>
      <p id="attached"></p>
    </div>
    <script>
      document.getElementById('upload-btn').addEventListener('click', () => {
        const dynamic = document.createElement('input');
        dynamic.type = 'file';
        dynamic.accept = '.pdf';
        dynamic.onchange = () => {
          document.getElementById('attached').textContent = dynamic.files?.[0]?.name ?? '';
        };
        dynamic.click();
      });
    </script>
  `);
  const outcome = await attachFile(page, page.locator("#upload-btn"), pdf);
  expect(outcome.methodUsed).toBe("chooser");
  expect(await page.locator("#attached").textContent()).toBe(pdf.name);
  await page.close();
});

test("crosses open shadow-DOM boundaries for hidden file-input chooser and drop gestures", async () => {
  const page = await browser.newPage();
  await page.setContent(`
    <div id="host-zone" data-dropzone>
      <button type="button" id="outer-choose">Upload Resume</button>
      <shadow-file></shadow-file>
      <p id="status"></p>
    </div>
    <script>
      customElements.define('shadow-file', class extends HTMLElement {
        connectedCallback() {
          const root = this.attachShadow({ mode: 'open' });
          root.innerHTML = '<input id="inner-file" type="file" hidden accept=".pdf">';
          const input = root.querySelector('input');
          document.getElementById('outer-choose').addEventListener('click', () => input.click());
          input.addEventListener('change', () => {
            document.getElementById('status').textContent = 'chooser:' + (input.files?.[0]?.name ?? '');
          });
        }
      });
      document.getElementById('host-zone').addEventListener('dragover', e => e.preventDefault());
      document.getElementById('host-zone').addEventListener('drop', e => {
        e.preventDefault();
        document.getElementById('status').textContent = 'drop:' + (e.dataTransfer?.files?.[0]?.name ?? '');
      });
    </script>
  `);
  await attachFile(page, page.locator("shadow-file >> input[type=file]"), {
    ...pdf,
    method: "chooser",
  });
  expect(await page.locator("#status").textContent()).toBe(
    `chooser:${pdf.name}`,
  );
  const dropped = await attachFile(
    page,
    page.locator("shadow-file >> input[type=file]"),
    { ...pdf, method: "drop" },
  );
  expect(dropped.dropDefaultPrevented).toBe(true);
  expect(await page.locator("#status").textContent()).toBe(`drop:${pdf.name}`);
  await page.close();
});

test("chooser rejects another connected sibling file input while accepting a dynamically created detached input", async () => {
  const page = await browser.newPage();
  await page.setContent(`
    <div>
      <input id="resume" type="file" hidden accept=".pdf">
      <button type="button" id="wrong">Choose Resume</button>
    </div>
    <div>
      <input id="cover" type="file" hidden accept=".pdf">
    </div>
    <script>
      document.getElementById('wrong').addEventListener('click', () => {
        document.getElementById('cover').click();
      });
    </script>
  `);
  await expect(
    attachFile(page, page.locator("#resume"), { ...pdf, method: "chooser" }),
  ).rejects.toThrow("The field did not open its own file chooser.");
  await page.close();
});

test("chooser fails with an explicit error instead of hanging when clicking opens no file chooser", async () => {
  const page = await browser.newPage();
  await page.setContent(`
    <div>
      <button type="button" id="inert-upload">Upload Resume</button>
    </div>
  `);
  await expect(
    attachFile(page, page.locator("#inert-upload"), {
      ...pdf,
      method: "chooser",
    }),
  ).rejects.toThrow("Clicking this control did not open a file chooser.");
  await page.close();
});

test("reports dropDefaultPrevented: false when a dropzone ignores synthetic drop events", async () => {
  const page = await browser.newPage();
  await page.setContent(`
    <div id="inert-zone" data-dropzone>Drop Resume Here</div>
  `);
  const outcome = await attachFile(page, page.locator("#inert-zone"), {
    ...pdf,
    method: "drop",
  });
  expect(outcome).toMatchObject({
    methodUsed: "drop",
    dropDefaultPrevented: false,
    heldInInput: false,
    fileStateChanged: false,
  });
  await page.close();
});

test("rejects native submit inputs and buttons before any click or drop gesture", async () => {
  const page = await browser.newPage();
  await page.setContent(`
    <form id="f" onsubmit="event.preventDefault(); window.__submits = (window.__submits || 0) + 1">
      <input id="submit-input" type="submit" value="Submit">
      <button id="submit-btn" type="submit">Submit Application</button>
    </form>
  `);
  await expect(
    attachFile(page, page.locator("#submit-input"), {
      ...pdf,
      method: "chooser",
    }),
  ).rejects.toThrow("submits or resets");
  await expect(
    attachFile(page, page.locator("#submit-input"), {
      ...pdf,
      method: "drop",
    }),
  ).rejects.toThrow("submits or resets");
  await expect(
    attachFile(page, page.locator("#submit-btn"), {
      ...pdf,
      method: "chooser",
    }),
  ).rejects.toThrow("submits or resets");
  expect(
    await page.evaluate(
      () => (window as unknown as { __submits?: number }).__submits ?? 0,
    ),
  ).toBe(0);
  await page.close();
});

test("custom button chooser rejects opening a pre-existing connected sibling file input", async () => {
  const page = await browser.newPage();
  await page.setContent(`
    <form>
      <div class="resume-slot">
        <button type="button" id="resume-btn">Upload Resume</button>
      </div>
      <div class="cover-slot">
        <label for="cover-input">Cover Letter</label>
        <input id="cover-input" name="cover" type="file" accept=".pdf">
      </div>
    </form>
    <script>
      document.getElementById('resume-btn').addEventListener('click', () => {
        document.getElementById('cover-input').click();
      });
    </script>
  `);
  await expect(
    attachFile(page, page.locator("#resume-btn"), {
      ...pdf,
      method: "chooser",
    }),
  ).rejects.toThrow("opened a file chooser for a different field");
  expect(
    await page
      .locator("#cover-input")
      .evaluate((el: HTMLInputElement) => el.files?.length ?? 0),
  ).toBe(0);
  await page.close();
});

test("drop onto input already holding the same file reports fileStateChanged: false when handler discards drop", async () => {
  const page = await browser.newPage();
  await page.setContent(`
    <div id="zone" data-dropzone ondragover="event.preventDefault()" ondrop="event.preventDefault()">
      <input id="resume" type="file" accept=".pdf">
    </div>
  `);
  await attachFile(page, page.locator("#resume"), { ...pdf, method: "input" });
  const outcome = await attachFile(page, page.locator("#resume"), {
    ...pdf,
    method: "drop",
  });
  expect(outcome).toMatchObject({
    methodUsed: "drop",
    dropDefaultPrevented: true,
    heldInInput: true,
    fileStateChanged: false,
  });
  await page.close();
});

test("readUploadTargetSnapshot uses a single non-waiting read and never stalls if the input detaches between checks", async () => {
  const page = await browser.newPage();
  try {
    await page.setContent(`
      <div>
        <label for="resume">Attach</label>
        <input id="resume" type="file" accept=".pdf">
      </div>
    `);
    const baseLocator = page.locator("#resume");
    // Simulate a Greenhouse-style async handler detaching #resume right after a
    // count() check: a two-step count() -> evaluate() implementation stalls on
    // Playwright's default locator auto-wait, whereas evaluateAll() reads atomically.
    const racyLocator = new Proxy(baseLocator, {
      get(target, prop, receiver) {
        if (prop === "count") {
          return async () => {
            const count = await target.count();
            await page.evaluate(() =>
              document.getElementById("resume")?.remove(),
            );
            return count;
          };
        }
        const value: unknown = Reflect.get(target, prop, receiver);
        return typeof value === "function"
          ? (value as (...args: unknown[]) => unknown).bind(target)
          : value;
      },
    });

    const beforeRemove = await readUploadTargetSnapshot(racyLocator, pdf.name);
    expect(beforeRemove.boxText).toContain("Attach");

    await page.evaluate(() => document.getElementById("resume")?.remove());
    const afterRemove = await readUploadTargetSnapshot(baseLocator, pdf.name);
    expect(afterRemove).toEqual({ boxText: null, documentFileMentions: 0 });
  } finally {
    await page.close();
  }
});

test("drop onto a custom dropzone that unmounts itself on drop finishes immediately without auto-waiting", async () => {
  const page = await browser.newPage();
  try {
    await page.setContent(`
      <div id="zone" data-dropzone>Drop Resume Here</div>
      <p id="status"></p>
      <script>
        const zone = document.getElementById('zone');
        zone.addEventListener('dragover', (event) => event.preventDefault());
        zone.addEventListener('drop', (event) => {
          event.preventDefault();
          document.getElementById('status').textContent = event.dataTransfer?.files?.[0]?.name ?? '';
          zone.remove();
        });
      </script>
    `);
    const outcome = await attachFile(page, page.locator("#zone"), {
      ...pdf,
      method: "drop",
    });
    expect(outcome).toMatchObject({
      methodUsed: "drop",
      dropDefaultPrevented: true,
      heldInInput: false,
      targetDisconnected: true,
    });
    expect(await page.locator("#status").textContent()).toBe(pdf.name);
  } finally {
    await page.close();
  }
});

test("drop onto a native input whose handler removes the input finishes immediately without auto-waiting", async () => {
  const page = await browser.newPage();
  try {
    await page.setContent(`
      <div id="zone" data-dropzone>
        <input id="resume" type="file" accept=".pdf">
      </div>
      <p id="status"></p>
      <script>
        const zone = document.getElementById('zone');
        zone.addEventListener('dragover', (event) => event.preventDefault());
        zone.addEventListener('drop', (event) => {
          event.preventDefault();
          document.getElementById('status').textContent = event.dataTransfer?.files?.[0]?.name ?? '';
          document.getElementById('resume')?.remove();
        });
      </script>
    `);
    const outcome = await attachFile(page, page.locator("#resume"), {
      ...pdf,
      method: "drop",
    });
    expect(outcome).toMatchObject({
      methodUsed: "drop",
      dropDefaultPrevented: true,
      heldInInput: false,
      targetDisconnected: true,
    });
    expect(await page.locator("#status").textContent()).toBe(pdf.name);
  } finally {
    await page.close();
  }
});

test("attachFile rejects immediately when the target locator is already absent", async () => {
  const page = await browser.newPage();
  try {
    await page.setContent(`<form><p>No file input</p></form>`);
    await expect(
      attachFile(page, page.locator("#missing-resume"), pdf),
    ).rejects.toThrow("Stale control; observe again.");
  } finally {
    await page.close();
  }
});
