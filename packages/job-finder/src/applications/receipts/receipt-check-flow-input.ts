import type { ExecuteApplicationFlowInput } from "@nestor/browser-runtime";
import {
  AiBehaviorPreferenceSchema,
  browserAgentPermissionsOf,
  intendedAccountEmail,
  isWebPageUrl,
  type JobDetail,
} from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import { randomUUID } from "node:crypto";
import { toResumeJob } from "../../resumes/write-resume";
import type { ApplicationServiceDeps } from "../admission/application-service-deps";
import type { readReceiptCheckHistory } from "./receipt-check-history";
import type { readReceiptCheckInputs } from "./receipt-check-inputs";
import type { bindReceiptCheckPage } from "./receipt-check-page";
import type { readReceiptCheckInstructions } from "./receipt-check-instructions";

type BuildReceiptCheckFlowInputInput = {
  settings: Exclude<
    Awaited<ReturnType<typeof readReceiptCheckInputs>>,
    { completed: unknown }
  >["settings"];
  identity: Exclude<
    Awaited<ReturnType<typeof readReceiptCheckHistory>>,
    { completed: unknown }
  >["identity"];
  instructions: NonNullable<
    Awaited<ReturnType<typeof readReceiptCheckInstructions>>
  >["instructions"];
  job: Exclude<
    Awaited<ReturnType<typeof readReceiptCheckInputs>>,
    { completed: unknown }
  >["job"];
  listingDiscovery: (job: JobDetail) => { label: string; url: string };
  profile: Exclude<
    Awaited<ReturnType<typeof readReceiptCheckInputs>>,
    { completed: unknown }
  >["profile"];
  artifact: Exclude<
    Awaited<ReturnType<typeof readReceiptCheckInputs>>,
    { completed: unknown }
  >["artifact"];
  retainedKey: NonNullable<
    Awaited<ReturnType<typeof bindReceiptCheckPage>>
  >["retainedKey"];
  retainedUrl: NonNullable<
    Awaited<ReturnType<typeof bindReceiptCheckPage>>
  >["retainedUrl"];
  work: NonNullable<Awaited<ReturnType<typeof bindReceiptCheckPage>>>["work"];
  target: NonNullable<
    Awaited<ReturnType<typeof bindReceiptCheckPage>>
  >["target"];
  deps: ApplicationServiceDeps;
  allowedOrigins: NonNullable<
    Awaited<ReturnType<typeof bindReceiptCheckPage>>
  >["allowedOrigins"];
  applications: ApplicationStore;
  row: Exclude<
    Awaited<ReturnType<typeof readReceiptCheckHistory>>,
    { completed: unknown }
  >["row"];
};

export function buildReceiptCheckFlowInput(
  state: BuildReceiptCheckFlowInputInput,
) {
  const {
    settings,
    identity,
    instructions,
    job,
    listingDiscovery,
    profile,
    artifact,
    retainedKey,
    retainedUrl,
    work,
    target,
    deps,
    allowedOrigins,
    applications,
    row,
  } = state;

  const behavior = AiBehaviorPreferenceSchema.parse(
    settings.aiBehavior ?? {},
  ).applying;
  const checkKey = `${identity.resultId}_check_${randomUUID()}`;
  const buildFacts = (
    useRetained: boolean,
  ): Omit<ExecuteApplicationFlowInput, "prepareApplicationForm"> => ({
    instructions,
    job: {
      ...toResumeJob(job),
      applicationUrl: isWebPageUrl(job.applyUrl) ? job.applyUrl : null,
    },
    listingDiscovery: listingDiscovery(job),
    profile,
    settings: {
      ...settings,
      applicationAutomationMode: "confirm_before_submit",
    },
    resumeArtifact: artifact,
    applicationAttachments: [],
    mode: "prepare_only",
    applyAutomationMode: "confirm_before_submit",
    submitAuthorized: false,
    applicationPageBindingKey: useRetained ? retainedKey : checkKey,
    restorableByRefill: !useRetained,
    ...(useRetained ? { canReclaimWaitingPage: () => false } : {}),
    idempotencyKey: checkKey,
    // An explicit starting URL tells the runtime to resume the bound page.
    ...(useRetained
      ? { startingUrl: retainedUrl ?? work?.reviewCard?.pageUrl ?? target }
      : {}),
    accountCreationAuthorized: false,
    readIntendedAccountEmail: async () =>
      intendedAccountEmail((await deps.readInputs()).profile),
    readBrowserPermissions: async () =>
      browserAgentPermissionsOf((await deps.readInputs()).settings),
    applyAllowedOrigins: [...allowedOrigins],
    representMe: behavior.representMe,
    preApprovedAttestationKinds: behavior.preApprovedDeclarations,
    salaryDisclosure: settings.salaryDisclosure ?? "pause_for_user",
    authorizeReviewedApplicationOrigin: (nextOrigin) => {
      allowedOrigins.add(nextOrigin);
      applications.recordOrigin(row.id, nextOrigin);
      return Promise.resolve(true);
    },
  });
  return { checkKey, buildFacts };
}
