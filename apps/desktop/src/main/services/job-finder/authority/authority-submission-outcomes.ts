import {
  ResolveSubmissionOutcomeInputSchema,
  ResolveSubmissionOutcomeResultSchema,
  SubmissionOutcomeRecordSchema,
  type ResolveSubmissionOutcomeInput,
  type ResolveSubmissionOutcomeResult,
} from "@nestor/contracts";
import type { AuthorityServiceContext } from "./authority-contract";
import { parseClockValue } from "./authority-grants";

export async function resolveSubmissionOutcome(
  context: AuthorityServiceContext,
  input: ResolveSubmissionOutcomeInput,
): Promise<ResolveSubmissionOutcomeResult> {
  const { withMutationLock, resolveRepository, now, idFactory, options } =
    context;

  return withMutationLock(async () => {
    const parsedInput = ResolveSubmissionOutcomeInputSchema.parse(input);
    const repository = await resolveRepository();
    const uncertainOutcome = await repository.getSubmissionOutcomeRecord(
      parsedInput.uncertainOutcomeId,
    );
    if (uncertainOutcome === null) {
      return ResolveSubmissionOutcomeResultSchema.parse({
        status: "missing",
        outcome: null,
        idempotency: null,
      });
    }

    // Only the exact uncertain receipt kept by this application can be
    // settled. The persisted destination describes the operator evidence.
    const sent = options.applicationSends?.read(
      uncertainOutcome.applicationRecordId,
    );
    const receipt = sent?.receipt ?? null;
    const destination = sent?.destination ?? null;
    const idempotency = await repository.getSubmissionIdempotencyRecord(
      uncertainOutcome.idempotencyKey,
    );
    if (
      uncertainOutcome.outcome !== "outcome_uncertain" ||
      receipt === null ||
      destination === null ||
      receipt.resultId !== uncertainOutcome.resultId ||
      receipt.id !== uncertainOutcome.id
    ) {
      return ResolveSubmissionOutcomeResultSchema.parse({
        status: "blocked",
        outcome: null,
        idempotency,
      });
    }
    if (
      idempotency === null &&
      typeof repository.reviseKeylessSubmissionOutcome !== "function"
    ) {
      return ResolveSubmissionOutcomeResultSchema.parse({
        status: "missing",
        outcome: null,
        idempotency: null,
      });
    }

    const verifiedFloorMs = [
      Date.parse(parseClockValue(now())),
      Date.parse(uncertainOutcome.attemptedAt),
      ...uncertainOutcome.evidence.map((entry) => Date.parse(entry.observedAt)),
    ].reduce(
      (max, candidate) =>
        Number.isFinite(candidate) && candidate > max ? candidate : max,
      0,
    );
    const verifiedAt = new Date(verifiedFloorMs).toISOString();
    const { personSendReportSummary } =
      await import("@nestor/job-finder/applications");
    const outcome = SubmissionOutcomeRecordSchema.parse({
      ...uncertainOutcome,
      id: `outcome_${idFactory()}`,
      outcome: parsedInput.resolution,
      verifiedAt,
      evidence: [
        {
          id: `evidence_${idFactory()}`,
          kind: "operator_confirmation",
          observedAt: verifiedAt,
          destination,
          artifactRefId: null,
          // Only what the person chose. Where they checked (site,
          // email, anything else) is not asked, so it is not claimed.
          summary: personSendReportSummary(
            parsedInput.resolution === "submitted",
          ),
        },
      ],
      retry: {
        eligible: false,
        blockReason:
          parsedInput.resolution === "submitted"
            ? "submission_confirmed"
            : "policy_decision",
      },
    });
    // The store row is checked first: an outcome for another attempt
    // records nothing, so the row cannot be left uncertain behind a
    // resolution the authority record already took.
    if (
      options.applicationSends &&
      !options.applicationSends.canResolve(
        uncertainOutcome.applicationRecordId,
        outcome,
      )
    )
      return ResolveSubmissionOutcomeResultSchema.parse({
        status: "blocked",
        outcome: uncertainOutcome,
        idempotency,
      });
    if (idempotency === null) {
      const resolution = await repository.reviseKeylessSubmissionOutcome!({
        previousOutcome: uncertainOutcome,
        revisedAt: verifiedAt,
        outcome,
      });
      if (resolution.status === "recorded") {
        options.applicationSends?.resolve(
          uncertainOutcome.applicationRecordId,
          resolution.outcome,
        );
        options.releaseApplicationPage?.(uncertainOutcome.resultId);
      }
      return ResolveSubmissionOutcomeResultSchema.parse({
        status:
          resolution.status === "has_ledger_key" ? "stale" : resolution.status,
        outcome: resolution.outcome,
        idempotency: null,
      });
    }
    const resolution = await repository.resolveSubmissionOutcome({
      expectedOutcomeId: uncertainOutcome.id,
      expectedIdempotencyRevision: idempotency.revision,
      outcome,
    });
    if (resolution.status === "recorded") {
      options.applicationSends?.resolve(
        uncertainOutcome.applicationRecordId,
        resolution.outcome ?? outcome,
      );
      options.releaseApplicationPage?.(uncertainOutcome.resultId);
    }
    return ResolveSubmissionOutcomeResultSchema.parse({
      status: resolution.status,
      outcome: resolution.outcome,
      idempotency: resolution.idempotency,
    });
  });
}
