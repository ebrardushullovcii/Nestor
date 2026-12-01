/**
 * Presents the embedded browser as the Chrome it is built from.
 *
 * Electron ships Chromium with the "Chromium" brand and an empty `window.chrome`
 * object, and overriding `User-Agent` alone without matching `Sec-CH-UA*` Client
 * Hints produces header contradictions that standard sites reject. Only browser
 * identity is adjusted: no automation flags are hidden, nothing about the device
 * is faked, and user-owned sign-in and verification flows remain untouched
 * (ADR 0017).
 */
const GOOGLE_CHROME_BRAND = "Google Chrome";
const DEFAULT_GREASE_BRAND = "Not?A_Brand";
const DEFAULT_PACKAGING_BRANDS = new Set(["electron", "nestor"]);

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

function packagingBrandSet(appName?: string): Set<string> {
  const brands = new Set(DEFAULT_PACKAGING_BRANDS);
  const trimmed = appName?.trim().toLowerCase();
  if (trimmed) {
    brands.add(trimmed);
    const compact = trimmed.replace(/\s+/g, "");
    if (compact) brands.add(compact);
  }
  return brands;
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
 * Ensures a `Sec-CH-UA` / `Sec-CH-UA-Full-Version-List` value carries matching
 * Chromium and Google Chrome brands with no Electron/app packaging tokens.
 */
export function withChromeBrand(
  headerValue: string,
  version: string,
  appName?: string,
): string {
  const strip = packagingBrandSet(appName);
  const parsed: Array<{ brand: string; version: string }> = [];
  const pattern = /"([^"]+)";\s*v="([^"]*)"/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(headerValue)) !== null) {
    const brand = match[1]!;
    const itemVersion = match[2]!;
    if (strip.has(brand.trim().toLowerCase())) continue;
    parsed.push({ brand, version: itemVersion });
  }

  if (parsed.length === 0) {
    const greaseVersion = version.includes(".") ? "24.0.0.0" : "24";
    return `"${DEFAULT_GREASE_BRAND}";v="${greaseVersion}", "Chromium";v="${version}", "${GOOGLE_CHROME_BRAND}";v="${version}"`;
  }

  const hasChromeAlready = parsed.some(
    (entry) => entry.brand === GOOGLE_CHROME_BRAND,
  );
  const output: string[] = [];
  let emittedChromium = false;
  let emittedChrome = false;

  for (const entry of parsed) {
    if (entry.brand === "Chromium") {
      if (!emittedChromium) {
        output.push(`"Chromium";v="${version}"`);
        emittedChromium = true;
      }
      if (!emittedChrome && !hasChromeAlready) {
        output.push(`"${GOOGLE_CHROME_BRAND}";v="${version}"`);
        emittedChrome = true;
      }
    } else if (entry.brand === GOOGLE_CHROME_BRAND) {
      if (!emittedChrome) {
        output.push(`"${GOOGLE_CHROME_BRAND}";v="${version}"`);
        emittedChrome = true;
      }
    } else {
      output.push(`"${entry.brand}";v="${entry.version}"`);
    }
  }

  if (!emittedChromium) output.push(`"Chromium";v="${version}"`);
  if (!emittedChrome) output.push(`"${GOOGLE_CHROME_BRAND}";v="${version}"`);
  return output.join(", ");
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

/**
 * Main-world script run by the page preload before any page script. It only
 * touches the user-agent brand list and the `window.chrome` shape.
 */
