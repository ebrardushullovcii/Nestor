import type { ApplyRawPageHands } from "@nestor/contracts";
import { chromium, type Page } from "playwright";
import { expect, test, vi } from "vitest";
import {
  closeTaskAuxiliaryTabs,
  withTaskPageTabs,
} from "./task-page-tabs";

test.each([
  [
    "https://accounts.google.com/v3/signin/accountchooser?continue=fixture",
    "google_accounts_redirect",
  ],
  ["https://example.test/unavailable", "unknown"],
])("reports the Gmail probe landing at %s", async (url, status) => {
  const context = {
    pages: () => [],
    cookies: () => Promise.resolve([{ name: "fixture" }]),
    newPage: () => Promise.resolve(probe),
  };
  const probe = {
    context: () => context,
    goto: vi.fn().mockResolvedValue(undefined),
    url: () => url,
    close: vi.fn().mockResolvedValue(undefined),
  };
  const primary = { context: () => context } as unknown as Page;
  const hands = withTaskPageTabs(primary, () => ({}) as ApplyRawPageHands);

  expect(await hands.readMailboxSession?.()).toEqual({ status });
  expect(probe.goto).toHaveBeenCalledWith(
    "https://mail.google.com/mail/u/0/",
    expect.any(Object),
  );
  expect(probe.close).toHaveBeenCalledOnce();
});

test("reads a visible provider account control in the form's browser context", async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext();
    const primary = await context.newPage();
    const url = "https://www.linkedin.com/feed/";
    const provider = "LinkedIn";
    const hands = withTaskPageTabs(primary, () => ({}) as ApplyRawPageHands);
    const accountMenu = '<button class="global-nav__me">Me</button>';
    let pageBody = accountMenu;
    const respond = vi.fn(() => pageBody);
    await context.route("**/*", (route) =>
      route.request().url() === url
        ? route.fulfill({
            contentType: "text/html",
            body: respond(),
            ...(respond.mock.calls.length === 1
              ? {
                  headers: { "Set-Cookie": "li_at=verified; Path=/; Secure" },
                }
              : {}),
          })
        : route.abort(),
    );
    const read = () => hands.readProviderSessions!();

    expect(await read()).toEqual([{ provider, status: "unknown" }]);
    expect(respond).not.toHaveBeenCalled();

    // The account control is the evidence of sign-in after cookie rotation.
    await context.addCookies([
      { url, name: "li_at", value: "initial" },
      { url, name: "lidc", value: "initial" },
    ]);
    expect(await read()).toEqual([{ provider, status: "signed_in" }]);
    expect(await context.cookies(url)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "li_at", value: "verified" }),
      ]),
    );
    expect(context.pages()).toEqual([primary]);

    pageBody = '<button class="global-nav__me" hidden>Me</button>';
    const anotherForm = await context.newPage();
    const otherHands = withTaskPageTabs(
      anotherForm,
      () => ({}) as ApplyRawPageHands,
    );
    await context.addCookies([{ url, name: "lidc", value: "rotated" }]);
    expect(await otherHands.readProviderSessions!()).toEqual([
      { provider, status: "signed_in" },
    ]);
    expect(respond).toHaveBeenCalledOnce();

    await context.addCookies([{ url, name: "li_at", value: "changed" }]);
    expect(await read()).toEqual([{ provider, status: "unknown" }]);
    expect(respond).toHaveBeenCalledTimes(2);
    expect(context.pages()).toEqual([primary, anotherForm]);

    pageBody = accountMenu;
    const existing = await context.newPage();
    await existing.goto(url);
    respond.mockClear();
    expect(await read()).toEqual([{ provider, status: "signed_in" }]);
    expect(respond).not.toHaveBeenCalled();
    await existing.locator(".global-nav__me").evaluate((node) => node.remove());
    expect(await read()).toEqual([{ provider, status: "unknown" }]);
    expect(respond).not.toHaveBeenCalled();
    expect(context.pages()).toEqual([primary, anotherForm, existing]);
  } finally {
    await browser.close();
  }
});

