import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, expect, test } from "vitest";
import { createPlaywrightApplyPageMechanics } from "./apply-page-mechanics";
import {
  executeExactlyOneFinalAction,
  observeApplicationForm,
} from "./application-submission-browser-hands";
import { clickPresent, setPresentToggle } from "./present-control";

const origin = "http://replica.test";
const form = `<!doctype html>
  <style>
    body { margin: 0; }
    header { position: sticky; top: 0; height: 68px; background: white; }
    main { padding: 532px 0 524px; }
    button { display: block; margin: auto; height: 40px; }
    aside { position: fixed; inset: 0; background: white; }
  </style>
  <header id="sticky-header" onclick="document.body.dataset.press = 'header'">Site header</header>
  <main><form action="/submit" method="post">
    <button type="submit"><span>Submit application</span></button>
  </form></main>
  <script>
    document.querySelector('form').addEventListener('submit', (event) => {
      event.preventDefault();
      document.body.dataset.press = 'submit';
      fetch(event.target.action, { method: 'POST' });
    });
  </script>`;

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
});
afterAll(async () => {
  await browser?.close();
});

test.each(["click", "submit"] as const)(
  "%s reaches the form button below a sticky header and reports a persistent overlay",
  async (tool) => {
    const page = await browser.newPage({
      viewport: { width: 800, height: 600 },
    });
    const submissions: string[] = [];
    try {
      await page.route(`${origin}/**`, async (route) => {
        if (route.request().method() === "POST") {
          submissions.push(route.request().url());
          await route.fulfill({ status: 204 });
        } else {
          await route.fulfill({ contentType: "text/html", body: form });
        }
      });
      await page.goto(`${origin}/form`);
      const mechanics = createPlaywrightApplyPageMechanics(page);
      await mechanics.scroll("bottom");
      const button = page.getByRole("button", { name: "Submit application" });
      expect(
        await button.evaluate((node) => {
          const box = node.getBoundingClientRect();
          return document.elementFromPoint(
            box.x + box.width / 2,
            box.y + box.height / 2,
          )?.id;
        }),
      ).toBe("sticky-header");

      const press = async (callId: string) => {
        const raw = await mechanics.readPage();
        const control = raw.actions.find(
          ({ label }) => label === "Submit application",
        )!;
        const ref = control.ref ?? `a${control.index}`;
        if (tool === "click") {
          const result = await mechanics.clickElement(ref);
          return {
            pressed: result.ok,
            message: result.ok ? "" : result.error,
            requests: result.clickFacts?.requestsAfterClick,
          };
        }
        const observation = await observeApplicationForm(page, {
          finalActionTargets: [{ ref, label: control.label }],
        });
        const result = await executeExactlyOneFinalAction(page, {
          expectedObservation: observation.identity,
          expectedControl: observation.controls[0]!.identity,
          expectedPageOrigin: origin,
          allowedOrigins: [origin],
          veto: () => true,
          callId,
        });
        return {
          pressed: result.facts.actionCompleted,
          message:
            result.outcome === "outcome_uncertain" ? result.siteMessage : "",
          requests: result.facts.requestsAfterClick,
        };
      };

      const sent = await press("sticky-header");
      expect(await page.locator("body").getAttribute("data-press")).toBe(
        "submit",
      );
      expect(sent.pressed).toBe(true);
      expect(submissions).toEqual([`${origin}/submit`]);
      expect(sent.requests).toMatchObject([
        { method: "POST", path: "/submit" },
      ]);

      await page.evaluate(() => {
        const overlay = document.createElement("aside");
        overlay.setAttribute("aria-label", "Privacy choices");
        overlay.innerHTML =
          '<div style="height: 100%">Choose your preferences</div>';
        overlay.addEventListener("click", () => {
          document.body.dataset.press = "overlay";
        });
        document.body.append(overlay);
        delete document.body.dataset.press;
      });
      const blocked = await press("persistent-overlay");
      expect(blocked.pressed).toBe(false);
      expect(blocked.message).toContain("Privacy choices");
      expect(blocked.requests).toEqual([]);
      expect(await page.locator("body").getAttribute("data-press")).toBeNull();
      expect(submissions).toEqual([`${origin}/submit`]);
    } finally {
      await page.close();
    }
  },
);

test("an off-screen pagination link brought under a sticky menu can still be clicked", async () => {
  const page = await browser.newPage({
    viewport: { width: 800, height: 600 },
  });
  try {
    await page.setContent(`
      <style>
        body { margin: 0; }
        header { position: sticky; top: 0; z-index: 1; height: 68px; background: white; }
        nav { padding: 450px 0 1200px; }
      </style>
      <header aria-label="Menu">Site menu</header>
      <nav>
        <a href="#page-9" onclick="document.body.dataset.press = 'next'">Next page</a>
      </nav>
    `);
    await page.evaluate(() => window.scrollTo(0, 850));
    const next = page.getByRole("link", { name: "Next page" });
    expect(
      await next.evaluate((node) => node.getBoundingClientRect().bottom),
    ).toBeLessThan(0);

    await clickPresent(next);

    expect(await page.locator("body").getAttribute("data-press")).toBe("next");
  } finally {
    await page.close();
  }
});

