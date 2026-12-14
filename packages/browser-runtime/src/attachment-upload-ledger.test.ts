import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { chromium, type Browser, type Page } from "playwright";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
  vi,
} from "vitest";

import { createPlaywrightApplyPageSession } from "./apply-page-mechanics";
import { isApplicationSubmitRequest } from "./attachment-upload-ledger";
import { isSameFormSiteOrigin, watchPagePress } from "./page-press-facts";
import resumeReceipt from "../../../apps/desktop/test-fixtures/job-finder/apply-replays/resume-storage-receipt.json";

/**
 * What the Ready card and Needs you say about a resume Fill in for me
 * attached. A file name on the page proves nothing; only the storage's
 * receipt for the exact file the fence let out does.
 */

type Answer =
  | { status: number; body?: string; type?: string; holdBody?: boolean }
  | { redirect: string }
  | "hold"
  | "drop";

interface Server {
  url: string;
  answers: Map<string, Answer>;
  release: () => void;
  close: () => Promise<void>;
}

const servers: Server[] = [];

async function startServer(html?: string): Promise<Server> {
  const answers = new Map<string, Answer>();
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const server = createServer(
    (request: IncomingMessage, response: ServerResponse) => {
      request.resume();
      request.on("end", () => void reply());
      const reply = async () => {
        const path = new URL(request.url ?? "/", "http://x").pathname;
        response.setHeader("Access-Control-Allow-Origin", "*");
        response.setHeader("Access-Control-Allow-Headers", "*");
        response.setHeader("Access-Control-Allow-Methods", "POST, PUT");
        if (request.method === "OPTIONS") {
          response.writeHead(204).end();
          return;
        }
        if (path === "/form" && html) {
          response.writeHead(200, { "content-type": "text/html" }).end(html);
          return;
        }
        const answer = answers.get(path) ?? { status: 404 };
        if (answer === "drop") {
          request.socket.destroy();
          return;
        }
        if (answer === "hold") {
          await held;
          response
            .writeHead(201, { "content-type": "application/json" })
            .end('{"uploadId":"up_123"}');
          return;
        }
        if ("redirect" in answer) {
          response.writeHead(307, { Location: answer.redirect }).end();
          return;
        }
        response.writeHead(answer.status, {
          "content-type": answer.type ?? "application/json",
        });
        if (answer.holdBody) {
          response.flushHeaders();
          await held;
        }
        response.end(answer.body ?? "");
      };
    },
  );
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve()),
  );
  const entry: Server = {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    answers,
    release: () => release(),
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
  servers.push(entry);
  return entry;
}

/** A widget that uploads on pick and shows the name before any answer. */
const widget = (target: string) => `<!doctype html><form>
  <label for="resume">Resume</label><input id="resume" name="resume" type="file">
  <span id="chip"></span>
  <label for="emptied">Attach</label><input id="emptied" name="emptied" type="file">
  <button type="button">Submit application</button>
</form><script>
  const resume = document.getElementById("resume");
  resume.addEventListener("change", () => {
    document.getElementById("chip").textContent = resume.files[0].name;
    const body = new FormData();
    body.append("file", resume.files[0]);
    fetch(${JSON.stringify(target)}, { method: "POST", body }).catch(() => {});
  });
  // Greenhouse: take the file, empty the input, send it to storage.
  const emptied = document.getElementById("emptied");
  emptied.addEventListener("change", () => {
    const body = new FormData();
    body.append("key", "uploads/abc123/resume");
    body.append("file", emptied.files[0]);
    const file = emptied.files[0];
    emptied.value = "";
    const request = new XMLHttpRequest();
    request.open("POST", ${JSON.stringify(target)});
    request.send(body);
  });
</script>`;

let browser: Browser;
const pages: Page[] = [];
beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
});
afterEach(async () => {
  await Promise.all(pages.splice(0).map((page) => page.close()));
  await Promise.all(servers.splice(0).map((server) => server.close()));
});
afterAll(async () => {
  await browser?.close();
});

const resumeFile = (name = "Taylor-Resume.pdf") => ({
  name,
  mimeType: "application/pdf",
  bytes: new Uint8Array(64).fill(37),
});

/** Opens the widget in Fill in for me and attaches the resume the way a run does. */
async function attach(
  target: (site: Server, storage: Server) => string,
  answer: Answer,
  options: { control?: "resume" | "emptied"; name?: string } = {},
) {
  const storage = await startServer();
  const site = await startServer();
  const html = widget(target(site, storage));
  const formSite = await startServer(html);
  storage.answers.set("/storage", answer);
  site.answers.set("/upload", answer);
  const page = await browser.newPage();
  pages.push(page);
  const session = createPlaywrightApplyPageSession({ page });
  await session.installPrepareOnlyGuard({
    intermediateMutationsAuthorized: false,
    attachmentUploadsAuthorized: true,
    allowedOrigins: [],
  });
  await page.goto(`${formSite.url}/form`);
  const id = options.control ?? "resume";
  const control = (await session.readPage()).controls.find(
    (entry) => entry.id === id,
  )!;
  await session.uploadFile(
    control.ref ?? `c${control.index}`,
    resumeFile(options.name),
  );
  const outcome = async () =>
    (await session.readPage()).controls.find((entry) => entry.id === id)?.upload
      ?.network;
  return { page, outcome, storage, site };
}