test("caches a logged-out LinkedIn probe through tracking rotation until an auth cookie appears", async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext();
    const primary = await context.newPage();
    const url = "https://www.linkedin.com/feed/";
    const hands = withTaskPageTabs(primary, () => ({}) as ApplyRawPageHands);
    let body = "<h1>Sign in</h1>";
    const respond = vi.fn(() => body);
    await context.route(url, (route) =>
      route.fulfill({ contentType: "text/html", body: respond() }),
    );
    await context.addCookies([{ url, name: "bcookie", value: "anonymous" }]);
    const read = () => hands.readProviderSessions!();
    const unknown = [{ provider: "LinkedIn", status: "unknown" }];
    expect(await read()).toEqual(unknown);
    expect(await read()).toEqual(unknown);
    await context.addCookies([{ url, name: "bcookie", value: "rotated" }]);
    expect(await read()).toEqual(unknown);
    expect(respond).toHaveBeenCalledOnce();

    body = '<button class="global-nav__me">Me</button>';
    await context.addCookies([{ url, name: "li_at", value: "signed-in" }]);
    expect(await read()).toEqual([
      { provider: "LinkedIn", status: "signed_in" },
    ]);
    expect(respond).toHaveBeenCalledTimes(2);
    expect(context.pages()).toEqual([primary]);
  } finally {
    await browser.close();
  }
});

test("coalesces concurrent LinkedIn probes and closes only the probe tab", async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext();
    const url = "https://www.linkedin.com/feed/";
    await context.addCookies([{ url, name: "li_at", value: "fixture" }]);
    const forms = await Promise.all([context.newPage(), context.newPage()]);
    const hands = forms.map((form) =>
      withTaskPageTabs(form, () => ({}) as ApplyRawPageHands),
    );
    const respond = vi.fn(() => '<button class="global-nav__me">Me</button>');
    await context.route(url, (route) =>
      route.fulfill({ contentType: "text/html", body: respond() }),
    );
    const expected = [{ provider: "LinkedIn", status: "signed_in" }];
    expect(
      await Promise.all(hands.map((hand) => hand.readProviderSessions!())),
    ).toEqual([expected, expected]);
    expect(respond).toHaveBeenCalledOnce();
    expect(new Set(context.pages())).toEqual(new Set(forms));
  } finally {
    await browser.close();
  }
});

function createGmailProbeHarness(
  initialCookies: {
    name: string;
    value?: string;
    domain?: string;
    path?: string;
  }[],
) {
  let cookies = [...initialCookies];
  let probeHandler: (probeNumber: number) => {
    url: string;
    email?: string | null;
    onGoto?: () => void;
    throwOnGoto?: Error;
    holdUntil?: Promise<void>;
  } = () => ({
    url: "https://mail.google.com/mail/u/0/",
    email: "person@gmail.com",
  });
  let probeCount = 0;
  const newPage = vi.fn(() => {
    const probeNumber = ++probeCount;
    const spec = probeHandler(probeNumber);
    const probe = {
      context: () => context,
      goto: vi.fn(async () => {
        if (spec.holdUntil) await spec.holdUntil;
        if (spec.throwOnGoto) throw spec.throwOnGoto;
        spec.onGoto?.();
      }),
      url: () => spec.url,
      locator: () => ({
        first: () => ({
          waitFor: vi.fn().mockResolvedValue(undefined),
        }),
      }),
      evaluate: vi.fn().mockResolvedValue(spec.email ?? null),
      close: vi.fn().mockResolvedValue(undefined),
    };
    return Promise.resolve(probe);
  });
  const context = {
    pages: vi.fn((): Pick<Page, "url">[] => []),
    cookies: vi.fn(() => Promise.resolve(cookies)),
    newPage,
  };
  const makeHands = () =>
    withTaskPageTabs(
      { context: () => context } as unknown as Page,
      () => ({}) as ApplyRawPageHands,
    );
  return {
    context,
    newPage,
    makeHands,
    setCookies(next: typeof cookies) {
      cookies = [...next];
    },
    setProbeHandler(next: typeof probeHandler) {
      probeHandler = next;
    },
  };
}