test("a parent-page overlay covering a framed control is reported", async () => {
  const page = await browser.newPage();
  try {
    await page.setContent(`
      <iframe srcdoc="<button onclick=&quot;this.textContent='Pressed'&quot;>Continue</button>"></iframe>
      <aside aria-label="Parent overlay" style="position: fixed; inset: 0"
        onclick="this.dataset.pressed = 'yes'"></aside>
    `);
    const button = page.frameLocator("iframe").getByRole("button");
    await button.waitFor();
    await expect(clickPresent(button)).rejects.toThrow('"Parent overlay"');
    expect(await page.locator("aside").getAttribute("data-pressed")).toBeNull();
    expect(await button.textContent()).toBe("Continue");

    await page.locator("aside").evaluate((overlay) => overlay.remove());
    await clickPresent(button);
    expect(await button.textContent()).toBe("Pressed");
  } finally {
    await page.close();
  }
});

test.each([
  ["click", 422],
  ["submit", 429],
] as const)(
  "%s retains the delayed form POST and HTTP %d response after a challenge request",
  async (tool, status) => {
    const page = await browser.newPage();
    try {
      await page.route(`${origin}/**`, async (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path === "/challenge") {
          await new Promise((resolve) => setTimeout(resolve, 1_150));
          return route.fulfill({ status: 204 });
        }
        if (path === "/candidates")
          return route.fulfill({
            status,
            json: {
              message: "This submission cannot be accepted.",
              token: "request-secret",
            },
          });
        return route.fulfill({
          contentType: "text/html",
          body: `<!doctype html>
            <form action="/candidates" method="post"><button>Send</button></form>
            <h1>Application form</h1>
            <script>
              document.querySelector("form").onsubmit = async (event) => {
                event.preventDefault();
                await fetch("/challenge");
                const response = await fetch("/candidates?private=omit", { method: "POST" });
                const result = await response.json();
                document.querySelector("h1").textContent = result.message;
              };
            </script>`,
        });
      });
      await page.goto(`${origin}/form`);
      const mechanics = createPlaywrightApplyPageMechanics(page);
      const observed = await mechanics.readPage();
      const button = observed.actions.find(({ label }) => label === "Send")!;
      const ref = button.ref ?? `a${button.index}`;
      let requests;
      if (tool === "click") {
        const result = await mechanics.clickElement(ref, {
          applicationSend: true,
        });
        expect(result.ok).toBe(true);
        requests = result.clickFacts?.requestsAfterClick;
      } else {
        const observedForm = await observeApplicationForm(page, {
          finalActionTargets: [{ ref, label: button.label }],
        });
        const result = await executeExactlyOneFinalAction(page, {
          expectedObservation: observedForm.identity,
          expectedControl: observedForm.controls[0]!.identity,
          expectedPageOrigin: origin,
          allowedOrigins: [origin],
          veto: () => true,
        });
        expect(result.outcome).toBe("outcome_uncertain");
        expect(
          result.outcome === "outcome_uncertain" && result.siteMessage,
        ).toContain("This submission cannot be accepted.");
        requests = result.facts.requestsAfterClick;
      }
      expect(requests).toContainEqual(
        expect.objectContaining({
          method: "POST",
          path: "/candidates",
          status,
          responseText:
            '{"message":"This submission cannot be accepted.","token":"[secret omitted]"}',
        }),
      );
    } finally {
      await page.close();
    }
  },
  15_000,
);

