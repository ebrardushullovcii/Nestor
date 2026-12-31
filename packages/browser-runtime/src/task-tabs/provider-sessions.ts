import type { Page } from "playwright";
import { withNavigationLiveness } from "../page/browser-navigation";
import { markPrivateTracePage } from "../page/page-trace/trace-privacy";
import { activeProbePages, owners } from "./task-pages";
import { type BrowserContextLike, cookieFingerprint } from "./session-cookies";

const LINKEDIN_AUTH_COOKIE_NAMES = new Set(["li_at", "liap", "li_rm"]);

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

export const readProviderSessions = (primary: Page) =>
  Promise.all(
    providerSessionProbes.map(async (probe) => ({
      provider: probe.provider,
      status: await readProviderSession(primary, probe),
    })),
  );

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
