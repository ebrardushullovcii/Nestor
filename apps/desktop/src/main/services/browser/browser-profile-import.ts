import { traceEvent } from "@nestor/core/run-trace";
import { execFile } from "node:child_process";
import { createDecipheriv, createHash, pbkdf2Sync } from "node:crypto";
import {
  copyFile,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
} from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";
import type { CookiesSetDetails } from "electron";
import { unprotectWindowsCurrentUserData } from "@nestor/os-integration";
import type {
  BrowserPasswordImportCounts,
  BrowserSignInSources,
  DesktopBrowserImportBrowser,
  DesktopBrowserImportInput,
  DesktopBrowserImportCounts,
  DesktopBrowserImportResult,
  DesktopBrowserImportSource,
  DesktopBrowserImportSources,
  ImportBrowserSignInsInput,
} from "@nestor/contracts";
import type { EmbeddedBrowser } from "./embedded-browser";
import type { PasswordImportValue } from "./password-csv";
import { passwordImportOrigin } from "./password-origin";

/**
 * Brings sign-ins over from a browser profile already on this device, the
 * way browsers import from each other. The user picks the browser and
 * profile; cookie values are read, decrypted and written only in main, and
 * never logged or sent to the renderer. This sign-in import does not copy
 * passwords, bookmarks, history, partitioned cookies or Google account cookies
 * (ADR 0017). Password import uses the separate encrypted local vault.
 */
const execFileAsync = promisify(execFile);

interface BrowserFamily {
  browser: DesktopBrowserImportBrowser;
  label: string;
  /** Chromium user-data roots or the Firefox root, relative per platform. */
  roots: Partial<Record<NodeJS.Platform, string[]>>;
  /** macOS Keychain service holding the Chromium safe-storage password. */
  keychainService?: string;
}

