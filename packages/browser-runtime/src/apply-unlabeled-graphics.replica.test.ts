import { createServer, type Server } from "node:http";
import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, expect, test } from "vitest";
import {
  createPlaywrightApplyPageMechanics,
  readRawApplyPage,
} from "./apply-page-mechanics";
import {
  executeExactlyOneFinalAction,
  observeApplicationForm,
} from "./application-submission-browser-hands";

// An inline SVG has no innerText. One unlabeled icon button or SVG link used
// to fail the whole top-page read, or drop every control of the frame it sat
// in. After a validation error, that hid the form and its Submit from every
// later observation.
const GRAPHICS = `<svg role="button" tabindex="0" width="16" height="16"><path d="M0 0L16 16"/></svg><svg width="16" height="16"><a href="#help"><circle cx="8" cy="8" r="8"/></a></svg>`;

const form = (key: string) => `<!doctype html><meta charset="utf-8">
<h1>Apply: Synthetic Engineer</h1>
<form id="f" onsubmit="return false">
  <label>Email <input name="email" type="email"></label>
  <label>Resume <input name="resume" type="file"></label>
  <label><input name="consent" type="checkbox" value="yes-confirmed"> I agree to the privacy notice</label>
  <div id="errors"></div>
  <div id="actions"><button type="button">Submit application</button></div>
</form>
<div role="status" id="status"></div>
<script>
  async function send(event) {
    if (!event.isTrusted) return;
    const response = await fetch("/apply?case=${key}", { method: "POST", body: new FormData(document.getElementById("f")) });
    const text = await response.text();
    if (response.status === 422) {
      document.getElementById("errors").innerHTML = '<div role="alert">' + text + ' ${GRAPHICS.replaceAll('"', '\\"')}</div>';
      // A framework re-mount: Submit is a new node after the error.
      document.getElementById("actions").innerHTML = '<button type="button">Submit application</button>';
      document.querySelector("#actions button").addEventListener("click", send);
      return;
    }
    document.getElementById("status").textContent = text;
  }
  document.querySelector("#actions button").addEventListener("click", send);
</script>`;

let browser: Browser;
let employer: Server;
let ats: Server;
let hostOrigin = "";
let atsOrigin = "";
const posts = new Map<string, { consent: boolean; resume: boolean }[]>();

async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No address");
  return `http://127.0.0.1:${address.port}`;
}

beforeAll(async () => {
  const handler: Parameters<typeof createServer>[1] = (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const key = url.searchParams.get("case") ?? "";
    if (req.method === "POST" && url.pathname === "/apply") {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        const body = Buffer.concat(chunks).toString("latin1");
        const facts = {
          consent: body.includes("yes-confirmed"),
          resume: body.includes("%PDF-"),
        };
        posts.set(key, [...(posts.get(key) ?? []), facts]);
        res.writeHead(facts.consent && facts.resume ? 201 : 422);
        res.end(
          facts.consent && facts.resume
            ? `Application received: ${key}`
            : "Please accept the privacy notice.",
        );
      });
      return;
    }
    res.writeHead(200, { "content-type": "text/html" });
    if (url.pathname === "/form") return res.end(form(key));
    if (url.pathname === "/graphics")
      return res.end(
        `<!doctype html><h1>Apply</h1><input aria-label="Email">${GRAPHICS}<button>Submit application</button>`,
      );
    res.end(
      `<!doctype html><h1>Careers</h1><iframe title="Application" src="${url.searchParams.get("src")}" style="width:900px;height:620px;border:0"></iframe>`,
    );
  };
  employer = createServer(handler);
  ats = createServer(handler);
  hostOrigin = await listen(employer);
  atsOrigin = await listen(ats);
  browser = await chromium.launch({ headless: true });
});

afterAll(async () => {
  await browser?.close();
  await Promise.all(
    [employer, ats].map(
      (server) => new Promise((resolve) => server?.close(resolve)),
    ),
  );
});