test("clicks slotted light-DOM and shadow-DOM buttons inside custom web components while still blocking genuine shadow overlays", async () => {
  const page = await browser.newPage({
    viewport: { width: 800, height: 600 },
  });
  try {
    await page.setContent(`<!doctype html>
      <main>
        <custom-action-button id="btn-slotted" aria-label="Next step">
          <span id="slotted-label" role="button" tabindex="0">Next step</span>
        </custom-action-button>
        <custom-blocked-button id="btn-blocked" aria-label="Blocked action">
          <span id="blocked-label" role="button" tabindex="0">Blocked action</span>
        </custom-blocked-button>
        <custom-sibling-interactive id="btn-sibling" aria-label="Primary action">
          <span id="sibling-slotted-label" role="button" tabindex="0">Primary action</span>
        </custom-sibling-interactive>
      </main>
      <script>
        class CustomActionButton extends HTMLElement {
          constructor() {
            super();
            const shadow = this.attachShadow({ mode: "open" });
            shadow.innerHTML = \`
              <style>
                button { position: relative; padding: 12px 24px; font-size: 16px; }
                .ripple { position: absolute; inset: 0; }
              </style>
              <button id="inner-btn" type="button">
                <span class="ripple"></span>
                <slot></slot>
              </button>
            \`;
            shadow.getElementById("inner-btn").addEventListener("click", () => {
              document.body.dataset.clicks = String(Number(document.body.dataset.clicks || "0") + 1);
            });
          }
        }
        class CustomBlockedButton extends HTMLElement {
          constructor() {
            super();
            const shadow = this.attachShadow({ mode: "open" });
            shadow.innerHTML = \`
              <style>
                :host { display: inline-block; position: relative; }
                button { padding: 12px 24px; font-size: 16px; }
                .blocker { position: absolute; inset: 0; z-index: 10; background: rgba(0,0,0,0.5); }
              </style>
              <button id="blocked-inner" type="button"><slot></slot></button>
              <div class="blocker" aria-label="Shadow blocker"></div>
            \`;
          }
        }
        class CustomSiblingInteractive extends HTMLElement {
          constructor() {
            super();
            const shadow = this.attachShadow({ mode: "open" });
            shadow.innerHTML = \`
              <style>
                button { position: relative; padding: 12px 24px; font-size: 16px; }
                .nested-action { position: absolute; inset: 0; }
              </style>
              <button type="button">
                <slot></slot>
                <span class="nested-action" role="button" aria-label="Nested help"></span>
              </button>
            \`;
          }
        }
        customElements.define("custom-action-button", CustomActionButton);
        customElements.define("custom-blocked-button", CustomBlockedButton);
        customElements.define("custom-sibling-interactive", CustomSiblingInteractive);
      </script>`);

    // 1. Clicking the inner shadow <button> whose click point lands on the
    // slotted light-DOM label / decorative ripple succeeds.
    await clickPresent(page.locator("#btn-slotted >> #inner-btn"));
    expect(await page.locator("body").getAttribute("data-clicks")).toBe("1");

    // 2. Clicking the slotted light-DOM control whose point hits the shadow
    // host's <button><span class="ripple"></span><slot></slot></button> also succeeds.
    await clickPresent(page.locator("#slotted-label"));
    expect(await page.locator("body").getAttribute("data-clicks")).toBe("2");

    // 3. A genuine sibling overlay inside Shadow DOM still rejects both the
    // inner button and the slotted label as covered.
    await expect(
      clickPresent(page.locator("#btn-blocked >> #blocked-inner")),
    ).rejects.toThrow("Shadow blocker");
    await expect(clickPresent(page.locator("#blocked-label"))).rejects.toThrow(
      "Shadow blocker",
    );

    // 4. An interactive sibling nested inside the same shadow <button> wrapper
    // is rejected as covered for BOTH the slotted label and the outer shadow
    // <button>, without invoking the nested action; targeting the nested action
    // directly still works.
    await page.evaluate(() => {
      const sibling = document.getElementById("btn-sibling")!.shadowRoot!;
      sibling.querySelector(".nested-action")!.addEventListener("click", (e) => {
        e.stopPropagation();
        document.body.dataset.helpClicks = String(
          Number(document.body.dataset.helpClicks || "0") + 1,
        );
      });
      document.addEventListener("keydown", (e) => {
        if (e.key === "Escape") document.body.dataset.escaped = "yes";
      });
      document.body.addEventListener("click", (e) => {
        if (e.target === document.body) document.body.dataset.bgClick = "yes";
      });
    });
    await expect(
      clickPresent(page.locator("#sibling-slotted-label")),
    ).rejects.toThrow("Nested help");
    await expect(
      clickPresent(page.locator("#btn-sibling >> button")),
    ).rejects.toThrow("Nested help");
    expect(await page.locator("body").getAttribute("data-help-clicks")).toBeNull();
    expect(await page.locator("body").getAttribute("data-escaped")).toBeNull();
    expect(await page.locator("body").getAttribute("data-bg-click")).toBeNull();

    await clickPresent(page.locator("#btn-sibling >> .nested-action"));
    expect(await page.locator("body").getAttribute("data-help-clicks")).toBe("1");
  } finally {
    await page.close();
  }
});

