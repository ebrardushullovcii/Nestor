import { createHash } from "node:crypto";
import type {
  ApplyRawPageHands,
  ApplyNavigationResult,
} from "@nestor/contracts";
import {
  isVerificationMailboxUrl,
  setAuxiliaryVerificationTraceOmitted,
} from "@nestor/core/run-trace";
import type { Page } from "playwright";
import {
  PAGE_CONNECTION_IDLE_MS,
  withNavigationLiveness,
} from "./browser-navigation";
import { markPrivateTracePage } from "./trace-page";

const sessions = new WeakMap<Page, ApplyRawPageHands>();
const auxiliaryClosers = new WeakMap<
  Page,
  (keepSendTab: boolean) => Promise<void>
>();
const activePages = new WeakMap<Page, () => Page>();
const sendPages = new WeakMap<Page, Page>();
const activeProbePages = new WeakSet<Page>();

type MailboxSessionResult = Awaited<
  ReturnType<NonNullable<ApplyRawPageHands["readMailboxSession"]>>
>;
type BrowserContextLike = ReturnType<Page["context"]>;
interface MailboxSessionCacheEntry {
  cached:
    | {
        fingerprint: string;
        result: MailboxSessionResult;
      }
    | undefined;
  inFlight:
    | {
        fingerprint: string | null;
        existingMailboxUrl: string | null;
        promise: Promise<MailboxSessionResult>;
      }
    | undefined;
}
const mailboxSessionCache = new WeakMap<
  BrowserContextLike,
  MailboxSessionCacheEntry
>();
const MAILBOX_COOKIE_URLS = [
  "https://mail.google.com",
  "https://accounts.google.com",
];
// Stable Google session/auth cookies (excluding frequently rotated non-auth or
// request-timing cookies such as COMPASS, GMAIL_RTT, NID, OTZ, SIDCC, PSIDTS).
const GOOGLE_AUTH_COOKIE_NAMES = new Set([
  "SID",
  "HSID",
  "SSID",
  "APISID",
  "SAPISID",
  "OSID",
  "LSID",
  "ACCOUNT_CHOOSER",
  "__Secure-1PSID",
  "__Secure-3PSID",
  "__Secure-1PAPISID",
  "__Secure-3PAPISID",
  "__Secure-OSID",
  "__Host-1PLSID",
  "__Host-3PLSID",
]);
const LINKEDIN_AUTH_COOKIE_NAMES = new Set(["li_at", "liap", "li_rm"]);

type SessionCookie = {
  name: string;
  value?: string;
  domain?: string;
  path?: string;
};

function mailboxCookieFingerprint(cookies: readonly SessionCookie[]) {
  if (!cookies.length) return null;
  const authCookies = cookies.filter((cookie) =>
    GOOGLE_AUTH_COOKIE_NAMES.has(cookie.name),
  );
  return authCookies.length
    ? cookieFingerprint(authCookies, "auth")
    : cookieFingerprint(cookies, "other");
}

function cookieFingerprint(cookies: readonly SessionCookie[], scope: string) {
  if (!cookies.length) return null;
  const entries = cookies
    .map((cookie) =>
      [
        cookie.name,
        cookie.domain ?? "",
        cookie.path ?? "",
        cookie.value ?? "",
      ].join("\0"),
    )
    .sort();
  const hash = createHash("sha256");
  hash.update(scope);
  hash.update("\0");
  for (const entry of entries) {
    hash.update(entry);
    hash.update("\n");
  }
  return hash.digest("hex");
}

function gmailMailboxUrl(url: string): string {
  const { pathname } = new URL(url);
  const accountPath = pathname.match(/^\/mail\/u\/\d+(?=\/|$)/u)?.[0];
  return `https://mail.google.com${accountPath ?? "/mail"}/`;
}

function cloneMailboxSessionResult(
  result: MailboxSessionResult,
): MailboxSessionResult {
  return result.status === "signed_in"
    ? {
        status: "signed_in",
        accounts: result.accounts.map((account) => ({ ...account })),
      }
    : { status: result.status };
}

const providerSessionProbes = [
  {
    provider: "LinkedIn",
    url: "https://www.linkedin.com/feed/",
    accountControl: '.global-nav__me, [data-test-global-nav-link="me"]',
    authCookies: LINKEDIN_AUTH_COOKIE_NAMES,
  },
];
type ProviderSessionProbe = (typeof providerSessionProbes)[number];
type ProviderSessionStatus = "signed_in" | "unknown";
interface ProviderSessionCacheEntry {
  cached?: { fingerprint: string; status: ProviderSessionStatus };
  inFlight?: {
    fingerprint: string;
    promise: Promise<ProviderSessionStatus>;
  };
}
const providerSessionCache = new WeakMap<
  BrowserContextLike,
  Map<string, ProviderSessionCacheEntry>
