import { traceEvent } from "@nestor/core/run-trace";
import type { Cookies, CookiesSetDetails } from "electron";
import type {
  DesktopBrowserImportInput,
  DesktopBrowserImportCounts,
  DesktopBrowserImportResult,
} from "@nestor/contracts";
import type { EmbeddedBrowser } from "../embedded-browser";
import {
  type ImportEnvironment,
  defaultImportEnvironment,
} from "./browser-families";
import {
  type ImportDiagnostics,
  collectLiveCookieKeys,
  matchesExistingLiveCookie,
} from "./cookie-rules";
import { snapshotDatabase } from "./snapshot-database";
import { type ResolvedSource, resolveSources } from "./sources";
import { chromiumKey, windowsPasswordKey } from "./chromium-keys";
import {
  readChromiumCookieStore,
  readFirefoxCookieStore,
} from "./cookie-stores";

type CookiesFound = {
  cookies: CookiesSetDetails[];
  diagnostics: ImportDiagnostics | null;
};

type Refusal = Pick<DesktopBrowserImportResult, "status" | "message">;

/** The cookies of a Chromium profile, or null when they could not be unlocked. */
async function readChromiumSource(
  source: ResolvedSource,
  databasePath: string,
  env: ImportEnvironment,
): Promise<CookiesFound | null> {
  let found: CookiesFound = { cookies: [], diagnostics: null };
  let key: Buffer | null = null;
  try {
    if (env.platform === "win32" || env.platform === "darwin") {
      found = readChromiumCookieStore(databasePath, null, env.platform);
      // Readable plaintext and skipped rows don't need a key. Request
      // access only if a remaining eligible cookie needs decryption.
      if (found.diagnostics?.decryptFailed)
        key =
          env.platform === "win32"
            ? await windowsPasswordKey(source.profileDirectory).catch(
                () => null,
              )
            : await chromiumKey(source.family, env);
    } else key = await chromiumKey(source.family, env);
  } catch {
    return null;
  }
  try {
    return key
      ? readChromiumCookieStore(databasePath, key, env.platform)
      : found;
  } finally {
    key?.fill(0);
  }
}

async function readSourceCookies(
  source: ResolvedSource,
  cookiesPath: string,
  env: ImportEnvironment,
): Promise<CookiesFound | Refusal> {
  const snapshot = await snapshotDatabase(cookiesPath).catch(() => null);
  if (!snapshot)
    return {
      status: "failed",
      message: `Close ${source.browserLabel} and try importing its cookies again.`,
    };
  try {
    if (source.family.browser === "firefox")
      return readFirefoxCookieStore(snapshot.path);
    const found = await readChromiumSource(source, snapshot.path, env);
    if (found) return found;
    return env.platform === "darwin"
      ? {
          status: "cancelled",
          message: `Keychain access was not granted, so nothing was imported from ${source.browserLabel}.`,
        }
      : {
          status: "failed",
          message: `Nestor could not unlock cookies from ${source.browserLabel}. You can sign in directly in Nestor.`,
        };
  } catch {
    return {
      status: "failed",
      message: `Nestor could not read cookies from ${source.browserLabel}. Close it and try again.`,
    };
  } finally {
    await snapshot.dispose().catch(() => undefined);
  }
}

interface WrittenCookies {
  imported: number;
  existingSessions: number;
  refused: number;
  sites: Set<string>;
  preservedSites: Set<string>;
}

const siteOf = (cookie: CookiesSetDetails) =>
  new URL(cookie.url).hostname.replace(/^www\./, "");

async function writeCookies(
  cookieStore: Cookies,
  cookies: readonly CookiesSetDetails[],
): Promise<WrittenCookies> {
  const written: WrittenCookies = {
    imported: 0,
    existingSessions: 0,
    refused: 0,
    sites: new Set(),
    preservedSites: new Set(),
  };
  // Snapshot Nestor's existing non-expired cookies once before writing so
  // re-importing preserves each live in-Nestor cookie (name, domain, path)
  // while still importing missing cookies (such as real sign-ins) for sites
  // Nestor previously browsed anonymously.
  const existingCookies =
    typeof cookieStore.get === "function"
      ? await cookieStore.get({}).catch(() => [])
      : [];
  const existingCookieKeys = collectLiveCookieKeys(existingCookies);
  for (const cookie of cookies) {
    if (matchesExistingLiveCookie(cookie, existingCookieKeys)) {
      written.existingSessions++;
      written.preservedSites.add(siteOf(cookie));
      continue;
    }
    try {
      await cookieStore.set(cookie);
      written.imported++;
      written.sites.add(siteOf(cookie));
    } catch {
      written.refused++;
      /* Do not log cookie material, including values embedded in exceptions. */
    }
  }
  traceEvent("browser_import_written", {
    importedCookieCount: written.imported,
    importedHosts: [...written.sites],
    preservedCookieCount: written.existingSessions,
    preservedHosts: [...written.preservedSites],
    signInVerified: false,
  });
  return written;
}

const amount = (count: number, one: string, many: string) =>
  `${count.toLocaleString("en-US")} ${count === 1 ? one : many}`;

