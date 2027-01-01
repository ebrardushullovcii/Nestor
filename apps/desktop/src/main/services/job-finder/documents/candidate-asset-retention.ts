import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import {
  CandidateAssetDeleteResultSchema,
  CandidateAssetRestoreInputSchema,
  CandidateAssetRestoreResultSchema,
  CandidateAssetSchema,
  CandidateAssetUpdateKindInputSchema,
  CandidateAssetUpdateKindResultSchema,
  type CandidateAssetDeleteResult,
  type CandidateAssetRestoreInput,
  type CandidateAssetRestoreResult,
  type CandidateAssetRetention,
  type CandidateAssetUpdateKindInput,
  type CandidateAssetUpdateKindResult,
} from "@nestor/contracts";
import {
  supportedMimeByKind,
  describeAcceptedFileTypes,
  CandidateAssetLibraryError,
} from "./candidate-asset-file-types";
import {
  ASSET_STORAGE_NAME_PATTERN,
  type CandidateAssetLibraryState,
  type InternalCandidateAssetRecord,
  type CandidateAssetIndex,
  readVerifiedBytes,
  readIndex,
  writeIndex,
  runExclusive,
} from "./candidate-asset-index";

const DAY_IN_MILLISECONDS = 24 * 60 * 60 * 1_000;

const TRASH_GRACE_DAYS = 7;

const ORPHAN_RECOVERY_GRACE_MILLISECONDS = 60 * 60 * 1_000;

const ASSET_IMPORTING_NAME_PATTERN =
  /^asset_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.[a-z0-9]+\.importing$/;

function addDays(timestamp: string, days: number) {
  return new Date(
    new Date(timestamp).getTime() + days * DAY_IN_MILLISECONDS,
  ).toISOString();
}

function getExpiresAt(
  retention: CandidateAssetRetention,
  retentionStartedAt: string,
) {
  if (retention === "until_deleted") return null;
  return addDays(retentionStartedAt, retention === "30_days" ? 30 : 90);
}

export function createActiveLifecycle(
  retention: CandidateAssetRetention,
  retentionStartedAt: string,
) {
  return {
    retentionStartedAt,
    expiresAt: getExpiresAt(retention, retentionStartedAt),
    deletionReason: null,
    purgeAt: null,
  } as const;
}

export function softDelete(
  state: CandidateAssetLibraryState,
  assetId: string,
): Promise<CandidateAssetDeleteResult> {
  return runExclusive(state, async () => {
    const timestamp = state.now().toISOString();
    const index = await enforceLifecycleUnsafe(state, new Date(timestamp));
    const record = index.assets.find(
      (candidate) => candidate.asset.id === assetId,
    );
    if (!record)
      throw new CandidateAssetLibraryError("Candidate asset was not found.");
    if (record.asset.deletedAt === null) {
      record.asset = CandidateAssetSchema.parse({
        ...record.asset,
        deletedAt: timestamp,
        lifecycle: {
          ...(record.asset.lifecycle ??
            createActiveLifecycle(
              record.asset.retention,
              record.asset.createdAt,
            )),
          deletionReason: "removed",
          purgeAt: addDays(timestamp, TRASH_GRACE_DAYS),
        },
      });
      await writeIndex(state, index);
    }
    return CandidateAssetDeleteResultSchema.parse({ asset: record.asset });
  });
}

export function restore(
  state: CandidateAssetLibraryState,
  rawInput: CandidateAssetRestoreInput,
): Promise<CandidateAssetRestoreResult> {
  const input = CandidateAssetRestoreInputSchema.parse(rawInput);
  return runExclusive(state, async () => {
    const timestamp = state.now().toISOString();
    const index = await enforceLifecycleUnsafe(state, new Date(timestamp));
    const record = index.assets.find(
      (candidate) => candidate.asset.id === input.assetId,
    );
    if (!record) {
      throw new CandidateAssetLibraryError(
        "Candidate asset is no longer available in Trash.",
      );
    }
    if (record.asset.deletedAt === null) {
      throw new CandidateAssetLibraryError(
        "Candidate asset is already active.",
      );
    }

    await readVerifiedBytes(state, record);
    record.asset = CandidateAssetSchema.parse({
      ...record.asset,
      retention: input.retention,
      deletedAt: null,
      lifecycle: createActiveLifecycle(input.retention, timestamp),
    });
    await writeIndex(state, index);
    return CandidateAssetRestoreResultSchema.parse({ asset: record.asset });
  });
}

