import { createHash } from "node:crypto";
import {
  ApplicationAuthorityEnvelopeSchema,
  ApproveCurrentApplicationAnswersInputSchema,
  ApproveCurrentApplicationAnswersResultSchema,
  ApprovedApplicationAnswerSnapshotSchema,
  GetApplicationAuthorityEnvelopeInputSchema,
  ListApplicationAuthorityEnvelopesInputSchema,
  ListApplicationAuthorityEnvelopesResultSchema,
  serializeApprovedApplicationAnswerSnapshotForDigest,
  type ApplicationAuthorityReadiness,
  type ApproveCurrentApplicationAnswersInput,
  type ApproveCurrentApplicationAnswersResult,
  type ApplicationAuthorityEnvelope,
  type GetApplicationAuthorityEnvelopeInput,
  type ListApplicationAuthorityEnvelopesResult,
} from "@nestor/contracts";
import type { AuthorityServiceContext } from "./authority-contract";
import {
  buildAnswerSummary,
  summarizeApprovedSnapshot,
} from "./authority-answer-policy";
import { parseClockValue } from "./authority-grants";

export async function getReadiness(
  context: AuthorityServiceContext,
): Promise<ApplicationAuthorityReadiness> {
  const { withMutationLock, resolveRepository, deriveReadiness } = context;

  return withMutationLock(async () => {
    const repository = await resolveRepository();
    return deriveReadiness(repository);
  });
}

export async function approveCurrentAnswers(
  context: AuthorityServiceContext,
  input: ApproveCurrentApplicationAnswersInput,
): Promise<ApproveCurrentApplicationAnswersResult> {
  const {
    withMutationLock,
    resolveRepository,
    readSavedAnswers,
    deriveReadiness,
    now,
    idFactory,
  } = context;

  return withMutationLock(async () => {
    const parsedInput =
      ApproveCurrentApplicationAnswersInputSchema.parse(input);
    const repository = await resolveRepository();
    const state = await repository.getProfileWithRevision();
    if (state.revision !== parsedInput.expectedProfileRevision) {
      return ApproveCurrentApplicationAnswersResultSchema.parse({
        status: "stale",
        snapshot: null,
        readiness: await deriveReadiness(repository),
      });
    }
    const { content } = buildAnswerSummary(
      state.profile,
      state.revision,
      readSavedAnswers(),
    );
    if (content === null) {
      return ApproveCurrentApplicationAnswersResultSchema.parse({
        status: "blocked",
        snapshot: null,
        readiness: await deriveReadiness(repository),
      });
    }
    const previous = await repository.getLatestApplicationAnswerSnapshot(
      state.profile.id,
    );
    const snapshot = ApprovedApplicationAnswerSnapshotSchema.parse({
      ...content,
      id: `answer_snapshot_${idFactory()}`,
      revision: (previous?.revision ?? 0) + 1,
      digest: createHash("sha256")
        .update(
          serializeApprovedApplicationAnswerSnapshotForDigest(content),
          "utf8",
        )
        .digest("hex"),
      sourceProfileRevision: state.revision,
      approvedAt: parseClockValue(now()),
    });
    const committed = await repository.commitApplicationAnswerSnapshot({
      expectedLatestRevision: previous?.revision ?? null,
      snapshot,
    });
    const readiness = await deriveReadiness(repository);
    if (committed.status === "stale" || committed.status === "conflict") {
      return ApproveCurrentApplicationAnswersResultSchema.parse({
        status: "stale",
        snapshot: summarizeApprovedSnapshot(committed.current),
        readiness,
      });
    }
    const persisted = committed.snapshot;
    return ApproveCurrentApplicationAnswersResultSchema.parse({
      status: committed.status,
      snapshot: summarizeApprovedSnapshot(persisted),
      readiness,
    });
  });
}

export async function list(
  context: AuthorityServiceContext,
  input = {},
): Promise<ListApplicationAuthorityEnvelopesResult> {
  const { resolveRepository } = context;

  const parsedInput = ListApplicationAuthorityEnvelopesInputSchema.parse(input);
  const repository = await resolveRepository();
  const envelopes = await repository.listApplicationAuthorityEnvelopes({
    ...(parsedInput.id === undefined ? {} : { id: parsedInput.id }),
    ...(parsedInput.status === undefined ? {} : { status: parsedInput.status }),
  });
  return ListApplicationAuthorityEnvelopesResultSchema.parse(envelopes);
}

export async function get(
  context: AuthorityServiceContext,
  input: GetApplicationAuthorityEnvelopeInput,
): Promise<ApplicationAuthorityEnvelope | null> {
  const { resolveRepository } = context;

  const parsedInput = GetApplicationAuthorityEnvelopeInputSchema.parse(input);
  const repository = await resolveRepository();
  const envelope = await repository.getApplicationAuthorityEnvelope(
    parsedInput.id,
  );
  return ApplicationAuthorityEnvelopeSchema.nullable().parse(envelope);
}
