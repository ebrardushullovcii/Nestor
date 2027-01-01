import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type {
  DesktopBrowserImportSource,
  DesktopBrowserImportSources,
} from "@nestor/contracts";
import {
  type BrowserFamily,
  CHROMIUM_FAMILIES,
  FIREFOX_FAMILY,
  type ImportEnvironment,
  defaultImportEnvironment,
  type Profile,
  exists,
  familyRoots,
} from "./browser-families";
import { snapshotDatabase } from "./snapshot-database";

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

export interface ResolvedSource extends DesktopBrowserImportSource {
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

export async function passwordFiles(
  profileDirectory: string,
): Promise<string[]> {
  const files: string[] = [];
  for (const name of ["Login Data", "Login Data For Account"]) {
    const file = path.join(profileDirectory, name);
    if (await exists(file)) files.push(file);
  }
  return files;
}

export async function windowsEncryptedKey(
  profileDirectory: string,
): Promise<Buffer> {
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

export async function resolveSources(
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
