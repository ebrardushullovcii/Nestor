import {
  DEFAULT_PACKAGING_BRANDS,
  withChromeBrand,
} from "./identity/chrome-brand";

interface AlignClientHintOptions {
  /** Request URL; low-entropy Client Hints are synthesized only on secure origins. */
  url?: string;
  /** Request HTTP method; CORS preflight OPTIONS requests do not add Client Hints. */
  method?: string;
  /** Host OS platform (e.g. `process.platform`) used when platform hint is missing/empty. */
  platform?: NodeJS.Platform;
  /** Application packaging name stripped if leaked in UA or Client-Hint brand lists. */
  appName?: string;
}

function stripPackagingTokensFromUserAgent(
  userAgent: string,
  appName?: string,
): string {
  const prefixes = new Set(["electron/", "nestor/"]);
  const compact = appName?.trim().toLowerCase().replace(/\s+/g, "");
  if (compact) prefixes.add(`${compact}/`);
  return userAgent
    .split(/\s+/)
    .filter((token) => {
      const lower = token.toLowerCase();
      for (const prefix of prefixes) {
        if (lower.startsWith(prefix)) return false;
      }
      return true;
    })
    .join(" ");
}

function derivePlatformHint(
  platform?: NodeJS.Platform,
  userAgent?: string,
): string | null {
  if (userAgent) {
    if (/Macintosh|Mac OS X/i.test(userAgent)) return '"macOS"';
    if (/Windows/i.test(userAgent)) return '"Windows"';
    if (/CrOS/i.test(userAgent)) return '"Chrome OS"';
    if (/Android/i.test(userAgent)) return '"Android"';
    if (/Linux/i.test(userAgent)) return '"Linux"';
  }
  switch (platform) {
    case "darwin":
      return '"macOS"';
    case "win32":
      return '"Windows"';
    case "linux":
      return '"Linux"';
    default:
      return null;
  }
}

function isSecureClientHintUrl(url?: string): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "https:") return true;
    if (parsed.protocol !== "http:") return false;
    const host = parsed.hostname.toLowerCase();
    return (
      host === "localhost" ||
      host === "127.0.0.1" ||
      host === "[::1]" ||
      host.endsWith(".localhost")
    );
  } catch {
    return false;
  }
}

function isValidPlatformHint(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed || trimmed === '""') return false;
  const unquoted = trimmed.replace(/^"|"$/g, "").trim().toLowerCase();
  return (
    unquoted.length > 0 &&
    !DEFAULT_PACKAGING_BRANDS.has(unquoted) &&
    unquoted !== "darwin" &&
    unquoted !== "win32"
  );
}

/**
 * Keeps `User-Agent` and `Sec-CH-UA*` Client-Hint headers consistent with the
 * underlying Chromium build, stripping packaging tokens and restoring missing
 * low-entropy Client Hints on secure origins.
 */
export function alignClientHintHeaders(
  headers: Record<string, string>,
  chromeVersion: string,
  options?: AlignClientHintOptions,
): Record<string, string> {
  const major = chromeVersion.split(".")[0] ?? chromeVersion;
  const fullVersion = chromeVersion
    ? chromeVersion.includes(".")
      ? chromeVersion
      : `${chromeVersion}.0.0.0`
    : "";

  let cleanUserAgent: string | undefined;
  let hasSecChUa = false;
  let hasSecChUaMobile = false;
  let hasSecChUaPlatform = false;

  for (const [name, value] of Object.entries(headers)) {
    if (name.toLowerCase() === "user-agent") {
      cleanUserAgent = stripPackagingTokensFromUserAgent(
        value,
        options?.appName,
      );
      break;
    }
  }

  const platformHint = derivePlatformHint(options?.platform, cleanUserAgent);
  const output: Record<string, string> = {};

  for (const [name, value] of Object.entries(headers)) {
    const key = name.toLowerCase();
    if (key === "user-agent") {
      output[name] = cleanUserAgent ?? value;
    } else if (key === "sec-ch-ua") {
      hasSecChUa = true;
      output[name] = major
        ? withChromeBrand(value, major, options?.appName)
        : value;
    } else if (key === "sec-ch-ua-full-version-list") {
      output[name] = fullVersion
        ? withChromeBrand(value, fullVersion, options?.appName)
        : value;
    } else if (key === "sec-ch-ua-full-version") {
      output[name] = fullVersion ? `"${fullVersion}"` : value;
    } else if (key === "sec-ch-ua-platform") {
      hasSecChUaPlatform = true;
      output[name] = isValidPlatformHint(value)
        ? value
        : (platformHint ?? value);
    } else if (key === "sec-ch-ua-mobile") {
      hasSecChUaMobile = true;
      output[name] = value.trim() ? value : "?0";
    } else {
      output[name] = value;
    }
  }

  if (
    major &&
    isSecureClientHintUrl(options?.url) &&
    options?.method?.toUpperCase() !== "OPTIONS"
  ) {
    if (!hasSecChUa) {
      output["Sec-CH-UA"] = withChromeBrand("", major, options?.appName);
    }
    if (!hasSecChUaMobile) {
      output["Sec-CH-UA-Mobile"] = "?0";
    }
    if (!hasSecChUaPlatform && platformHint) {
      output["Sec-CH-UA-Platform"] = platformHint;
    }
  }

  return output;
}
