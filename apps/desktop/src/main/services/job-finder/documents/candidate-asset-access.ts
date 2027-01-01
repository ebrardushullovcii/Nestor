import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  CandidateAssetImportInputSchema,
  CandidateAssetImportResultSchema,
  CandidateAssetListResultSchema,
  CandidateAssetSchema,
  type CandidateAssetImportInput,
  type ParsedCandidateAssetImportInput,
  type CandidateAssetImportResult,
  type CandidateAssetListInput,
  type CandidateAssetListResult,
} from "@nestor/contracts";
import {
  supportedMimeByKind,
  describeAcceptedFileTypes,
  CandidateAssetLibraryError,
  detectMime,
  createExtractedTextMetadata,
} from "./candidate-asset-file-types";
import {
  type CandidateAssetLibraryState,
  getAttachableRecord,
  readVerifiedBytes,
  readIndex,
  writeIndex,
  runExclusive,
} from "./candidate-asset-index";
import {
  createActiveLifecycle,
  enforceLifecycleUnsafe,
} from "./candidate-asset-retention";

export function list(
  state: CandidateAssetLibraryState,
  input: CandidateAssetListInput,
): Promise<CandidateAssetListResult> {
  return runExclusive(state, async () => {
    const index = await enforceLifecycleUnsafe(state, state.now());
    return CandidateAssetListResultSchema.parse({
      assets: index.assets
        .map((record) => record.asset)
        .filter((asset) => input.includeDeleted || asset.deletedAt === null)
        .sort((left, right) => right.createdAt.localeCompare(left.createdAt)),
    });
  });
}

export function resolveForApplication(
  state: CandidateAssetLibraryState,
  assetId: string,
) {
  return runExclusive(state, async () => {
    const index = await enforceLifecycleUnsafe(state, state.now());
    const record = getAttachableRecord(index, assetId);
    await readVerifiedBytes(state, record);
    return {
      asset: record.asset,
      loadVerifiedBytes: () =>
        runExclusive(state, async () => {
          const refreshedIndex = await enforceLifecycleUnsafe(
            state,
            state.now(),
          );
          const refreshedRecord = getAttachableRecord(refreshedIndex,
            assetId,
          );
          return readVerifiedBytes(state, refreshedRecord);
        }),
    };
  });
}

/**
 * Writes a read-only copy of a saved file, under the name the person knows
 * it by, into `directory` and returns its path. The stored copy is never
 * handed out, so viewing can not change what an application attaches.
 */
export function writeViewingCopy(
  state: CandidateAssetLibraryState,
  assetId: string,
  directory: string,
): Promise<string> {
  return runExclusive(state, async () => {
    const index = await enforceLifecycleUnsafe(state, state.now());
    const record = index.assets.find(
      (candidate) => candidate.asset.id === assetId,
    );
    if (!record || record.asset.deletedAt !== null) {
      throw new CandidateAssetLibraryError(
        "This file is no longer saved in Job Finder.",
      );
    }
    const bytes = await readVerifiedBytes(state, record);
    const viewingDirectory = path.join(directory, randomUUID());
    await mkdir(viewingDirectory, { recursive: true, mode: 0o700 });
    const viewingPath = path.join(
      viewingDirectory,
      path.basename(record.asset.originalName),
    );
    await writeFile(viewingPath, bytes, { mode: 0o400 });
    return viewingPath;
  });
}

export function importFromSourcePath(
  state: CandidateAssetLibraryState,
  sourcePath: string,
  rawInput: CandidateAssetImportInput,
): Promise<CandidateAssetImportResult> {
  const input = CandidateAssetImportInputSchema.parse(rawInput);
  return runExclusive(state, async () => {
    await enforceLifecycleUnsafe(state, state.now());
    return importUnsafe(state, sourcePath, input);
  });
}

async function importUnsafe(
  state: CandidateAssetLibraryState,
  sourcePath: string,
  input: ParsedCandidateAssetImportInput,
): Promise<CandidateAssetImportResult> {
  const sourceStats = await stat(sourcePath).catch(() => null);
  if (!sourceStats?.isFile()) {
    throw new CandidateAssetLibraryError("Select a readable file to import.");
  }
  if (sourceStats.size <= 0) {
    throw new CandidateAssetLibraryError("The selected file is empty.");
  }

  const bytes = await readFile(sourcePath);
  if (bytes.byteLength !== sourceStats.size) {
    throw new CandidateAssetLibraryError(
      "The selected file changed while it was being imported.",
    );
  }
  const originalName = path.basename(sourcePath);
  const mime = detectMime(bytes, originalName);
  if (!mime || !supportedMimeByKind[input.kind].has(mime)) {
    throw new CandidateAssetLibraryError(
      `${path.extname(originalName).replace(".", "").toUpperCase() || "That"} files cannot be saved under ${input.kind.replaceAll("_", " ")}. This category accepts ${describeAcceptedFileTypes(input.kind)}.`,
    );
  }
  const id = `asset_${randomUUID()}`;
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const extension = path.extname(originalName).toLowerCase();
  const storageName = `${id}${extension}`;
  const destinationPath = path.join(state.rootDirectory, storageName);
  const temporaryPath = `${destinationPath}.importing`;
  await mkdir(state.rootDirectory, { recursive: true, mode: 0o700 });

  try {
    await writeFile(temporaryPath, bytes, { flag: "wx", mode: 0o600 });
    const copiedBytes = await readFile(temporaryPath);
    const copiedSha256 = createHash("sha256").update(copiedBytes).digest("hex");
    if (copiedSha256 !== sha256) {
      throw new CandidateAssetLibraryError(
        "The imported copy failed integrity verification.",
      );
    }
    await rename(temporaryPath, destinationPath);

    const createdAt = state.now().toISOString();
    const asset = CandidateAssetSchema.parse({
      id,
      kind: input.kind,
      originalName,
      mime,
      byteSize: bytes.byteLength,
      sha256,
      createdAt,
      sensitivity: input.sensitivity,
      consentScope: input.consentScope,
      retention: input.retention,
      deletedAt: null,
      lifecycle: createActiveLifecycle(input.retention, createdAt),
      extractedText: createExtractedTextMetadata(bytes, mime, createdAt),
      forJob: input.forJob,
    });
    const index = await readIndex(state);
    index.assets.push({ asset, storageName });
    await writeIndex(state, index);
    return CandidateAssetImportResultSchema.parse({
      status: "imported",
      asset,
    });
  } catch (error) {
    await rm(temporaryPath, { force: true }).catch(() => undefined);
    await rm(destinationPath, { force: true }).catch(() => undefined);
    throw error;
  }
}