describe("the server's word on a resume Fill attached", () => {
  test("a parser's storage handle settles the selected file as attached", async () => {
    const { outcome } = await attach(
      (_site, storage) => `${storage.url}/storage`,
      {
        status: 200,
        body: JSON.stringify(resumeReceipt.response),
        type: "application/json",
      },
    );
    await expect.poll(outcome).toBe("accepted");
  });

  test("a refused upload is not attached, though the page shows its name", async () => {
    const { page, outcome } = await attach(
      (_site, storage) => `${storage.url}/storage`,
      { status: 422, body: '{"message":"File too large"}' },
    );
    await expect.poll(outcome).toBe("rejected");
    expect(await page.locator("#chip").innerText()).toBe("Taylor-Resume.pdf");
  });

  test("request diagnostics preserve path case and exclude the query", async () => {
    const { page, outcome, storage } = await attach(
      (_site, storage) =>
        `${storage.url}/Storage/Upload?signature=do-not-record`,
      { status: 503 },
    );
    // This deliberately unmatched path gets the replica's 404 response.
    await expect.poll(outcome).toBe("rejected");
    const raw = await createPlaywrightApplyPageSession({ page }).readPage();
    const requests = raw.controls.find((control) => control.id === "resume")
      ?.upload?.requests;
    expect(requests).toEqual([
      {
        endpoint: `${new URL(storage.url).host}/Storage/Upload`,
        status: 404,
        blocked: false,
      },
    ]);
    expect(JSON.stringify(requests)).not.toContain("signature");
  });

  test("a bare 200 with no receipt is not attached", async () => {
    const { outcome } = await attach(
      (_site, storage) => `${storage.url}/storage`,
      { status: 200, body: "{}" },
    );
    await expect.poll(outcome).toBe("unconfirmed");
  });

  test("pending until the storage answers, then attached on its receipt", async () => {
    const { outcome, storage } = await attach(
      (_site, storage) => `${storage.url}/storage`,
      "hold",
    );
    await expect.poll(outcome).toBe("pending");
    storage.release();
    await expect.poll(outcome).toBe("accepted");
  });

  test("a widget that empties its input is judged by the file Nestor gave it (S3's empty 204)", async () => {
    const { page, outcome } = await attach(
      (_site, storage) => `${storage.url}/storage`,
      { status: 204 },
      { control: "emptied" },
    );
    await expect.poll(outcome).toBe("accepted");
    expect(await page.locator("#emptied").inputValue()).toBe("");
  });

  test("a storage error document is a refusal", async () => {
    const { outcome } = await attach(
      (_site, storage) => `${storage.url}/storage`,
      {
        status: 200,
        type: "application/xml",
        body: "<Error><Code>AccessDenied</Code></Error>",
      },
    );
    await expect.poll(outcome).toBe("rejected");
  });

  test("an upload whose redirect would leave its endpoint is not attached", async () => {
    const { outcome } = await attach((site) => `${site.url}/upload`, {
      redirect: "/api/submit",
    });
    await expect.poll(outcome).toBe("rejected");
  });

  test("reads a file name outside ASCII", async () => {
    const { outcome } = await attach(
      (_site, storage) => `${storage.url}/storage`,
      { status: 201, body: '{"uploadId":"up_9"}' },
      { name: "履歴書.pdf" },
    );
    await expect.poll(outcome).toBe("accepted");
  });
});

test.each([
  {
    name: "generic GraphQL error",
    followUp: {
      status: 200,
      body: '{"errors":[{"message":"Could not load job questions"}]}',
    },
    network: "accepted",
  },
  {
    name: "explicit attachment refusal",
    followUp: {
      status: 200,
      body: '{"data":{"attachment":{"error":"File type unsupported"}}}',
    },
    network: "rejected",
  },
  { name: "HTTP refusal", followUp: { status: 422 }, network: "rejected" },
  { name: "network failure", followUp: "drop", network: "rejected" },
] as const)(
  "after storage accepted an upload, a $name leaves it $network",
  async ({ followUp, network }) => {
    const storage = await startServer();
    storage.answers.set("/storage", { status: 204 });
    const site = await startServer(`<form>
    <label for="resume">Resume</label><input id="resume" name="resume" type="file">
    <span id="chip"></span>
  </form><script>
    resume.onchange = async () => {
      const file = resume.files[0];
      chip.textContent = file.name + " Replace";
      const headers = { "content-type": "application/json" };
      const presign = await fetch("/presign", {
        method: "POST", headers, body: JSON.stringify({ fileName: file.name }),
      }).then((response) => response.json());
      const body = new FormData();
      body.append("key", presign.key);
      body.append("file", file);
      await fetch(presign.url, { method: "POST", body });
      await fetch("/graphql", {
        method: "POST", headers, body: JSON.stringify({ variables: { key: presign.key } }),
      }).catch(() => {});
    };
  </script>`);
    site.answers.set("/presign", {
      status: 200,
      body: JSON.stringify({
        url: storage.url + "/storage",
        key: "uploads/test123",
      }),
    });
    site.answers.set("/graphql", followUp);
    const page = await browser.newPage();
    pages.push(page);
    const session = createPlaywrightApplyPageSession({ page });
    await page.goto(`${site.url}/form`);
    const control = (await session.readPage()).controls.find(
      (entry) => entry.id === "resume",
    )!;
    await session.uploadFile(control.ref ?? `c${control.index}`, resumeFile());
    await expect
      .poll(
        async () =>
          (await session.readPage()).controls.find(
            (entry) => entry.id === "resume",
          )?.upload,
      )
      .toMatchObject({
        fileName: resumeFile().name,
        network,
      });
    const finalUpload = (await session.readPage()).controls.find(
      (entry) => entry.id === "resume",
    )?.upload;
    expect(finalUpload?.requests).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          endpoint: new URL(storage.url).host + "/storage",
          status: 204,
        }),
        expect.objectContaining({
          endpoint: new URL(site.url).host + "/graphql",
          status: typeof followUp === "string" ? null : followUp.status,
        }),
      ]),
    );
    expect(await page.locator("#chip").innerText()).toBe(
      resumeFile().name + " Replace",
    );
  },
);

test("a form POST after the send press window keeps its refusal body out of the upload ledger", async () => {
  const site = await startServer(`${widget("/upload")}
    <button id="verify" hidden>Verify</button>
    <script>
      const verify = document.getElementById("verify");
      document.querySelector("form button").onclick = () => { verify.hidden = false; };
      verify.onclick = () => fetch("/candidates?token=private-link", {
        method: "POST", body: new FormData(document.querySelector("form")),
      });
    </script>`);
  site.answers.set("/upload", {
    status: 200,
    body: JSON.stringify(resumeReceipt.response),
  });
  site.answers.set("/candidates", {
    status: 422,
    body: '{"message":"Choose a valid work location","token":"private-response"}',
  });
  const page = await browser.newPage();
  pages.push(page);
  const session = createPlaywrightApplyPageSession({ page });
  await page.goto(`${site.url}/form`);
  const readUpload = async () =>
    (await session.readPage()).controls.find((entry) => entry.id === "resume")
      ?.upload;
  const input = (await session.readPage()).controls.find(
    (entry) => entry.id === "resume",
  )!;
  await session.uploadFile(input.ref ?? `c${input.index}`, resumeFile());
  await expect.poll(async () => (await readUpload())?.network).toBe("accepted");

  const off = vi.spyOn(page, "off");
  const watch = session.watchFormMutations(site.url, () => true);
  const press = watchPagePress(page, { applicationSend: true });
  await page.getByRole("button", { name: "Submit application" }).click();
  expect((await press.finish()).requestsAfterClick).toEqual([]);

  const responsePromise = page.waitForResponse((response) =>
    response.url().includes("/candidates"),
  );
  await page.getByRole("button", { name: "Verify" }).click();
  const response = await responsePromise;
  expect(isApplicationSubmitRequest(response.request())).toBe(true);
  expect(await watch.flush()).toEqual([
    {
      method: "POST",
      host: new URL(site.url).host,
      path: "/candidates",
      status: 422,
      failure: null,
      finalSubmit: true,
      responseText:
        '{"message":"Choose a valid work location","token":"[secret omitted]"}',
    },
  ]);
  expect(await readUpload()).toMatchObject({
    network: "accepted",
    requests: [{ endpoint: `${new URL(site.url).host}/upload`, status: 200 }],
  });
  expect(await watch.flush()).toEqual([]);
  off.mockClear();
  watch.stop();
  expect(off.mock.calls.map(([event]) => event)).toEqual([
    "request",
    "response",
    "close",
  ]);
  off.mockRestore();
});

