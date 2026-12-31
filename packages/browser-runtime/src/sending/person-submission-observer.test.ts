import { JSDOM, VirtualConsole } from "jsdom";
import { describe, expect, it } from "vitest";
import { personSubmissionObserverSource } from "./person-submission-observer";

const BOUND = "nestor-bound-press:";
const UNBOUND = "nestor-unbound-press";

/**
 * Runs the observer source exactly as the built-in browser injects it. JSDOM
 * cannot mark a test event trusted, so document listeners see a trusted view
 * of events dispatched through `press`; the page's own listeners see the real
 * event, as they would in the browser.
 */
function mount(html: string, options: { prepared?: boolean } = {}) {
  const notices: string[] = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on("debug", (message: unknown) =>
    notices.push(String(message)),
  );
  const dom = new JSDOM(`<!doctype html><body>${html}</body>`, {
    url: "https://jobs.employer.test/apply",
    runScripts: "outside-only",
    virtualConsole,
  });
  const { window } = dom;
  let trusted = false;
  const document = window.document;
  const add = document.addEventListener.bind(document);
  document.addEventListener = ((
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    capture?: boolean | AddEventListenerOptions,
  ) => {
    if (!listener) return;
    if (typeof listener !== "function") return add(type, listener, capture);
    return add(
      type,
      (event: Event) =>
        listener.call(
          document,
          trusted
            ? new Proxy(event, {
                get(target, property): unknown {
                  if (property === "isTrusted") return true;
                  const value: unknown = Reflect.get(target, property, target);
                  return typeof value === "function"
                    ? (value as (...args: unknown[]) => unknown).bind(target)
                    : value;
                },
              })
            : event,
        ),
      capture,
    );
  }) as typeof document.addEventListener;
  if (options.prepared !== false)
    (
      window as unknown as Record<string, unknown>
    ).__nestorNativePreparedApplication = true;
  window.eval(
    personSubmissionObserverSource({ unbound: UNBOUND, bound: BOUND }),
  );
  const press = (selector: string, asPerson = true) => {
    const target = document.querySelector(selector);
    if (!target) throw new Error(`Missing test element ${selector}`);
    trusted = asPerson;
    try {
      target.dispatchEvent(
        new window.MouseEvent("click", {
          bubbles: true,
          cancelable: true,
          composed: true,
        }),
      );
    } finally {
      trusted = false;
    }
  };
  const presses = () => notices.filter((notice) => notice.startsWith(BOUND));
  const settle = () =>
    new Promise<void>((resolve) => window.setTimeout(resolve, 5));
  return { window, document, press, presses, notices, settle };
}

describe("built-in person submission observer", () => {
  it.each([
    ["German", "vorname", "Bewerbung absenden"],
    ["German", "nachname", "Jetzt bewerben"],
    ["Albanian", "emri", "Apliko"],
    ["Albanian", "mbiemri", "Dërgo aplikimin"],
    ["French", "prenom", "Envoyer ma candidature"],
    ["French", "nom", "Postuler"],
    ["Spanish", "nombre", "Enviar solicitud"],
    ["Portuguese", "nombre", "Enviar candidatura"],
    ["Italian", "cognome", "Invia candidatura"],
    ["Dutch", "voornaam", "Sollicitatie versturen"],
    ["English", "first_name", "Submit application"],
  ])(
    "records a %s final press (%s, %s) like the Chrome Companion",
    (_language, field, label) => {
      const page = mount(`
        <div role="form">
          <input name="${field}" value="Ebrar">
          <button id="send" type="button">${label}</button>
        </div>
      `);
      page.press("#send");
      expect(page.presses()).toHaveLength(1);
      expect(page.presses()[0]).toContain('"confirmationBefore"');
    },
  );

  it("records a native submit control whose label is not a known send word", () => {
    const page = mount(`
      <form id="a" method="post">
        <input name="full_name" value="Ebrar">
        <button id="custom" type="submit">Kandidatur einreichen</button>
      </form>
      <form id="b" method="post">
        <input name="full_name" value="Ebrar">
        <input id="plain" type="submit">
      </form>
    `);
    for (const form of page.document.querySelectorAll("form"))
      form.addEventListener("submit", (event) => event.preventDefault());
    page.press("#custom");
    expect(page.presses()).toHaveLength(1);
    page.press("#plain");
    expect(page.presses()).toHaveLength(2);
  });

  it.each([
    "Review",
    "Preview",
    "Review application",
    "Prüfen",
    "Pruefen",
    "Vérifier",
    "Revisar",
    "Rivedi",
    "Controleren",
    "Shqyrto",
    "Next",
    "Weiter",
    "Vazhdo",
  ])("never records a step press %s on a native type=submit", async (label) => {
    const page = mount(`
        <form method="post">
          <input name="full_name" value="Ebrar">
          <input type="file" name="resume">
          <button id="step" type="submit">${label}</button>
          <input id="step-input" type="submit" value="${label}">
        </form>
      `);
    page.document
      .querySelector("form")!
      .addEventListener("submit", (event) => event.preventDefault());
    page.press("#step");
    page.press("#step-input");
    await page.settle();
    expect(page.presses()).toHaveLength(0);
  });

  it("does not record a native submit the browser's own validation blocks", async () => {
    const page = mount(`
      <form method="post">
        <input name="full_name" value="Ebrar">
        <input id="email" name="email" type="email" required value="">
        <button id="send" type="submit">Bewerbung absenden</button>
      </form>
    `);
    const form = page.document.querySelector("form")!;
    form.addEventListener("submit", (event) => event.preventDefault());
    const invalid: string[] = [];
    page.document
      .querySelector("#email")!
      .addEventListener("invalid", () => invalid.push("invalid"));
    page.press("#send");
    await page.settle();
    expect(page.presses()).toHaveLength(0);
    // Only the browser's own refused submission fired invalid; the observer never does.
    expect(invalid).toEqual(["invalid"]);

    page.document.querySelector<HTMLInputElement>("#email")!.value =
      "ebrar@example.test";
    page.press("#send");
    await page.settle();
    // The click and the submit event it caused are one press.
    expect(page.presses()).toHaveLength(1);
    expect(invalid).toEqual(["invalid"]);
  });

  it("records a press on an invalid form whose own click handler sends by script", async () => {
    const page = mount(`
      <form method="get" action="/embed/job_app">
        <input id="first_name" aria-label="First Name" value="Ebrar">
        <fieldset>
          <input type="checkbox" name="q[]" required>
          <input type="checkbox" name="q[]" required checked>
        </fieldset>
        <button id="send" type="submit">Submit application</button>
      </form>
    `);
    page.document
      .querySelector("#send")!
      .addEventListener("click", (event) => event.preventDefault());
    page.press("#send");
    expect(page.presses()).toHaveLength(0);
    await page.settle();
    expect(page.presses()).toHaveLength(1);
  });

  it("ignores untrusted script clicks", () => {
    const page = mount(`
      <div role="form">
        <input name="first_name" value="Ebrar">
        <button id="send" type="button">Apliko</button>
      </div>
    `);
    page.press("#send", false);
    expect(page.presses()).toHaveLength(0);
  });

  it("on a page that is not a prepared application, only gives the recording hint", () => {
    const page = mount(
      `<div role="form">
        <input name="vorname" value="Ebrar">
        <button id="german" type="button">Bewerbung absenden</button>
        <button id="send" type="button">Submit application</button>
      </div>`,
      { prepared: false },
    );
    page.press("#german");
    expect(page.notices).toEqual([]);
    page.press("#send");
    expect(page.notices).toEqual([UNBOUND]);
    expect(page.presses()).toHaveLength(0);
  });
});