const CHROMIUM_FAMILIES: readonly BrowserFamily[] = [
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

const FIREFOX_FAMILY: BrowserFamily = {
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

function defaultImportEnvironment(): ImportEnvironment {
  return {
    platform: process.platform,
    home: homedir(),
    localAppData: process.env.LOCALAPPDATA,
    appData: process.env.APPDATA,
  };
}

interface Profile {
  directory: string;
  label: string;
}

async function exists(target: string): Promise<boolean> {
  try {
    await stat(target);
    return true;
  } catch {
    return false;
  }
}

function familyRoots(family: BrowserFamily, env: ImportEnvironment): string[] {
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

async function chromiumSupport(
  cookiesPath: string | null,
  env: ImportEnvironment,
): Promise<{
  supported: boolean;
  note: string | null;
}> {
  if (env.platform === "darwin")
    return {
      supported: true,
      note: "macOS asks once for Keychain access to read browser cookies.",
    };
  if (env.platform === "linux") return { supported: true, note: null };
  if (env.platform !== "win32" || !cookiesPath)
    return {
      supported: false,
      note: "This browser protects its cookies on Windows. You can sign in directly in Nestor.",
    };
  let snapshot: Awaited<ReturnType<typeof snapshotDatabase>> | null = null;
  try {
    snapshot = await snapshotDatabase(cookiesPath);
    const db = new DatabaseSync(snapshot.path, { readOnly: true });
    try {
      const counts = db
        .prepare(
          `SELECT COUNT(*) AS total,
        COALESCE(SUM(CASE WHEN length(encrypted_value) = 0 OR encrypted_value IS NULL
          OR (substr(encrypted_value, 1, 3) = X'763130' AND length(encrypted_value) >= 32)
          THEN 1 ELSE 0 END), 0) AS readable,
        COALESCE(SUM(CASE WHEN substr(encrypted_value, 1, 3) = X'763230' THEN 1 ELSE 0 END), 0) AS protected
        FROM cookies`,
        )
        .get();
      const total = Number(counts?.total ?? 0),
        readable = Number(counts?.readable ?? 0),
        protectedCount = Number(counts?.protected ?? 0);
      const cookieWord = (n: number) => (n === 1 ? "cookie" : "cookies");
      const note =
        total === 0
          ? "No saved browser cookies found in this profile. You can sign in directly in Nestor."
          : readable > 0 && protectedCount === 0
            ? null
            : readable > 0
              ? `Found ${total} ${cookieWord(total)} (${readable} importable; ${protectedCount} protected by this browser's app-bound encryption). Saved passwords are imported separately from Saved passwords.`
              : `Found ${total} ${cookieWord(total)}. ${protectedCount} ${protectedCount === 1 ? "is" : "are"} protected by this browser's app-bound encryption and cannot be imported. Sign in here directly in Nestor once instead. Saved passwords are imported separately from Saved passwords.`;
      return {
        supported: readable > 0,
        note,
      };
    } finally {
      db.close();
    }
  } catch {
    return {
      supported: false,
      note: "Nestor could not read this browser's cookies. Close the browser and try again, or sign in directly in Nestor.",
    };
  } finally {
    await snapshot?.dispose();
  }
}

async function chromiumCookiesPath(
  profileDirectory: string,
): Promise<string | null> {
  for (const candidate of ["Network/Cookies", "Cookies"]) {
    const full = path.join(profileDirectory, candidate);
    if (await exists(full)) return full;
  }
  return null;
}

async function chromiumProfiles(root: string): Promise<Profile[]> {
  const names = new Map<string, string>();
  try {
    const localState = JSON.parse(
      await readFile(path.join(root, "Local State"), "utf8"),
    ) as { profile?: { info_cache?: Record<string, { name?: unknown }> } };
    for (const [directory, info] of Object.entries(
      localState.profile?.info_cache ?? {},
    ))
      names.set(
        directory,
        typeof info?.name === "string" && info.name.trim()
          ? info.name.trim()
          : directory,
      );
  } catch {
    /* Without Local State the folder names stand in for profile names. */
  }
  let entries: string[] = [];
  try {
    entries = await readdir(root);
  } catch {
    return [];
  }
  const profiles: Profile[] = [];
  for (const entry of entries) {
    if (
      entry !== "Default" &&
      !/^Profile \d+$/.test(entry) &&
      !names.has(entry)
    )
      continue;
    const directory = path.join(root, entry);
    if (
      !(await chromiumCookiesPath(directory)) &&
      !(await passwordFiles(directory)).length
    )
      continue;
    profiles.push({ directory, label: names.get(entry) ?? entry });
  }
  return profiles;
}

async function firefoxProfiles(root: string): Promise<Profile[]> {
  const profiles: Profile[] = [];
  try {
    const ini = await readFile(path.join(root, "profiles.ini"), "utf8");
    let name = "";
    let relative = true;
    let target = "";
    const flush = async () => {
      if (!target) return;
      const directory = relative ? path.join(root, target) : target;
      if (await exists(path.join(directory, "cookies.sqlite")))
        profiles.push({ directory, label: name || path.basename(directory) });
    };
    for (const line of ini.split(/\r?\n/)) {
      if (line.startsWith("[")) {
        await flush();
        name = "";
        relative = true;
        target = "";
      } else if (line.startsWith("Name=")) name = line.slice(5).trim();
      else if (line.startsWith("IsRelative="))
        relative = line.slice(11).trim() !== "0";
      else if (line.startsWith("Path=")) target = line.slice(5).trim();
    }
    await flush();
  } catch {
    /* No profiles.ini: scan the Profiles folder instead. */
  }
  if (profiles.length) return profiles;
  try {
    for (const entry of await readdir(path.join(root, "Profiles"))) {
      const directory = path.join(root, "Profiles", entry);
      if (await exists(path.join(directory, "cookies.sqlite")))
        profiles.push({ directory, label: entry.replace(/^[^.]+\./, "") });
    }
  } catch {
    /* No Firefox profiles. */
  }
  return profiles;
}

interface ResolvedSource extends DesktopBrowserImportSource {
  cookiesPath: string | null;
  profileDirectory: string;
  family: BrowserFamily;
}

// Source IDs cross IPC and must stay bounded even for deep profile paths.
// The complete path remains in ResolvedSource for discovery and import.
const sourceIdFor = (value: string) =>
  createHash("sha256").update(value, "utf8").digest("hex");

const PASSWORDS_LOCKED =
  "This browser keeps its passwords locked to itself. Export a CSV instead.";

async function passwordFiles(profileDirectory: string): Promise<string[]> {
  const files: string[] = [];
  for (const name of ["Login Data", "Login Data For Account"]) {
    const file = path.join(profileDirectory, name);
    if (await exists(file)) files.push(file);
  }
  return files;
}

async function windowsEncryptedKey(profileDirectory: string): Promise<Buffer> {
  const state = JSON.parse(
    await readFile(path.join(profileDirectory, "..", "Local State"), "utf8"),
  ) as {
    os_crypt?: { encrypted_key?: unknown };
  };
  const encoded = state.os_crypt?.encrypted_key;
  if (typeof encoded !== "string" || encoded.length > 90_000)
    throw new Error("Windows key is unavailable.");
  const bytes = Buffer.from(encoded, "base64");
  if (bytes.length <= 5 || !bytes.subarray(0, 5).equals(Buffer.from("DPAPI"))) {
    bytes.fill(0);
    throw new Error("Windows key is unavailable.");
  }
  return bytes;
}

/** Checks only format tags and counts; discovery never decrypts credentials. */
async function passwordSupport(
  profileDirectory: string,
  env: ImportEnvironment,
): Promise<DesktopBrowserImportSource["passwordImport"]> {
  const files = await passwordFiles(profileDirectory);
  if (!files.length)
    return {
      supported: false,
      note: "No saved passwords in this profile.",
    };
  let snapshot: Awaited<ReturnType<typeof snapshotDatabase>> | null = null;
  let count = 0;
  let protectedCount = 0;
  try {
    let readable = false;
    for (const file of files) {
      snapshot = await snapshotDatabase(file);
      const db = new DatabaseSync(snapshot.path, { readOnly: true });
      try {
        const row = db
          .prepare(
            `SELECT COUNT(*) AS total,
        COALESCE(SUM(CASE WHEN (substr(password_value, 1, 3) = X'763130'
          OR (? = 1 AND substr(password_value, 1, 3) = X'763131'))
          AND length(password_value) >= ? THEN 1 ELSE 0 END), 0) AS readable,
        COALESCE(SUM(CASE WHEN substr(password_value, 1, 3) = X'763230' THEN 1 ELSE 0 END), 0) AS protected
        FROM logins WHERE blacklisted_by_user = 0`,
          )
          .get(
            env.platform === "darwin" ? 1 : 0,
            env.platform === "win32" ? 32 : 19,
          );
        count += Number(row?.total ?? 0);
        protectedCount += Number(row?.protected ?? 0);
        readable ||= Number(row?.readable ?? 0) > 0;
      } finally {
        db.close();
      }
      await snapshot.dispose();
      snapshot = null;
    }
    if (!count)
      return {
        supported: false,
        note: "No saved passwords in this profile.",
      };
    if (!readable || !["win32", "darwin", "linux"].includes(env.platform))
      return {
        supported: false,
        note: protectedCount
          ? `Found ${count} saved password records; ${protectedCount} are locked to this browser by app-bound encryption. Export passwords from the browser's password manager, then choose Import password CSV in Nestor.`
          : PASSWORDS_LOCKED,
      };
    if (env.platform === "win32") {
      const encrypted = await windowsEncryptedKey(profileDirectory);
      encrypted.fill(0);
    }
    return {
      supported: true,
      note:
        env.platform === "darwin"
          ? "macOS asks for Keychain access to read saved passwords."
          : null,
    };
  } catch {
    return {
      supported: false,
      note: "Passwords could not be read. Close the browser and try again, or import a CSV.",
    };
  } finally {
    await snapshot?.dispose().catch(() => undefined);
  }
}

async function resolveSources(
  env: ImportEnvironment,
): Promise<ResolvedSource[]> {
  const sources: ResolvedSource[] = [];
  for (const family of CHROMIUM_FAMILIES) {
    for (const root of familyRoots(family, env)) {
      for (const profile of await chromiumProfiles(root)) {
        const cookiesPath = await chromiumCookiesPath(profile.directory);
        const support = await chromiumSupport(cookiesPath, env);
        const passwordImport = await passwordSupport(profile.directory, env);
        sources.push({
          id: sourceIdFor(`${family.browser}:${profile.directory}`),
          browser: family.browser,
          browserLabel: family.label,
          profileLabel: profile.label,
          supported: !!cookiesPath && support.supported,
          note: cookiesPath ? support.note : "No cookies in this profile.",
          passwordImport,
          cookiesPath,
          profileDirectory: profile.directory,
          family,
        });
      }
    }
  }
  for (const root of familyRoots(FIREFOX_FAMILY, env)) {
    for (const profile of await firefoxProfiles(root)) {
      sources.push({
        id: sourceIdFor(`firefox:${profile.directory}`),
        browser: "firefox",
        browserLabel: FIREFOX_FAMILY.label,
        profileLabel: profile.label,
        supported: true,
        note: null,
        passwordImport: { supported: false, note: PASSWORDS_LOCKED },
        cookiesPath: path.join(profile.directory, "cookies.sqlite"),
        profileDirectory: profile.directory,
        family: FIREFOX_FAMILY,
      });
    }
  }
  return sources;
}

export async function listBrowserImportSources(
  env: ImportEnvironment = defaultImportEnvironment(),
): Promise<DesktopBrowserImportSources> {
  const sources = (await resolveSources(env)).map(
    ({ cookiesPath, profileDirectory, family, ...source }) => {
      void cookiesPath;
      void profileDirectory;
      void family;
      return source;
    },
  );
  return {
    sources,
    note: sources.length
      ? null
      : "No browser profiles with cookies or saved passwords were found on this device.",
  };
}

/** Chromium stores expiry as microseconds since 1601-01-01. */
const CHROMIUM_EPOCH_OFFSET_SECONDS = 11_644_473_600;
const CHROMIUM_SALT = "saltysalt";
const CHROMIUM_IV = Buffer.alloc(16, 0x20);

export function deriveChromiumKey(
  password: string,
  iterations: number,
): Buffer {
  return pbkdf2Sync(password, CHROMIUM_SALT, iterations, 16, "sha1");
}

async function chromiumKey(
  family: BrowserFamily,
  env: ImportEnvironment,
): Promise<Buffer> {
  if (env.platform === "linux") return deriveChromiumKey("peanuts", 1);
  if (env.platform !== "darwin" || !family.keychainService)
    throw new Error("unsupported");
  // The Keychain prompt is the user's consent; the password never leaves main.
  const { stdout } = await execFileAsync(
    "/usr/bin/security",
    ["find-generic-password", "-w", "-s", family.keychainService],
    { timeout: 120_000, maxBuffer: 1024 * 1024 },
  );
  const password = stdout.replace(/\r?\n$/, "");
  if (!password) throw new Error("keychain");
  return deriveChromiumKey(password, 1003);
}

/**
 * Decrypts one Chromium cookie value. Schema 24 and later prefix the plain
 * value with a SHA-256 of the host key; that prefix is verified and removed.
 */
export function decryptChromiumCookieValue(
  encrypted: Uint8Array,
  key: Buffer,
  hostKey: string,
  schemaVersion: number,
  platform: NodeJS.Platform = process.platform,
): string | null {
  const buffer = Buffer.from(encrypted);
  if (buffer.length === 0) return "";
  const prefix = buffer.subarray(0, 3).toString("latin1");
  if (prefix !== "v10" && prefix !== "v11") return null;
  if (prefix === "v11" && platform !== "darwin") return null;
  let plain: Buffer | undefined;
  let partial: Buffer | undefined;
  let tail: Buffer | undefined;
  try {
    if (platform === "win32" && (prefix !== "v10" || buffer.length < 32))
      return null;
    if (platform === "win32") {
      const decipher = createDecipheriv(
        "aes-256-gcm",
        key,
        buffer.subarray(3, 15),
      );
      decipher.setAuthTag(buffer.subarray(-16));
      partial = decipher.update(buffer.subarray(15, -16));
      tail = decipher.final();
    } else {
      const decipher = createDecipheriv("aes-128-cbc", key, CHROMIUM_IV);
      partial = decipher.update(buffer.subarray(3));
      tail = decipher.final();
    }
    plain = Buffer.concat([partial, tail]);
    if (schemaVersion >= 24) {
      if (plain.length < 32) return null;
      const digest = createHash("sha256").update(hostKey, "utf8").digest();
      if (!digest.equals(plain.subarray(0, 32))) return null;
      return plain.subarray(32).toString("utf8");
    }
    return plain.toString("utf8");
  } catch {
    return null;
  } finally {
    partial?.fill(0);
    tail?.fill(0);
    plain?.fill(0);
    buffer.fill(0);
  }
}

async function windowsPasswordKey(profileDirectory: string): Promise<Buffer> {
  const encrypted = await windowsEncryptedKey(profileDirectory);
  try {
    const key = await unprotectWindowsCurrentUserData(encrypted.subarray(5));
    if (key.length === 32) return key;
    key.fill(0);
    throw new Error("Windows key is unavailable.");
  } finally {
    encrypted.fill(0);
  }
}

/** Main-only explicit import. Uses the same Keychain consent as cookie import.
 * Windows app-bound encryption and Firefox NSS require exported CSV instead. */
export async function readBrowserPasswords(
  sourceId: string,
  env: ImportEnvironment = defaultImportEnvironment(),
): Promise<{
  values: PasswordImportValue[];
  unsupported: boolean;
  counts: Omit<
    BrowserPasswordImportCounts,
    "added" | "updated" | "upgradedToHttps" | "alreadySaved"
  >;
}> {
  const counts = {
    locked: 0,
    unsupportedEncryption: 0,
    unreadable: 0,
    androidApp: 0,
    unsupportedOrigin: 0,
    invalid: 0,
    couldNotSave: 0,
  };
  const source = (await resolveSources(env)).find(
    (item) => item.id === sourceId,
  );
  if (!source || source.browser === "firefox")
    return { values: [], unsupported: true, counts };
  const key = !source.passwordImport.supported
    ? null
    : await (
        env.platform === "win32"
          ? windowsPasswordKey(source.profileDirectory)
          : chromiumKey(source.family, env)
      ).catch(() => null);
  let snapshot: Awaited<ReturnType<typeof snapshotDatabase>> | null = null;
  const values: PasswordImportValue[] = [];
  try {
    for (const file of await passwordFiles(source.profileDirectory)) {
      snapshot = await snapshotDatabase(file);
      const db = new DatabaseSync(snapshot.path, { readOnly: true });
      try {
        const rows = db
          .prepare(
            "SELECT origin_url, username_value, password_value FROM logins WHERE blacklisted_by_user = 0",
          )
          .all();
        for (const row of rows) {
          const encrypted = row.password_value;
          if (!(encrypted instanceof Uint8Array) || !encrypted.length) {
            counts.invalid++;
            continue;
          }
          const prefix = Buffer.from(encrypted.subarray(0, 3)).toString(
            "latin1",
          );
          if (prefix === "v20") {
            counts.locked++;
            continue;
          }
          if (
            prefix !== "v10" &&
            !(prefix === "v11" && env.platform === "darwin")
          ) {
            counts.unsupportedEncryption++;
            continue;
          }
          const password = key
            ? decryptChromiumCookieValue(encrypted, key, "", 0, env.platform)
            : null;
          if (password === null) {
            counts.unreadable++;
            continue;
          }
          if (!password || typeof row.username_value !== "string") {
            counts.invalid++;
            continue;
          }
          const origin = passwordImportOrigin(
            typeof row.origin_url === "string" ? row.origin_url : "",
          );
          if ("skipped" in origin) {
            counts[origin.skipped]++;
            continue;
          }
          if (row.username_value.length > 1000 || password.length > 10000) {
            counts.couldNotSave++;
            continue;
          }
          values.push({
            ...origin,
            username: row.username_value,
            password,
          });
        }
      } finally {
        db.close();
      }
      await snapshot.dispose();
      snapshot = null;
    }
    return {
      values,
      unsupported: !source.passwordImport.supported,
      counts,
    };
  } finally {
    key?.fill(0);
    await snapshot?.dispose().catch(() => undefined);
  }
}

/**
 * Counts only; never include origins, account identifiers or secret material.
 * Each reason a row is left out has its own count: an expired cookie costs
 * nothing, while a partitioned or unreadable one can be a live sign-in.
 */
interface ImportDiagnostics {
  found: number;
  appBound: number;
  unsupportedEncryption: number;
  decryptFailed: number;
  expired: number;
  partitioned: number;
  invalid: number;
  googleCookies: number;
}

function emptyDiagnostics(): ImportDiagnostics {
  return {
    found: 0,
    appBound: 0,
    unsupportedEncryption: 0,
    decryptFailed: 0,
    expired: 0,
    partitioned: 0,
    invalid: 0,
    googleCookies: 0,
  };
}

type CookieSkipReason = "expired" | "partitioned" | "invalid";

interface ChromiumCookieRow {
  host_key: string;
  name: string;
  value: string;
  encrypted_value: Uint8Array | null;
  path: string;
  expires_utc: number;
  is_secure: number;
  is_httponly: number;
  samesite: number;
  has_expires: number;
  top_frame_site_key?: string | null;
}

/**
 * Chromium and Firefox both store 2 = Strict, 1 = Lax and 0 = None. Chromium
 * refuses SameSite=None on an insecure cookie, so that case is left unset.
 */
function sameSiteFor(
  value: number,
  secure: boolean,
): NonNullable<CookiesSetDetails["sameSite"]> {
  if (value === 2) return "strict";
  if (value === 1) return "lax";
  if (value === 0 && secure) return "no_restriction";
  return "unspecified";
}

function cookieUrl(hostKey: string, cookiePath: string, secure: boolean) {
  const hostname = hostKey.replace(/^\./, "");
  if (
    !/^[a-zA-Z0-9.-]+$/.test(hostname) ||
    hostname.includes("..") ||
    hostname.endsWith(".") ||
    !cookiePath.startsWith("/")
  )
    return null;
  try {
    const url = new URL(
      `${secure ? "https" : "http"}://${hostname}${cookiePath}`,
    );
    return url.hostname === hostname.toLowerCase() ? url.href : null;
  } catch {
    return null;
  }
}

function chromiumExpiry(row: ChromiumCookieRow): number | null {
  return row.has_expires === 1 && row.expires_utc > 0
    ? row.expires_utc / 1_000_000 - CHROMIUM_EPOCH_OFFSET_SECONDS
    : null;
}

/** Why a Chromium row cannot be written to Nestor's session, if it cannot. */
export function chromiumCookieSkipReason(
  row: ChromiumCookieRow,
  now = Date.now() / 1000,
): CookieSkipReason | null {
  if (row.top_frame_site_key) return "partitioned";
  if (!cookieUrl(row.host_key, row.path || "/", row.is_secure === 1))
    return "invalid";
  const expires = chromiumExpiry(row);
  return expires !== null && expires <= now ? "expired" : null;
}

export function chromiumCookieToDetails(
  row: ChromiumCookieRow,
  value: string,
  now = Date.now() / 1000,
): CookiesSetDetails | null {
  if (chromiumCookieSkipReason(row, now)) return null;
  const secure = row.is_secure === 1;
  const url = cookieUrl(row.host_key, row.path || "/", secure);
  if (!url) return null;
  const expires = chromiumExpiry(row);
  return {
    url,
    name: row.name,
    value,
    path: row.path || "/",
    ...(row.host_key.startsWith(".") ? { domain: row.host_key } : {}),
    secure,
    httpOnly: row.is_httponly === 1,
    ...(expires !== null ? { expirationDate: expires } : {}),
    sameSite: sameSiteFor(row.samesite, secure),
  };
}

interface FirefoxCookieRow {
  host: string;
  name: string;
  value: string;
  path: string;
  expiry: number;
  isSecure: number;
  isHttpOnly: number;
  sameSite: number;
  originAttributes?: string | null;
}

/** Why a Firefox row cannot be written to Nestor's session, if it cannot. */
export function firefoxCookieSkipReason(
  row: FirefoxCookieRow,
  now = Date.now() / 1000,
): CookieSkipReason | null {
  // Firefox uses the suffix to keep container and partitioned cookies apart.
  // The destination has one default context and cannot preserve that scope.
  if (row.originAttributes) return "partitioned";
  if (!cookieUrl(row.host, row.path || "/", row.isSecure === 1))
    return "invalid";
  return row.expiry > 0 && row.expiry <= now ? "expired" : null;
}

export function firefoxCookieToDetails(
  row: FirefoxCookieRow,
  now = Date.now() / 1000,
): CookiesSetDetails | null {
  if (firefoxCookieSkipReason(row, now)) return null;
  const secure = row.isSecure === 1;
  const url = cookieUrl(row.host, row.path || "/", secure);
  if (!url) return null;
  return {
    url,
    name: row.name,
    value: row.value,
    path: row.path || "/",
    ...(row.host.startsWith(".") ? { domain: row.host } : {}),
    secure,
    httpOnly: row.isHttpOnly === 1,
    ...(row.expiry > 0 ? { expirationDate: row.expiry } : {}),
    sameSite: sameSiteFor(row.sameSite, secure),
  };
}

export async function snapshotDatabase(source: string): Promise<{
  path: string;
  dispose: () => Promise<void>;
}> {
  // The browser may hold the live file open; a private copy is read instead.
  const directory = await mkdtemp(path.join(tmpdir(), "nestor-import-"));
  const target = path.join(directory, "cookies.sqlite");
  try {
    await copyFile(source, target);
    for (const suffix of ["-wal", "-journal"]) {
      try {
        await copyFile(`${source}${suffix}`, `${target}${suffix}`);
      } catch (error) {
        // A locked WAL is not an absent WAL: using just the base file could
        // silently omit recent sign-ins/passwords or read an inconsistent copy.
        if (
          !(
            error instanceof Error &&
            "code" in error &&
            error.code === "ENOENT"
          )
        )
          throw error;
      }
    }
    return {
      path: target,
      dispose: () => rm(directory, { recursive: true, force: true }),
    };
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
}

/** BigInt columns become numbers; precision loss only affects far-future expiry. */
function numericRow(row: Record<string, unknown>): Record<string, unknown> {
  const output: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row))
    output[key] = typeof value === "bigint" ? Number(value) : value;
  return output;
}

export function readChromiumCookies(
  file: string,
  key: Buffer,
  platform: NodeJS.Platform = process.platform,
): CookiesSetDetails[] {
  return readChromiumCookieStore(file, key, platform).cookies;
}

export function readChromiumCookieStore(
  file: string,
  key: Buffer | null,
  platform: NodeJS.Platform = process.platform,
): { cookies: CookiesSetDetails[]; diagnostics: ImportDiagnostics } {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const meta = db
      .prepare("SELECT value FROM meta WHERE key = 'version'")
      .get() as { value?: unknown } | undefined;
    const schemaVersion = Number(meta?.value ?? 0);
    const columns = new Set(
      (
        db.prepare("PRAGMA table_info(cookies)").all() as { name: string }[]
      ).map((column) => column.name),
    );
    const partitionColumn = columns.has("top_frame_site_key")
      ? "top_frame_site_key"
      : "NULL AS top_frame_site_key";
    // Chromium expiry stamps exceed 2^53, so integers are read as BigInt.
    const statement = db.prepare(
      `SELECT host_key, name, value, encrypted_value, path, expires_utc, is_secure, is_httponly, samesite, has_expires, ${partitionColumn} FROM cookies`,
    );
    statement.setReadBigInts(true);
    const rows = statement
      .all()
      .map(numericRow) as unknown as ChromiumCookieRow[];
    const cookies: CookiesSetDetails[] = [];
    const diagnostics = emptyDiagnostics();
    for (const row of rows) {
      diagnostics.found++;
      const skip = chromiumCookieSkipReason(row);
      if (skip) {
        diagnostics[skip]++;
        continue;
      }
      // Importing Google cookies can overwrite a sign-in made in Nestor.
      if (isGoogleAccountHost(row.host_key)) {
        diagnostics.googleCookies++;
        continue;
      }
      const encrypted = row.encrypted_value;
      const prefix = encrypted?.length
        ? Buffer.from(encrypted.subarray(0, 3)).toString("latin1")
        : null;
      if (prefix === "v20") {
        diagnostics.appBound++;
        continue;
      }
      if (
        prefix !== null &&
        prefix !== "v10" &&
        !(prefix === "v11" && platform === "darwin")
      ) {
        diagnostics.unsupportedEncryption++;
        continue;
      }
      const value =
        encrypted && encrypted.length > 0
          ? key
            ? decryptChromiumCookieValue(
                encrypted,
                key,
                row.host_key,
                schemaVersion,
                platform,
              )
            : null
          : row.value;
      if (value === null) {
        diagnostics.decryptFailed++;
        continue;
      }
      const details = chromiumCookieToDetails(row, value);
      if (details) cookies.push(details);
    }
    return { cookies, diagnostics };
  } finally {
    db.close();
  }
}

export function readFirefoxCookies(file: string): CookiesSetDetails[] {
  return readFirefoxCookieStore(file).cookies;
}

export function readFirefoxCookieStore(file: string): {
  cookies: CookiesSetDetails[];
  diagnostics: ImportDiagnostics;
} {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    // Firefox migrated expiry from Unix seconds to milliseconds in schema 16.
    const version = Number(
      db.prepare("PRAGMA user_version").get()?.user_version,
    );
    const expiry = version >= 16 ? "expiry / 1000.0 AS expiry" : "expiry";
    const statement = db.prepare(
      `SELECT host, name, value, path, ${expiry}, isSecure, isHttpOnly, sameSite, originAttributes FROM moz_cookies`,
    );
    statement.setReadBigInts(true);
    const rows = statement
      .all()
      .map(numericRow) as unknown as FirefoxCookieRow[];
    const cookies: CookiesSetDetails[] = [];
    const diagnostics = emptyDiagnostics();
    for (const row of rows) {
      diagnostics.found++;
      const skip = firefoxCookieSkipReason(row);
      if (skip) {
        diagnostics[skip]++;
        continue;
      }
      if (isGoogleAccountHost(row.host)) {
        diagnostics.googleCookies++;
        continue;
      }
      const details = firefoxCookieToDetails(row);
      if (details) cookies.push(details);
    }
    return { cookies, diagnostics };
  } finally {
    db.close();
  }
}