test("a consent autosave keeps its field action when its response arrives after the action", async () => {
  const site = await startServer(`
    <label><input id="consent" type="checkbox">I agree</label>
    <script>consent.onchange = () => fetch("/setFormValue", { method: "POST" });</script>
  `);
  site.answers.set("/setFormValue", "hold");
  const page = await browser.newPage();
  pages.push(page);
  await page.goto(`${site.url}/form`);
  let settingConsent = true;
  const session = createPlaywrightApplyPageSession({ page });
  const watch = session.watchFormMutations(
    site.url,
    () => true,
    () => (settingConsent ? "set_checkbox" : undefined),
  );
  try {
    const request = page.waitForRequest((request) =>
      request.url().endsWith("/setFormValue"),
    );
    const response = page.waitForResponse((response) =>
      response.url().endsWith("/setFormValue"),
    );
    await page.getByRole("checkbox").check();
    await request;
    settingConsent = false;
    site.release();
    expect(isApplicationSubmitRequest((await response).request())).toBe(false);
    expect(await watch.flush()).toMatchObject([
      {
        path: "/setFormValue",
        status: 201,
        sourceAction: "set_checkbox",
        finalSubmit: false,
      },
    ]);
  } finally {
    site.release();
    watch.stop();
  }
});

describe("a raw storage PUT", () => {
  /** Two inputs that each PUT their file, as text/plain, to its own path. */
  const putWidget = (storage: string) => `<!doctype html><form>
    <label for="resume">Resume</label><input id="resume" name="resume" type="file">
    <label for="letter">Cover letter</label><input id="letter" name="letter" type="file">
  </form><script>
    for (const id of ["resume", "letter"]) {
      const input = document.getElementById(id);
      input.addEventListener("change", () => {
        fetch(${JSON.stringify(storage)} + "/" + id, {
          method: "PUT",
          headers: { "content-type": "text/plain" },
          body: input.files[0],
        }).catch(() => {});
      });
    }
  </script>`;

  async function attachBoth(answers: { resume: Answer; letter: Answer }) {
    const storage = await startServer();
    storage.answers.set("/storage/resume", answers.resume);
    storage.answers.set("/storage/letter", answers.letter);
    const formSite = await startServer(putWidget(`${storage.url}/storage`));
    const page = await browser.newPage();
    pages.push(page);
    const session = createPlaywrightApplyPageSession({ page });
    await session.installPrepareOnlyGuard({
      intermediateMutationsAuthorized: false,
      attachmentUploadsAuthorized: true,
      allowedOrigins: [],
    });
    await page.goto(`${formSite.url}/form`);
    const read = async (id: string) =>
      (await session.readPage()).controls.find((entry) => entry.id === id)!;
    const resume = await read("resume");
    await session.uploadFile(
      resume.ref ?? `c${resume.index}`,
      resumeFile("Taylor-Resume.txt"),
    );
    const letter = await read("letter");
    // Same size as the resume, different file.
    await session.uploadFile(letter.ref ?? `c${letter.index}`, {
      name: "Taylor-Letter.txt",
      mimeType: "text/plain",
      bytes: new Uint8Array(64).fill(38),
    });
    return async (id: string) => (await read(id)).upload?.network;
  }

  test("a text/plain resume PUT that got 422 is a refused carrier, not a missing outcome", async () => {
    const outcome = await attachBoth({
      resume: { status: 422, body: '{"message":"Upload failed"}' },
      letter: { status: 422, body: '{"message":"Upload failed"}' },
    });
    await expect.poll(() => outcome("resume")).toBe("rejected");
  });

  test("a resume PUT whose connection drops is refused, and one still waiting is pending, never attached", async () => {
    const dropped = await attachBoth({
      resume: "drop",
      letter: { status: 201, body: '{"uploadId":"up_7"}' },
    });
    await expect.poll(() => dropped("resume")).toBe("rejected");
    const waiting = await attachBoth({
      resume: "hold",
      letter: { status: 201, body: '{"uploadId":"up_7"}' },
    });
    await expect.poll(() => waiting("letter")).toBe("accepted");
    expect(await waiting("resume")).toBe("pending");
  });

  test("a same-size cover letter that succeeded never clears the failed resume", async () => {
    const outcome = await attachBoth({
      resume: { status: 422, body: '{"message":"Upload failed"}' },
      letter: { status: 201, body: '{"uploadId":"up_7"}' },
    });
    await expect.poll(() => outcome("letter")).toBe("accepted");
    expect(await outcome("resume")).toBe("rejected");
  });
});

// Candidate 5 workday replica: after the resume was attached, "Add" inserted a
// work-history row above it. Refs are positions, so the file Nestor gave was
// no longer found by ref and the form's own file became "upload not confirmed".
test("the file Nestor gave stays known after the form inserts a row above it, and a replaced file does not", async () => {
  const site = await startServer(`<!doctype html>
<form method="post" action="/apply" enctype="multipart/form-data">
  <div id="rows"><label>Job title<input name="experience1Title"></label></div>
  <label for="resume">Resume / CV</label><input id="resume" name="resume" type="file">
</form>`);
  const page = await browser.newPage();
  pages.push(page);
  const session = createPlaywrightApplyPageSession({ page });
  await session.installPrepareOnlyGuard({
    intermediateMutationsAuthorized: false,
    attachmentUploadsAuthorized: true,
    allowedOrigins: [],
  });
  await page.goto(`${site.url}/form`);
  const before = (await session.readPage()).controls.find(
    (entry) => entry.id === "resume",
  )!;
  const file = resumeFile();
  await session.uploadFile(before.ref ?? `c${before.index}`, file);
  // The form adds a row above the field, as Add does.
  await page.evaluate(() => {
    const rows = document.getElementById("rows")!;
    for (const name of ["experience2Title", "experience2Company"])
      rows.insertAdjacentHTML(
        "beforeend",
        `<label>${name}<input name="${name}"></label>`,
      );
  });
  const after = (await session.readPage()).controls.find(
    (entry) => entry.id === "resume",
  )!;
  expect(after.index).not.toBe(before.index);
  expect(after.upload).toMatchObject({
    fileName: file.name,
    fileSize: file.bytes.length,
    selectedFileName: file.name,
    selectedFileSize: file.bytes.length,
    formSubmits: true,
  });
  // The page swaps in another file: it is not the one Nestor gave.
  await page.locator("#resume").setInputFiles({
    name: "Other.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.alloc(10, 1),
  });
  const replaced = (await session.readPage()).controls.find(
    (entry) => entry.id === "resume",
  )!;
  expect(replaced.upload?.selectedFileName).toBeUndefined();
  expect(replaced.upload?.fileName).toBe("Other.pdf");
});

