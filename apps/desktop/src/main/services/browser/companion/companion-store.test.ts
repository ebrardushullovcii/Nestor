import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CompanionStore } from "./companion-store";
import { writeVerifiedTempUploadFile } from "./companion-transport-adapter";

let userData: string;
beforeEach(async () => {
  userData = await mkdtemp(join(tmpdir(), "nestor-store-"));
});
afterEach(async () => {
  await rm(userData, { force: true, recursive: true });
});

const encryption = {
  isEncryptionAvailable: () => true,
  getSelectedStorageBackend: () => "gnome_libsecret" as const,
  encryptString: (plain: string) => Buffer.from(plain).reverse(),
  decryptString: (cipher: Buffer) => Buffer.from(cipher).reverse().toString(),
};
const record = {
  browser: {
    id: "paired",
    name: "Example",
    browserFamily: null,
    profileLabel: null,
    profileDirectory: null,
    connected: true,
    activeTabCount: 4,
    pairedAt: new Date().toISOString(),
    lastSeenAt: null,
    protocolCompatible: true,
    extensionVersion: "1",
  },
  token: randomBytes(32).toString("base64url"),
};
describe("Main-only companion storage", () => {
  it("uses the OS encryption API for the entire store and clears live connection state on reopen", async () => {
    new CompanionStore(userData, encryption).save(record);
    const data = await readFile(
      join(userData, "browser-companion-store.json"),
      "utf8",
    );
    expect(data).not.toContain(record.token);
    expect(data).not.toContain(record.browser.name);
    const reopened = new CompanionStore(userData, encryption);
    expect(reopened.get("paired")?.token === record.token).toBe(true);
    expect(reopened.list()).toEqual([
      { ...record.browser, connected: false, activeTabCount: 0 },
    ]);
    reopened.remove("paired");
    expect(new CompanionStore(userData, encryption).list()).toEqual([]);
  });
  it("never writes a plaintext fallback", async () => {
    const store = new CompanionStore(userData, {
      ...encryption,
      isEncryptionAvailable: () => false,
    });
    store.save(record);
    expect(store.list()).toHaveLength(1);
    expect(await readdir(userData)).toEqual([]);
  });
  it("rejects incorrect hashes before writing and isolates each upload until disposal", async () => {
    const bytes = Buffer.from("Example upload");
    const input = {
      bytes,
      fileName: "../../resume.pdf",
      sha256: createHash("sha256").update(bytes).digest("hex"),
    };
    await expect(
      writeVerifiedTempUploadFile(userData, { ...input, sha256: "bad" }),
    ).rejects.toThrow(/SHA-256/);
    expect(await readdir(userData)).toEqual([]);
    const file = await writeVerifiedTempUploadFile(userData, input);
    expect(dirname(dirname(file.path))).toBe(
      join(userData, "companion-uploads"),
    );
    expect(await readFile(file.path)).toEqual(bytes);
    if (process.platform !== "win32") {
      expect((await stat(dirname(file.path))).mode & 0o777).toBe(0o700);
      expect((await stat(file.path)).mode & 0o777).toBe(0o600);
    }
    await file.dispose();
    expect(await readdir(join(userData, "companion-uploads"))).toEqual([]);
  });
});
