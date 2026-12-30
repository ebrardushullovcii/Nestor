import {
  SubmissionOutcomeRecordSchema,
  type JobDetail,
  type JobSite,
  type SubmissionOutcomeRecord,
} from "@nestor/contracts";
import { sanitizeRecordedUrl } from "@nestor/core/run-trace";
import { REOPENED_FOR_CHECK_REASON } from "./reopen-confirmed-send";
import type { ApplicationServiceDeps } from "./application-service-deps";
import { UNCERTAIN_SEND_CHECK_INSTRUCTION } from "./application-receipt-instructions";
import { instructionsFor } from "./application-site-instructions";
import type { readReceiptCheckObservations } from "./application-receipt-handoff";
import { waitFor, type ApplicationStepResult } from "./application-step-runner";
import type { readReceiptCheckHistory } from "./receipt-check-history";
import type { readReceiptCheckInputs } from "./receipt-check-inputs";
import type { bindReceiptCheckPage } from "./receipt-check-page";

type ReadReceiptCheckInstructionsInput = {
  sourceFor: (job: JobDetail) => JobSite | null;
  job: Exclude<
    ApplicationStepResult<ReturnType<typeof readReceiptCheckInputs>>,
    { completed: unknown }
  >["job"];
  accountSiteFor: (job: JobDetail, sighted: JobSite | null) => JobSite | null;
  sourceInstructionArtifacts: Exclude<
    ApplicationStepResult<ReturnType<typeof readReceiptCheckInputs>>,
    { completed: unknown }
  >["sourceInstructionArtifacts"];
  earlierSend: Exclude<
    ApplicationStepResult<ReturnType<typeof readReceiptCheckHistory>>,
    { completed: unknown }
  >["earlierSend"];
  deps: ApplicationServiceDeps;
  row: Exclude<
    ApplicationStepResult<ReturnType<typeof readReceiptCheckHistory>>,
    { completed: unknown }
  >["row"];
  origin: NonNullable<
    ApplicationStepResult<ReturnType<typeof bindReceiptCheckPage>>
  >["origin"];
  allowedOrigins: NonNullable<
    ApplicationStepResult<ReturnType<typeof bindReceiptCheckPage>>
  >["allowedOrigins"];
  snapshotFor: NonNullable<
    ReturnType<typeof readReceiptCheckObservations>
  >["snapshotFor"];
  work: NonNullable<
    ApplicationStepResult<ReturnType<typeof bindReceiptCheckPage>>
  >["work"];
  identity: Exclude<
    ApplicationStepResult<ReturnType<typeof readReceiptCheckHistory>>,
    { completed: unknown }
  >["identity"];
};

export function* readReceiptCheckInstructions(
  state: ReadReceiptCheckInstructionsInput,
) {
  const {
    sourceFor,
    job,
    accountSiteFor,
    sourceInstructionArtifacts,
    earlierSend,
    deps,
    row,
    origin,
    allowedOrigins,
    snapshotFor,
    work,
    identity,
  } = state;

  const sourceSite = sourceFor(job);
  const accountSite = accountSiteFor(job, sourceSite);
  const instructions = [
    ...instructionsFor(sourceSite, sourceInstructionArtifacts),
    UNCERTAIN_SEND_CHECK_INSTRUCTION,
  ];
  if (earlierSend.length > 0) {
    // Earlier records of the same call (a confirmation the person reopened
    // for checking) are facts the check needs: what was observed then, and
    // why it is open again.
    const sendRecords = (yield* waitFor(
      deps.authorityRepository.listSubmissionOutcomeRecords({
        jobId: String(row.jobId),
      }),
    )).flatMap((record) => {
      const parsed = SubmissionOutcomeRecordSchema.safeParse(record);
      return parsed.success ? [parsed.data] : [];
    });
    for (const send of earlierSend) {
      const matchingRecords = sendRecords.filter(
        (record) => record.idempotencyKey === send.idempotencyKey,
      );
      const automaticCheckCount = matchingRecords.filter((record) =>
        record.evidence.some((entry) => entry.receiptCheck?.automatic === true),
      ).length;
      const formatRecordNote = (record: SubmissionOutcomeRecord) => {
        const check = record.evidence.find(
          (entry) => entry.receiptCheck,
        )?.receiptCheck;
        const prefix = check
          ? `${check.automatic ? "automatic" : "manual"} check (${check.investigations.map((inv) => `${inv.channel}=${inv.result}`).join(", ") || "no sources"}) `
          : "";
        return `${prefix}${record.outcome} at ${record.verifiedAt ?? record.attemptedAt}: ${record.evidence.map((entry) => entry.summary).join(" ") || "no evidence text"}`;
      };
      const earlierRecords = matchingRecords
        .filter((record) => record.id !== send.id)
        .map(formatRecordNote);
      const currentCheck = send.evidence.find(
        (entry) => entry.receiptCheck,
      )?.receiptCheck;
      const currentCheckTag = currentCheck
        ? `${currentCheck.automatic ? "automatic" : "manual"} check (${currentCheck.investigations.map((inv) => `${inv.channel}=${inv.result}`).join(", ") || "no sources"}): `
        : "";
      const currentObservation = send.evidence
        .map((entry) => entry.summary)
        .filter(Boolean)
        .join(" ");
      const reopened =
        send.browserAction?.reason === REOPENED_FOR_CHECK_REASON
          ? ` ${currentObservation}`
          : currentObservation
            ? ` Latest recorded note (${currentCheckTag.trim() || "send"}): ${currentObservation}`
            : "";
      const priorAutoSummary =
        automaticCheckCount > 0
          ? ` Prior automatic receipt checks already run for this send: ${automaticCheckCount}.`
          : "";
      const evidenceRedirectUrl = send.evidence
        .map(
          (entry) => `${entry.destination.origin}${entry.destination.safePath}`,
        )
        .find((candidate) => {
          const parsed = URL.parse(candidate);
          return (
            parsed &&
            parsed.origin !== origin &&
            allowedOrigins.has(parsed.origin)
          );
        });
      const candidateFormUrls = [
        snapshotFor(send)?.observation.pageUrl,
        work?.reviewCard?.pageUrl,
        evidenceRedirectUrl,
      ];
      const recordedFormUrl =
        candidateFormUrls
          .map((url) => url && sanitizeRecordedUrl(url))
          .find((candidate) => {
            const parsed = candidate ? URL.parse(candidate) : null;
            return (
              parsed &&
              parsed.origin !== origin &&
              allowedOrigins.has(parsed.origin)
            );
          }) ?? null;
      const redirectedNote = recordedFormUrl
        ? ` The application form ran on ${recordedFormUrl}.`
        : "";
      instructions.push(
        `Send ledger: a send to this posting at ${send.attemptedAt} is ${send.outcome} (sendCallId=${send.idempotencyKey}). This is recorded history, not permission to replay it.${reopened}${redirectedNote}${priorAutoSummary}${earlierRecords.length ? ` Earlier records of this call: ${earlierRecords.join(" | ")}` : ""} Inspect the employer site and, if needed, the signed-in mailbox for confirmation of this posting. Record each source with record_send_investigation and call record_send_outcome with sendCallId=${send.idempotencyKey}.`,
      );
    }
  } else {
    instructions.push(
      `Send ledger: an earlier send attempt for this posting (sendCallId=check_${identity.resultId}) was interrupted before a receipt was recorded. Inspect the employer site and, if needed, the signed-in mailbox for confirmation of this posting. Record each source with record_send_investigation and call record_send_outcome.`,
    );
  }
  return { accountSite, instructions };
}
