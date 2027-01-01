import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import type { DesktopBrowserImportBrowser } from "@nestor/contracts";

export interface BrowserFamily {
  browser: DesktopBrowserImportBrowser;
  label: string;
  /** Chromium user-data roots or the Firefox root, relative per platform. */
  roots: Partial<Record<NodeJS.Platform, string[]>>;
  /** macOS Keychain service holding the Chromium safe-storage password. */
  keychainService?: string;
}

export const CHROMIUM_FAMILIES: readonly BrowserFamily[] = [
  {
    browser: "chrome",
    label: "Google Chrome",
    keychainService: "Chrome Safe Storage",
    roots: {
      darwin: ["Library/Application Support/Google/Chrome"],
      win32: ["Google/Chrome/User Data"],
      linux: [".config/google-chrome"],
    },
  },
  {
    browser: "arc",
    label: "Arc",
    keychainService: "Arc Safe Storage",
    roots: { darwin: ["Library/Application Support/Arc/User Data"] },
  },
  {
    browser: "brave",
    label: "Brave",
    keychainService: "Brave Safe Storage",
    roots: {
      darwin: ["Library/Application Support/BraveSoftware/Brave-Browser"],
      win32: ["BraveSoftware/Brave-Browser/User Data"],
      linux: [".config/BraveSoftware/Brave-Browser"],
    },
  },
  {
    browser: "edge",
    label: "Microsoft Edge",
    keychainService: "Microsoft Edge Safe Storage",
    roots: {
      darwin: ["Library/Application Support/Microsoft Edge"],
      win32: ["Microsoft/Edge/User Data"],
      linux: [".config/microsoft-edge"],
    },
  },
  {
    browser: "chromium",
    label: "Chromium",
    keychainService: "Chromium Safe Storage",
    roots: {
      darwin: ["Library/Application Support/Chromium"],
      win32: ["Chromium/User Data"],
      linux: [".config/chromium"],
    },
  },
];

export const FIREFOX_FAMILY: BrowserFamily = {
  browser: "firefox",
  label: "Firefox",
  roots: {
    darwin: ["Library/Application Support/Firefox"],
    win32: ["Mozilla/Firefox"],
    linux: [".mozilla/firefox"],
  },
};

export interface ImportEnvironment {
  platform: NodeJS.Platform;
  home: string;
  localAppData?: string | undefined;
  appData?: string | undefined;
}

export function defaultImportEnvironment(): ImportEnvironment {
  return {
    platform: process.platform,
    home: homedir(),
    localAppData: process.env.LOCALAPPDATA,
    appData: process.env.APPDATA,
  };
}

export interface Profile {
  directory: string;
  label: string;
}

export async function exists(target: string): Promise<boolean> {
  try {
    await stat(target);
    return true;
  } catch {
    return false;
  }
}

export function familyRoots(
  family: BrowserFamily,
  env: ImportEnvironment,
): string[] {
  const base =
    env.platform === "win32"
      ? family.browser === "firefox"
        ? env.appData
        : env.localAppData
      : env.home;
  if (!base) return [];
  return (family.roots[env.platform] ?? []).map((root) =>
    path.join(base, root),
  );
}
