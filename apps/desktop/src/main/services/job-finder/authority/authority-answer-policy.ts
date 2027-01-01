import { createHash } from "node:crypto";
import {
  ApplicationAuthorityDecisionPolicySchema,
  deriveApprovedApplicationAnswerSnapshotContent,
  CurrentApplicationAnswerSummarySchema,
  serializeApprovedApplicationAnswerSnapshotForDigest,
  serializeApplicationAuthorityDecisionPolicyForDigest,
  type CandidateReusableAnswer,
  type ApplicationAttestationKind,
  type ApplicationSalaryDisclosureRule,
  type ApprovedApplicationAnswerSnapshot,
  type CreateApplicationAuthorityEnvelopeInput,
} from "@nestor/contracts";
import {
  JobFinderApplicationAuthorityError,
  type AuthorityRecords,
} from "./authority-contract";

const APPROVED_ANSWERS_REQUIRED_MESSAGE =
  "Approve your saved application answers before Job Finder can send applications for you.";

export function buildAnswerSummary(
  profile: Parameters<typeof deriveApprovedApplicationAnswerSnapshotContent>[0],
  profileRevision: number,
  answers: readonly CandidateReusableAnswer[],
): {
  current: ReturnType<typeof CurrentApplicationAnswerSummarySchema.parse>;
  content: ReturnType<
    typeof deriveApprovedApplicationAnswerSnapshotContent
  >["content"];
} {
  const { content, kinds, missingRequiredKinds } =
    deriveApprovedApplicationAnswerSnapshotContent(profile, answers);
  const digest =
    content !== null
      ? createHash("sha256")
          .update(
            serializeApprovedApplicationAnswerSnapshotForDigest(content),
            "utf8",
          )
          .digest("hex")
      : null;
  return {
    content,
    current: CurrentApplicationAnswerSummarySchema.parse({
      sourceProfileRevision: Math.max(1, profileRevision),
      digest,
      entryCount: content?.entries.length ?? 0,
      kinds,
      missingRequiredKinds,
    }),
  };
}

export function summarizeApprovedSnapshot(
  snapshot: ApprovedApplicationAnswerSnapshot | null,
) {
  return snapshot
    ? {
        id: snapshot.id,
        revision: snapshot.revision,
        digest: snapshot.digest,
        sourceProfileRevision: snapshot.sourceProfileRevision,
        approvedAt: snapshot.approvedAt,
        entryCount: snapshot.entries.length,
        kinds: [...new Set(snapshot.entries.map((entry) => entry.kind))],
      }
    : null;
}

/**
 * Builds the immutable decision document an authority carries.
 *
 * Sending applications, and letting a site save fields as they are filled,
 * both require the person's saved answers to be approved and current: the
 * authority is bound to that exact snapshot, so answers cannot drift out from
 * under a running authority. The document also records which declarations the
 * person approved in advance and their pay-disclosure setting.
 */
export async function buildDecisionPolicy(input: {
  repository: AuthorityRecords;
  answers: readonly CandidateReusableAnswer[];
  mode: CreateApplicationAuthorityEnvelopeInput["mode"];
  intermediateMutationsAuthorized: boolean;
  preApprovedAttestationKinds: readonly ApplicationAttestationKind[];
  salaryDisclosure: ApplicationSalaryDisclosureRule;
  revision: number;
}) {
  const elevated =
    input.mode === "confirm_before_submit" ||
    input.mode === "autonomous_submit";
  if (!elevated && !input.intermediateMutationsAuthorized) {
    return null;
  }

  const profileState = await input.repository.getProfileWithRevision();
  const approvedSnapshot =
    await input.repository.getLatestApplicationAnswerSnapshot(
      profileState.profile.id,
    );
  const { current } = buildAnswerSummary(
    profileState.profile,
    profileState.revision,
    input.answers,
  );
  // Missing work-authorisation or sponsorship answers do not gate sending:
  // the run hands any such question back at the form (ADR 0021), and a gate
  // here only produced a misleading "approve your answers" error on a profile
  // that had nothing to approve.
  if (
    approvedSnapshot === null ||
    current.digest === null ||
    approvedSnapshot.digest !== current.digest
  ) {
    throw new JobFinderApplicationAuthorityError(
      "approved_answers_required",
      APPROVED_ANSWERS_REQUIRED_MESSAGE,
    );
  }

  const content = {
    version: 1 as const,
    answerPolicy: {
      approvedAnswerSnapshot: {
        revision: approvedSnapshot.revision,
        digest: approvedSnapshot.digest,
      },
      preApprovedAttestationKinds: [...input.preApprovedAttestationKinds],
      salaryDisclosure: input.salaryDisclosure,
    },
  };
  return ApplicationAuthorityDecisionPolicySchema.parse({
    ...content,
    revision: input.revision,
    digest: createHash("sha256")
      .update(
        serializeApplicationAuthorityDecisionPolicyForDigest(content),
        "utf8",
      )
      .digest("hex"),
  });
}