test("hit-testing blocks light-DOM and nested-shadow interactive covers while preserving decorative icons and same-control hosts/labels", async () => {
  const page = await browser.newPage({
    viewport: { width: 900, height: 640 },
  });
  try {
    await page.setContent(`<!doctype html>
      <style>
        button, [role="button"], label {
          position: relative;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          min-width: 160px;
          min-height: 44px;
          margin: 8px;
        }
        .cover { position: absolute; inset: 0; z-index: 10; }
      </style>
      <main>
        <button id="icon-btn" type="button">
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M2 8h12" stroke="currentColor" stroke-width="2"></path>
          </svg>
          <icon-badge></icon-badge>
          <span>Submit with icon</span>
        </button>

        <host-button id="host-ok" role="button" tabindex="0"><span>Submit host</span></host-button>
        <host-blocked id="host-blocked" role="button" tabindex="0"><span>Blocked host</span></host-blocked>

        <button id="light-nested-labelled" type="button" aria-label="Primary submit">
          <span>Submit</span>
          <span class="cover" role="button" aria-label="Help info"><b>?</b></span>
        </button>

        <button id="light-nested-unnamed" type="button" aria-label="Primary submit">
          <span>Submit</span>
          <span class="cover" role="button">?</span>
        </button>

        <button id="shadow-nested-help" type="button">
          <span>Submit</span>
          <nested-help-btn class="cover"></nested-help-btn>
        </button>

        <label id="label-own"><input id="agree-box" type="checkbox"><span>Agree</span></label>
        <label id="label-link">
          <input id="terms-box" type="checkbox">
          <a class="cover" href="#terms" aria-label="Terms link">Terms</a>
        </label>
      </main>
      <script>
        const bump = (key) => {
          document.body.dataset[key] = String(Number(document.body.dataset[key] || "0") + 1);
        };
        class IconBadge extends HTMLElement {
          constructor() {
            super();
            const shadow = this.attachShadow({ mode: "open" });
            shadow.innerHTML = '<svg width="16" height="16"><circle cx="8" cy="8" r="6"></circle></svg>';
          }
        }
        class HostButton extends HTMLElement {
          constructor() {
            super();
            const shadow = this.attachShadow({ mode: "open" });
            shadow.innerHTML = \`
              <style>button{position:relative;min-width:160px;min-height:44px}.ripple{position:absolute;inset:0;z-index:5}</style>
              <button type="button"><span class="ripple"></span><slot></slot></button>
            \`;
            shadow.querySelector("button").addEventListener("click", () => bump("hostOk"));
          }
        }
        class HostBlocked extends HTMLElement {
          constructor() {
            super();
            const shadow = this.attachShadow({ mode: "open" });
            shadow.innerHTML = \`
              <style>:host{position:relative;display:inline-block}button{min-width:160px;min-height:44px}aside{position:absolute;inset:0;z-index:10;background:white}</style>
              <button type="button"><slot></slot></button>
              <aside aria-label="Host blocker">Unavailable</aside>
            \`;
            shadow.querySelector("button").addEventListener("click", () => bump("hostBlocked"));
          }
        }
        class NestedHelpBtn extends HTMLElement {
          constructor() {
            super();
            const shadow = this.attachShadow({ mode: "open" });
            shadow.innerHTML = \`
              <style>button{width:100%;height:100%}</style>
              <button type="button" aria-label="Shadow Help">?</button>
            \`;
            shadow.querySelector("button").addEventListener("click", (e) => {
              e.stopPropagation();
              bump("wrongClicks");
            });
          }
        }
        customElements.define("icon-badge", IconBadge);
        customElements.define("host-button", HostButton);
        customElements.define("host-blocked", HostBlocked);
        customElements.define("nested-help-btn", NestedHelpBtn);

        document.getElementById("icon-btn").addEventListener("click", () => bump("iconClicks"));
        for (const el of document.querySelectorAll("#light-nested-labelled .cover, #light-nested-unnamed .cover, #label-link a")) {
          el.addEventListener("click", (e) => {
            e.preventDefault();
            e.stopPropagation();
            bump("wrongClicks");
          });
        }
      </script>`);

    // Decorative inline SVG + shadow-DOM icon component inside <button> succeed.
    await clickPresent(page.locator("#icon-btn"));
    expect(await page.locator("body").getAttribute("data-icon-clicks")).toBe("1");

    // Custom host button whose sole shadow button wraps <slot> succeeds;
    // shadow host whose inner button is covered by a shadow overlay rejects.
    await clickPresent(page.locator("#host-ok"));
    expect(await page.locator("body").getAttribute("data-host-ok")).toBe("1");
    await expect(clickPresent(page.locator("#host-blocked"))).rejects.toThrow(
      '"Host blocker"',
    );
    expect(await page.locator("body").getAttribute("data-host-blocked")).toBeNull();

    // Light-DOM nested interactive control (with decorative <b> inside) rejects
    // with the nested control's aria-label, not the outer button's label.
    await expect(
      clickPresent(page.locator("#light-nested-labelled")),
    ).rejects.toThrow('"Help info"');

    // Unnamed nested interactive control does not falsely blame outer button's label.
    const unnamedError = await clickPresent(
      page.locator("#light-nested-unnamed"),
    ).catch((err: unknown) => String(err));
    expect(unnamedError).toContain("<span>");
    expect(unnamedError).not.toContain("Primary submit");

    // Nested custom-element shadow button covering outer <button> rejects cleanly.
    await expect(
      clickPresent(page.locator("#shadow-nested-help")),
    ).rejects.toThrow('"Shadow Help"');

    // <label> wrapping its own <input> succeeds; <label> covered by <a> rejects.
    await clickPresent(page.locator("#label-own"));
    expect(await page.locator("#agree-box").isChecked()).toBe(true);
    await expect(clickPresent(page.locator("#label-link"))).rejects.toThrow(
      '"Terms link"',
    );

    // Zero unrelated/wrong clicks occurred across every rejected case.
    expect(await page.locator("body").getAttribute("data-wrong-clicks")).toBeNull();
  } finally {
    await page.close();
  }
});

