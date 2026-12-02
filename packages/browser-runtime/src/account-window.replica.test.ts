import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import {
  createApplyGuardState,
  createApplyPageHands,
  executeApplyProposal,
  type ApplyAgentConfig,
} from "@nestor/browser-agent";
import { CandidateProfileSchema } from "@nestor/contracts";
import {
  chromium,
  type Browser,
  type BrowserContext,
  type Page,
} from "playwright";
import { afterAll, beforeAll, expect, test } from "vitest";
import { createPlaywrightApplyPageSession } from "./apply-page-mechanics";
import { configureTraceCapture } from "./trace-page";

let browser: Browser;
let base = "";
const requests: string[] = [];
const server = createServer((request, response) => {
  const path = request.url ?? "/";
  if (request.method === "POST") requests.push(path);
  response.setHeader("Content-Type", "text/html");
  if (path === "/login")
    response.end(
      `<h1>Account</h1><form method="POST" action="/session"><input aria-label="Email" name="email"><button>Sign in</button></form>`,
    );
  else if (path === "/session") {
    response.writeHead(303, {
      "Set-Cookie": "synthetic_session=known; Path=/; SameSite=Lax",
      Location: "/signed-in",
    });
    response.end();
  } else if (path === "/signed-in")
    response.end(
      `<h1>Signed in</h1><button onclick="window.opener?.postMessage('signed-in','*');window.close()">Return</button>`,
    );
  else if (path === "/same-tab")
    response.end(`<a href="/login">Continue to account</a>`);
  else
    response.end(
      `<h1>Application</h1><input aria-label="Name" value="Alex Example"><button onclick="window.open('/login')">Continue to account</button>
        <script>window.addEventListener('message', event => {
          if (event.origin === location.origin && event.data === 'signed-in')
            document.querySelector('h1').textContent = 'Application connected';
        });</script>`,
    );
});
beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  browser = await chromium.launch({ headless: true });
});
afterAll(async () => {
  await browser?.close();
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
});
function accountSession(page: Page, signal?: AbortSignal) {
  return createPlaywrightApplyPageSession({
    page,
    ...(signal ? { signal } : {}),
  });
}
async function open(context: BrowserContext, path = "/") {
  const page = await context.newPage();
  await page.goto(base + path);
  const session = accountSession(page);
  const action = [
    ...(await session.readPage()).actions,
    ...(await session.readPage()).links,
  ].find((action) => action.label === "Continue to account")!;
  return {
    page,
    session,
    ref: action.ref ?? `${path === "/same-tab" ? "l" : "a"}${action.index}`,
  };
}
test("an ordinary account popup posts once, keeps its session and returns to the original filled page", async () => {
  const context = await browser.newContext();
  try {
    const { page, session, ref } = await open(context);
    await page
      .getByRole("textbox", { name: "Name" })
      .fill("Unsaved application name");
    const popupPromise = page.waitForEvent("popup");
    const clicked = await session.clickElement(ref);
    expect(clicked.ok).toBe(true);
    expect(clicked.clickFacts).toBeDefined();
    const popup = await popupPromise;
    const tab = (await session.readPage()).openedTabs[0]!;
    expect(await session.adoptOpenedTab!(tab.index)).toEqual({
      ok: true,
      url: base + "/login",
    });
    expect(await popup.opener()).toBe(page);
    expect(await popup.evaluate(() => window.opener !== null)).toBe(true);
    const account = await session.readPage();
    expect(account.accountWindow).toEqual({ origin: base, pathname: "/login" });
    expect(account.bodyText).toContain("Account");
    const email = account.controls.find(
      (control) => control.label === "Email",
    )!;
    for (let index = 0; index < 6; index++)
      expect(
        await session.fillText(
          email.ref ?? `c${email.index}`,
          `alex${index}@example.test`,
        ),
      ).toMatchObject({ ok: true });
    const sign = [
      ...(await session.readPage()).actions,
      ...(await session.readPage()).links,
    ].find((action) => action.label === "Sign in")!;
    const before = requests.length;
    await session.clickElement(sign.ref ?? `a${sign.index}`);
    await popup.waitForURL(base + "/signed-in");
    expect(requests.slice(before)).toEqual(["/session"]);
    expect(
      (await context.cookies(base)).some(
        (cookie) => cookie.name === "synthetic_session",
      ),
    ).toBe(true);
    expect(page.url()).toBe(base + "/");
    expect(await page.getByRole("textbox", { name: "Name" }).inputValue()).toBe(
      "Unsaved application name",
    );
    const back = [
      ...(await session.readPage()).actions,
      ...(await session.readPage()).links,
    ].find((action) => action.label === "Return")!;
    await session.clickElement(back.ref ?? `a${back.index}`);
    await expect.poll(() => popup.isClosed()).toBe(true);
    await page
      .getByRole("heading", { name: "Application connected" })
      .waitFor();
    const resumed = await session.readPage();
    expect(resumed.bodyText).toContain("Application connected");
    expect(resumed.accountWindow).toBeUndefined();
    await session.closeAccountWindow();
    expect(page.isClosed()).toBe(false);
  } finally {
    await context.close();
  }
});
test("same-tab account navigation completes without waiting for a popup", async () => {
  const context = await browser.newContext();
  try {
    const { page, session, ref } = await open(context, "/same-tab");
    await expect(
      session.clickOpeningAccountWindow!({
        ref,
        frame: null,
        writeOrigins: [],
      }),
    ).resolves.toMatchObject({ kind: "no_window" });
    await page.waitForURL(base + "/login");
    expect((await session.readPage()).accountWindow).toMatchObject({
      surface: "same_tab",
      origin: base,
    });
    await session.closeAccountWindow();
    expect(page.isClosed()).toBe(false);
  } finally {
    await context.close();
  }
});