export function updateKind(
  state: CandidateAssetLibraryState,
  rawInput: CandidateAssetUpdateKindInput,
): Promise<CandidateAssetUpdateKindResult> {
  const input = CandidateAssetUpdateKindInputSchema.parse(rawInput);
  return runExclusive(state, async () => {
    const index = await enforceLifecycleUnsafe(state, state.now());
    const record = index.assets.find(
      (candidate) => candidate.asset.id === input.assetId,
    );
    if (!record || record.asset.deletedAt !== null) {
      throw new CandidateAssetLibraryError(
        "This file is no longer saved in Job Finder.",
      );
    }
    if (!supportedMimeByKind[input.kind].has(record.asset.mime)) {
      throw new CandidateAssetLibraryError(
        `This file cannot be saved under ${input.kind.replaceAll("_", " ")}. This category accepts ${describeAcceptedFileTypes(input.kind)}.`,
      );
    }
    if (record.asset.kind !== input.kind) {
      record.asset = CandidateAssetSchema.parse({
        ...record.asset,
        kind: input.kind,
      });
      await writeIndex(state, index);
    }
    return CandidateAssetUpdateKindResultSchema.parse({
      asset: record.asset,
    });
  });
}

export function enforceLifecycle(
  state: CandidateAssetLibraryState,
): Promise<void> {
  return runExclusive(state, async () => {
    await enforceLifecycleUnsafe(state, state.now());
  });
}

export async function enforceLifecycleUnsafe(
  state: CandidateAssetLibraryState,
  now: Date,
) {
  const index = await readIndex(state);
  await recoverOrphanFilesUnsafe(state, index, now);
  const nowTimestamp = now.toISOString();
  const retainedRecords: InternalCandidateAssetRecord[] = [];
  let changed = false;

  for (const record of index.assets) {
    let asset = record.asset;
    if (!asset.lifecycle) {
      const lifecycle = createActiveLifecycle(asset.retention, asset.createdAt);
      const legacyExpiredAt =
        asset.deletedAt !== null &&
        lifecycle.expiresAt !== null &&
        asset.deletedAt >= lifecycle.expiresAt
          ? lifecycle.expiresAt
          : null;
      asset = CandidateAssetSchema.parse({
        ...asset,
        deletedAt: legacyExpiredAt ?? asset.deletedAt,
        lifecycle:
          asset.deletedAt === null
            ? lifecycle
            : {
                ...lifecycle,
                deletionReason: legacyExpiredAt ? "expired" : "removed",
                purgeAt: addDays(
                  legacyExpiredAt ?? asset.deletedAt,
                  TRASH_GRACE_DAYS,
                ),
              },
      });
      changed = true;
    }

    if (
      asset.deletedAt === null &&
      asset.lifecycle?.expiresAt !== null &&
      asset.lifecycle?.expiresAt !== undefined &&
      asset.lifecycle.expiresAt <= nowTimestamp
    ) {
      const expiredAt = asset.lifecycle.expiresAt;
      asset = CandidateAssetSchema.parse({
        ...asset,
        deletedAt: expiredAt,
        lifecycle: {
          ...asset.lifecycle,
          deletionReason: "expired",
          purgeAt: addDays(expiredAt, TRASH_GRACE_DAYS),
        },
      });
      changed = true;
    }

    if (
      asset.deletedAt !== null &&
      asset.lifecycle?.purgeAt !== null &&
      asset.lifecycle?.purgeAt !== undefined &&
      asset.lifecycle.purgeAt <= nowTimestamp
    ) {
      await state.deleteStoredFile(
        path.join(state.rootDirectory, record.storageName),
      );
      changed = true;
      continue;
    }

    record.asset = asset;
    retainedRecords.push(record);
  }

  if (changed) {
    index.assets = retainedRecords;
    await writeIndex(state, index);
  }
  return index;
}

async function recoverOrphanFilesUnsafe(
  state: CandidateAssetLibraryState,
  index: CandidateAssetIndex,
  now: Date,
) {
  const indexedStorageNames = new Set(
    index.assets.map((record) => record.storageName),
  );
  const entries = await readdir(state.rootDirectory, { withFileTypes: true });

  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const isStoredAsset = ASSET_STORAGE_NAME_PATTERN.test(entry.name);
    const isImportingAsset = ASSET_IMPORTING_NAME_PATTERN.test(entry.name);
    if (!isStoredAsset && !isImportingAsset) continue;
    if (isStoredAsset && indexedStorageNames.has(entry.name)) continue;

    const filePath = path.join(state.rootDirectory, entry.name);
    const fileStats = await stat(filePath).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return null;
        throw error;
      },
    );
    if (!fileStats?.isFile()) continue;
    if (
      now.getTime() - fileStats.mtimeMs <
      ORPHAN_RECOVERY_GRACE_MILLISECONDS
    ) {
      continue;
    }

    await state.deleteStoredFile(filePath);
  }
}
