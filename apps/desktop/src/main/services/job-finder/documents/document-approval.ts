import { randomUUID } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  ApplicationDocumentRevisionSchema,
  type ApplicationDocumentRevision,
  type SavedJob,
} from "@nestor/contracts";
import {
  getCurrent,
  replaceRevision,
  readIndex,
  writeIndex,
  runExclusive,
} from "./document-index";

import {
  type ApplicationDocumentGrounding,
  ApplicationDocumentLibraryError,
  digest,
  documentJob,
  type ApplicationDocumentIndex,
  type ApplicationDocumentLibraryState,
} from "./document-library-state";

function fileNameSegment(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 40);
}

/** "cover-letter-cedar-compass-operations-coordinator-v3.txt" */
function approvedDocumentFileName(document: ApplicationDocumentRevision) {
  const kind =
    document.kind === "cover_letter" ? "cover-letter" : "application-answer";
  const parts = [
    kind,
    fileNameSegment(document.job.company),
    fileNameSegment(document.job.title),
    `v${document.revision}`,
  ].filter(Boolean);
  return `${parts.join("-")}.txt`;
}

function safeFileSegment(value: string) {
  return value
    .replace(/[<>:"/\\|?*]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function edit(
  state: ApplicationDocumentLibraryState,
  documentId: string,
  expectedRevision: number,
  content: string,
): Promise<ApplicationDocumentRevision> {
  return runExclusive(state, async () => {
    const index = await readIndex(state);
    const current = getCurrent(index, documentId, expectedRevision);
    if (current.status !== "proposed") {
      throw new ApplicationDocumentLibraryError(
        "Only a proposed document can be edited. Create a new proposal first.",
      );
    }
    const timestamp = state.now().toISOString();
    const edited = ApplicationDocumentRevisionSchema.parse({
      ...current,
      revision: current.revision + 1,
      status: "proposed",
      updatedAt: timestamp,
      content,
      authorship: "user_edited",
      requiresGroundingReview: true,
      approvedAt: null,
      outputAsset: null,
      lastExportedAt: null,
    });
    index.revisions.push(edited);
    await writeIndex(state, index);
    return edited;
  });
}

export function approve(
  state: ApplicationDocumentLibraryState,
  documentId: string,
  expectedRevision: number,
) {
  return runExclusive(state, async () => {
    const index = await readIndex(state);
    const document = getCurrent(index, documentId, expectedRevision);
    if (document.status !== "proposed") {
      return structuredClone(document);
    }
    return storeApproved(state, index, document);
  });
}

export interface SaveEditedCoverLetterInput {
  job: SavedJob;
  applicationRecord: ApplicationDocumentGrounding["applicationRecord"];
  text: string;
}

/** Save the person's exact revision directly. No profile-based generation
 * runs here, and a failed file import must not leave a generated draft. */
export function saveEditedCoverLetter(
  state: ApplicationDocumentLibraryState,
  input: SaveEditedCoverLetterInput,
): Promise<ApplicationDocumentRevision> {
  return runExclusive(state, async () => {
    const job = documentJob(input.job, input.applicationRecord);
    const index = await readIndex(state);
    const previous = index.revisions.findLast(
      (entry) =>
        entry.kind === "cover_letter" &&
        entry.job.jobId === job.jobId &&
        entry.job.applicationRecordId === job.applicationRecordId,
    );
    const content = input.text.trim();
    const timestamp = state.now().toISOString();
    const evidence: ApplicationDocumentRevision["evidence"] = [
      {
        id: `user_edit.${digest(content)}`,
        source: "user_edit",
        label: "Your edit in Applications",
        text: "You saved this wording for this application.",
      },
    ];
    const document = ApplicationDocumentRevisionSchema.parse({
      id: previous?.id ?? `application_document_${randomUUID()}`,
      revision: (previous?.revision ?? 0) + 1,
      kind: "cover_letter",
      status: "proposed",
      createdAt: previous?.createdAt ?? timestamp,
      updatedAt: timestamp,
      job,
      question: previous?.question ?? null,
      content,
      evidence,
      evidenceDigest: digest(evidence),
      authorship: "user_edited",
    });
    index.revisions.push(document);
    return storeApproved(state, index, document);
  });
}

export async function storeApproved(
  state: ApplicationDocumentLibraryState,
  index: ApplicationDocumentIndex,
  document: ApplicationDocumentRevision,
): Promise<ApplicationDocumentRevision> {
  // The saved file keeps a name a person can read in Profile › Files and
  // an employer sees on upload: what it is, for which job, which version.
  const temporaryDirectory = path.join(
    state.rootDirectory,
    `${document.id}-r${document.revision}`,
  );
  const temporaryPath = path.join(
    temporaryDirectory,
    approvedDocumentFileName(document),
  );
  await mkdir(temporaryDirectory, { recursive: true, mode: 0o700 });
  await writeFile(temporaryPath, document.content, {
    flag: "wx",
    mode: 0o600,
  });
  try {
    const imported = await state.candidateAssets.importFromSourcePath(
      temporaryPath,
      {
        kind:
          document.kind === "cover_letter"
            ? "cover_letter"
            : "application_response",
        sensitivity: "sensitive",
        consentScope: "job_application_attachment",
        retention: "until_deleted",
        forJob: {
          jobId: document.job.jobId,
          title: document.job.title.slice(0, 300),
          company: document.job.company.slice(0, 300),
        },
      },
    );
    if (imported.status !== "imported") {
      throw new ApplicationDocumentLibraryError(
        "The approved document could not be added to candidate assets.",
      );
    }
    const approved = ApplicationDocumentRevisionSchema.parse({
      ...document,
      status: "approved",
      updatedAt: state.now().toISOString(),
      approvedAt: state.now().toISOString(),
      outputAsset: imported.asset,
    });
    replaceRevision(index, approved);
    await writeIndex(state, index);
    return approved;
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true }).catch(
      () => undefined,
    );
  }
}

export async function getApproved(
  state: ApplicationDocumentLibraryState,
  documentId: string,
  expectedRevision: number,
) {
  const index = await readIndex(state);
  const document = getCurrent(index, documentId, expectedRevision);
  if (document.status === "proposed" || !document.outputAsset) {
    throw new ApplicationDocumentLibraryError(
      "Approve this exact revision before exporting it.",
    );
  }
  return structuredClone(document);
}

export function recordExport(
  state: ApplicationDocumentLibraryState,
  documentId: string,
  expectedRevision: number,
) {
  return runExclusive(state, async () => {
    const index = await readIndex(state);
    const document = getCurrent(index, documentId, expectedRevision);
    if (document.status === "proposed" || !document.outputAsset) {
      throw new ApplicationDocumentLibraryError(
        "Approve this exact revision before exporting it.",
      );
    }
    const exported = ApplicationDocumentRevisionSchema.parse({
      ...document,
      status: "exported",
      updatedAt: state.now().toISOString(),
      lastExportedAt: state.now().toISOString(),
    });
    replaceRevision(index, exported);
    await writeIndex(state, index);
    return exported;
  });
}

export function buildDefaultFileName(document: ApplicationDocumentRevision) {
  const kind = document.kind === "cover_letter" ? "Cover letter" : "Response";
  const title = safeFileSegment(document.job.title);
  const company = safeFileSegment(document.job.company);
  return `${kind} - ${title} - ${company}.txt`;
}
