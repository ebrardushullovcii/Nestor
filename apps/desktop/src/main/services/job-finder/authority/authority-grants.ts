import {
  ApplicationAuthorityEnvelopeSchema,
  ApplicationAuthorityEnvelopeMutationResultSchema,
  CreateApplicationAuthorityEnvelopeInputSchema,
  RevokeApplicationAuthorityEnvelopeInputSchema,
  UpdateApplicationAuthorityEnvelopeInputSchema,
  type ApplicationAuthorityEnvelope,
  type ApplicationAuthorityEnvelopeMutationResult,
  type CreateApplicationAuthorityEnvelopeInput,
  type RevokeApplicationAuthorityEnvelopeInput,
  type UpdateApplicationAuthorityEnvelopeInput,
} from "@nestor/contracts";
import type { SendGuards } from "@nestor/db/job-store";
import {
  JobFinderApplicationAuthorityError,
  type AuthorityServiceContext,
} from "./authority-contract";
import { buildDecisionPolicy } from "./authority-answer-policy";

const ACTIVE_AUTHORITY_MESSAGE =
  "An active application authority already exists; revoke it before creating another.";

export function parseClockValue(now: string): string {
  const parsed = new Date(now);
  if (!Number.isFinite(parsed.getTime())) {
    throw new JobFinderApplicationAuthorityError(
      "invalid_clock",
      "The authority clock returned an invalid timestamp.",
    );
  }
  return parsed.toISOString();
}

function assertExpiryIsFuture(expiresAt: string | null, now: string): void {
  if (expiresAt !== null && Date.parse(expiresAt) <= Date.parse(now)) {
    throw new JobFinderApplicationAuthorityError(
      "invalid_clock",
      "An authority expiry must be later than the current time.",
    );
  }
}

function assertRevocationClockIsValid(
  envelope: ApplicationAuthorityEnvelope,
  now: string,
): void {
  if (Date.parse(now) < Date.parse(envelope.createdAt)) {
    throw new JobFinderApplicationAuthorityError(
      "invalid_clock",
      "The authority clock cannot precede the envelope creation time.",
    );
  }
}

function parseMutationResult(
  result: Awaited<ReturnType<SendGuards["commitApplicationAuthorityEnvelope"]>>,
): ApplicationAuthorityEnvelopeMutationResult {
  return ApplicationAuthorityEnvelopeMutationResultSchema.parse(result);
}

export async function create(
  context: AuthorityServiceContext,
  input: CreateApplicationAuthorityEnvelopeInput,
): Promise<ApplicationAuthorityEnvelopeMutationResult> {
  const {
    withMutationLock,
    resolveRepository,
    readSavedAnswers,
    now,
    idFactory,
  } = context;

  return withMutationLock(async () => {
    const parsedInput =
      CreateApplicationAuthorityEnvelopeInputSchema.parse(input);
    // Send for me includes ordinary bounded preparation writes. This does
    // not open final-send authority outside its separate preflight.
    if (parsedInput.mode === "autonomous_submit")
      parsedInput.intermediateMutationsAuthorized = true;
    const createdAt = parseClockValue(now());
    assertExpiryIsFuture(parsedInput.expiresAt, createdAt);

    const repository = await resolveRepository();
    const existing = await repository.listApplicationAuthorityEnvelopes({
      status: "active",
    });
    if (existing.some((envelope) => envelope.status === "active")) {
      throw new JobFinderApplicationAuthorityError(
        "active_authority_exists",
        ACTIVE_AUTHORITY_MESSAGE,
      );
    }

    const decisionPolicy = await buildDecisionPolicy({
      answers: readSavedAnswers(),
      repository,
      mode: parsedInput.mode,
      intermediateMutationsAuthorized:
        parsedInput.intermediateMutationsAuthorized,
      preApprovedAttestationKinds: parsedInput.preApprovedAttestationKinds,
      salaryDisclosure: parsedInput.salaryDisclosure,
      revision: 1,
    });

    // The answer decisions live inside the immutable policy document, not
    // on the envelope itself.
    const envelopeFields = { ...parsedInput } as Partial<typeof parsedInput>;
    delete envelopeFields.preApprovedAttestationKinds;
    delete envelopeFields.salaryDisclosure;
    const envelope = ApplicationAuthorityEnvelopeSchema.parse({
      ...envelopeFields,
      id: `authority_${idFactory()}`,
      status: "active",
      revision: 1,
      createdAt,
      revokedAt: null,
      decisionPolicy,
    });
    return parseMutationResult(
      await repository.commitApplicationAuthorityEnvelope({
        envelope,
        expectedRevision: null,
      }),
    );
  });
}

