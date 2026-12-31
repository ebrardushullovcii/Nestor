import { execFile } from "node:child_process";
import { createDecipheriv, createHash, pbkdf2Sync } from "node:crypto";
import { promisify } from "node:util";
import { unprotectWindowsCurrentUserData } from "@nestor/os-integration";
import type { BrowserFamily, ImportEnvironment } from "./browser-families";
import { windowsEncryptedKey } from "./sources";

/**
 * Brings sign-ins over from a browser profile already on this device, the
 * way browsers import from each other. The user picks the browser and
 * profile; cookie values are read, decrypted and written only in main, and
 * never logged or sent to the renderer. This sign-in import does not copy
 * passwords, bookmarks, history, partitioned cookies or Google account cookies
 * (ADR 0017). Password import uses the separate encrypted local vault.
 */
const execFileAsync = promisify(execFile);

const CHROMIUM_SALT = "saltysalt";

const CHROMIUM_IV = Buffer.alloc(16, 0x20);

export function deriveChromiumKey(
  password: string,
  iterations: number,
): Buffer {
  return pbkdf2Sync(password, CHROMIUM_SALT, iterations, 16, "sha1");
}

export async function chromiumKey(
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

export async function windowsPasswordKey(
  profileDirectory: string,
): Promise<Buffer> {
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