// Name and size alone never choose between possible attachments.
test("two distinct attachments retain their own identity when a new input shifts onto an old ref", async () => {
  const site = await startServer(
    `<!doctype html><form method="post" enctype="multipart/form-data"><div id="rows"></div><label for="resume">Resume</label><input id="resume" type="file"><label for="letter">Letter</label><input id="letter" type="file"></form>`,
  );
  const page = await browser.newPage();
  pages.push(page);
  const session = createPlaywrightApplyPageSession({ page });
  await session.installPrepareOnlyGuard({
    intermediateMutationsAuthorized: false,
    attachmentUploadsAuthorized: true,
    allowedOrigins: [],
  });
  await page.goto(`${site.url}/form`);
  const before = await session.readPage();
  const resume = resumeFile();
  const letter = {
    ...resume,
    name: "Letter.pdf",
    bytes: new Uint8Array([1, 2, 3, 4, 5]),
  };
  for (const [id, file] of [
    ["resume", resume],
    ["letter", letter],
  ] as const) {
    const control = before.controls.find((entry) => entry.id === id)!;
    await session.uploadFile(control.ref ?? `c${control.index}`, file);
  }
  await page.locator("#rows").evaluate((node) => {
    node.innerHTML = '<label>New row<input name="newRow"></label>';
  });
  const after = await session.readPage();
  expect(
    after.controls.find((entry) => entry.id === "resume")?.upload,
  ).toMatchObject({
    fileName: resume.name,
    selectedFileName: resume.name,
    selectedFileSize: resume.bytes.length,
  });
  expect(
    after.controls.find((entry) => entry.id === "letter")?.upload,
  ).toMatchObject({
    fileName: letter.name,
    selectedFileName: letter.name,
    selectedFileSize: letter.bytes.length,
  });
});

test("an uploaded file stays with its original DOM input after rows move, even when another holds identical bytes", async () => {
  const site = await startServer(`<!doctype html>
<form method="post" action="/apply" enctype="multipart/form-data">
  <div id="rows"></div>
  <label for="resume">Resume</label><input id="resume" name="resume" type="file">
  <label for="copy">Other document</label><input id="copy" name="copy" type="file">
</form>`);
  const page = await browser.newPage();
  pages.push(page);
  const session = createPlaywrightApplyPageSession({ page });
  await session.installPrepareOnlyGuard({
    intermediateMutationsAuthorized: false,
    attachmentUploadsAuthorized: true,
    allowedOrigins: [],
  });
  await page.goto(`${site.url}/form`);
  const before = (await session.readPage()).controls.find(
    (entry) => entry.id === "resume",
  )!;
  const file = resumeFile();
  await session.uploadFile(before.ref ?? `c${before.index}`, file);
  // The page puts the same bytes in a second input, then a row moves both.
  await page.locator("#copy").setInputFiles({
    name: file.name,
    mimeType: file.mimeType,
    buffer: Buffer.from(file.bytes),
  });
  await page.evaluate(() => {
    document
      .getElementById("rows")!
      .insertAdjacentHTML(
        "beforeend",
        '<label>Job title<input name="title"></label>',
      );
  });
  const read = await session.readPage();
  expect(
    read.controls.find((entry) => entry.id === "resume")?.upload
      ?.selectedFileName,
  ).toBe(file.name);
  expect(
    read.controls.find((entry) => entry.id === "copy")?.upload
      ?.selectedFileName,
  ).toBeUndefined();
});

test("a genuine upload survives more than sixty later raw requests", async () => {
  const { page, outcome, site } = await attach((site) => `${site.url}/upload`, {
    status: 201,
    body: JSON.stringify({ fileId: "synthetic-upload-123" }),
  });
  await expect.poll(outcome).toBe("accepted");
  site.answers.set("/noise", { status: 204 });
  await page.evaluate(async (base) => {
    for (let i = 0; i < 100; i++)
      await fetch(`${base}/noise`, {
        method: "POST",
        headers: { "content-type": "application/octet-stream" },
        body: "ordinary site activity",
      });
  }, site.url);
  expect(await outcome()).toBe("accepted");
});

test("an unconfirmed 200 carrier followed by a non-carrier 200 sync mentioning the file stays unconfirmed unless the sync explicitly refuses the attachment", async () => {
  const site = await startServer();
  site.answers.set("/upload", {
    status: 200,
    type: "application/json; charset=utf-8",
    body: `)]}'\n{"error":null,"status":"ok"}`,
  });
  site.answers.set("/sync", {
    status: 200,
    type: "application/json; charset=utf-8",
    body: `)]}'\n{"error":"Unrelated draft sync warning","items":["previous failed build"]}`,
  });
  const formSite = await startServer(`<!doctype html><form>
    <label for="resume">Attach files</label><input id="resume" name="resume" type="file">
  </form><script>
    const resume = document.getElementById("resume");
    resume.addEventListener("change", async () => {
      const file = resume.files[0];
      const body = new FormData();
      body.append("file", file);
      await fetch(${JSON.stringify(`${site.url}/upload`)}, { method: "POST", body });
      await fetch(${JSON.stringify(`${site.url}/sync`)}, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ draft: { attachmentName: file.name } }),
      });
    });
  </script>`);
  const page = await browser.newPage();
  pages.push(page);
  const session = createPlaywrightApplyPageSession({ page });
  await session.installPrepareOnlyGuard({
    intermediateMutationsAuthorized: false,
    attachmentUploadsAuthorized: true,
    allowedOrigins: [],
  });
  await page.goto(`${formSite.url}/form`);
  const control = (await session.readPage()).controls.find(
    (entry) => entry.id === "resume",
  )!;
  const file = resumeFile("synthetic-cv.pdf");
  await session.uploadFile(control.ref ?? `c${control.index}`, file);
  const outcome = async () =>
    (await session.readPage()).controls.find((entry) => entry.id === "resume")
      ?.upload?.network;
  await expect.poll(outcome).toBe("unconfirmed");

  // An explicit attachment refusal on the sync endpoint still flips to rejected.
  site.answers.set("/sync", {
    status: 200,
    type: "application/json; charset=utf-8",
    body: `)]}'\n{"error":"Attachment file too large"}`,
  });
  await page.evaluate(
    async ({ url, name }) => {
      await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ draft: { attachmentName: name } }),
      });
    },
    { url: `${site.url}/sync`, name: file.name },
  );
  await expect.poll(outcome).toBe("rejected");
});