export async function update(
  context: AuthorityServiceContext,
  input: UpdateApplicationAuthorityEnvelopeInput,
): Promise<ApplicationAuthorityEnvelopeMutationResult> {
  const { withMutationLock, resolveRepository, readSavedAnswers, now } =
    context;

  return withMutationLock(async () => {
    const parsedInput =
      UpdateApplicationAuthorityEnvelopeInputSchema.parse(input);
    const nowValue = parseClockValue(now());
    assertExpiryIsFuture(parsedInput.expiresAt, nowValue);

    const repository = await resolveRepository();
    const current = await repository.getApplicationAuthorityEnvelope(
      parsedInput.id,
    );
    if (current === null) {
      return parseMutationResult({ status: "missing", current: null });
    }
    if (
      current.status !== "active" ||
      current.revision !== parsedInput.expectedRevision
    ) {
      return parseMutationResult({ status: "stale", current });
    }

    const decisionPolicy = await buildDecisionPolicy({
      answers: readSavedAnswers(),
      repository,
      mode: parsedInput.mode,
      intermediateMutationsAuthorized:
        parsedInput.intermediateMutationsAuthorized,
      preApprovedAttestationKinds: parsedInput.preApprovedAttestationKinds,
      salaryDisclosure: parsedInput.salaryDisclosure,
      revision: (current.decisionPolicy?.revision ?? 0) + 1,
    });

    const envelope = ApplicationAuthorityEnvelopeSchema.parse({
      mode: parsedInput.mode,
      scope: parsedInput.scope,
      maxApplicationsPerRun: parsedInput.maxApplicationsPerRun,
      intermediateMutationsAuthorized:
        parsedInput.intermediateMutationsAuthorized,
      allowedResumeSha256: parsedInput.allowedResumeSha256,
      allowedOrigins: parsedInput.allowedOrigins,
      expiresAt: parsedInput.expiresAt,
      id: current.id,
      status: "active",
      revision: current.revision + 1,
      createdAt: current.createdAt,
      revokedAt: null,
      decisionPolicy,
    });
    return parseMutationResult(
      await repository.commitApplicationAuthorityEnvelope({
        envelope,
        expectedRevision: current.revision,
      }),
    );
  });
}

export async function replaceUsed(
  context: AuthorityServiceContext,
  input: UpdateApplicationAuthorityEnvelopeInput,
): Promise<ApplicationAuthorityEnvelopeMutationResult> {
  const {
    withMutationLock,
    resolveRepository,
    readSavedAnswers,
    now,
    idFactory,
  } = context;

  return withMutationLock(async () => {
    const parsedInput =
      UpdateApplicationAuthorityEnvelopeInputSchema.parse(input);
    const replacedAt = parseClockValue(now());
    assertExpiryIsFuture(parsedInput.expiresAt, replacedAt);
    const repository = await resolveRepository();
    const current = await repository.getApplicationAuthorityEnvelope(
      parsedInput.id,
    );
    if (current === null) {
      return parseMutationResult({ status: "missing", current: null });
    }
    if (
      current.status !== "active" ||
      current.revision !== parsedInput.expectedRevision
    ) {
      return parseMutationResult({ status: "stale", current });
    }
    const decisionPolicy = await buildDecisionPolicy({
      answers: readSavedAnswers(),
      repository,
      mode: parsedInput.mode,
      intermediateMutationsAuthorized:
        parsedInput.intermediateMutationsAuthorized,
      preApprovedAttestationKinds: parsedInput.preApprovedAttestationKinds,
      salaryDisclosure: parsedInput.salaryDisclosure,
      revision: 1,
    });
    const replacement = ApplicationAuthorityEnvelopeSchema.parse({
      mode: parsedInput.mode,
      scope: parsedInput.scope,
      maxApplicationsPerRun: parsedInput.maxApplicationsPerRun,
      intermediateMutationsAuthorized:
        parsedInput.intermediateMutationsAuthorized,
      allowedResumeSha256: parsedInput.allowedResumeSha256,
      allowedOrigins: parsedInput.allowedOrigins,
      expiresAt: parsedInput.expiresAt,
      id: `authority_${idFactory()}`,
      status: "active",
      revision: 1,
      createdAt: replacedAt,
      revokedAt: null,
      decisionPolicy,
    });
    const result = await repository.replaceApplicationAuthorityEnvelope({
      currentId: current.id,
      expectedRevision: current.revision,
      replacement,
      revokedAt: replacedAt,
    });
    if (result.status === "applied") {
      return parseMutationResult({
        status: "applied",
        envelope: result.envelope,
      });
    }
    if (result.status === "missing") {
      return parseMutationResult({ status: "missing", current: null });
    }
    return parseMutationResult({
      status: "stale",
      current: result.current,
    });
  });
}

export async function revoke(
  context: AuthorityServiceContext,
  input: RevokeApplicationAuthorityEnvelopeInput,
): Promise<ApplicationAuthorityEnvelopeMutationResult> {
  const { withMutationLock, resolveRepository, now } = context;

  return withMutationLock(async () => {
    const parsedInput =
      RevokeApplicationAuthorityEnvelopeInputSchema.parse(input);
    const repository = await resolveRepository();
    const current = await repository.getApplicationAuthorityEnvelope(
      parsedInput.id,
    );
    if (current === null) {
      return parseMutationResult({ status: "missing", current: null });
    }
    if (
      current.status !== "active" ||
      current.revision !== parsedInput.expectedRevision
    ) {
      return parseMutationResult({ status: "stale", current });
    }
    const revokedAt = parseClockValue(now());
    assertRevocationClockIsValid(current, revokedAt);
    return parseMutationResult(
      await repository.revokeApplicationAuthorityEnvelope({
        id: current.id,
        expectedRevision: current.revision,
        revokedAt,
      }),
    );
  });
}
