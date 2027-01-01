import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  ApplicationDocumentRevisionSchema,
  type ApplicationDocumentRevision,
} from "@nestor/contracts";

import {
  ApplicationDocumentLibraryError,
  type ApplicationDocumentIndex,
  type ApplicationDocumentLibraryState,
} from "./document-library-state";



function parseIndex(value: unknown): ApplicationDocumentIndex {
  if (!value || typeof value !== "object") {
    throw new ApplicationDocumentLibraryError(
      "The application document index is invalid.",
    );
  }
  const candidate = value as { version?: unknown; revisions?: unknown };
  if (candidate.version !== 1 || !Array.isArray(candidate.revisions)) {
    throw new ApplicationDocumentLibraryError(
      "The application document index is invalid.",
    );
  }
  return {
    version: 1,
    revisions: candidate.revisions.map((revision) =>
      ApplicationDocumentRevisionSchema.parse(revision),
    ),
  };
}

export function getCurrent(
  index: ApplicationDocumentIndex,
  documentId: string,
  expectedRevision: number,
) {
  const latest = index.revisions
    .filter((revision) => revision.id === documentId)
    .sort((left, right) => right.revision - left.revision)[0];
  if (!latest || latest.revision !== expectedRevision) {
    throw new ApplicationDocumentLibraryError(
      "This document changed after it was opened. Reload before continuing.",
    );
  }
  return latest;
}

export function replaceRevision(
  index: ApplicationDocumentIndex,
  document: ApplicationDocumentRevision,
) {
  const position = index.revisions.findIndex(
    (revision) =>
      revision.id === document.id && revision.revision === document.revision,
  );
  if (position < 0) {
    throw new ApplicationDocumentLibraryError(
      "Document revision was not found.",
    );
  }
  index.revisions[position] = document;
}

export async function readIndex(
  state: ApplicationDocumentLibraryState,
): Promise<ApplicationDocumentIndex> {
  const indexPath = path.join(state.rootDirectory, "index.json");
  const missing = (error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    state.cachedIndex = null;
    return null;
  };
  const info = await stat(indexPath, { bigint: true }).catch(missing);
  if (!info) return { version: 1, revisions: [] };
  const key = `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`;
  if (state.cachedIndex?.key === key) {
    // Writers append or replace whole revisions, never edit them in place.
    return { version: 1, revisions: [...state.cachedIndex.index.revisions] };
  }
  const raw = await readFile(indexPath, "utf8").catch(missing);
  if (raw === null) return { version: 1, revisions: [] };
  try {
    const index = parseIndex(JSON.parse(raw));
    state.cachedIndex = { key, index };
    return { version: 1, revisions: [...index.revisions] };
  } catch {
    state.cachedIndex = null;
    throw new ApplicationDocumentLibraryError(
      "The application document index is invalid.",
    );
  }
}

export async function writeIndex(
  state: ApplicationDocumentLibraryState,
  index: ApplicationDocumentIndex,
) {
  const parsed = parseIndex(index);
  await mkdir(state.rootDirectory, { recursive: true, mode: 0o700 });
  const temporaryPath = path.join(
    state.rootDirectory,
    `index.${randomUUID()}.tmp`,
  );
  try {
    await writeFile(temporaryPath, JSON.stringify(parsed, null, 2), {
      flag: "wx",
      mode: 0o600,
    });
    await rename(temporaryPath, path.join(state.rootDirectory, "index.json"));
    // A post-rename stat could already belong to another writer's file.
    state.cachedIndex = null;
  } catch (error) {
    await rm(temporaryPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

export function runExclusive<T>(
  state: ApplicationDocumentLibraryState,
  operation: () => Promise<T>,
): Promise<T> {
  const result = state.writeQueue.then(operation, operation);
  state.writeQueue = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}