test("after storage accepted an upload, a navigation-aborted (ERR_ABORTED) non-carrier follow-up leaves it accepted", async () => {
  const storage = await startServer();
  storage.answers.set("/storage", { status: 204 });
  const site = await startServer(`<form>
    <label for="resume">Resume</label><input id="resume" name="resume" type="file">
    <button id="submit-btn" type="button">Submit</button>
  </form><script>
    let savedKey = "";
    const resume = document.getElementById("resume");
    const submitBtn = document.getElementById("submit-btn");
    resume.addEventListener("change", async () => {
      const file = resume.files[0];
      const headers = { "content-type": "application/json" };
      const presign = await fetch("/presign", {
        method: "POST", headers, body: JSON.stringify({ fileName: file.name }),
      }).then((response) => response.json());
      savedKey = presign.key;
      const body = new FormData();
      body.append("key", presign.key);
      body.append("file", file);
      await fetch(presign.url, { method: "POST", body });
    });
    submitBtn.addEventListener("click", () => {
      // Simulate an enterprise ATS cancelling an in-flight background AJAX call
      // carrying the upload key (net::ERR_ABORTED) as submit navigates away.
      const controller = new AbortController();
      fetch("/background-sync", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ uploadKey: savedKey }),
        signal: controller.signal,
      }).catch(() => {});
      setTimeout(() => {
        controller.abort();
      }, 30);
    });
  </script>`);
  site.answers.set("/presign", {
    status: 200,
    body: JSON.stringify({
      url: storage.url + "/storage",
      key: "uploads/nav-abort-123",
    }),
  });
  site.answers.set("/background-sync", "hold");
  site.answers.set("/confirmation", {
    status: 200,
    type: "text/html",
    body: "<!doctype html><main><h1>Your application has been submitted.</h1></main>",
  });
  const page = await browser.newPage();
  pages.push(page);
  const session = createPlaywrightApplyPageSession({ page });
  await page.goto(`${site.url}/form`);
  const control = (await session.readPage()).controls.find(
    (entry) => entry.id === "resume",
  )!;
  const file = resumeFile("nav-abort-resume.pdf");
  await session.uploadFile(control.ref ?? `c${control.index}`, file);
  await expect
    .poll(
      async () =>
        (await session.readPage()).controls.find(
          (entry) => entry.id === "resume",
        )?.upload?.network,
    )
    .toBe("accepted");

  try {
    const failedPromise = page.waitForEvent("requestfailed", {
      predicate: (request) => request.url().includes("/background-sync"),
      timeout: 3000,
    });
    await page.locator("#submit-btn").click();
    const failedRequest = await failedPromise;
    expect(failedRequest.failure()?.errorText ?? "").toMatch(/ERR_ABORTED/i);
    await page.goto(`${site.url}/confirmation`);
    const afterRedirect = await session.readPage();
    expect(afterRedirect.uploads).toEqual([
      { fileName: file.name, network: "accepted" },
    ]);
  } finally {
    site.release();
  }
});

test("after storage accepts a PDF upload, a non-carrier HTTP 422 requesting an emailed verification code keeps it accepted", async () => {
  const storage = await startServer();
  storage.answers.set("/storage", { status: 204 });
  const site = await startServer(`<form>
    <label for="resume">Resume</label><input id="resume" name="resume" type="file">
    <span id="chip"></span>
    <button id="submit-btn" type="button">Submit</button>
  </form><script>
    let savedKey = null;
    resume.onchange = async () => {
      const file = resume.files[0];
      chip.textContent = file.name;
      const headers = { "content-type": "application/json" };
      const presign = await fetch("/presign", {
        method: "POST", headers, body: JSON.stringify({ fileName: file.name }),
      }).then((response) => response.json());
      savedKey = presign.key;
      const body = new FormData();
      body.append("key", presign.key);
      body.append("file", file);
      await fetch(presign.url, { method: "POST", body });
    };
    document.getElementById("submit-btn").addEventListener("click", () => {
      fetch("/submit-step", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          resumeFileName: "otp-resume.pdf",
          uploadKey: savedKey,
        }),
      }).catch(() => {});
    });
  </script>`);
  site.answers.set("/presign", {
    status: 200,
    body: JSON.stringify({
      url: storage.url + "/storage",
      key: "uploads/otp-test-123",
    }),
  });
  site.answers.set("/submit-step", {
    status: 422,
    body: JSON.stringify({
      error: "Please enter the security code sent to your email to submit.",
    }),
  });
  const page = await browser.newPage();
  pages.push(page);
  const session = createPlaywrightApplyPageSession({ page });
  await page.goto(`${site.url}/form`);
  const control = (await session.readPage()).controls.find(
    (entry) => entry.id === "resume",
  )!;
  const file = resumeFile("otp-resume.pdf");
  await session.uploadFile(control.ref ?? `c${control.index}`, file);
  await expect
    .poll(
      async () =>
        (await session.readPage()).controls.find(
          (entry) => entry.id === "resume",
        )?.upload?.network,
    )
    .toBe("accepted");

  const respPromise = page.waitForResponse((resp) =>
    resp.url().includes("/submit-step"),
  );
  await page.locator("#submit-btn").click();
  await respPromise;
  // A response event means headers arrived. The ledger still needs the
  // body to tell a request for a code from a rejected attachment.
  await expect
    .poll(async () => (await session.readPage()).uploads?.[0]?.network)
    .not.toBe("pending");
  const afterOtpPrompt = await session.readPage();
  expect(afterOtpPrompt.uploads).toEqual([
    { fileName: file.name, network: "accepted" },
  ]);
  expect(
    afterOtpPrompt.controls.find((entry) => entry.id === "resume")?.upload
      ?.network,
  ).toBe("accepted");
});