export const CHROME_IDENTITY_SCRIPT = `(() => {
  const match = /Chrome\\/(\\d+)(?:\\.(\\d+\\.\\d+\\.\\d+))?/.exec(navigator.userAgent);
  if (!match) return;
  const major = match[1];
  const full = match[2] ? major + "." + match[2] : major + ".0.0.0";
  const brand = "Google Chrome";
  const derivedPlatform = /Macintosh|Mac OS X/i.test(navigator.userAgent)
    ? "macOS"
    : /Windows/i.test(navigator.userAgent)
      ? "Windows"
      : /CrOS/i.test(navigator.userAgent)
        ? "Chrome OS"
        : /Android/i.test(navigator.userAgent)
          ? "Android"
          : /Linux/i.test(navigator.userAgent)
            ? "Linux"
            : "";
  const isPackagingBrand = (name) => {
    if (typeof name !== "string") return false;
    const lower = name.trim().toLowerCase();
    return lower === "electron" || lower === "nestor";
  };
  const withBrand = (list, version) => {
    const input = Array.isArray(list) ? list : [];
    const filtered = input.filter((item) => item && !isPackagingBrand(item.brand));
    if (filtered.length === 0) {
      return [
        { brand: "Not?A_Brand", version: version.includes(".") ? "24.0.0.0" : "24" },
        { brand: "Chromium", version },
        { brand, version },
      ];
    }
    const hasChromeAlready = filtered.some((item) => item.brand === brand);
    const output = [];
    let emittedChromium = false;
    let emittedChrome = false;
    for (const item of filtered) {
      if (item.brand === "Chromium") {
        if (!emittedChromium) {
          output.push({ brand: "Chromium", version });
          emittedChromium = true;
        }
        if (!emittedChrome && !hasChromeAlready) {
          output.push({ brand, version });
          emittedChrome = true;
        }
      } else if (item.brand === brand) {
        if (!emittedChrome) {
          output.push({ brand, version });
          emittedChrome = true;
        }
      } else {
        output.push({ brand: item.brand, version: item.version });
      }
    }
    if (!emittedChromium) output.push({ brand: "Chromium", version });
    if (!emittedChrome) output.push({ brand, version });
    return output;
  };
  const data = navigator.userAgentData;
  if (data) {
    const proto = Object.getPrototypeOf(data);
    const brands = Object.getOwnPropertyDescriptor(proto, "brands");
    if (brands && brands.get) {
      const read = brands.get;
      Object.defineProperty(proto, "brands", {
        configurable: true,
        enumerable: true,
        get() { return withBrand(read.call(this), major); },
      });
    }
    const platformDesc = Object.getOwnPropertyDescriptor(proto, "platform");
    if (platformDesc && platformDesc.get && derivedPlatform) {
      const readPlatform = platformDesc.get;
      Object.defineProperty(proto, "platform", {
        configurable: true,
        enumerable: true,
        get() { return readPlatform.call(this) || derivedPlatform; },
      });
    }
    const highEntropy = proto.getHighEntropyValues;
    if (typeof highEntropy === "function") {
      Object.defineProperty(proto, "getHighEntropyValues", {
        configurable: true,
        writable: true,
        value: function getHighEntropyValues(hints) {
          const requested = Array.isArray(hints) ? hints : [];
          return highEntropy.call(this, hints).then((values) => ({
            ...values,
            brands: withBrand(values.brands, major),
            ...(values.fullVersionList !== undefined || requested.includes("fullVersionList")
              ? { fullVersionList: withBrand(values.fullVersionList, full) }
              : {}),
            ...(values.uaFullVersion !== undefined || requested.includes("uaFullVersion")
              ? { uaFullVersion: full }
              : {}),
            ...(!values.platform && derivedPlatform
              ? { platform: derivedPlatform }
              : {}),
          }));
        },
      });
    }
    const origToJSON = proto.toJSON;
    if (typeof origToJSON === "function") {
      Object.defineProperty(proto, "toJSON", {
        configurable: true,
        writable: true,
        value: function toJSON() {
          const values = origToJSON.call(this);
          return {
            ...values,
            brands: withBrand(values.brands, major),
            ...(!values.platform && derivedPlatform
              ? { platform: derivedPlatform }
              : {}),
          };
        },
      });
    }
  }
  const chrome = window.chrome;
  if (!chrome || typeof chrome !== "object") return;
  const now = () => Date.now() / 1000;
  if (!("app" in chrome)) {
    chrome.app = {
      isInstalled: false,
      InstallState: { DISABLED: "disabled", INSTALLED: "installed", NOT_INSTALLED: "not_installed" },
      RunningState: { CANNOT_RUN: "cannot_run", READY_TO_RUN: "ready_to_run", RUNNING: "running" },
      getDetails: function getDetails() { return null; },
      getIsInstalled: function getIsInstalled() { return false; },
      runningState: function runningState() { return "cannot_run"; },
    };
  }
  if (!("csi" in chrome)) {
    chrome.csi = function csi() {
      return { startE: Date.now(), onloadT: Date.now(), pageT: performance.now(), tran: 15 };
    };
  }
  if (!("loadTimes" in chrome)) {
    chrome.loadTimes = function loadTimes() {
      const time = now();
      return {
        requestTime: time, startLoadTime: time, commitLoadTime: time,
        finishDocumentLoadTime: time, finishLoadTime: time, firstPaintTime: time,
        firstPaintAfterLoadTime: 0, navigationType: "Other",
        wasFetchedViaSpdy: true, wasNpnNegotiated: true, npnNegotiatedProtocol: "h2",
        wasAlternateProtocolAvailable: false, connectionInfo: "h2",
      };
    };
  }
  if (!("runtime" in chrome)) {
    chrome.runtime = {
      OnInstalledReason: { CHROME_UPDATE: "chrome_update", INSTALL: "install", SHARED_MODULE_UPDATE: "shared_module_update", UPDATE: "update" },
      PlatformArch: { ARM: "arm", ARM64: "arm64", MIPS: "mips", MIPS64: "mips64", X86_32: "x86-32", X86_64: "x86-64" },
      PlatformOs: { ANDROID: "android", CROS: "cros", LINUX: "linux", MAC: "mac", OPENBSD: "openbsd", WIN: "win" },
      RequestUpdateCheckStatus: { NO_UPDATE: "no_update", THROTTLED: "throttled", UPDATE_AVAILABLE: "update_available" },
      connect: function connect() {},
      sendMessage: function sendMessage() {},
      id: undefined,
    };
  }
})();`;
