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
