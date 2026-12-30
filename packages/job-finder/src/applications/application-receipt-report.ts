import type { applicationIdentity } from "./application-identity";
import type {
  ApplicationAttemptProgress,
  ApplicationRow,
  CheckUncertainSendResult,
  JobDetail,
  SubmissionOutcomeRecord,
} from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import type { createApplyFormPreparer } from "../applying/agent-application-preparation";
import type { currentSendOutcomes } from "../applying/current-send-outcomes";
import type { ApplicationServiceDeps } from "./application-service-deps";
import type { readReceiptCheckObservations } from "./application-receipt-handoff";
import { runApplicationSteps } from "./application-step-runner";
import { lookupInvestigatedSend } from "./receipt-check-send-lookup";
import { buildInvestigatedSendEvidence } from "./receipt-check-send-evidence";
import { reviseInvestigatedSend } from "./receipt-check-ledger-revision";
import { recordInvestigatedSendWithoutLedger } from "./receipt-check-fallback";

type CreateApplicationReceiptReportInput = {
  signal: AbortSignal;
  deps: ApplicationServiceDeps;
  identity: ReturnType<typeof applicationIdentity>;
  readSendHistory: () => ReturnType<typeof currentSendOutcomes>;
  earlierSend: SubmissionOutcomeRecord[];
  superseded: () => CheckUncertainSendResult | null;
  expectedOutcomeIds: Set<string>;
  previousReceipt: SubmissionOutcomeRecord | null;
  snapshotFor: NonNullable<
    ReturnType<typeof readReceiptCheckObservations>
  >["snapshotFor"];
  target: string;
  job: JobDetail;
  options: {
    automatic: boolean;
    onScheduleReceiptCheck: (checkAt?: number | null) => void;
  };
  investigations: NonNullable<ApplicationAttemptProgress["investigations"]>;
  row: ApplicationRow;
  checkedReceipts: Map<string, SubmissionOutcomeRecord>;
  retainCheckedReceipt: (receipt: SubmissionOutcomeRecord) => void;
  checkedSummary: string | null;
  applications: ApplicationStore;
};

export function createApplicationReceiptReport(
  state: CreateApplicationReceiptReportInput,
): NonNullable<
  Parameters<typeof createApplyFormPreparer>[0]["recordSendOutcome"]
> {
  const {
    signal,
    deps,
    identity,
    readSendHistory,
    earlierSend,
    superseded,
    expectedOutcomeIds,
    previousReceipt,
    snapshotFor,
    target,
    job,
    options,
    row,
    checkedReceipts,
    retainCheckedReceipt,
    applications,
  } = state;

  return (decision) =>
    runApplicationSteps(
      (function* () {
        const lookupInvestigatedSendResult = yield* lookupInvestigatedSend({
          signal,
          decision,
          deps,
          identity,
          readSendHistory,
          earlierSend,
          superseded,
          expectedOutcomeIds,
        });
        if (lookupInvestigatedSendResult.completed !== undefined)
          return lookupInvestigatedSendResult.completed;
        const { repository, ledger, previous } = lookupInvestigatedSendResult;
        const {
          outcome,
          sanitizedEvidence,
          at,
          destinationRecord,
          evidenceEntry,
          noteReschedule,
          baseReceipt,
        } = buildInvestigatedSendEvidence({
          decision,
          previousReceipt,
          previous,
          snapshotFor,
          target,
          job,
          options,
          get investigations() {
            return state.investigations;
          },
        });
        const reviseInvestigatedSendResult = yield* reviseInvestigatedSend({
          ledger,
          previous,
          identity,
          row,
          checkedReceipts,
          outcome,
          sanitizedEvidence,
          destinationRecord,
          evidenceEntry,
          retainCheckedReceipt,
          get checkedSummary() {
            return state.checkedSummary;
          },
          set checkedSummary(value) {
            state.checkedSummary = value;
          },
          decision,
          noteReschedule,
          at,
          repository,
          expectedOutcomeIds,
        });
        if (reviseInvestigatedSendResult.completed !== undefined)
          return reviseInvestigatedSendResult.completed;

        return (yield* recordInvestigatedSendWithoutLedger({
          baseReceipt,
          identity,
          row,
          outcome,
          at,
          evidenceEntry,
          retainCheckedReceipt,
          applications,
          get checkedSummary() {
            return state.checkedSummary;
          },
          set checkedSummary(value) {
            state.checkedSummary = value;
          },
          sanitizedEvidence,
          repository,
          destinationRecord,
          expectedOutcomeIds,
          noteReschedule,
          decision,
        })).completed;
      })(),
    );
}
