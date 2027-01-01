import { randomUUID } from "node:crypto";
import {
  ApplicationDocumentListResultSchema,
  ApplicationDocumentRevisionSchema,
  type ApplicationDocumentKind,
  type ApplicationDocumentQuestionLineage,
  type ApplicationDocumentRevision,
  type ListApplicationDocumentsInput,
} from "@nestor/contracts";
import {
  clipEvidenceField,
  collectGroundedEvidence,
  selectRelevantEvidence,
  renderDocument,
} from "./grounded-cover-letters";
import { readIndex, writeIndex, runExclusive } from "./document-index";

import {
  type ApplicationDocumentGrounding,
  ApplicationDocumentLibraryError,
  digest,
  documentJob,
  type ApplicationDocumentLibraryState,
} from "./document-library-state";

export async function list(
  state: ApplicationDocumentLibraryState,
  input: ListApplicationDocumentsInput,
) {
  const index = await readIndex(state);
  const latestById = new Map<string, ApplicationDocumentRevision>();
  const approvedById = new Map<string, ApplicationDocumentRevision>();
  for (const revision of index.revisions) {
    if (
      revision.job.jobId !== input.jobId ||
      revision.job.applicationRecordId !== input.applicationRecordId
    ) {
      continue;
    }
    if (revision.approvedAt !== null && revision.status !== "proposed") {
      const approved = approvedById.get(revision.id);
      if (!approved || approved.revision < revision.revision)
        approvedById.set(revision.id, revision);
    }
    const current = latestById.get(revision.id);
    if (!current || current.revision < revision.revision) {
      latestById.set(revision.id, revision);
    }
  }
  return ApplicationDocumentListResultSchema.parse({
    approvedRevisions: [...approvedById.values()].filter(
      (approved) =>
        (latestById.get(approved.id)?.revision ?? 0) > approved.revision,
    ),
    documents: [...latestById.values()].sort((left, right) =>
      right.updatedAt.localeCompare(left.updatedAt),
    ),
  });
}

export function propose(
  state: ApplicationDocumentLibraryState,
  input: {
    kind: ApplicationDocumentKind;
    documentId?: string;
    /** Capture an attached or unchecked draft once without overwriting edits. */
    createDocumentId?: string;
    reviewReason?: string | null;
    expectedRevision?: number;
    grounding: ApplicationDocumentGrounding;
    /**
     * Text the model wrote from the same profile and posting. When absent the
     * draft is assembled from the selected evidence, as before.
     */
    writtenContent?: string | null;
  },
): Promise<ApplicationDocumentRevision> {
  return runExclusive(state, async () => {
    const index = await readIndex(state);
    const documentId =
      input.documentId ??
      input.createDocumentId ??
      `application_document_${randomUUID()}`;
    const latest = index.revisions
      .filter((revision) => revision.id === documentId)
      .sort((left, right) => right.revision - left.revision)[0];
    if (input.createDocumentId && latest) {
      if (
        latest.job.jobId !== input.grounding.job.id ||
        latest.job.applicationRecordId !== input.grounding.applicationRecord.id
      ) {
        throw new ApplicationDocumentLibraryError(
          "This document belongs to another application.",
        );
      }
      return structuredClone(latest);
    }
    if (input.documentId) {
      if (!latest || latest.revision !== input.expectedRevision) {
        throw new ApplicationDocumentLibraryError(
          "This document changed after it was opened. Reload before revising it.",
        );
      }
    } else if (latest) {
      throw new ApplicationDocumentLibraryError("Document ID already exists.");
    }

    const { profile, job, applicationRecord, question } = input.grounding;
    const lineage = documentJob(job, applicationRecord);
    const hasWrittenContent = Boolean(input.writtenContent?.trim());
    const evidence = selectRelevantEvidence({
      evidence: collectGroundedEvidence(profile),
      job,
      question,
      maxEntries: hasWrittenContent ? 8 : 3,
    });
    const timestamp = state.now().toISOString();
    const questionLineage: ApplicationDocumentQuestionLineage | null = question
      ? {
          runId: question.runId,
          questionId: question.id,
          // A question's prompt has no length limit of its own.
          prompt: clipEvidenceField(question.prompt, 20_000),
        }
      : null;
    const document = ApplicationDocumentRevisionSchema.parse({
      id: documentId,
      revision: (latest?.revision ?? 0) + 1,
      kind: input.kind,
      status: "proposed",
      createdAt: latest?.createdAt ?? timestamp,
      updatedAt: timestamp,
      job: lineage,
      question: questionLineage,
      content:
        input.writtenContent?.trim() ||
        renderDocument({
          kind: input.kind,
          profile,
          job,
          question,
          evidence,
        }),
      evidence,
      evidenceDigest: digest(evidence),
      authorship: "system_grounded",
      requiresGroundingReview: Boolean(input.reviewReason),
      reviewReason: input.reviewReason?.slice(0, 2_000) ?? null,
      approvedAt: null,
      outputAsset: null,
      lastExportedAt: null,
    });
    index.revisions.push(document);
    await writeIndex(state, index);
    return document;
  });
}