test("after storage accepts a PDF upload, a later wizard step HTTP 400 non-attachment field validation error keeps it accepted, while an attachment error still rejects it", async () => {
  const storage = await startServer();
  storage.answers.set("/storage", { status: 204 });
  const site = await startServer(`<form>
    <label for="resume">Resume</label><input id="resume" name="resume" type="file">
    <span id="chip"></span>
    <button id="next-step" type="button">Save and Continue</button>
    <button id="bad-attach" type="button">Validate file</button>
  </form><script>
    let savedKey = null;
    resume.onchange = async () => {
      const file = resume.files[0];
      chip.textContent = file.name;
      const headers = { "content-type": "application/json" };
      const presign = await fetch("/presign", {
        method: "POST", headers, body: JSON.stringify({ fileName: file.name }),
      }).then((response) => response.json());
      savedKey = presign.key;
      const body = new FormData();
      body.append("key", presign.key);
      body.append("file", file);
      await fetch(presign.url, { method: "POST", body });
    };
    document.getElementById("next-step").addEventListener("click", () => {
      fetch("/wizard/step-2", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          phoneNumber: "invalid",
          resumeFileName: "wizard-resume.pdf",
          uploadKey: savedKey,
        }),
      }).catch(() => {});
    });
    document.getElementById("bad-attach").addEventListener("click", () => {
      fetch("/wizard/validate-file", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          resumeFileName: "wizard-resume.pdf",
          uploadKey: savedKey,
        }),
      }).catch(() => {});
    });
  </script>`);
  site.answers.set("/presign", {
    status: 200,
    body: JSON.stringify({
      url: storage.url + "/storage",
      key: "uploads/wizard-test-123",
    }),
  });
  site.answers.set("/wizard/step-2", {
    status: 400,
    holdBody: true,
    body: JSON.stringify({
      profile: { phoneNumber: "Phone number is required" },
    }),
  });
  site.answers.set("/wizard/validate-file", {
    status: 400,
    body: JSON.stringify({
      errorMessage: "Document rejected",
    }),
  });
  const page = await browser.newPage();
  pages.push(page);
  const session = createPlaywrightApplyPageSession({ page });
  await page.goto(`${site.url}/form`);
  const control = (await session.readPage()).controls.find(
    (entry) => entry.id === "resume",
  )!;
  const file = resumeFile("wizard-resume.pdf");
  await session.uploadFile(control.ref ?? `c${control.index}`, file);
  await expect
    .poll(
      async () =>
        (await session.readPage()).controls.find(
          (entry) => entry.id === "resume",
        )?.upload?.network,
    )
    .toBe("accepted");

  const step2Resp = page.waitForResponse((resp) =>
    resp.url().includes("/wizard/step-2"),
  );
  await page.locator("#next-step").click();
  await step2Resp;
  try {
    // Headers arrived but the error has not. Do not call this a file rejection.
    expect((await session.readPage()).uploads).toEqual([
      { fileName: file.name, network: "pending" },
    ]);
  } finally {
    site.release();
  }
  await expect.poll(async () => (await session.readPage()).uploads).toEqual([
    { fileName: file.name, network: "accepted" },
  ]);

  const badFileResp = page.waitForResponse((resp) =>
    resp.url().includes("/wizard/validate-file"),
  );
  await page.locator("#bad-attach").click();
  await badFileResp;
  await expect
    .poll(
      async () =>
        (await session.readPage()).controls.find(
          (entry) => entry.id === "resume",
        )?.upload?.network,
    )
    .toBe("rejected");
});

test("isSameFormSiteOrigin matches sibling subdomains on registrable hosts while isolating localhost ports and different domains", () => {
  expect(
    isSameFormSiteOrigin(
      new URL("https://boards.ats-example.io/company/jobs/123"),
      "https://job-boards.ats-example.io",
    ),
  ).toBe(true);
  expect(
    isSameFormSiteOrigin(
      new URL("https://other-host.example.org/apply"),
      "https://job-boards.ats-example.io",
    ),
  ).toBe(false);
  expect(
    isSameFormSiteOrigin(
      new URL("http://127.0.0.1:4102/submit"),
      "http://127.0.0.1:4101",
    ),
  ).toBe(false);
  expect(
    isSameFormSiteOrigin(
      new URL("http://localhost:4101/submit"),
      "http://localhost:4101",
    ),
  ).toBe(true);
  expect(
    isSameFormSiteOrigin(
      new URL("https://two.github.io/apply"),
      "https://one.github.io",
    ),
  ).toBe(false);
  expect(
    isSameFormSiteOrigin(
      new URL("https://app-b.vercel.app/api/apply"),
      "https://app-a.vercel.app",
    ),
  ).toBe(false);
});

test("a flat form's chooser keeps immediate HTTP results on its hidden input across a retry", async () => {
  const site = await startServer(`<!doctype html><form>
    <input name="first" value="Preserved">
    <button type="button" onclick="document.getElementById('cv').click()">Choose file</button>
    <input hidden id="cv" type="file" name="cv" aria-label="Resume">
  </form><script>
    const cv = document.getElementById('cv');
    cv.onchange = event => {
      const body = new FormData();
      body.set('file', cv.files[0]);
      cv.value = '';
      fetch('/upload', {method:'POST', body});
    };
  </script>`);
  const page = await browser.newPage();
  pages.push(page);
  const session = createPlaywrightApplyPageSession({ page });
  await page.goto(`${site.url}/form`);
  const initial = await session.readPage();
  const button = initial.actions.find(
    (action) => action.label === "Choose file",
  )!;
  const field = initial.controls.find((entry) => entry.id === "cv")!;
  const file = resumeFile();
  for (const [status, network] of [
    [422, "rejected"],
    [201, "accepted"],
  ] as const) {
    site.answers.set("/upload", {
      status,
      body:
        status === 422
          ? '{"error":"Invalid file"}'
          : JSON.stringify({ id: "attachment-123", fileName: file.name }),
    });
    expect(
      await session.uploadFile(button.ref ?? `a${button.index}`, {
        ...file,
        method: "chooser",
      }),
    ).toMatchObject({
      ok: true,
      attachedControlRef: field.ref,
      observedValue: "",
    });
    const after = await session.readPage();
    expect(after.uploads).toEqual([{ fileName: file.name, network }]);
    expect(
      after.controls.find((entry) => entry.id === "cv")?.upload,
    ).toMatchObject({
      selectedFileName: file.name,
      inputFiles: [],
      network,
      requests: [{ status }],
    });
    expect(await page.locator('[name="first"]').inputValue()).toBe("Preserved");
  }
});

