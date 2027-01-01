import { rm } from "node:fs/promises";

import type {
  CandidateAssetDeleteResult,
  CandidateAssetImportInput,
  CandidateAssetImportResult,
  CandidateAssetListInput,
  CandidateAssetListResult,
  CandidateAssetRestoreInput,
  CandidateAssetRestoreResult,
  CandidateAssetUpdateKindInput,
  CandidateAssetUpdateKindResult,
} from "@nestor/contracts";

import type { CandidateAssetLibraryState } from "./documents/candidate-asset-index";
import {
  softDelete,
  restore,
  updateKind,
  enforceLifecycle,
} from "./documents/candidate-asset-retention";
import {
  list,
  resolveForApplication,
  writeViewingCopy,
  importFromSourcePath,
} from "./documents/candidate-asset-access";

export class CandidateAssetLibrary {
  private readonly state: CandidateAssetLibraryState;
  constructor(
    rootDirectory: string,
    now: () => Date = () => new Date(),
    deleteStoredFile: (filePath: string) => Promise<void> = (filePath) =>
      rm(filePath, { force: true }),
  ) {
    this.state = {
      rootDirectory,
      now,
      deleteStoredFile,
      writeQueue: Promise.resolve(),
    };
  }
  list(input: CandidateAssetListInput): Promise<CandidateAssetListResult> {
    return list(this.state, input);
  }

  resolveForApplication(assetId: string) {
    return resolveForApplication(this.state, assetId);
  }

  /**
   * Writes a read-only copy of a saved file, under the name the person knows
   * it by, into `directory` and returns its path. The stored copy is never
   * handed out, so viewing can not change what an application attaches.
   */
  writeViewingCopy(assetId: string, directory: string): Promise<string> {
    return writeViewingCopy(this.state, assetId, directory);
  }

  importFromSourcePath(
    sourcePath: string,
    rawInput: CandidateAssetImportInput,
  ): Promise<CandidateAssetImportResult> {
    return importFromSourcePath(this.state, sourcePath, rawInput);
  }

  softDelete(assetId: string): Promise<CandidateAssetDeleteResult> {
    return softDelete(this.state, assetId);
  }

  restore(
    rawInput: CandidateAssetRestoreInput,
  ): Promise<CandidateAssetRestoreResult> {
    return restore(this.state, rawInput);
  }

  updateKind(
    rawInput: CandidateAssetUpdateKindInput,
  ): Promise<CandidateAssetUpdateKindResult> {
    return updateKind(this.state, rawInput);
  }

  enforceLifecycle(): Promise<void> {
    return enforceLifecycle(this.state);
  }
}

export {
  CandidateAssetLibraryError,
  describeAcceptedFileTypes,
} from "./documents/candidate-asset-file-types";