test("closing a preserved popup during picker inspection leaves the opener's matching refs unread", async () => {
  const context = await browser.newContext();
  try {
    const pickers = (surface: string) => `
      <select aria-label="${surface} region"><option>North</option></select>
      <select aria-label="${surface} department"><option>${surface} choice</option></select>
    `;
    const page = await context.newPage();
    await page.goto(base);
    await page.setContent(`
      ${pickers("Application")}
      <button onclick="window.open('/login')">Continue to account</button>
    `);
    const session = accountSession(page);
    const action = (await session.readPage()).actions.find(
      (entry) => entry.label === "Continue to account",
    )!;
    const popupPromise = page.waitForEvent("popup");
    expect(await session.clickElement(action.ref!)).toMatchObject({ ok: true });
    const popup = await popupPromise;
    const tab = (await session.readPage()).openedTabs[0]!;
    expect(await session.adoptOpenedTab!(tab.index)).toMatchObject({
      ok: true,
    });
    await popup.setContent(pickers("Account"));

    const hands = createApplyPageHands(session);
    const observed = await hands.observe();
    expect(observed.accountWindow).toEqual({
      origin: base,
      pathname: "/login",
    });
    const refs = observed.controls.map((control) => control.ref);
    const inspect = hands.inspectPicker!;
    hands.inspectPicker = async (ref) => {
      const result = await inspect(ref);
      if (ref === refs[0]) await popup.close();
      return result;
    };
    const config: ApplyAgentConfig = {
      hands,
      authority: {
        mode: "prepare_only",
        submitAuthorized: false,
        preApprovedAttestationKinds: [],
        salaryDisclosure: "pause_for_user",
        allowedOrigins: [],
      },
      sources: {
        profile: CandidateProfileSchema.parse({
          id: "replica",
          fullName: "Alex Example",
          yearsExperience: 0,
          baseResume: {
            id: "replica",
            fileName: "replica.txt",
            uploadedAt: "2026-01-01T00:00:00Z",
          },
        }),
        resumeText: null,
        posting: {
          title: "Engineer",
          company: "Replica",
          location: "",
          description: "",
        },
        reusableAnswers: [],
        documents: [],
      },
      application: {
        jobId: "replica",
        applicationId: "replica",
        startingUrl: base,
      },
      siteLabel: "Replica",
    };
    const outcome = await executeApplyProposal(
      { tool: "inspect_pickers", refs },
      observed.signature,
      { config, now: () => new Date(), guardState: createApplyGuardState() },
    );
    expect(outcome.kind).toBe("read");
    if (outcome.kind !== "read") throw new Error("Expected a picker report.");
    expect(JSON.parse(outcome.text)).toEqual({
      pickers: [
        {
          ref: refs[0],
          label: "Account region",
          options: ["North"],
          searchable: false,
          totalCount: 1,
        },
        {
          ref: refs[1],
          label: "Account department",
          error: expect.stringContaining(
            "Stale page: the account window changed; observe again.",
          ) as unknown,
        },
      ],
    });
    expect(outcome.observation.accountWindow).toBeUndefined();
    expect(outcome.observation.controls.map((control) => control.ref)).toEqual(
      refs,
    );
    expect((await inspect(refs[1]!)).options).toEqual(["Application choice"]);
  } finally {
    await context.close();
  }
});