test.each(["top page", "cross-origin frame"])(
  "unlabeled SVG controls in the %s are read, and the form stays readable",
  async (where) => {
    const page = await browser.newPage();
    try {
      const url = `${atsOrigin}/graphics`;
      await page.goto(
        where === "top page"
          ? url
          : `${hostOrigin}/host?src=${encodeURIComponent(url)}`,
      );
      await page.frames().at(-1)!.waitForLoadState("load");
      const raw = await readRawApplyPage(page);
      expect(raw.controls.map((control) => control.label)).toContain("Email");
      expect(raw.actions.map((action) => action.label)).toContain(
        "Submit application",
      );
      expect(raw.actions).toHaveLength(2);
      expect(raw.links).toHaveLength(1);
      if (where !== "top page")
        expect(raw.embeddedFrames).toEqual([
          expect.objectContaining({
            crossOrigin: true,
            readable: true,
            controlCount: 1,
            actionCount: 2,
          }),
        ]);
    } finally {
      await page.close();
    }
  },
);

test.each(["top page", "cross-origin frame"])(
  "after a validation error in the %s, the old Submit stays stale and a fresh decision sends the kept form once",
  async (where) => {
    const key = where.replaceAll(" ", "-");
    const page = await browser.newPage();
    try {
      const url = `${atsOrigin}/form?case=${key}`;
      await page.goto(
        where === "top page"
          ? url
          : `${hostOrigin}/host?src=${encodeURIComponent(url)}`,
      );
      await page.frames().at(-1)!.waitForLoadState("load");
      const hands = createPlaywrightApplyPageMechanics(page);
      const pdf = await (async () => {
        const doc = await browser.newPage();
        await doc.setContent("Synthetic resume fixture");
        const bytes = await doc.pdf();
        await doc.close();
        return new Uint8Array(bytes);
      })();
      const send = async (ref: string, label: string, callId: string) => {
        const observation = await observeApplicationForm(page, {
          finalActionTargets: [{ ref, label }],
        });
        const control = observation.controls[0];
        if (!control) return "no_control";
        const origin = new URL(page.url()).origin;
        return (
          await executeExactlyOneFinalAction(page, {
            expectedObservation: observation.identity,
            expectedControl: control.identity,
            expectedPageOrigin: origin,
            allowedOrigins: [origin],
            veto: () => true,
            callId,
          })
        ).reason;
      };

      let raw = await readRawApplyPage(page);
      const field = (type: string) =>
        raw.controls.find((control) => control.inputType === type)!;
      expect(
        (await hands.fillText(field("email").ref!, "riley@example.test")).ok,
      ).toBe(true);
      expect(
        (
          await hands.uploadFile(field("file").ref!, {
            name: "synthetic.pdf",
            mimeType: "application/pdf",
            bytes: pdf,
          })
        ).ok,
      ).toBe(true);
      raw = await readRawApplyPage(page);
      const first = raw.actions.find((a) => a.label === "Submit application")!;
      expect(await send(first.ref!, first.label, `${key}-1`)).toBe(
        "action_issued",
      );
      await expect
        .poll(async () => (await readRawApplyPage(page)).validationErrors)
        .toEqual([expect.stringContaining("Please accept")]);

      // The replaced Submit is stale: never pressed under its old ref.
      expect(await send(first.ref!, first.label, `${key}-2`)).toBe(
        "no_control",
      );
      expect(posts.get(key)).toHaveLength(1);

      raw = await readRawApplyPage(page);
      expect(field("email").value).toBe("riley@example.test");
      expect(field("file").upload?.fileName ?? field("file").value).toContain(
        "synthetic.pdf",
      );
      expect((await hands.setToggle(field("checkbox").ref!, true)).ok).toBe(
        true,
      );
      raw = await readRawApplyPage(page);
      const fresh = raw.actions.find((a) => a.label === "Submit application")!;
      expect(fresh.ref).not.toBe(first.ref);
      expect(await send(fresh.ref!, fresh.label, `${key}-3`)).toBe(
        "action_issued",
      );
      // The same call is never pressed twice, whatever the page shows.
      expect(await send(fresh.ref!, fresh.label, `${key}-3`)).toBe(
        "stale_control",
      );
      await expect
        .poll(() => posts.get(key))
        .toEqual([
          { consent: false, resume: true },
          { consent: true, resume: true },
        ]);
    } finally {
      await page.close();
    }
  },
);
