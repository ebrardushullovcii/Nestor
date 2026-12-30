import type { ExecuteApplicationFlowInput } from "@nestor/browser-runtime";
import {
  browserAgentPermissionsOf,
  intendedAccountEmail,
  isWebPageUrl,
  type ApplicationRow,
  type JobDetail,
  type JobFinderSettings,
} from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import { authorizeReviewedApplicationOrigin } from "../applying/apply-authority-resolution";
import { toResumeJob } from "../resumes/write-resume";
import type { ApplicationServiceDeps } from "./application-service-deps";
import type { ApplicationStepResult } from "./application-step-runner";
import type { readApplicationAdmission } from "./application-admission";
import type { loadApplicationRunResume } from "./application-run-resume";
import type { loadApplicationRunSettings } from "./application-run-settings";
import type { continueApplicationPage } from "./application-page-continuation";
import type { readApplicationRunAttachments } from "./application-run-attachments";
import type { readApplicationRunHistory } from "./application-run-history";

type BuildApplicationFlowInputInput = {
  instructions: NonNullable<
    ApplicationStepResult<ReturnType<typeof loadApplicationRunSettings>>
  >["instructions"];
  job: JobDetail;
  listingDiscovery: (job: JobDetail) => { label: string; url: string };
  profile: NonNullable<ReturnType<typeof readApplicationAdmission>>["profile"];
  runSettings: NonNullable<
    ApplicationStepResult<ReturnType<typeof loadApplicationRunSettings>>
  >["runSettings"];
  artifact: NonNullable<
    ApplicationStepResult<ReturnType<typeof loadApplicationRunResume>>
  >["artifact"];
  attachmentArtifacts: NonNullable<
    ApplicationStepResult<ReturnType<typeof readApplicationRunAttachments>>
  >["attachmentArtifacts"];
  sends: NonNullable<
    ApplicationStepResult<ReturnType<typeof loadApplicationRunSettings>>
  >["sends"];
  envelope: NonNullable<
    ApplicationStepResult<ReturnType<typeof loadApplicationRunSettings>>
  >["envelope"];
  mode: NonNullable<
    ApplicationStepResult<ReturnType<typeof loadApplicationRunSettings>>
  >["mode"];
  identity: NonNullable<
    ApplicationStepResult<ReturnType<typeof loadApplicationRunSettings>>
  >["identity"];
  priorWaitingSend: NonNullable<
    ApplicationStepResult<ReturnType<typeof readApplicationRunHistory>>
  >["priorWaitingSend"];
  earlierSend: NonNullable<
    ApplicationStepResult<ReturnType<typeof readApplicationRunHistory>>
  >["earlierSend"];
  companionOwner: NonNullable<
    ApplicationStepResult<ReturnType<typeof loadApplicationRunResume>>
  >["companionOwner"];
  startingUrl: NonNullable<
    ApplicationStepResult<ReturnType<typeof continueApplicationPage>>
  >["startingUrl"];
  reopenFromAddress: NonNullable<
    ApplicationStepResult<ReturnType<typeof continueApplicationPage>>
  >["reopenFromAddress"];
  settings: JobFinderSettings;
  deps: ApplicationServiceDeps;
  allowedOrigins: NonNullable<
    ApplicationStepResult<ReturnType<typeof readApplicationRunAttachments>>
  >["allowedOrigins"];
  behavior: NonNullable<
    ReturnType<typeof readApplicationAdmission>
  >["behavior"];
  eligibilityConflictPolicy: NonNullable<
    ReturnType<typeof readApplicationAdmission>
  >["eligibilityConflictPolicy"];
  conflictConfirmed: NonNullable<
    ReturnType<typeof readApplicationAdmission>
  >["conflictConfirmed"];
  current: (row: ApplicationRow) => boolean;
  row: ApplicationRow;
  signal: AbortSignal;
  applications: ApplicationStore;
};

export function buildApplicationFlowInput(
  state: BuildApplicationFlowInputInput,
) {
  const {
    instructions,
    job,
    listingDiscovery,
    profile,
    runSettings,
    artifact,
    attachmentArtifacts,
    sends,
    mode,
    identity,
    priorWaitingSend,
    earlierSend,
    companionOwner,
    startingUrl,
    reopenFromAddress,
    settings,
    deps,
    allowedOrigins,
    behavior,
    eligibilityConflictPolicy,
    conflictConfirmed,
    current,
    row,
    signal,
    applications,
  } = state;

  const facts: Omit<ExecuteApplicationFlowInput, "prepareApplicationForm"> = {
    ...(instructions.length ? { instructions } : {}),
    job: {
      ...toResumeJob(job),
      // A tab opens only a web page; an email link is in the instructions.
      applicationUrl: isWebPageUrl(job.applyUrl) ? job.applyUrl : null,
    },
    listingDiscovery: listingDiscovery(job),
    profile,
    settings: runSettings,
    resumeArtifact: artifact,
    applicationAttachments: attachmentArtifacts,
    mode:
      sends && state.envelope !== null ? "submit_when_ready" : "prepare_only",
    applyAutomationMode: mode,
    submitAuthorized: sends && state.envelope !== null,
    applicationPageBindingKey: identity.resultId,
    // The review card keeps what each run filled: a closed page comes back
    // from it only when durable recoverable state exists and no post-send
    // verification or uncertain send is active.
    restorableByRefill: !priorWaitingSend && earlierSend.length === 0,
    ...(companionOwner ? { companionBrowserId: companionOwner } : {}),
    idempotencyKey: identity.resultId,
    ...(startingUrl ? { startingUrl } : {}),
    ...(reopenFromAddress ? { reopenFromAddress: true } : {}),
    accountCreationAuthorized:
      browserAgentPermissionsOf(settings).createAccounts,
    readIntendedAccountEmail: async () =>
      intendedAccountEmail((await deps.readInputs()).profile),
    readBrowserPermissions: async () =>
      browserAgentPermissionsOf((await deps.readInputs()).settings),
    applyAllowedOrigins: [...allowedOrigins],
    representMe: behavior.representMe,
    eligibilityConflictPolicy,
    eligibilityConflictConfirmed: conflictConfirmed,
    preApprovedAttestationKinds: behavior.preApprovedDeclarations,
    salaryDisclosure: settings.salaryDisclosure ?? "pause_for_user",
    authorizeReviewedApplicationOrigin: async (nextOrigin) => {
      if (!current(row) || signal.aborted) return null;
      if (!state.envelope) {
        allowedOrigins.add(nextOrigin);
        applications.recordOrigin(row.id, nextOrigin);
        return true;
      }
      const next = await authorizeReviewedApplicationOrigin({
        repository: deps.authorityRepository,
        envelope: state.envelope,
        jobId: String(job.id),
        origin: nextOrigin,
        now: new Date().toISOString(),
      });
      if (next) {
        state.envelope = next;
        allowedOrigins.add(nextOrigin);
        applications.recordOrigin(row.id, nextOrigin);
      }
      return next;
    },
  };
  return { facts };
}
