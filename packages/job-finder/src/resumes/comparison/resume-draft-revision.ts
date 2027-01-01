import {
  type ResumeDraft,
  type ResumeDraftRevisionActor,
  type ResumeDraftRevisionMutationKind,
  type ResumeDraftRevision,
  ResumeDraftRevisionSchema,
} from "@nestor/contracts";
import { fnv1a32 } from "@nestor/core";
import { buildResumeClaimDescriptors } from "../review/resume-claim-assessment";
import {
  normalizeText,
  createUniqueId,
} from "../../shared/job-finder-text-and-ids";

function omitResumeVersionTimestamps(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(omitResumeVersionTimestamps);
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .filter(
          ([key]) => key !== "updatedAt" && key !== "lastGeneratedContentHash",
        )
        .map(([key, entry]) => [key, omitResumeVersionTimestamps(entry)]),
    );
  }
  return value;
}

function stringifyResumeVersionState(value: unknown): string {
  return JSON.stringify(omitResumeVersionTimestamps(value));
}

export function buildResumeDraftStateHash(draft: ResumeDraft): string {
  return fnv1a32(
    stringifyResumeVersionState({
      templateId: draft.templateId,
      ...(draft.language ? { language: draft.language } : {}),
      ...(draft.writtenLanguage
        ? { writtenLanguage: draft.writtenLanguage }
        : {}),
      ...(draft.listingLanguage
        ? { listingLanguage: draft.listingLanguage }
        : {}),
      identity: draft.identity,
      ...(draft.sectionOrder ? { sectionOrder: draft.sectionOrder } : {}),
      sections: draft.sections,
      targetPageCount: draft.targetPageCount,
      generationMethod: draft.generationMethod,
    }),
  );
}

function buildResumeDraftRevisionDiff(before: ResumeDraft, after: ResumeDraft) {
  const beforeSections = new Map(
    before.sections.map((section) => [section.id, section] as const),
  );
  const afterSections = new Map(
    after.sections.map((section) => [section.id, section] as const),
  );
  const addedSectionIds = after.sections
    .filter((section) => !beforeSections.has(section.id))
    .map((section) => section.id)
    .slice(0, 100);
  const removedSectionIds = before.sections
    .filter((section) => !afterSections.has(section.id))
    .map((section) => section.id)
    .slice(0, 100);
  const changedSectionIds = before.sections
    .filter((section) => {
      const nextSection = afterSections.get(section.id);
      return (
        nextSection !== undefined &&
        stringifyResumeVersionState(section) !==
          stringifyResumeVersionState(nextSection)
      );
    })
    .map((section) => section.id)
    .slice(0, 100);

  return {
    templateChanged: before.templateId !== after.templateId,
    identityChanged:
      stringifyResumeVersionState(before.identity) !==
      stringifyResumeVersionState(after.identity),
    sectionOrderChanged:
      before.sections.map((section) => section.id).join("\u0000") !==
      after.sections.map((section) => section.id).join("\u0000"),
    addedSectionIds,
    removedSectionIds,
    changedSectionIds,
  };
}

export function buildResumeDraftContentHash(draft: ResumeDraft): string {
  return fnv1a32(
    buildResumeClaimDescriptors(draft)
      .map((claim) =>
        [
          claim.field,
          claim.origin,
          claim.sectionId,
          claim.entryId ?? "",
          claim.bulletId ?? "",
          normalizeText(claim.text),
        ].join("\u0000"),
      )
      .join("\u0001"),
  );
}

export function buildResumeDraftRevision(input: {
  draft: ResumeDraft;
  resultingDraft: ResumeDraft;
  createdAt: string;
  parentRevisionId?: string | null;
  actor: ResumeDraftRevisionActor;
  mutationKind: ResumeDraftRevisionMutationKind;
  restoredFromRevisionId?: string | null;
  reason?: string | null;
}): ResumeDraftRevision {
  if (input.draft.id !== input.resultingDraft.id) {
    throw new Error("Resume revision drafts must share the same draft id.");
  }

  return ResumeDraftRevisionSchema.parse({
    id: createUniqueId(`resume_revision_${input.draft.id}`),
    draftId: input.draft.id,
    parentRevisionId: input.parentRevisionId ?? null,
    actor: input.actor,
    mutationKind: input.mutationKind,
    snapshotDraft: input.draft,
    snapshotIdentity: input.draft.identity ?? null,
    snapshotSections: input.draft.sections,
    beforeHash: buildResumeDraftStateHash(input.draft),
    afterHash: buildResumeDraftStateHash(input.resultingDraft),
    diff: buildResumeDraftRevisionDiff(input.draft, input.resultingDraft),
    restoredFromRevisionId: input.restoredFromRevisionId ?? null,
    createdAt: input.createdAt,
    reason: input.reason ?? null,
  });
}
