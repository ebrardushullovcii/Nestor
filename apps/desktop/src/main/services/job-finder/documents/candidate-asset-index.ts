import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { CandidateAssetSchema, type CandidateAsset } from "@nestor/contracts";
import { CandidateAssetLibraryError } from "./candidate-asset-file-types";


export const ASSET_STORAGE_NAME_PATTERN =
  /^asset_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.[a-z0-9]+$/;

export interface InternalCandidateAssetRecord {
  asset: CandidateAsset;
  storageName: string;
}

export interface CandidateAssetIndex {
  version: 1;
  assets: InternalCandidateAssetRecord[];
}

function parseCandidateAssetIndex(value: unknown): CandidateAssetIndex {
  if (!value || typeof value !== "object") {
    throw new CandidateAssetLibraryError(
      "The candidate asset index is invalid.",
    );
  }
  const candidate = value as { version?: unknown; assets?: unknown };
  if (candidate.version !== 1 || !Array.isArray(candidate.assets)) {
    throw new CandidateAssetLibraryError(
      "The candidate asset index is invalid.",
    );
  }
  const assets = candidate.assets.map((entry) => {
    if (!entry || typeof entry !== "object") {
      throw new CandidateAssetLibraryError(
        "The candidate asset index is invalid.",
      );
    }
    const record = entry as { asset?: unknown; storageName?: unknown };
    if (
      typeof record.storageName !== "string" ||
      !ASSET_STORAGE_NAME_PATTERN.test(record.storageName)
    ) {
      throw new CandidateAssetLibraryError(
        "The candidate asset index is invalid.",
      );
    }
    return {
      asset: CandidateAssetSchema.parse(record.asset),
      storageName: record.storageName,
    };
  });
  return { version: 1, assets };
}

export interface CandidateAssetLibraryState {
  readonly rootDirectory: string;
  readonly now: () => Date;
  readonly deleteStoredFile: (filePath: string) => Promise<void>;
  writeQueue: Promise<void>;
}

export function getAttachableRecord(
  index: CandidateAssetIndex,
  assetId: string,
) {
  const record = index.assets.find(
    (candidate) => candidate.asset.id === assetId,
  );
  if (!record || record.asset.deletedAt !== null) {
    throw new CandidateAssetLibraryError(
      "The selected candidate asset is no longer available.",
    );
  }
  if (record.asset.consentScope !== "job_application_attachment") {
    throw new CandidateAssetLibraryError(
      "This asset is stored privately but is not approved for application attachments.",
    );
  }
  return record;
}

export async function readVerifiedBytes(
  state: CandidateAssetLibraryState,
  record: InternalCandidateAssetRecord,
) {
  const filePath = path.join(state.rootDirectory, record.storageName);
  const bytes = await readFile(filePath).catch(() => null);
  if (!bytes || bytes.byteLength !== record.asset.byteSize) {
    throw new CandidateAssetLibraryError(
      "The selected asset is missing or changed on disk.",
    );
  }
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  if (sha256 !== record.asset.sha256) {
    throw new CandidateAssetLibraryError(
      "The selected asset failed integrity verification.",
    );
  }
  return Uint8Array.from(bytes);
}

export async function readIndex(
  state: CandidateAssetLibraryState,
): Promise<CandidateAssetIndex> {
  await mkdir(state.rootDirectory, { recursive: true, mode: 0o700 });
  const indexPath = path.join(state.rootDirectory, "index.json");
  const raw = await readFile(indexPath, "utf8").catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    },
  );
  if (raw === null) return { version: 1, assets: [] };
  try {
    return parseCandidateAssetIndex(JSON.parse(raw));
  } catch {
    throw new CandidateAssetLibraryError(
      "The candidate asset index is invalid.",
    );
  }
}

export async function writeIndex(
  state: CandidateAssetLibraryState,
  index: CandidateAssetIndex,
) {
  const parsed = parseCandidateAssetIndex(index);
  const indexPath = path.join(state.rootDirectory, "index.json");
  const temporaryPath = path.join(
    state.rootDirectory,
    `index.${randomUUID()}.tmp`,
  );
  try {
    await writeFile(temporaryPath, JSON.stringify(parsed, null, 2), {
      flag: "wx",
      mode: 0o600,
    });
    await rename(temporaryPath, indexPath);
  } catch (error) {
    await rm(temporaryPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

export function runExclusive<T>(
  state: CandidateAssetLibraryState,
  operation: () => Promise<T>,
): Promise<T> {
  const result = state.writeQueue.then(operation, operation);
  state.writeQueue = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}