/** google.com and its country and service hosts (accounts, mail, youtube). */
export function isGoogleAccountHost(hostname: string): boolean {
  const host = hostname.replace(/^\./u, "").toLowerCase();
  return (
    /(^|\.)google\.(?:com|[a-z]{2}|(?:co|com)\.[a-z]{2})$/u.test(host) ||
    /(^|\.)youtube\.com$/u.test(host)
  );
}

function normalizeCookieDomain(
  domain: string | undefined,
  url?: string,
): string {
  const raw = (domain ?? "").trim();
  if (raw) return raw.replace(/^\./u, "").toLowerCase();
  if (!url) return "";
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

function normalizeCookiePath(cookiePath: string | undefined): string {
  const trimmed = (cookiePath ?? "").trim();
  return trimmed || "/";
}

function liveCookieKey(
  name: string,
  normalizedDomain: string,
  cookiePath: string,
): string {
  return `${name}\0${normalizedDomain}\0${cookiePath}`;
}

function collectLiveCookieKeys(
  existing: readonly Electron.Cookie[],
  nowSeconds = Date.now() / 1000,
): Set<string> {
  const keys = new Set<string>();
  for (const cookie of existing) {
    if (
      typeof cookie.expirationDate === "number" &&
      cookie.expirationDate <= nowSeconds
    ) {
      continue;
    }
    const name = cookie.name;
    const domain = normalizeCookieDomain(cookie.domain);
    if (!name || !domain) continue;
    keys.add(liveCookieKey(name, domain, normalizeCookiePath(cookie.path)));
  }
  return keys;
}

function matchesExistingLiveCookie(
  cookie: CookiesSetDetails,
  existingKeys: ReadonlySet<string>,
): boolean {
  if (existingKeys.size === 0) return false;
  const name = cookie.name;
  const domain = normalizeCookieDomain(cookie.domain, cookie.url);
  if (!name || !domain) return false;
  return existingKeys.has(
    liveCookieKey(name, domain, normalizeCookiePath(cookie.path)),
  );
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
  let cookies: CookiesSetDetails[] = [];
  let diagnostics: ImportDiagnostics | null = null;
  const snapshot = await snapshotDatabase(source.cookiesPath).catch(() => null);
  if (!snapshot)
    return result(
      "failed",
      `Close ${source.browserLabel} and try importing its cookies again.`,
    );
  try {
    if (source.family.browser === "firefox")
      ({ cookies, diagnostics } = readFirefoxCookieStore(snapshot.path));
    else {
      let key: Buffer | null = null;
      try {
        if (env.platform === "win32" || env.platform === "darwin") {
          ({ cookies, diagnostics } = readChromiumCookieStore(
            snapshot.path,
            null,
            env.platform,
          ));
          // Readable plaintext and skipped rows don't need a key. Request
          // access only if a remaining eligible cookie needs decryption.
          if (diagnostics.decryptFailed)
            key =
              env.platform === "win32"
                ? await windowsPasswordKey(source.profileDirectory).catch(
                    () => null,
                  )
                : await chromiumKey(source.family, env);
        } else key = await chromiumKey(source.family, env);
      } catch {
        return result(
          env.platform === "darwin" ? "cancelled" : "failed",
          env.platform === "darwin"
            ? `Keychain access was not granted, so nothing was imported from ${source.browserLabel}.`
            : `Nestor could not unlock cookies from ${source.browserLabel}. You can sign in directly in Nestor.`,
        );
      }
      try {
        if (key)
          ({ cookies, diagnostics } = readChromiumCookieStore(
            snapshot.path,
            key,
            env.platform,
          ));
      } finally {
        key?.fill(0);
      }
    }
  } catch {
    return result(
      "failed",
      `Nestor could not read cookies from ${source.browserLabel}. Close it and try again.`,
    );
  } finally {
    await snapshot.dispose().catch(() => undefined);
  }
  traceEvent("browser_import_inventory", {
    browser: source.browserLabel,
    diagnostics,
    eligibleCookieCount: cookies.length,
    eligibleHosts: [...new Set(cookies.map((c) => new URL(c.url).hostname))],
  });
  // Every cookie found is counted once: copied, or left out for one named
  // reason. The dialog lists them under what came over; the model gets the
  // same numbers in the result.
  const counts = (
    refused: number,
    existingSessions: number,
  ): DesktopBrowserImportCounts | undefined =>
    diagnostics
      ? {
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
        }
      : undefined;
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
      counts(0, 0),
    );
  let imported = 0;
  let existingSessions = 0;
  let refused = 0;
  const sites = new Set<string>();
  const preservedSites = new Set<string>();
  const cookieStore = host.getSession().cookies;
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
      existingSessions++;
      preservedSites.add(new URL(cookie.url).hostname.replace(/^www\./, ""));
      continue;
    }
    try {
      await cookieStore.set(cookie);
      imported++;
      sites.add(new URL(cookie.url).hostname.replace(/^www\./, ""));
    } catch {
      refused++;
      /* Do not log cookie material, including values embedded in exceptions. */
    }
  }
  traceEvent("browser_import_written", {
    importedCookieCount: imported,
    importedHosts: [...sites],
    preservedCookieCount: existingSessions,
    preservedHosts: [...preservedSites],
    signInVerified: false,
  });
  try {
    await cookieStore.flushStore();
  } catch {
    return result(
      "failed",
      "The copied cookies could not be saved. Sign in to the sites you need here instead.",
      imported,
      sites.size,
      googleSignInNotice,
      counts(refused, existingSessions),
    );
  }
  const preservedPhrase = `existing Nestor cookies for ${preservedSites.size.toLocaleString("en-US")} ${preservedSites.size === 1 ? "site" : "sites"} so your current sign-ins stay intact`;
  const status: DesktopBrowserImportResult["status"] =
    imported > 0 || (existingSessions > 0 && refused === 0)
      ? "imported"
      : "failed";
  const message =
    imported > 0
      ? existingSessions > 0
        ? `Copied ${imported.toLocaleString("en-US")} ${imported === 1 ? "cookie" : "cookies"} for ${sites.size.toLocaleString("en-US")} ${sites.size === 1 ? "site" : "sites"} from ${source.browserLabel}, and kept ${preservedPhrase}. Sites that use them may keep you signed in. If one asks you to sign in, sign in here.`
        : `Copied ${imported.toLocaleString("en-US")} ${imported === 1 ? "cookie" : "cookies"} for ${sites.size.toLocaleString("en-US")} ${sites.size === 1 ? "site" : "sites"} from ${source.browserLabel}. Sites that use them may keep you signed in. If one asks you to sign in, sign in here.`
      : existingSessions > 0 && refused === 0
        ? `Kept ${preservedPhrase} instead of overwriting them from ${source.browserLabel}.`
        : existingSessions > 0
          ? `Nestor's browser refused ${refused.toLocaleString("en-US")} ${refused === 1 ? "cookie" : "cookies"} from ${source.browserLabel}, while keeping ${preservedPhrase}. Sign in to the sites you need here instead.`
          : `Nestor's browser refused all ${cookies.length.toLocaleString("en-US")} cookies from ${source.browserLabel}. Sign in to the sites you need here instead.`;
  return result(
    status,
    message,
    imported,
    sites.size,
    googleSignInNotice,
    counts(refused, existingSessions),
  );
}