>();

/** The task tab the model works in now; the form tab itself otherwise. */
export function activeTaskPage(primary: Page): Page {
  const page = activePages.get(primary)?.();
  return page && !page.isClosed() ? page : primary;
}
/** An auxiliary tab that carried an application send stays for final evidence. */
export function rememberTaskSendPage(primary: Page, page: Page): void {
  if (page !== primary) sendPages.set(primary, page);
}
export function taskSendPage(primary: Page): Page | null {
  const page = sendPages.get(primary);
  return page && !page.isClosed() ? page : null;
}
/** Closes any open auxiliary task tabs bound to `primary` (e.g. mailbox OTP tabs). */
export async function closeTaskAuxiliaryTabs(
  primary: Page,
  options?: { keepSendTab?: boolean },
): Promise<void> {
  await auxiliaryClosers.get(primary)?.(options?.keepSendTab ?? true);
}
const owners = new WeakMap<Page, (page: Page) => void | Promise<void>>();
export function configureTaskPageOwner(
  page: Page,
  owner: ((page: Page) => void | Promise<void>) | undefined,
): void {
  if (owner) owners.set(page, owner);
}
export function inheritTaskPageOwner(primary: Page, child: Page): void {
  configureTaskPageOwner(child, owners.get(primary));
}

/** One task's pages, independent of the browser's selected tab and other jobs. */
export function withTaskPageTabs(
  primary: Page,
  create: (page: Page) => ApplyRawPageHands,
): ApplyRawPageHands {
  const previous = sessions.get(primary);
  if (previous) return previous;
  const pages = new Map<string, Page>([["form", primary]]);
  const hands = new WeakMap<Page, ApplyRawPageHands>();
  let active = primary;
  let nextId = 0;
  const current = () => {
    if (active.isClosed?.()) active = primary;
    let result = hands.get(active);
    if (!result) {
      result = create(active);
      hands.set(active, result);
    }
    return result;
  };
  activePages.set(primary, () => active);
  const mailboxPages = new WeakSet<Page>();
  const syncMailboxPrivacy = (targetUrl?: string) => {
    if (
      active !== primary &&
      isVerificationMailboxUrl(targetUrl ?? active.url())
    ) {
      mailboxPages.add(active);
      markPrivateTracePage(active);
    }
    setAuxiliaryVerificationTraceOmitted(mailboxPages.has(active));
  };
  const closeTabs = async (keepSendTab: boolean) => {
    active = primary;
    syncMailboxPrivacy();
    const sendPage = keepSendTab ? taskSendPage(primary) : null;
    await Promise.all(
      [...pages]
        .filter(([id, page]) => id !== "form" && page !== sendPage)
        .map(async ([id, page]) => {
          await page.close().catch(() => undefined);
          pages.delete(id);
        }),
    );
  };
  const closeAuxiliaryTabs = () => closeTabs(true);
  auxiliaryClosers.set(primary, closeTabs);
  const base = create(primary);
  hands.set(primary, base);
  const operations: Pick<
    ApplyRawPageHands,
    | "openTab"
    | "switchTab"
    | "closeTab"
    | "closeAuxiliaryTabs"
    | "readMailboxSession"
    | "readProviderSessions"
    | "readPage"
  > = {
    readPage: async () => {
      const mechanics = current();
      syncMailboxPrivacy();
      const observation = await mechanics.readPage();
      syncMailboxPrivacy();
      const tabs = await Promise.all(
        [...pages]
          .filter(([, page]) => !page.isClosed())
          .map(async ([id, page]) => ({
            id,
            url: page.url(),
            title: await page.title().catch(() => ""),
            active: page === active,
            primary: page === primary,
          })),
      );
      return { ...observation, tabs };
    },
    openTab: async (url): Promise<ApplyNavigationResult> => {
      const page = await primary.context().newPage();
      pages.set(`tab${++nextId}`, page);
      active = page;
      syncMailboxPrivacy(url);
      try {
        await owners.get(primary)?.(page);
        await withNavigationLiveness(page, () =>
          page.goto(url, { waitUntil: "domcontentloaded", timeout: 0 }),
        );
        syncMailboxPrivacy();
        return { ok: true, url: page.url() };
      } catch {
        return {
          ok: false,
          error:
            "The new tab could not load. The application form remains open; observe the tabs and try another route.",
        };
      }
    },
    switchTab: async (id) => {
      const page = pages.get(id);
      if (!page || page.isClosed())
        return { ok: false, error: "That task tab is no longer open." };
      active = page;
      syncMailboxPrivacy();
      await owners.get(primary)?.(page);
      await page.bringToFront();
      return { ok: true, url: page.url() };
    },
    closeTab: async (id) => {
      const page = pages.get(id);
      if (!page || page.isClosed())
        return { ok: false, error: "That task tab is no longer open." };
      if (page === primary)
        return {
          ok: false,
          error:
            "The application stays bound to its form tab. Close an auxiliary tab or finish the task.",
        };
      await page.close();
      pages.delete(id);
      if (active === page) active = primary;
      syncMailboxPrivacy();
      return { ok: true, url: active.url() };
    },
    closeAuxiliaryTabs,
    readProviderSessions: () =>
      Promise.all(
        providerSessionProbes.map(async (probe) => ({
          provider: probe.provider,
          status: await readProviderSession(primary, probe),
        })),
      ),
    readMailboxSession: async () => {
      // The account label is non-secret. Never read or retain inbox messages
      // during this factual probe, and never infer sign-in from a cookie.
      const context = primary.context();
      let cache = mailboxSessionCache.get(context);
      if (!cache) {
        cache = { cached: undefined, inFlight: undefined };
        mailboxSessionCache.set(context, cache);
      }
      const existing = context
        .pages()
        .find(
          (page) =>
            !activeProbePages.has(page) &&
            /^https:\/\/mail\.google\.com\//u.test(page.url()),
        );
      const existingMailboxUrl = existing
        ? gmailMailboxUrl(existing.url())
        : null;
      const cookies = await Promise.resolve()
        .then(() => context.cookies(MAILBOX_COOKIE_URLS))
        .catch(() => []);
      const fingerprint = mailboxCookieFingerprint(cookies);
      if (
        fingerprint !== null &&
        cache.cached?.fingerprint === fingerprint &&
        (!existingMailboxUrl ||
          (cache.cached.result.status === "signed_in" &&
            cache.cached.result.accounts.some(
              ({ url }) => url === existingMailboxUrl,
            )))
      ) {
        return cloneMailboxSessionResult(cache.cached.result);
      }
      if (cache.cached && cache.cached.fingerprint !== fingerprint) {
        cache.cached = undefined;
      }
      if (!existing && fingerprint === null) {
        return { status: "unknown" };
      }
      if (
        cache.inFlight?.fingerprint === fingerprint &&
        cache.inFlight.existingMailboxUrl === existingMailboxUrl
      ) {
        return cloneMailboxSessionResult(await cache.inFlight.promise);
      }
      const runProbe = async (): Promise<MailboxSessionResult> => {
        let probe = existing;
        try {
          if (!probe) {
            probe = await context.newPage();
            activeProbePages.add(probe);
            markPrivateTracePage(probe);
            await owners.get(primary)?.(probe);
            await withNavigationLiveness(probe, () =>
              probe!.goto("https://mail.google.com/mail/u/0/", {
                waitUntil: "domcontentloaded",
                timeout: 0,
              }),
            );
          }
          const origin = new URL(probe.url()).origin;
          let result: MailboxSessionResult;
          if (origin === "https://accounts.google.com") {
            result = { status: "google_accounts_redirect" };
          } else if (origin !== "https://mail.google.com") {
            result = { status: "unknown" };
          } else {
            await probe
              .locator(
                '[aria-label*="Google Account"], a[href*="SignOutOptions"], [data-authuser][data-email]',
              )
              .first()
              .waitFor({ state: "attached", timeout: PAGE_CONNECTION_IDLE_MS });
            const email = await probe.evaluate(() => {
              const account = document.querySelector(
                '[aria-label*="Google Account"], a[href*="SignOutOptions"], [data-authuser][data-email]',
              );
              const label =
                account?.getAttribute("data-email") ??
                account?.getAttribute("aria-label") ??
                "";
              return (
                label.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/iu)?.[0] ??
                null
              );
            });
            result = email
              ? {
                  status: "signed_in",
                  accounts: [{ email, url: gmailMailboxUrl(probe.url()) }],
                }
              : { status: "unknown" };
          }
          if (
            result.status === "signed_in" ||
            result.status === "google_accounts_redirect"
          ) {
            const afterCookies = await Promise.resolve()
              .then(() => context.cookies(MAILBOX_COOKIE_URLS))
              .catch(() => cookies);
            const afterFingerprint =
              mailboxCookieFingerprint(afterCookies) ?? fingerprint;
            if (afterFingerprint !== null) {
              cache.cached = { fingerprint: afterFingerprint, result };
            }
          }
          return result;
        } catch {
          return { status: "unknown" };
        } finally {
          if (probe && probe !== existing)
            await probe.close().catch(() => undefined);
        }
      };
      const inFlight = { fingerprint, existingMailboxUrl, promise: runProbe() };
      cache.inFlight = inFlight;
      try {
        return cloneMailboxSessionResult(await inFlight.promise);
      } finally {
        if (cache.inFlight === inFlight) cache.inFlight = undefined;
      }
    },
  };
  const wrapped = new Proxy(
    { ...base, ...operations },
    {
      get(target, key, receiver) {
        if (key in operations) {
          const operation: unknown = Reflect.get(target, key, receiver);
          return operation;
        }
        const value: unknown = Reflect.get(base, key);
        return typeof value === "function"
          ? (...args: unknown[]) => {
              const targetHands = current();
              const method: unknown = Reflect.get(targetHands, key);
              if (typeof method !== "function")
                throw new Error("That browser mechanic is unavailable.");
              const result: unknown = Reflect.apply(method, targetHands, args);
              return result;
            }
          : value;
      },
    },
  );
  primary.once?.("close", () => {
    void closeTabs(false);
  });
  sessions.set(primary, wrapped);
  return wrapped;
}