test("checkAction matches clickPresent on slotted, shadow-overlay, and nested-interactive controls", async () => {
  const page = await browser.newPage({
    viewport: { width: 800, height: 600 },
  });
  try {
    await page.setContent(`<!doctype html>
      <main>
        <ok-widget><span role="button" tabindex="0">Ready Submit</span></ok-widget>
        <help-widget><span role="button" tabindex="0">Covered Submit</span></help-widget>
      </main>
      <script>
        const okRoot = document.querySelector("ok-widget").attachShadow({ mode: "open" });
        okRoot.innerHTML = '<style>button{position:relative;min-width:140px;min-height:42px}.r{position:absolute;inset:0;z-index:5}</style><button type="button"><span class="r"></span><slot></slot></button>';
        const helpRoot = document.querySelector("help-widget").attachShadow({ mode: "open" });
        helpRoot.innerHTML = '<style>button{position:relative;min-width:140px;min-height:42px}.r{position:absolute;inset:0;z-index:5}</style><button type="button"><slot></slot><span class="r" role="button" aria-label="Help">?</span></button>';
      </script>`);

    const mechanics = createPlaywrightApplyPageMechanics(page);
    const raw = await mechanics.readPage();
    const readyActions = raw.actions.filter((a) =>
      a.label.includes("Ready Submit"),
    );
    const coveredActions = raw.actions.filter((a) =>
      a.label.includes("Covered Submit"),
    );
    expect(readyActions.length).toBeGreaterThanOrEqual(2);
    expect(coveredActions.length).toBeGreaterThanOrEqual(2);

    for (const action of readyActions) {
      await expect(
        mechanics.checkAction!(action.ref ?? `a${action.index}`),
      ).resolves.toMatchObject({ ok: true });
    }
    for (const action of coveredActions) {
      const checked = await mechanics.checkAction!(
        action.ref ?? `a${action.index}`,
      );
      expect(checked.ok).toBe(false);
      if (!checked.ok) expect(checked.error).toContain("Help");
    }
  } finally {
    await page.close();
  }
});