test("caches verified Gmail session across pages in the same browser context and invalidates on auth cookie change", async () => {
  const harness = createGmailProbeHarness([
    { name: "SID", value: "sid-1", domain: ".google.com", path: "/" },
    {
      name: "COMPASS",
      value: "compass-1",
      domain: "mail.google.com",
      path: "/",
    },
  ]);
  harness.setProbeHandler((attempt) => ({
    url: "https://mail.google.com/mail/u/0/",
    email: attempt === 1 ? "first@gmail.com" : "second@gmail.com",
    onGoto: () => {
      if (attempt === 1) {
        // Gmail sets OSID and rotates noisy cookies during the initial probe.
        harness.setCookies([
          { name: "SID", value: "sid-1", domain: ".google.com", path: "/" },
          {
            name: "OSID",
            value: "osid-1",
            domain: "mail.google.com",
            path: "/",
          },
          {
            name: "COMPASS",
            value: "compass-2",
            domain: "mail.google.com",
            path: "/",
          },
        ]);
      }
    },
  }));

  const pageOne = harness.makeHands();
  const pageTwo = harness.makeHands();
  const pageThree = harness.makeHands();

  expect(await pageOne.readMailboxSession?.()).toEqual({
    status: "signed_in",
    accounts: [
      { email: "first@gmail.com", url: "https://mail.google.com/mail/u/0/" },
    ],
  });
  expect(harness.newPage).toHaveBeenCalledTimes(1);

  // Subsequent listing pages hit the cache without re-booting Gmail, even when
  // noisy non-auth cookies rotate.
  harness.setCookies([
    { name: "SID", value: "sid-1", domain: ".google.com", path: "/" },
    { name: "OSID", value: "osid-1", domain: "mail.google.com", path: "/" },
    {
      name: "COMPASS",
      value: "compass-99",
      domain: "mail.google.com",
      path: "/",
    },
    { name: "GMAIL_RTT", value: "42", domain: "mail.google.com", path: "/" },
    { name: "SIDCC", value: "rotated", domain: ".google.com", path: "/" },
  ]);
  expect(await pageTwo.readMailboxSession?.()).toEqual({
    status: "signed_in",
    accounts: [
      { email: "first@gmail.com", url: "https://mail.google.com/mail/u/0/" },
    ],
  });
  expect(harness.newPage).toHaveBeenCalledTimes(1);

  // Changing a Google auth cookie invalidates the cache and triggers a fresh probe.
  harness.setCookies([
    { name: "SID", value: "sid-2", domain: ".google.com", path: "/" },
    { name: "OSID", value: "osid-2", domain: "mail.google.com", path: "/" },
  ]);
  expect(await pageThree.readMailboxSession?.()).toEqual({
    status: "signed_in",
    accounts: [
      { email: "second@gmail.com", url: "https://mail.google.com/mail/u/0/" },
    ],
  });
  expect(harness.newPage).toHaveBeenCalledTimes(2);
});

test("uses the observed Gmail account index even when another account was cached", async () => {
  const harness = createGmailProbeHarness([
    { name: "SID", value: "same-session", domain: ".google.com", path: "/" },
  ]);
  const hands = harness.makeHands();
  expect(await hands.readMailboxSession?.()).toEqual({
    status: "signed_in",
    accounts: [
      { email: "person@gmail.com", url: "https://mail.google.com/mail/u/0/" },
    ],
  });
  harness.setProbeHandler(() => ({
    url: "https://mail.google.com/mail/u/1/?ui=2#search/synthetic",
    email: "other@gmail.com",
  }));
  const existing = await harness.newPage();
  harness.newPage.mockClear();
  harness.context.pages.mockReturnValue([existing]);
  expect(await hands.readMailboxSession?.()).toEqual({
    status: "signed_in",
    accounts: [
      { email: "other@gmail.com", url: "https://mail.google.com/mail/u/1/" },
    ],
  });
  expect(harness.newPage).not.toHaveBeenCalled();
  expect(existing.close).not.toHaveBeenCalled();
});

