import { DatabaseSync } from "node:sqlite";
import type { CookiesSetDetails } from "electron";
import {
  type ImportDiagnostics,
  emptyDiagnostics,
  type ChromiumCookieRow,
  chromiumCookieSkipReason,
  chromiumCookieToDetails,
  type FirefoxCookieRow,
  firefoxCookieSkipReason,
  firefoxCookieToDetails,
  isGoogleAccountHost,
} from "./cookie-rules";
import { decryptChromiumCookieValue } from "./chromium-keys";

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