/** The device's profiles for the Assistant: names only, never ids or paths. */
export async function listSignInSourcesByName(
  env: ImportEnvironment = defaultImportEnvironment(),
): Promise<BrowserSignInSources> {
  const listed = await listBrowserImportSources(env);
  return {
    sources: listed.sources.map(({ id, passwordImport, ...source }) => {
      void id;
      void passwordImport;
      return source;
    }),
    note: listed.note,
  };
}

/** Imports from the profile the person named by browser and profile name. */
export async function importSignInsByName(
  host: EmbeddedBrowser,
  choice: ImportBrowserSignInsInput,
  env: ImportEnvironment = defaultImportEnvironment(),
): Promise<DesktopBrowserImportResult> {
  const label =
    [...CHROMIUM_FAMILIES, FIREFOX_FAMILY].find(
      (family) => family.browser === choice.browser,
    )?.label ?? choice.browser;
  const profiles = (await listBrowserImportSources(env)).sources.filter(
    (source) => source.browser === choice.browser,
  );
  const wanted = choice.profileLabel?.toLowerCase();
  const matches = wanted
    ? profiles.filter((source) => source.profileLabel.toLowerCase() === wanted)
    : profiles;
  // Every profile of a browser this device cannot read gives the same answer.
  const chosen =
    matches.length === 1 ||
    (matches.length > 1 && matches.every((source) => !source.supported))
      ? matches[0]
      : undefined;
  if (!chosen)
    return {
      status: "failed",
      cookieCount: 0,
      siteCount: 0,
      message: profiles.length
        ? `${label} has more than one profile here: ${profiles.map((source) => source.profileLabel).join(", ")}. Say which one.`
        : `No ${label} profile with cookies was found on this device.`,
    };
  return importSignInsFromBrowser(host, { sourceId: chosen.id }, env);
}
