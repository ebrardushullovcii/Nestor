import { DatabaseSync } from "node:sqlite";
import type { BrowserPasswordImportCounts } from "@nestor/contracts";
import type { PasswordImportValue } from "../passwords/password-csv";
import { passwordImportOrigin } from "../passwords/password-origin";
import {
  type ImportEnvironment,
  defaultImportEnvironment,
} from "./browser-families";
import { snapshotDatabase } from "./snapshot-database";
import { passwordFiles, resolveSources } from "./sources";
import {
  chromiumKey,
  decryptChromiumCookieValue,
  windowsPasswordKey,
} from "./chromium-keys";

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