test("final submit proves exact local server acceptance, replay protection, stale detection, and zero wrong-action clicks", async () => {
  const accepted: string[] = [];
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (req.method === "POST" && url.pathname === "/apply") {
      const key = url.searchParams.get("case") ?? "";
      accepted.push(key);
      res.writeHead(201, { "content-type": "text/plain" });
      res.end(`Received:${key}`);
      return;
    }
    res.writeHead(200, { "content-type": "text/html" });
    res.end("<!doctype html><body>Fixture</body>");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const localOrigin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const page = await browser.newPage({
    viewport: { width: 900, height: 600 },
  });
  try {
    // 1. Nested Help button covering outer shadow Submit button -> action_error,
    // zero wrong clicks, zero POSTs, and replay returns stale_control.
    await page.goto(`${localOrigin}/form?case=nested-cover`);
    await page.setContent(
      '<action-widget><span role="button">Submit</span></action-widget><div role="status"></div>',
    );
    await page.evaluate(() => {
      const root = document
        .querySelector("action-widget")!
        .attachShadow({ mode: "open" });
      root.innerHTML =
        '<style>button{position:relative;min-width:160px;min-height:44px}.cover{position:absolute;inset:0;z-index:10}</style><button type="button"><slot></slot><span class="cover" role="button" aria-label="Help">?</span></button>';
      root
        .querySelector('[aria-label="Help"]')!
        .addEventListener("click", (ev) => {
          ev.stopPropagation();
          document.body.dataset.wrongAction = "true";
        });
      root.querySelector("button")!.addEventListener("click", () => {
        void fetch("/apply?case=nested-cover", { method: "POST" })
          .then((res) => res.text())
          .then((text) => {
            document.querySelector("[role=status]")!.textContent = text;
          });
      });
    });
    const mechanics = createPlaywrightApplyPageMechanics(page);
    const coveredRaw = await mechanics.readPage();
    const outerSubmit = coveredRaw.actions.find((a) =>
      a.label.includes("Submit ?"),
    )!;
    const outerRef = outerSubmit.ref ?? `a${outerSubmit.index}`;
    const coveredObs = await observeApplicationForm(page, {
      finalActionTargets: [{ ref: outerRef, label: outerSubmit.label }],
    });
    const coveredInput = {
      expectedObservation: coveredObs.identity,
      expectedControl: coveredObs.controls[0]!.identity,
      expectedPageOrigin: localOrigin,
      allowedOrigins: [localOrigin],
      veto: () => true,
      callId: "nested-cover-call",
    };
    const coveredPress = await executeExactlyOneFinalAction(page, coveredInput);
    const coveredReplay = await executeExactlyOneFinalAction(page, coveredInput);
    expect(coveredPress.outcome).toBe("outcome_uncertain");
    expect(coveredPress.reason).toBe("action_error");
    expect(coveredPress.facts.actionCompleted).toBe(false);
    if (coveredPress.outcome === "outcome_uncertain") {
      expect(coveredPress.siteMessage).toContain('"Help"');
    }
    expect(coveredReplay.reason).toBe("stale_control");
    expect(await page.locator("body").getAttribute("data-wrong-action")).toBeNull();
    expect(accepted).toEqual([]);

    // 2. Stale control (replaced before execution) returns stale_control with 0 POSTs.
    await page.goto(`${localOrigin}/form?case=stale`);
    await page.setContent('<button id="sub" type="button">Submit</button>');
    const staleRaw = await mechanics.readPage();
    const staleAction = staleRaw.actions.find((a) => a.label === "Submit")!;
    const staleRef = staleAction.ref ?? `a${staleAction.index}`;
    const staleObs = await observeApplicationForm(page, {
      finalActionTargets: [{ ref: staleRef, label: staleAction.label }],
    });
    await page.evaluate(() => {
      document.getElementById("sub")?.remove();
      const replacement = document.createElement("button");
      replacement.type = "button";
      replacement.textContent = "Submit";
      replacement.addEventListener("click", () => {
        void fetch("/apply?case=stale", { method: "POST" });
      });
      document.body.append(replacement);
    });
    const staleResult = await executeExactlyOneFinalAction(page, {
      expectedObservation: staleObs.identity,
      expectedControl: staleObs.controls[0]!.identity,
      expectedPageOrigin: localOrigin,
      allowedOrigins: [localOrigin],
      veto: () => true,
      callId: "stale-call",
    });
    expect(staleResult.outcome).toBe("not_submitted");
    expect(staleResult.reason).toBe("stale_control");
    expect(accepted).toEqual([]);

    // 3. Legitimate slotted control submits exactly once and rejects replay.
    await page.goto(`${localOrigin}/form?case=ok-slotted`);
    await page.setContent(
      '<action-widget><span role="button" tabindex="0">Submit</span></action-widget><div role="status"></div>',
    );
    await page.evaluate(() => {
      const root = document
        .querySelector("action-widget")!
        .attachShadow({ mode: "open" });
      root.innerHTML =
        '<style>button{position:relative;min-width:160px;min-height:44px}.ripple{position:absolute;inset:0;z-index:5}</style><button type="button"><span class="ripple"></span><slot></slot></button>';
      root.querySelector("button")!.addEventListener("click", () => {
        void fetch("/apply?case=ok-slotted", { method: "POST" })
          .then((res) => res.text())
          .then((text) => {
            document.querySelector("[role=status]")!.textContent = text;
          });
      });
    });
    const okRaw = await mechanics.readPage();
    const okAction = okRaw.actions.find((a) => a.label === "Submit")!;
    const okRef = okAction.ref ?? `a${okAction.index}`;
    const okObs = await observeApplicationForm(page, {
      finalActionTargets: [{ ref: okRef, label: okAction.label }],
    });
    const okInput = {
      expectedObservation: okObs.identity,
      expectedControl: okObs.controls[0]!.identity,
      expectedPageOrigin: localOrigin,
      allowedOrigins: [localOrigin],
      veto: () => true,
      callId: "ok-slotted-call",
    };
    const okPress = await executeExactlyOneFinalAction(page, okInput);
    const okReplay = await executeExactlyOneFinalAction(page, okInput);
    expect(okPress.outcome).toBe("outcome_uncertain");
    expect(okPress.reason).toBe("action_issued");
    expect(okPress.facts.actionCompleted).toBe(true);
    expect(okReplay.reason).toBe("stale_control");
    await expect
      .poll(() => page.getByRole("status").innerText())
      .toBe("Received:ok-slotted");
    expect(accepted).toEqual(["ok-slotted"]);
  } finally {
    await page.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("hit-testing and checkAction handle slotted text nodes, composite controls, associated labels, and wrappers while blocking separate actions and overlays", async () => {
  const page = await browser.newPage({
    viewport: { width: 1000, height: 800 },
  });
  try {
    await page.setContent(`<!doctype html>
      <style>
        .box { position: relative; display: inline-flex; align-items: center; justify-content: center; min-width: 160px; min-height: 44px; margin: 8px; }
        .cover { position: absolute; inset: 0; z-index: 10; }
      </style>
      <main>
        <text-slot-submit id="text-slot-host">Submit text</text-slot-submit>
        <nested-text-submit id="nested-text-host">Nested submit</nested-text-submit>
        <text-overlay-host id="text-overlay-host">Overlay text</text-overlay-host>

        <plain-slot-face id="plain-slot-face">
          <span id="face-span" role="button" tabindex="0">Slot face</span>
        </plain-slot-face>
        <slot-secondary-action id="slot-secondary">
          <span class="cover" role="button" aria-label="Slotted Help">?</span>
        </slot-secondary-action>

        <div id="combo-ok" class="box" role="combobox" aria-haspopup="listbox" aria-expanded="false">
          <input id="combo-search" type="search" style="width:140px;height:36px" placeholder="Search">
        </div>
        <div id="combo-covered" class="box" role="combobox" aria-haspopup="listbox" aria-expanded="false">
          <input id="combo-covered-search" type="search" style="width:140px;height:36px" placeholder="Search">
          <button id="combo-clear" class="cover" type="button" aria-label="Clear selection">×</button>
        </div>

        <div id="toggle-ok" class="box" role="checkbox" aria-checked="false" tabindex="0">
          <input id="toggle-input" type="checkbox" style="width:140px;height:36px">
        </div>
        <div id="toggle-covered" class="box" role="checkbox" aria-checked="false" tabindex="0">
          <input id="toggle-covered-input" type="checkbox">
          <a id="toggle-terms" class="cover" href="#terms" aria-label="Terms link">Terms</a>
        </div>

        <div class="box">
          <input id="floating-input" type="text" style="width:160px;height:40px">
          <label id="floating-label" for="floating-input" class="cover">Email</label>
        </div>
        <div class="box">
          <input id="wrong-label-input" type="text" style="width:160px;height:40px">
          <label id="unrelated-label" for="floating-input" class="cover" aria-label="Other field label">Other</label>
        </div>
        <div class="box">
          <input id="label-link-input" type="checkbox" style="width:160px;height:40px">
          <label for="label-link-input" class="cover">
            <a id="label-inner-link" class="cover" href="#policy" aria-label="Policy link">Policy</a>
          </label>
        </div>

        <div id="wrapper-ok" class="box" role="button" tabindex="0">
          <button id="wrapper-inner-btn" type="button" style="width:160px;height:44px">Wrapped submit</button>
        </div>
        <div id="wrapper-conflict" class="box" role="button" tabindex="0" aria-label="Primary submit">
          <span>Submit</span>
          <span class="cover" role="button" aria-label="Wrapper Help">?</span>
        </div>
      </main>
      <script>
        const bump = (key) => {
          document.body.dataset[key] = String(Number(document.body.dataset[key] || "0") + 1);
        };
        class TextSlotSubmit extends HTMLElement {
          constructor() {
            super();
            const root = this.attachShadow({ mode: "open" });
            root.innerHTML = '<style>button{min-width:160px;min-height:44px}</style><button id="inner" type="button"><slot></slot></button>';
            root.getElementById("inner").addEventListener("click", () => bump("textSlot"));
          }
        }
        class NestedTextInner extends HTMLElement {
          constructor() {
            super();
            const root = this.attachShadow({ mode: "open" });
            root.innerHTML = '<style>button{min-width:160px;min-height:44px}</style><button id="inner" type="button"><slot></slot></button>';
            root.getElementById("inner").addEventListener("click", () => bump("nestedText"));
          }
        }
        class NestedTextSubmit extends HTMLElement {
          constructor() {
            super();
            const root = this.attachShadow({ mode: "open" });
            root.innerHTML = '<nested-text-inner><slot></slot></nested-text-inner>';
          }
        }
        class TextOverlayHost extends HTMLElement {
          constructor() {
            super();
            const root = this.attachShadow({ mode: "open" });
            root.innerHTML = '<style>:host{position:relative;display:inline-block}button{min-width:160px;min-height:44px}aside{position:absolute;inset:0;z-index:10;background:white;display:flex;align-items:center;justify-content:center}</style><button id="inner" type="button">Blocked submit</button><aside><slot></slot></aside>';
            root.getElementById("inner").addEventListener("click", () => bump("wrongClicks"));
          }
        }
        class PlainSlotFace extends HTMLElement {
          constructor() {
            super();
            const root = this.attachShadow({ mode: "open" });
            root.innerHTML = '<style>button{position:relative;min-width:160px;min-height:44px}.ripple{position:absolute;inset:0;pointer-events:none}</style><button id="inner" type="button"><span class="ripple"></span><slot></slot></button>';
            root.getElementById("inner").addEventListener("click", () => bump("slotFace"));
          }
        }
        class SlotSecondaryAction extends HTMLElement {
          constructor() {
            super();
            const root = this.attachShadow({ mode: "open" });
            root.innerHTML = '<style>button{position:relative;min-width:160px;min-height:44px}</style><button id="inner" type="button">Main action <slot></slot></button>';
            root.getElementById("inner").addEventListener("click", () => bump("wrongClicks"));
          }
        }
        customElements.define("text-slot-submit", TextSlotSubmit);
        customElements.define("nested-text-inner", NestedTextInner);
        customElements.define("nested-text-submit", NestedTextSubmit);
        customElements.define("text-overlay-host", TextOverlayHost);
        customElements.define("plain-slot-face", PlainSlotFace);
        customElements.define("slot-secondary-action", SlotSecondaryAction);

        document.getElementById("combo-ok").addEventListener("click", () => bump("comboOk"));
        document.getElementById("toggle-ok").addEventListener("click", () => {
          const el = document.getElementById("toggle-ok");
          const next = el.getAttribute("aria-checked") !== "true";
          el.setAttribute("aria-checked", String(next));
          document.getElementById("toggle-input").checked = next;
        });
        document.getElementById("floating-input").addEventListener("click", () => bump("floatingOk"));
        document.getElementById("wrapper-inner-btn").addEventListener("click", () => bump("wrapperOk"));

        for (const el of document.querySelectorAll("#slot-secondary span, #combo-clear, #toggle-terms, #label-inner-link, #wrapper-conflict .cover")) {
          el.addEventListener("click", (e) => {
            e.preventDefault();
            e.stopPropagation();
            bump("wrongClicks");
          });
        }
      </script>`);

    const mechanics = createPlaywrightApplyPageMechanics(page);
    const raw = await mechanics.readPage();

    // 1. Slotted bare text node (single + nested shadow host) succeeds in both checkAction and clickPresent.
    const textAction = raw.actions.find((a) => a.label === "Submit text")!;
    const nestedAction = raw.actions.find((a) => a.label === "Nested submit")!;
    expect(textAction).toBeTruthy();
    expect(nestedAction).toBeTruthy();
    await expect(
      mechanics.checkAction!(textAction.ref ?? `a${textAction.index}`),
    ).resolves.toMatchObject({ ok: true });
    await expect(
      mechanics.checkAction!(nestedAction.ref ?? `a${nestedAction.index}`),
    ).resolves.toMatchObject({ ok: true });
    await clickPresent(page.locator("#text-slot-host >> #inner"));
    await clickPresent(
      page.locator("#nested-text-host >> nested-text-inner >> #inner"),
    );
    expect(await page.locator("body").getAttribute("data-text-slot")).toBe("1");
    expect(await page.locator("body").getAttribute("data-nested-text")).toBe("1");

    // 2. Shadow overlay containing slotted text still blocks the inner button.
    const blockedTextAction = raw.actions.find(
      (a) => a.label === "Blocked submit",
    )!;
    expect(blockedTextAction).toBeTruthy();
    const blockedTextCheck = await mechanics.checkAction!(
      blockedTextAction.ref ?? `a${blockedTextAction.index}`,
    );
    expect(blockedTextCheck.ok).toBe(false);
    await expect(
      clickPresent(page.locator("#text-overlay-host >> #inner")),
    ).rejects.toThrow("<aside>");

    // 3. Sole slotted interactive face with pointer-events:none ripple succeeds,
    // while a slotted secondary action inside a button with own text rejects.
    await clickPresent(page.locator("#plain-slot-face >> #inner"));
    await clickPresent(page.locator("#face-span"));
    expect(await page.locator("body").getAttribute("data-slot-face")).toBe("2");
    await expect(
      clickPresent(page.locator("#slot-secondary >> #inner")),
    ).rejects.toThrow('"Slotted Help"');

    // 4. Composite combobox allows hitting its own search input, rejects separate Clear button.
    await clickPresent(page.locator("#combo-ok"));
    expect(await page.locator("body").getAttribute("data-combo-ok")).toBe("1");
    await expect(clickPresent(page.locator("#combo-covered"))).rejects.toThrow(
      '"Clear selection"',
    );

    // 5. Composite toggle container allows its own checkbox input, rejects covering link.
    await setPresentToggle(page.locator("#toggle-ok"), true);
    expect(await page.locator("#toggle-ok").getAttribute("aria-checked")).toBe(
      "true",
    );
    await expect(clickPresent(page.locator("#toggle-covered"))).rejects.toThrow(
      '"Terms link"',
    );

    // 6. Associated <label> covering its own <input> succeeds; unrelated <label> and link inside <label> reject.
    await clickPresent(page.locator("#floating-input"));
    expect(await page.locator("body").getAttribute("data-floating-ok")).toBe("1");
    await expect(
      clickPresent(page.locator("#wrong-label-input")),
    ).rejects.toThrow('"Other field label"');
    await expect(
      clickPresent(page.locator("#label-link-input")),
    ).rejects.toThrow('"Policy link"');

    // 7. Non-native wrapper around sole button succeeds; wrapper with separate covering action rejects.
    await clickPresent(page.locator("#wrapper-ok"));
    expect(await page.locator("body").getAttribute("data-wrapper-ok")).toBe("1");
    await expect(
      clickPresent(page.locator("#wrapper-conflict")),
    ).rejects.toThrow('"Wrapper Help"');

    expect(await page.locator("body").getAttribute("data-wrong-clicks")).toBeNull();
  } finally {
    await page.close();
  }
});