function describeImport(
  browserLabel: string,
  found: number,
  written: WrittenCookies,
): Refusal {
  const { imported, existingSessions, refused, sites, preservedSites } =
    written;
  const kept = `existing Nestor cookies for ${amount(preservedSites.size, "site", "sites")} so your current sign-ins stay intact`;
  if (imported > 0) {
    const copied = `Copied ${amount(imported, "cookie", "cookies")} for ${amount(sites.size, "site", "sites")} from ${browserLabel}`;
    const rest =
      "Sites that use them may keep you signed in. If one asks you to sign in, sign in here.";
    return {
      status: "imported",
      message:
        existingSessions > 0
          ? `${copied}, and kept ${kept}. ${rest}`
          : `${copied}. ${rest}`,
    };
  }
  if (existingSessions > 0 && refused === 0)
    return {
      status: "imported",
      message: `Kept ${kept} instead of overwriting them from ${browserLabel}.`,
    };
  return {
    status: "failed",
    message:
      existingSessions > 0
        ? `Nestor's browser refused ${amount(refused, "cookie", "cookies")} from ${browserLabel}, while keeping ${kept}. Sign in to the sites you need here instead.`
        : `Nestor's browser refused all ${found.toLocaleString("en-US")} cookies from ${browserLabel}. Sign in to the sites you need here instead.`,
  };
}

/**
 * Every cookie found is counted once: copied, or left out for one named
 * reason. The dialog lists them under what came over; the model gets the
 * same numbers in the result.
 */
function countCookies(
  diagnostics: ImportDiagnostics | null,
  refused: number,
  existingSessions: number,
): DesktopBrowserImportCounts | undefined {
  if (!diagnostics) return undefined;
  return {
    found: diagnostics.found,
    expired: diagnostics.expired,
    partitioned: diagnostics.partitioned,
    invalid: diagnostics.invalid,
    lockedToBrowser: diagnostics.appBound,
    unsupportedEncryption: diagnostics.unsupportedEncryption,
    couldNotDecrypt: diagnostics.decryptFailed,
    googleCookies: diagnostics.googleCookies,
    existingSessions,
    refused,
  };
}

/**
 * Reads the chosen profile's cookies and writes them into the embedded
 * browser session. Cookie values never leave main and are never logged.
 */
export async function importSignInsFromBrowser(
  host: EmbeddedBrowser,
  input: DesktopBrowserImportInput,
  env: ImportEnvironment = defaultImportEnvironment(),
): Promise<DesktopBrowserImportResult> {
  const result = (
    status: DesktopBrowserImportResult["status"],
    message: string,
    cookieCount = 0,
    siteCount = 0,
    googleSignInNotice?: string,
    counts?: DesktopBrowserImportCounts,
  ): DesktopBrowserImportResult => {
    const output = {
      status,
      message,
      cookieCount,
      siteCount,
      googleSignInNotice,
      counts,
    };
    traceEvent("browser_import_result", output);
    return output;
  };
  const source = (await resolveSources(env)).find(
    (candidate) => candidate.id === input.sourceId,
  );
  if (!source)
    return result(
      "failed",
      "That browser profile is no longer available. Pick another one.",
    );
  if (!source.supported || !source.cookiesPath)
    return result(
      "unsupported",
      source.note ?? "Cookies from this browser cannot be read on this device.",
    );
  // Writing cookies does not touch the pages the agent works in, so the
  // import leaves running searches and applications alone: nothing is
  // stopped and there is no control to hand back afterwards.
  const reading = await readSourceCookies(source, source.cookiesPath, env);
  if ("status" in reading) return result(reading.status, reading.message);
  const { cookies, diagnostics } = reading;
  traceEvent("browser_import_inventory", {
    browser: source.browserLabel,
    diagnostics,
    eligibleCookieCount: cookies.length,
    eligibleHosts: [...new Set(cookies.map((c) => new URL(c.url).hostname))],
  });
  const googleSignInNotice = diagnostics?.googleCookies
    ? `Google cookies stay in ${source.browserLabel} to protect any Google sign-in you’ve already made in Nestor. If Google asks you to sign in again, do it in Nestor’s browser.`
    : undefined;
  if (!cookies.length)
    return result(
      "unsupported",
      `No cookies were copied from ${source.browserLabel}. Sign in to the sites you need in Nestor’s browser.`,
      0,
      0,
      googleSignInNotice,
      countCookies(diagnostics, 0, 0),
    );
  const cookieStore = host.getSession().cookies;
  const written = await writeCookies(cookieStore, cookies);
  const finish = ({ status, message }: Refusal) =>
    result(
      status,
      message,
      written.imported,
      written.sites.size,
      googleSignInNotice,
      countCookies(diagnostics, written.refused, written.existingSessions),
    );
  try {
    await cookieStore.flushStore();
  } catch {
    return finish({
      status: "failed",
      message:
        "The copied cookies could not be saved. Sign in to the sites you need here instead.",
    });
  }
  return finish(describeImport(source.browserLabel, cookies.length, written));
}