async function readProviderSession(
  primary: Page,
  { provider, url, accountControl, authCookies }: ProviderSessionProbe,
): Promise<ProviderSessionStatus> {
  const context = primary.context();
  let providers = providerSessionCache.get(context);
  if (!providers) {
    providers = new Map();
    providerSessionCache.set(context, providers);
  }
  let cache = providers.get(provider);
  if (!cache) {
    cache = {};
    providers.set(provider, cache);
  }
  const target = new URL(url);
  const readCookies = async () => {
    const cookies = await Promise.resolve()
      .then(() => context.cookies(url))
      .catch(() => []);
    return {
      hasCookies: cookies.length > 0,
      fingerprint:
        cookieFingerprint(
          cookies.filter((cookie) => authCookies.has(cookie.name)),
          provider,
        ) ?? "none",
    };
  };
  for (;;) {
    const { fingerprint, hasCookies } = await readCookies();
    const existing = context.pages().find((page) => {
      const address = page.url();
      return (
        !activeProbePages.has(page) &&
        URL.canParse(address) &&
        new URL(address).origin === target.origin
      );
    });
    if (cache.inFlight) {
      const running = cache.inFlight;
      const status = await running.promise;
      if (!existing && running.fingerprint === fingerprint) return status;
      // Navigation can rotate cookies. Recheck after the current probe has
      // read its final cookies before deciding whether another is needed.
      continue;
    }
    if (!existing && cache.cached?.fingerprint === fingerprint)
      return cache.cached.status;
    delete cache.cached;
    if (!existing && !hasCookies) return "unknown";
    const promise = probeProviderSession(
      primary,
      target,
      accountControl,
      existing,
    ).then(async (status) => {
      const updated = await readCookies();
      if (status === "signed_in" || fingerprint === updated.fingerprint)
        cache.cached = { fingerprint: updated.fingerprint, status };
      return status;
    });
    cache.inFlight = { fingerprint, promise };
    try {
      return await promise;
    } finally {
      delete cache.inFlight;
    }
  }
}

async function probeProviderSession(
  primary: Page,
  target: URL,
  accountControl: string,
  existing: Page | undefined,
): Promise<ProviderSessionStatus> {
  const context = primary.context();
  let probe: Page | undefined;
  try {
    const page = existing ?? (probe = await context.newPage());
    if (probe) {
      activeProbePages.add(probe);
      markPrivateTracePage(probe);
      await owners.get(primary)?.(probe);
      await withNavigationLiveness(probe, () =>
        page.goto(target.href, { waitUntil: "domcontentloaded", timeout: 0 }),
      );
    }
    const address = page.url();
    if (!URL.canParse(address) || new URL(address).origin !== target.origin)
      return "unknown";
    return (await page.locator(accountControl).first().isVisible())
      ? "signed_in"
      : "unknown";
  } catch {
    return "unknown";
  } finally {
    await probe?.close().catch(() => undefined);
  }
}
