import type { ApplyRawPageHands } from "@nestor/contracts";
import type { Page } from "playwright";
import {
  PAGE_CONNECTION_IDLE_MS,
  withNavigationLiveness,
} from "../page/browser-navigation";
import { markPrivateTracePage } from "../page/page-trace/trace-privacy";
import { activeProbePages, owners } from "./task-pages";
import {
  type BrowserContextLike,
  type SessionCookie,
  cookieFingerprint,
} from "./session-cookies";

type MailboxSessionResult = Awaited<
  ReturnType<NonNullable<ApplyRawPageHands["readMailboxSession"]>>
>;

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

function mailboxCookieFingerprint(cookies: readonly SessionCookie[]) {
  if (!cookies.length) return null;
  const authCookies = cookies.filter((cookie) =>
    GOOGLE_AUTH_COOKIE_NAMES.has(cookie.name),
  );
  return authCookies.length
    ? cookieFingerprint(authCookies, "auth")
    : cookieFingerprint(cookies, "other");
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

const ACCOUNT_LABEL =
  '[aria-label*="Google Account"], a[href*="SignOutOptions"], [data-authuser][data-email]';

const readMailboxCookies = (context: BrowserContextLike) =>
  Promise.resolve().then(() => context.cookies(MAILBOX_COOKIE_URLS));

/** What the mailbox's own page says about who is signed in. */
async function readSignedInMailbox(probe: Page): Promise<MailboxSessionResult> {
  const { origin } = new URL(probe.url());
  if (origin === "https://accounts.google.com")
    return { status: "google_accounts_redirect" };
  if (origin !== "https://mail.google.com") return { status: "unknown" };
  await probe
    .locator(ACCOUNT_LABEL)
    .first()
    .waitFor({ state: "attached", timeout: PAGE_CONNECTION_IDLE_MS });
  const email = await probe.evaluate((selector) => {
    const account = document.querySelector(selector);
    const label =
      account?.getAttribute("data-email") ??
      account?.getAttribute("aria-label") ??
      "";
    return label.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/iu)?.[0] ?? null;
  }, ACCOUNT_LABEL);
  return email
    ? {
        status: "signed_in",
        accounts: [{ email, url: gmailMailboxUrl(probe.url()) }],
      }
    : { status: "unknown" };
}

async function probeMailbox(
  primary: Page,
  cache: MailboxSessionCacheEntry,
  existing: Page | undefined,
  fingerprint: string | null,
): Promise<MailboxSessionResult> {
  let probe = existing;
  try {
    if (!probe) {
      const opened = (probe = await primary.context().newPage());
      activeProbePages.add(opened);
      markPrivateTracePage(opened);
      await owners.get(primary)?.(opened);
      await withNavigationLiveness(opened, () =>
        opened.goto("https://mail.google.com/mail/u/0/", {
          waitUntil: "domcontentloaded",
          timeout: 0,
        }),
      );
    }
    const result = await readSignedInMailbox(probe);
    if (result.status !== "unknown") {
      const after = await readMailboxCookies(primary.context()).catch(
        () => null,
      );
      const afterFingerprint =
        (after && mailboxCookieFingerprint(after)) ?? fingerprint;
      if (afterFingerprint !== null) {
        cache.cached = { fingerprint: afterFingerprint, result };
      }
    }
    return result;
  } catch {
    return { status: "unknown" };
  } finally {
    if (probe && probe !== existing) await probe.close().catch(() => undefined);
  }
}

/**
 * The account label is non-secret. Never read or retain inbox messages
 * during this factual probe, and never infer sign-in from a cookie.
 */
export async function readMailboxSession(
  primary: Page,
): Promise<MailboxSessionResult> {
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
  const existingMailboxUrl = existing ? gmailMailboxUrl(existing.url()) : null;
  const cookies = await readMailboxCookies(context).catch(() => []);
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
  const inFlight = {
    fingerprint,
    existingMailboxUrl,
    promise: probeMailbox(primary, cache, existing, fingerprint),
  };
  cache.inFlight = inFlight;
  try {
    return cloneMailboxSessionResult(await inFlight.promise);
  } finally {
    if (cache.inFlight === inFlight) cache.inFlight = undefined;
  }
}
