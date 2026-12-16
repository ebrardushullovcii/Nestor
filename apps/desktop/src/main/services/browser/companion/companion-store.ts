import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  CompanionPairedBrowserSchema,
  type CompanionPairedBrowser,
} from "@nestor/contracts";
import type { SafeStorage } from "electron";

interface PairRecord {
  browser: CompanionPairedBrowser;
  token: string;
}

type Encryption = Pick<
  SafeStorage,
  | "isEncryptionAvailable"
  | "encryptString"
  | "decryptString"
  | "getSelectedStorageBackend"
>;

// The encrypted file is replaced atomically. Without OS encryption, keep
// this run's pairings in memory and leave any existing ciphertext alone.
export class CompanionStore {
  private records = new Map<string, PairRecord>();
  private readonly disk?: { path: string; encryption: Encryption };

  constructor(userData?: string, encryption?: Encryption) {
    if (
      !userData ||
      !encryption?.isEncryptionAvailable?.() ||
      (process.platform === "linux" &&
        encryption.getSelectedStorageBackend() === "basic_text")
    )
      return;
    const path = join(userData, "browser-companion-store.json");
    this.disk = { path, encryption };
    try {
      const envelope = JSON.parse(readFileSync(path, "utf8")) as {
        encrypted: string;
      };
      const payload: unknown = JSON.parse(
        encryption.decryptString(Buffer.from(envelope.encrypted, "base64")),
      );
      if (!Array.isArray(payload)) throw new Error();
      for (const record of payload as PairRecord[]) {
        const browser = CompanionPairedBrowserSchema.parse(record.browser);
        if (
          typeof record.token !== "string" ||
          !/^[\w-]{43}$/.test(record.token)
        )
          throw new Error();
        this.records.set(browser.id, {
          browser: { ...browser, connected: false, activeTabCount: 0 },
          token: record.token,
        });
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT")
        throw new Error("Could not unlock saved browser pairings.");
    }
  }

  list() {
    return Array.from(this.records.values(), ({ browser }) => ({ ...browser }));
  }
  get(id: string) {
    return this.records.get(id);
  }
  save(record: PairRecord) {
    this.commit(new Map(this.records).set(record.browser.id, record));
  }
  remove(id: string) {
    const next = new Map(this.records);
    next.delete(id);
    this.commit(next);
  }

  private commit(next: Map<string, PairRecord>) {
    if (this.disk) {
      const { path, encryption } = this.disk;
      const temp = path + ".tmp";
      try {
        const encrypted = encryption
          .encryptString(JSON.stringify([...next.values()]))
          .toString("base64");
        writeFileSync(temp, JSON.stringify({ encrypted }), { mode: 0o600 });
        renameSync(temp, path);
      } catch {
        rmSync(temp, { force: true });
        throw new Error("Could not save browser pairings.");
      }
    }
    this.records = next;
  }
}
