import {
  CandidateExperienceSchema,
  CandidateProfileSchema,
  ResumeImportRunSchema,
  ResumeTimelineRepairProposalSchema,
  type CandidateExperience,
  type CandidateProfile,
  type ResumeImportRun,
  type ResumeTimelineRepairAction,
  type ResumeTimelineRepairProposal,
} from "@nestor/contracts";
import type { JobFinderRepository } from "@nestor/db";

export { deriveResumeTimelineRepairProposals } from "./resume-timeline-proposals";

function sameValue(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function applyExperienceDelta(input: {
  experiences: readonly CandidateExperience[];
  from: readonly CandidateExperience[];
  to: readonly CandidateExperience[];
  proposalTitle: string;
}): CandidateExperience[] {
  const fromById = new Map(input.from.map((record) => [record.id, record]));
  const toById = new Map(input.to.map((record) => [record.id, record]));
  const next = [...input.experiences];

  for (const [id, fromRecord] of fromById) {
    const currentIndex = next.findIndex((record) => record.id === id);
    const toRecord = toById.get(id);
    if (!toRecord) {
      if (currentIndex === -1 || !sameValue(next[currentIndex], fromRecord)) {
        throw new Error(
          `Experience '${id}' changed after this timeline proposal was created; '${input.proposalTitle}' was not applied.`,
        );
      }
      next.splice(currentIndex, 1);
      continue;
    }
    if (currentIndex === -1) {
      throw new Error(
        `Experience '${id}' changed after this timeline proposal was created; '${input.proposalTitle}' was not applied.`,
      );
    }
    const current = next[currentIndex]!;
    const patched: Record<string, unknown> = { ...current };
    for (const key of Object.keys(fromRecord) as Array<
      keyof CandidateExperience
    >) {
      if (sameValue(fromRecord[key], toRecord[key])) {
        continue;
      }
      if (!sameValue(current[key], fromRecord[key])) {
        throw new Error(
          `Experience '${id}' changed after this timeline proposal was created; '${input.proposalTitle}' was not applied.`,
        );
      }
      patched[key] = toRecord[key];
    }
    next[currentIndex] = CandidateExperienceSchema.parse(patched);
  }

  for (const [id, toRecord] of toById) {
    if (fromById.has(id)) {
      continue;
    }
    const existing = next.find((record) => record.id === id);
    if (existing && !sameValue(existing, toRecord)) {
      throw new Error(
        `Experience '${id}' changed after this timeline proposal was created; '${input.proposalTitle}' was not applied.`,
      );
    }
    if (!existing) {
      next.push(toRecord);
    }
  }

  return CandidateExperienceSchema.array().parse(next);
}

export function applyResumeTimelineRepairAction(input: {
  profile: CandidateProfile;
  proposals: readonly ResumeTimelineRepairProposal[];
  proposalId: string;
  action: ResumeTimelineRepairAction;
  occurredAt: string;
}): {
  profile: CandidateProfile;
  proposals: ResumeTimelineRepairProposal[];
} {
  const proposal = input.proposals.find(
    (entry) => entry.id === input.proposalId,
  );
  if (!proposal) {
    throw new Error(`Unknown timeline repair proposal '${input.proposalId}'.`);
  }

  let nextProfile = CandidateProfileSchema.parse(input.profile);
  let nextStatus = proposal.status;
  let resolvedAt = proposal.resolvedAt;

  if (input.action === "accept") {
    if (proposal.status !== "pending") {
      throw new Error(
        `Timeline proposal '${proposal.title}' must be pending before it can be accepted.`,
      );
    }
    nextProfile = CandidateProfileSchema.parse({
      ...nextProfile,
      experiences: applyExperienceDelta({
        experiences: nextProfile.experiences,
        from: proposal.beforeExperiences,
        to: proposal.proposedExperiences,
        proposalTitle: proposal.title,
      }),
    });
    nextStatus = "accepted";
    resolvedAt = input.occurredAt;
  } else if (input.action === "reject") {
    if (proposal.status !== "pending") {
      throw new Error(
        `Timeline proposal '${proposal.title}' must be pending before it can be rejected.`,
      );
    }
    nextStatus = "rejected";
    resolvedAt = input.occurredAt;
  } else {
    if (proposal.status === "pending") {
      throw new Error(
        `Timeline proposal '${proposal.title}' has no action to undo.`,
      );
    }
    if (proposal.status === "accepted") {
      nextProfile = CandidateProfileSchema.parse({
        ...nextProfile,
        experiences: applyExperienceDelta({
          experiences: nextProfile.experiences,
          from: proposal.proposedExperiences,
          to: proposal.beforeExperiences,
          proposalTitle: proposal.title,
        }),
      });
    }
    nextStatus = "pending";
    resolvedAt = null;
  }

  const proposals = input.proposals.map((entry) =>
    entry.id === proposal.id
      ? ResumeTimelineRepairProposalSchema.parse({
          ...entry,
          status: nextStatus,
          resolvedAt,
          actionHistory: [
            ...entry.actionHistory,
            { action: input.action, occurredAt: input.occurredAt },
          ],
        })
      : entry,
  );

  return {
    profile: nextProfile,
    proposals: ResumeTimelineRepairProposalSchema.array().parse(proposals),
  };
}

export async function persistResumeTimelineRepairAction(input: {
  repository: JobFinderRepository;
  runId: string;
  proposalId: string;
  action: ResumeTimelineRepairAction;
  occurredAt: string;
}): Promise<{
  profile: CandidateProfile;
  run: ResumeImportRun;
}> {
  const runs = await input.repository.listResumeImportRuns();
  const run = runs.find((entry) => entry.id === input.runId);
  if (!run) {
    throw new Error(`Unknown resume import run '${input.runId}'.`);
  }
  const [profile, searchPreferences, documentBundles, fieldCandidates] =
    await Promise.all([
      input.repository.getProfile(),
      input.repository.getSearchPreferences(),
      input.repository.listResumeImportDocumentBundles({ runId: run.id }),
      input.repository.listResumeImportFieldCandidates({ runId: run.id }),
    ]);
  const result = applyResumeTimelineRepairAction({
    profile,
    proposals: run.timelineRepairProposals ?? [],
    proposalId: input.proposalId,
    action: input.action,
    occurredAt: input.occurredAt,
  });
  const nextRun = ResumeImportRunSchema.parse({
    ...run,
    timelineRepairProposals: result.proposals,
  });

  await input.repository.finalizeResumeImportRun({
    profile: result.profile,
    searchPreferences,
    run: nextRun,
    documentBundles,
    fieldCandidates,
  });

  return { profile: result.profile, run: nextRun };
}
