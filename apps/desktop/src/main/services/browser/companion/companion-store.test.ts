import { spawn } from "node:child_process";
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
  it("preserves build-ID and capabilities metadata across store reopens while staying compatible with legacy records", () => {
    const withBuildInfo = {
      ...record,
      browser: {
        ...record.browser,
        extensionBuildId: "a1b2c3d4e5f60718",
        capabilities: ["personSend.watch"],
      },
    };
    new CompanionStore(userData, encryption).save(withBuildInfo);
    const reopened = new CompanionStore(userData, encryption);
    expect(reopened.list()).toEqual([
      { ...withBuildInfo.browser, connected: false, activeTabCount: 0 },
    ]);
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

  it(
    "defers Windows EBUSY locked upload cleanup instead of failing and removes it once unlocked",
    async () => {
      const bytes = Buffer.from("%PDF-1.4 locked upload");
      const input = {
        bytes,
        fileName: "resume.pdf",
        sha256: createHash("sha256").update(bytes).digest("hex"),
      };
      const file = await writeVerifiedTempUploadFile(userData, input);
      if (process.platform !== "win32") {
        await expect(file.dispose()).resolves.toBeUndefined();
        expect(await readdir(join(userData, "companion-uploads"))).toEqual([]);
        return;
      }
      const escaped = file.path.replace(/'/g, "''");
      const holder = spawn(
        "powershell",
        [
          "-NoLogo",
          "-NoProfile",
          "-Command",
          `$fs = [System.IO.File]::Open('${escaped}', 'Open', 'Read', 'Read'); Write-Output 'LOCKED'; [Console]::In.ReadLine() | Out-Null; $fs.Close()`,
        ],
        { stdio: ["pipe", "pipe", "pipe"] },
      );
      try {
        await new Promise<void>((resolve, reject) => {
          holder.once("error", reject);
          holder.stdout.once("data", () => resolve());
        });
        // Real Windows FileShare.Read handle triggers EBUSY on unlink/rm;
        // dispose() must defer removal rather than throwing EBUSY or leaking paths.
        await expect(file.dispose()).resolves.toBeUndefined();
        expect(
          (await readdir(join(userData, "companion-uploads"))).length,
        ).toBe(1);
      } finally {
        holder.stdin.write("\n");
        holder.stdin.end();
        await new Promise<void>((resolve) =>
          holder.once("exit", () => resolve()),
        );
      }
      // Deferred retry cleans up the staging directory once the handle closes.
      const deadline = Date.now() + 8_000;
      while (Date.now() < deadline) {
        if ((await readdir(join(userData, "companion-uploads"))).length === 0)
          break;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      expect(await readdir(join(userData, "companion-uploads"))).toEqual([]);
    },
    15_000,
  );
});
