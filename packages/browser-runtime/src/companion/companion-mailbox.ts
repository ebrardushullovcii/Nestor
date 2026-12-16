import { setTimeout as delay } from "node:timers/promises";
import type { ApplyPageSession } from "@nestor/contracts";
import type { CompanionTab } from "./companion-tab";

type MailboxSession = Awaited<
  ReturnType<NonNullable<ApplyPageSession["readMailboxSession"]>>
>;

// Runs in the probe's isolated world. Only return an account identity, never
// the full title, the route to a message, or the contents of the mailbox.
function accountIdentity(): MailboxSession {
  if (location.origin === "https://accounts.google.com")
    return { status: "google_accounts_redirect" };
  if (location.origin !== "https://mail.google.com")
    return { status: "unknown" };

  const account = document.querySelector(
    '[aria-label*="Google Account"], a[href*="SignOutOptions"], [data-authuser][data-email]',
  );
  const label =
    account?.getAttribute("data-email") ??
    account?.getAttribute("aria-label") ??
    "";
  const email =
    label.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/iu)?.[0] ??
    document.title.match(
      /(?:^| - )([A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}) - Gmail$/iu,
    )?.[1];
  if (!email) return { status: "unknown" };
  const path = location.pathname.match(/^\/mail\/u\/\d+(?=\/|$)/u)?.[0];
  return {
    status: "signed_in",
    accounts: [{ email, url: `https://mail.google.com${path ?? "/mail"}/` }],
  };
}

const MAILBOX_COOKIE_URLS = [
  "https://mail.google.com/",
  "https://accounts.google.com/",
];
const GOOGLE_SESSION_COOKIE_NAMES = new Set([
  "SID",
  "HSID",
  "SSID",
  "__Secure-1PSID",
  "__Secure-3PSID",
]);

function isLoopbackUrl(rawUrl: string): boolean {
  const parsed = URL.parse(rawUrl);
  if (!parsed) return false;
  const host = parsed.hostname.toLowerCase();
  return (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "::1" ||
    host === "[::1]" ||
    host.endsWith(".localhost")
  );
}

async function readMailboxTabIdentity(
  primary: CompanionTab,
  tabId: number,
  timeoutMs: number,
): Promise<MailboxSession> {
  const { transport, browserId } = primary.options;
  const until = Date.now() + timeoutMs;
  do {
    primary.check();
    const { frameTree } = await transport.sendCdp<{
      frameTree: { frame: { id: string; url: string } };
    }>(browserId, tabId, "Page.getFrameTree");
    const { id, url } = frameTree.frame;
    const origin = URL.parse(url)?.origin;
    if (origin === "https://accounts.google.com")
      return { status: "google_accounts_redirect" };
    if (origin !== "https://mail.google.com") return { status: "unknown" };
    const { executionContextId } = await transport.sendCdp<{
      executionContextId: number;
    }>(browserId, tabId, "Page.createIsolatedWorld", {
      frameId: id,
      worldName: "nestor_isolated",
    });
    const { result } = await transport.sendCdp<{
      result: { value?: MailboxSession };
    }>(browserId, tabId, "Runtime.evaluate", {
      expression: `(${accountIdentity.toString()})()`,
      contextId: executionContextId,
      returnByValue: true,
    });
    if (result.value && result.value.status !== "unknown") return result.value;
    if (timeoutMs <= 0) break;
    await delay(150, undefined, { signal: primary.signal });
  } while (Date.now() < until);
  return { status: "unknown" };
}

async function hasGoogleSessionCookies(
  primary: CompanionTab,
): Promise<boolean> {
  const { cookies = [] } = await primary
    .send<{ cookies?: Array<{ name?: string; value?: string }> }>(
      "Network.getCookies",
      { urls: MAILBOX_COOKIE_URLS },
    )
    .catch(() => ({ cookies: [] }));
  return cookies.some(
    (cookie) =>
      typeof cookie.name === "string" &&
      GOOGLE_SESSION_COOKIE_NAMES.has(cookie.name) &&
      typeof cookie.value === "string" &&
      cookie.value.length > 0,
  );
}

async function probeMailbox(
  primary: CompanionTab,
  openTabs: () => readonly CompanionTab[],
): Promise<MailboxSession> {
  const { transport, browserId } = primary.options;
  primary.check();
  for (const tab of openTabs()) {
    if (tab.isDetached) continue;
    const tabUrl = tab.url || (await tab.currentUrl().catch(() => ""));
    if (URL.parse(tabUrl)?.origin === "https://mail.google.com") {
      return readMailboxTabIdentity(primary, tab.id, 0);
    }
  }
  const primaryUrl =
    primary.url || (await primary.currentUrl().catch(() => ""));
  if (isLoopbackUrl(primaryUrl)) return { status: "unknown" };
  if (!(await hasGoogleSessionCookies(primary))) return { status: "unknown" };
  const { tabId } = await transport.createTab({
    browserId,
    windowOf: primary.id,
    url: "https://mail.google.com/mail/u/0/",
    muted: true,
  });
  // Keep this outside the task's tabs and its DOM and network capture paths.
  try {
    primary.check();
    await transport.attachDebugger(browserId, tabId);
    try {
      // tabs.create waits for navigation commit. The account header may
      // render later, or the page may still redirect to Google Accounts.
      return await readMailboxTabIdentity(primary, tabId, 3000);
    } finally {
      await transport.detachDebugger(browserId, tabId).catch(() => undefined);
    }
  } finally {
    await transport.closeTab(browserId, tabId).catch(() => undefined);
  }
}

export function companionSessionReaders(
  primary: CompanionTab,
  openTabs: () => readonly CompanionTab[] = () => [primary],
) {
  let cached: Promise<MailboxSession> | undefined;
  const readMailboxSession = async (): Promise<MailboxSession> => {
    cached ??= probeMailbox(primary, openTabs).catch(() => ({
      status: "unknown",
    }));
    return structuredClone(await cached);
  };
  return {
    readMailboxSession,
    async readProviderSessions() {
      const mailbox = await readMailboxSession();
      return [
        {
          provider: "google",
          status: mailbox.status === "signed_in" ? "signed_in" : "unknown",
        },
      ];
    },
  } satisfies Required<
    Pick<ApplyPageSession, "readMailboxSession" | "readProviderSessions">
  >;
}