test("the first read includes an upload started after asynchronous drop processing", async () => {
  const site = await startServer(`<!doctype html>
    <button type="button">Drop file</button><script>
    document.querySelector("button").ondrop = event => {
      event.preventDefault();
      const body = new FormData();
      body.append("file", event.dataTransfer.files[0]);
      setTimeout(() => fetch("/attachment", {method:"POST", body}), 150);
    };
  </script>`);
  const file = resumeFile();
  site.answers.set("/attachment", {
    status: 201,
    body: JSON.stringify({ id: "attachment-123", fileName: file.name }),
  });
  const page = await browser.newPage();
  pages.push(page);
  const session = createPlaywrightApplyPageSession({ page });
  await page.goto(`${site.url}/form`);
  const button = (await session.readPage()).actions[0]!;
  const result = await session.uploadFile(button.ref ?? `a${button.index}`, {
    ...file,
    method: "drop",
  });
  expect(result.ok).toBe(true);
  expect((await session.readPage()).uploads).toEqual([
    { fileName: file.name, network: "accepted" },
  ]);
});

test("Workday-style custom dropzone with deeply nested trigger and async id+fileName receipt settles as accepted on the first read", async () => {
  const backend = await startServer();
  backend.answers.set("/attachments", {
    status: 200,
    body: JSON.stringify({
      id: "att-wd-001",
      fileName: "Alex-Resume.pdf",
      fileSize: 64,
      contentType: "application/pdf",
    }),
  });
  const html = `<!doctype html><form>
    <div data-automation-id="resumeSection">
      <label for="resume-input">Resume/CV</label>
      <div class="dropzone-outer">
        <div class="dropzone-mid">
          <input id="resume-input" name="resume" type="file" style="display:none" />
          <div class="w1"><div class="w2"><div class="w3"><div class="w4"><div class="w5">
            <button id="select-files" type="button">Select files</button>
          </div></div></div></div></div>
        </div>
        <div id="status">Upload a file (5MB max) Drop files here or Select files Required</div>
      </div>
    </div>
  </form><script>
    const input = document.getElementById("resume-input");
    const status = document.getElementById("status");
    document.getElementById("select-files").addEventListener("click", () => input.click());
    input.addEventListener("change", async () => {
      const file = input.files[0];
      if (!file) return;
      const body = new FormData();
      body.append("file", file);
      input.value = "";
      status.textContent = file.name + " Uploading...";
      await new Promise((r) => setTimeout(r, 120));
      const res = await fetch(${JSON.stringify(`${backend.url}/attachments`)}, { method: "POST", body });
      if (res.ok) {
        status.textContent = file.name + "\\n64 B\\nSuccessfully Uploaded!";
      }
    });
  </script>`;
  const site = await startServer(html);
  const page = await browser.newPage();
  pages.push(page);
  const session = createPlaywrightApplyPageSession({ page });
  await session.installPrepareOnlyGuard({
    intermediateMutationsAuthorized: false,
    attachmentUploadsAuthorized: true,
    allowedOrigins: [],
  });
  await page.goto(`${site.url}/form`);
  const before = await session.readPage();
  const selectButton = before.actions.find(
    (entry) => entry.label === "Select files",
  );
  expect(selectButton).toBeTruthy();

  const uploadResult = await session.uploadFile(
    selectButton!.ref ?? `a${selectButton!.index}`,
    resumeFile("Alex-Resume.pdf"),
  );
  expect(uploadResult.ok).toBe(true);
  // First read immediately after uploadFile already observes settled network:"accepted" and UI confirmation.
  const after = await session.readPage();
  const fileControl = after.controls.find((c) => c.id === "resume-input");
  expect(fileControl?.upload?.network).toBe("accepted");
  expect(fileControl?.upload?.nearby).toContain("Successfully Uploaded!");
});

test("presign -> delayed PUT carrier handoff settles as accepted on the first read without exiting mid-handoff", async () => {
  const backend = await startServer();
  backend.answers.set("/presign", {
    status: 200,
    body: JSON.stringify({
      uploadUrl: `${backend.url}/storage/presigned-doc-42`,
    }),
  });
  backend.answers.set("/storage/presigned-doc-42", {
    status: 204,
    body: "",
  });
  const html = `<!doctype html><form><div class="resume-field">
    <label for="resume">Resume</label>
    <input id="resume" name="resume" type="file" />
    <div id="chip"></div>
  </div></form><script>
    const input = document.getElementById("resume");
    const chip = document.getElementById("chip");
    input.addEventListener("change", async () => {
      const file = input.files[0];
      if (!file) return;
      const presign = await fetch(${JSON.stringify(`${backend.url}/presign`)}, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ fileName: file.name }),
      }).then((r) => r.json());
      await new Promise((r) => setTimeout(r, 120));
      const put = await fetch(presign.uploadUrl, {
        method: "PUT",
        headers: { "content-type": "application/pdf" },
        body: file,
      });
      if (put.ok) chip.textContent = file.name + " uploaded";
    });
  </script>`;
  const site = await startServer(html);
  const page = await browser.newPage();
  pages.push(page);
  const session = createPlaywrightApplyPageSession({ page });
  await session.installPrepareOnlyGuard({
    intermediateMutationsAuthorized: false,
    attachmentUploadsAuthorized: true,
    allowedOrigins: [],
  });
  await page.goto(`${site.url}/form`);
  const before = await session.readPage();
  const resumeControl = before.controls.find((c) => c.id === "resume");
  expect(resumeControl).toBeTruthy();

  const uploadResult = await session.uploadFile(
    resumeControl!.ref ?? `c${resumeControl!.index}`,
    resumeFile("Jordan-Resume.pdf"),
  );
  expect(uploadResult.ok).toBe(true);
  const after = await session.readPage();
  const fileControl = after.controls.find((c) => c.id === "resume");
  expect(fileControl?.upload?.network).toBe("accepted");
  expect(fileControl?.upload?.nearby).toContain("Jordan-Resume.pdf uploaded");
});