test("coalesces concurrent Gmail session probes across parallel pages in one context", async () => {
  const harness = createGmailProbeHarness([
    { name: "SID", value: "sid-concurrent", domain: ".google.com", path: "/" },
  ]);
  let releaseProbe!: () => void;
  const gate = new Promise<void>((resolve) => {
    releaseProbe = resolve;
  });
  harness.setProbeHandler(() => ({
    url: "https://mail.google.com/mail/u/0/",
    email: "parallel@gmail.com",
    holdUntil: gate,
  }));

  const pages = [harness.makeHands(), harness.makeHands(), harness.makeHands()];
  const pending = Promise.all(
    pages.map((hands) => hands.readMailboxSession!()),
  );
  await Promise.resolve();
  releaseProbe();
  const results = await pending;

  expect(harness.newPage).toHaveBeenCalledTimes(1);
  for (const result of results) {
    expect(result).toEqual({
      status: "signed_in",
      accounts: [
        {
          email: "parallel@gmail.com",
          url: "https://mail.google.com/mail/u/0/",
        },
      ],
    });
  }
});

test("does not cache transient unknown Gmail probe failures, while caching google_accounts_redirect until auth cookies change", async () => {
  const harness = createGmailProbeHarness([
    { name: "NID", value: "nid-1", domain: ".google.com", path: "/" },
  ]);
  harness.setProbeHandler((attempt) => {
    if (attempt === 1) {
      return {
        url: "https://mail.google.com/mail/u/0/",
        throwOnGoto: new Error("transient network error"),
      };
    }
    if (attempt === 2) {
      return {
        url: "https://accounts.google.com/v3/signin/accountchooser",
      };
    }
    return {
      url: "https://mail.google.com/mail/u/0/",
      email: "signedin@gmail.com",
    };
  });

  const hands = harness.makeHands();
  // First attempt fails transiently -> unknown, NOT cached.
  expect(await hands.readMailboxSession?.()).toEqual({ status: "unknown" });
  expect(harness.newPage).toHaveBeenCalledTimes(1);

  // Second attempt retries -> google_accounts_redirect, IS cached.
  expect(await hands.readMailboxSession?.()).toEqual({
    status: "google_accounts_redirect",
  });
  expect(harness.newPage).toHaveBeenCalledTimes(2);

  // Third call with unchanged cookies hits cache without re-probing.
  expect(await harness.makeHands().readMailboxSession?.()).toEqual({
    status: "google_accounts_redirect",
  });
  expect(harness.newPage).toHaveBeenCalledTimes(2);

  // Once auth cookies appear (user signs in), cache invalidates and probes Gmail.
  harness.setCookies([
    { name: "NID", value: "nid-1", domain: ".google.com", path: "/" },
    { name: "SID", value: "sid-new", domain: ".google.com", path: "/" },
  ]);
  expect(await harness.makeHands().readMailboxSession?.()).toEqual({
    status: "signed_in",
    accounts: [
      { email: "signedin@gmail.com", url: "https://mail.google.com/mail/u/0/" },
    ],
  });
  expect(harness.newPage).toHaveBeenCalledTimes(3);
});

test("closeTaskAuxiliaryTabs closes leftover auxiliary tabs (e.g. Gmail OTP tab) while keeping the primary form tab open", async () => {
  const auxClosed = vi.fn().mockResolvedValue(undefined);
  const auxPage = {
    url: () => "https://mail.google.com/mail/u/0/",
    goto: vi.fn().mockResolvedValue(undefined),
    close: auxClosed,
    isClosed: () => auxClosed.mock.calls.length > 0,
    on: vi.fn(),
    off: vi.fn(),
  };
  const primaryClosed = vi.fn().mockResolvedValue(undefined);
  const primary = {
    url: () => "https://job-boards.greenhouse.io/example/jobs/1",
    close: primaryClosed,
    isClosed: () => false,
    once: vi.fn(),
    context: () => ({
      newPage: vi.fn().mockResolvedValue(auxPage),
    }),
  } as unknown as Page;

  const hands = withTaskPageTabs(primary, () => ({}) as ApplyRawPageHands);
  expect(
    await hands.openTab!("https://mail.google.com/mail/u/0/"),
  ).toMatchObject({ ok: true });
  await closeTaskAuxiliaryTabs(primary);
  expect(auxClosed).toHaveBeenCalledOnce();
  expect(primaryClosed).not.toHaveBeenCalled();
});
