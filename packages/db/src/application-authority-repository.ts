import type { SubmissionOutcomeRecord } from "@nestor/contracts";
import type {
  ApplicationAuthorityRepository,
  SendGuardState,
} from "./application-authority-repository-types";
import type { SendGuardStateStore } from "./application-authority/send-guard-scope";
import { createEnvelopeMethods } from "./application-authority/envelopes";
import { createPreflightMethods } from "./application-authority/preflights";
import { createExecutionGrantMethods } from "./application-authority/execution-grants";
import { createSendAttemptMethods } from "./application-authority/send-attempts";
import { createOutcomeMethods } from "./application-authority/outcomes";
import { createOutcomeRevisionMethods } from "./application-authority/outcome-revisions";
import { createAttemptRecoveryMethods } from "./application-authority/attempt-recovery";

export function createApplicationAuthorityRepositoryMethods(
  store: SendGuardStateStore,
  projectRevisedOutcome?: (
    state: SendGuardState,
    previousOutcome: SubmissionOutcomeRecord,
    outcome: SubmissionOutcomeRecord,
    updatedAt: string,
  ) => void,
  hasRowOnlyOutcome?: (previousOutcome: SubmissionOutcomeRecord) => boolean,
): ApplicationAuthorityRepository {
  return {
    ...createEnvelopeMethods(store),
    ...createPreflightMethods(store),
    ...createExecutionGrantMethods(store),
    ...createSendAttemptMethods(store),
    ...createOutcomeMethods(store),
    ...createOutcomeRevisionMethods(store, {
      projectRevisedOutcome,
      hasRowOnlyOutcome,
    }),
    ...createAttemptRecoveryMethods(store),
  };
}
