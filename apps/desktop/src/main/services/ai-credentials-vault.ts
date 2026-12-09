import {
  AiProviderPresetIdSchema,
  maskAiApiKey,
  type AiProviderPresetId,
} from "@nestor/contracts";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

export interface AiKeyEncryption {
  isEncryptionAvailable(): boolean;
  getSelectedStorageBackend?(): string;
  encryptString(value: string): Buffer;
  decryptString(value: Buffer): string;
}

interface StoredEncryptedKeyRecord {
  ciphertextBase64: string;
  maskedKey: string;
  updatedAt: string;
}

type StoredKeysFile = Partial<
  Record<AiProviderPresetId, StoredEncryptedKeyRecord>
>;

export interface AiKeyMetadata {
  maskedKey: string | null;
  updatedAt: string | null;
  hasSavedKey: boolean;
}

/**
 * OS-encrypted local vault for AI provider API keys.
 *
 * Keys are encrypted with Electron `safeStorage` and stored separately from
 * `job-finder.sqlite` so plaintext secrets never touch SQLite, diagnostics, or
 * IPC payloads.
 */
export class AiCredentialsVault {
  constructor(
    private readonly filePath: string,
    private readonly encryption: AiKeyEncryption,
  ) {}

  available(): boolean {
    try {
      return (
        this.encryption.isEncryptionAvailable() &&
        this.encryption.getSelectedStorageBackend?.() !== "basic_text"
      );
    } catch {
      return false;
    }
  }

  private requireEncryption(): void {
    if (!this.available()) {
      throw new Error(
        "OS keychain encryption is unavailable. Enable your system keychain or configure NESTOR_AI_API_KEY in .env.local.",
      );
    }
  }

  private readFile(): StoredKeysFile {
    if (!existsSync(this.filePath)) return {};
    try {
      const parsed: unknown = JSON.parse(readFileSync(this.filePath, "utf8"));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return {};
      }
      const out: StoredKeysFile = {};
      for (const [key, value] of Object.entries(parsed)) {
        const provider = AiProviderPresetIdSchema.safeParse(key);
        if (!provider.success || !value || typeof value !== "object") continue;
        const record = value as Record<string, unknown>;
        if (
          typeof record.ciphertextBase64 === "string" &&
          record.ciphertextBase64.length > 0 &&
          typeof record.maskedKey === "string" &&
          typeof record.updatedAt === "string"
        ) {
          out[provider.data] = {
            ciphertextBase64: record.ciphertextBase64,
            maskedKey: record.maskedKey,
            updatedAt: record.updatedAt,
          };
        }
      }
      return out;
    } catch {
      return {};
    }
  }

  private writeFile(data: StoredKeysFile): void {
    mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tempPath = `${this.filePath}.${process.pid}.tmp`;
    writeFileSync(tempPath, JSON.stringify(data, null, 2), {
      encoding: "utf8",
      mode: 0o600,
    });
    renameSync(tempPath, this.filePath);
    if (process.platform !== "win32") {
      try {
        chmodSync(this.filePath, 0o600);
      } catch {
        // Best-effort permissions tightening on POSIX.
      }
    }
  }

  saveKey(providerId: AiProviderPresetId, apiKey: string): void {
    this.requireEncryption();
    const trimmed = apiKey.trim();
    if (!trimmed) {
      throw new Error("Enter an API key before saving.");
    }
    const encrypted = this.encryption.encryptString(
      JSON.stringify({ providerId, apiKey: trimmed }),
    );
    const data = this.readFile();
    data[providerId] = {
      ciphertextBase64: encrypted.toString("base64"),
      maskedKey: maskAiApiKey(trimmed) ?? "••••",
      updatedAt: new Date().toISOString(),
    };
    this.writeFile(data);
  }

  readKey(providerId: AiProviderPresetId): string | null {
    if (!this.available()) return null;
    const entry = this.readFile()[providerId];
    if (!entry) return null;
    try {
      const decrypted = this.encryption.decryptString(
        Buffer.from(entry.ciphertextBase64, "base64"),
      );
      const parsed: unknown = JSON.parse(decrypted);
      if (
        !parsed ||
        typeof parsed !== "object" ||
        !("providerId" in parsed) ||
        !("apiKey" in parsed) ||
        parsed.providerId !== providerId ||
        typeof parsed.apiKey !== "string" ||
        !parsed.apiKey.trim()
      ) {
        return null;
      }
      return parsed.apiKey.trim();
    } catch {
      return null;
    }
  }

  getMetadata(providerId: AiProviderPresetId): AiKeyMetadata {
    const entry = this.readFile()[providerId];
    if (!entry) {
      return { maskedKey: null, updatedAt: null, hasSavedKey: false };
    }
    return {
      maskedKey: entry.maskedKey,
      updatedAt: entry.updatedAt,
      hasSavedKey: true,
    };
  }

  clearKey(providerId: AiProviderPresetId): void {
    const data = this.readFile();
    if (!(providerId in data)) return;
    delete data[providerId];
    this.writeFile(data);
  }
}