test("lazy resume chooser does not hijack a sibling cover-letter file input in a shared wrapper", async () => {
  const html = `<!doctype html><form>
    <div class="attachments-section">
      <div class="resume-row">
        <div class="w1"><div class="w2"><div class="w3"><div class="w4">
          <button id="resume-btn" type="button">Upload Resume</button>
        </div></div></div></div>
        <div id="resume-status"></div>
      </div>
      <div class="cover-letter-row">
        <label for="cover-input">Cover Letter</label>
        <input id="cover-input" name="coverLetter" type="file" />
      </div>
    </div>
  </form><script>
    document.getElementById("resume-btn").addEventListener("click", () => {
      const dynamic = document.createElement("input");
      dynamic.type = "file";
      dynamic.addEventListener("change", () => {
        document.getElementById("resume-status").textContent =
          "Resume attached: " + (dynamic.files[0]?.name ?? "");
      });
      dynamic.click();
    });
  </script>`;
  const site = await startServer(html);
  const page = await browser.newPage();
  pages.push(page);
  const session = createPlaywrightApplyPageSession({ page });
  await page.goto(`${site.url}/form`);
  const before = await session.readPage();
  const resumeBtn = before.actions.find((a) => a.label === "Upload Resume");
  expect(resumeBtn).toBeTruthy();

  const uploadResult = await session.uploadFile(
    resumeBtn!.ref ?? `a${resumeBtn!.index}`,
    resumeFile("Resume-Only.pdf"),
  );
  expect(uploadResult.ok).toBe(true);
  const coverFiles = await page.evaluate(
    () =>
      (document.getElementById("cover-input") as HTMLInputElement).files
        ?.length ?? 0,
  );
  const resumeStatus = await page.evaluate(
    () => document.getElementById("resume-status")?.textContent ?? "",
  );
  expect(coverFiles).toBe(0);
  expect(resumeStatus).toContain("Resume attached: Resume-Only.pdf");
});

test("classic multi-step multipart form PRG (POST -> 302 -> GET 200 HTML with legal footer copy) does not falsely mark upload rejected, while HTTP 422 still rejects", async () => {
  let rejectPost = false;
  const server = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      const parsed = new URL(req.url ?? "/", "http://x");
      if (parsed.pathname === "/en_US/careers/ApplicationMethods") {
        if (req.method === "POST") {
          if (rejectPost) {
            res
              .writeHead(422, { "content-type": "text/html; charset=utf-8" })
              .end("<!doctype html><html><body>Upload failed</body></html>");
            return;
          }
          res
            .writeHead(302, {
              Location: "/en_US/careers/Register?jobId=20932",
            })
            .end();
          return;
        }
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" })
          .end(`<!doctype html>
            <form method="post" action="/en_US/careers/ApplicationMethods?jobId=20932" enctype="multipart/form-data">
              <label for="cv">Upload CV</label>
              <input id="cv" name="cv" type="file" />
              <button type="submit">Continue</button>
            </form>`);
        return;
      }
      if (parsed.pathname === "/en_US/careers/Register") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" })
          .end(`<!doctype html>
            <html>
              <head><script>if (failed) console.error("invalid");</script></head>
              <body>
                <h1>Complete your registration</h1>
                <label for="extra">Additional document</label>
                <input id="extra" name="extra" type="file" />
                <footer>Member firms cannot obligate or bind each other.</footer>
              </body>
            </html>`);
        return;
      }
      res.writeHead(404).end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;
  servers.push({
    url: baseUrl,
    answers: new Map(),
    release: () => {},
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  });

  // Case 1: Successful PRG navigation to Step 2 HTML containing legal "cannot" copy.
  const page = await browser.newPage();
  pages.push(page);
  const session = createPlaywrightApplyPageSession({ page });
  await page.goto(`${baseUrl}/en_US/careers/ApplicationMethods?jobId=20932`);
  const step1 = await session.readPage();
  const cvControl = step1.controls.find((c) => c.id === "cv")!;
  await session.uploadFile(
    cvControl.ref ?? `c${cvControl.index}`,
    resumeFile("Candidate-Resume.pdf"),
  );
  await Promise.all([
    page.waitForURL("**/en_US/careers/Register?jobId=20932"),
    page.getByRole("button", { name: "Continue" }).click(),
  ]);
  const step2 = await session.readPage();
  const step2Upload = step2.uploads?.find(
    (u) => u.fileName.toLowerCase() === "candidate-resume.pdf",
  );
  expect(step2Upload?.network).not.toBe("rejected");
  expect(step2Upload?.network).toBe("unconfirmed");

  // Case 2: Genuine HTTP 422 on multipart form POST still settles as rejected.
  rejectPost = true;
  const page2 = await browser.newPage();
  pages.push(page2);
  const session2 = createPlaywrightApplyPageSession({ page: page2 });
  await page2.goto(`${baseUrl}/en_US/careers/ApplicationMethods?jobId=20932`);
  const step1Err = await session2.readPage();
  const cvControl2 = step1Err.controls.find((c) => c.id === "cv")!;
  await session2.uploadFile(
    cvControl2.ref ?? `c${cvControl2.index}`,
    resumeFile("Candidate-Resume.pdf"),
  );
  await Promise.all([
    page2.waitForResponse((res) => res.status() === 422),
    page2.getByRole("button", { name: "Continue" }).click(),
  ]);
  await expect
    .poll(async () => {
      const read = await session2.readPage();
      return read.uploads?.find(
        (u) => u.fileName.toLowerCase() === "candidate-resume.pdf",
      )?.network;
    })
    .toBe("rejected");

  // Case 3: An already-accepted async upload is never downgraded to unconfirmed
  // by a subsequent native multipart form POST on the same page.
  rejectPost = false;
  const page3 = await browser.newPage();
  pages.push(page3);
  const session3 = createPlaywrightApplyPageSession({ page: page3 });
  const asyncBackend = await startServer();
  asyncBackend.answers.set("/async-upload", {
    status: 201,
    body: JSON.stringify({ uploadId: "async-ok-1" }),
  });
  await page3.goto(`${baseUrl}/en_US/careers/ApplicationMethods?jobId=20932`);
  await page3.evaluate((uploadUrl) => {
    const input = document.getElementById("cv") as HTMLInputElement;
    input.addEventListener("change", () => {
      const file = input.files?.[0];
      if (!file) return;
      const body = new FormData();
      body.append("file", file);
      void fetch(uploadUrl, { method: "POST", body });
    });
  }, `${asyncBackend.url}/async-upload`);
  const step1Async = await session3.readPage();
  const cvControl3 = step1Async.controls.find((c) => c.id === "cv")!;
  await session3.uploadFile(
    cvControl3.ref ?? `c${cvControl3.index}`,
    resumeFile("Candidate-Resume.pdf"),
  );
  await expect
    .poll(async () => {
      const read = await session3.readPage();
      return read.uploads?.find(
        (u) => u.fileName.toLowerCase() === "candidate-resume.pdf",
      )?.network;
    })
    .toBe("accepted");
  await Promise.all([
    page3.waitForURL("**/en_US/careers/Register?jobId=20932"),
    page3.getByRole("button", { name: "Continue" }).click(),
  ]);
  const afterNext = await session3.readPage();
  expect(
    afterNext.uploads?.find(
      (u) => u.fileName.toLowerCase() === "candidate-resume.pdf",
    )?.network,
  ).toBe("accepted");
});