test("images and pointer input follow the account popup and its auxiliary tab while the application stays bound", async () => {
  const context = await browser.newContext();
  try {
    const { page, session, ref } = await open(context);
    const popupPromise = page.waitForEvent("popup");
    await session.clickOpeningAccountWindow!({
      ref,
      frame: null,
      writeOrigins: [],
    });
    const popup = await popupPromise;
    await popup.waitForLoadState("domcontentloaded");
    const captured: Page[] = [];
    configureTraceCapture(context, (target) => {
      captured.push(target);
      return Promise.resolve(new Uint8Array([1, 2, 3]));
    });
    const pressTarget = async (target: Page) => {
      await target.evaluate(() => {
        const button = document.createElement("button");
        button.textContent = "Image target";
        button.onclick = () => {
          document.body.dataset.pressed = "yes";
        };
        document.body.append(button);
      });
      await session.screenshot!();
      expect(captured.at(-1)).toBe(target);
      const box = await target
        .getByRole("button", { name: "Image target" })
        .boundingBox();
      expect(
        await session.pointer!({
          action: "click",
          x: box!.x + box!.width / 2,
          y: box!.y + box!.height / 2,
        }),
      ).toMatchObject({ ok: true });
      expect(await target.locator("body").getAttribute("data-pressed")).toBe(
        "yes",
      );
    };
    await pressTarget(popup);
    const email = (await session.readPage()).controls.find(
      (c) => c.label === "Email",
    )!;
    expect(
      await session.typeKeys!(email.ref!, "synthetic@example.test"),
    ).toMatchObject({ ok: true });
    expect(await popup.getByLabel("Email").inputValue()).toBe(
      "synthetic@example.test",
    );
    await session.openTab!(base + "/signed-in");
    const auxiliary = context
      .pages()
      .find((candidate) => candidate !== page && candidate !== popup)!;
    await pressTarget(auxiliary);
    await auxiliary.evaluate(() => {
      const field = document.createElement("input");
      field.setAttribute("aria-label", "Search mailbox");
      document.body.append(field);
    });
    const search = (await session.readPage()).controls.find(
      (c) => c.label === "Search mailbox",
    )!;
    expect(await session.typeKeys!(search.ref!, "Replica")).toMatchObject({
      ok: true,
    });
    expect(await auxiliary.getByLabel("Search mailbox").inputValue()).toBe(
      "Replica",
    );
    await session.switchTab!("form");
    await session.screenshot!();
    expect(captured.at(-1)).toBe(popup);
    await session.closeAuxiliaryTabs!();
    expect(auxiliary.isClosed()).toBe(true);
    expect(page.isClosed()).toBe(false);
    expect(await page.getByRole("textbox", { name: "Name" }).inputValue()).toBe(
      "Alex Example",
    );
    await session.closeAccountWindow();
  } finally {
    await context.close();
  }
}, 30_000);
test("Stop rejects another account action and cleanup leaves unrelated tabs alone", async () => {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await page.goto(base + "/same-tab");
    const unrelated = await context.newPage();
    const controller = new AbortController();
    const session = accountSession(page, controller.signal);
    const action = (await session.readPage()).links[0]!;
    controller.abort();
    await expect(
      session.clickOpeningAccountWindow!({
        ref: action.ref ?? `l${action.index}`,
        frame: null,
        writeOrigins: [],
      }),
    ).rejects.toThrow();
    await session.closeAccountWindow();
    expect(unrelated.isClosed()).toBe(false);
    expect(page.url()).toBe(base + "/same-tab");
  } finally {
    await context.close();
  }
});
