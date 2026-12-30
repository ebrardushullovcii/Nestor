import { applicationIdentity } from "./application-identity";
import {
  applicationPageUrl,
  type ApplicationAttestationKind,
  type ApplicationAutomationMode,
  type ApplicationRow,
  type CandidateProfile,
  type JobDetail,
  type JobFinderSettings,
  type JobSite,
  type SourceInstructionArtifact,
} from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import { createHash } from "node:crypto";
import { profileFactsDigest } from "./answer-dependencies";
import { describeFormQuestion, type FormQuestion } from "../applying/questions";
import type { ApplicationServiceDeps } from "./application-service-deps";
import {
  PERSON_SEND_INSTRUCTION,
  applyLinkInstruction,
  jobFitFactsInstruction,
} from "./application-form-instructions";
import { instructionsFor } from "./application-site-instructions";
import { waitFor, type ApplicationStepResult } from "./application-step-runner";
import type { readApplicationAdmission } from "./application-admission";
import type { loadApplicationRunResume } from "./application-run-resume";

type LoadApplicationRunSettingsInput = {
  savedProfile: CandidateProfile;
  behavior: NonNullable<
    ReturnType<typeof readApplicationAdmission>
  >["behavior"];
  eligibilityConflictPolicy: NonNullable<
    ReturnType<typeof readApplicationAdmission>
  >["eligibilityConflictPolicy"];
  job: JobDetail;
  profile: NonNullable<ReturnType<typeof readApplicationAdmission>>["profile"];
  applications: ApplicationStore;
  row: ApplicationRow;
  artifact: NonNullable<
    ApplicationStepResult<ReturnType<typeof loadApplicationRunResume>>
  >["artifact"];
  modeFor: (row: ApplicationRow) => Promise<ApplicationAutomationMode | null>;
  settings: JobFinderSettings;
  deps: ApplicationServiceDeps;
  signal: AbortSignal;
  sourceFor: (job: JobDetail) => JobSite | null;
  accountSiteFor: (job: JobDetail, sighted: JobSite | null) => JobSite | null;
  sourceInstructionArtifacts: readonly SourceInstructionArtifact[];
};

export function* loadApplicationRunSettings(
  state: LoadApplicationRunSettingsInput,
) {
  const {
    savedProfile,
    behavior,
    eligibilityConflictPolicy,
    job,
    profile,
    applications,
    row,
    artifact,
    modeFor,
    settings,
    deps,
    signal,
    sourceFor,
    accountSiteFor,
    sourceInstructionArtifacts,
  } = state;

  // Persist the declaration and apply-policy settings this attempt actually saw so an older
  // card gets revisited once, including after a restart.
  const profileDigest = `${profileFactsDigest(savedProfile)}:${declarationDigest(behavior.preApprovedDeclarations)}:${behavior.representMe ? "rep1" : "rep0"}:${eligibilityConflictPolicy}${behavior.workHistoryComplete ? ":cv1" : ""}`;
  const describeForRun = (question: FormQuestion) => {
    return describeFormQuestion(question, job, profile);
  };
  if (
    !applications.setResumeArtifact(
      row.id,
      row.attempt,
      artifact,
      profileDigest,
    )
  )
    return;
  // An email apply link has no site; the run starts on the listing.
  const target = applicationPageUrl(job);
  applications.recordOrigin(row.id, new URL(target).origin);
  applications.recordOrigin(row.id, new URL(job.url).origin);
  // A reviewed Send is a direct instruction for this retained form only.
  const personSend = applications.isPersonSend(row.id);
  const reviewRefill = applications.isReviewRefill(row.id);
  const requestedMode = personSend
    ? "autonomous_submit"
    : yield* waitFor(modeFor(row));
  if (!requestedMode)
    throw new Error("The instruction for this application was withdrawn.");
  // Refill and any automatic retries wait for the person to send.
  const mode = reviewRefill ? "confirm_before_submit" : requestedMode;
  const sends = mode === "autonomous_submit";
  const runSettings: JobFinderSettings = {
    ...settings,
    applicationAutomationMode:
      mode === "prepare_only" ? "confirm_before_submit" : mode,
  };
  const envelope = sends
    ? yield* waitFor(
        deps.authorizeSending({
          application: row,
          artifact,
          job,
          signal,
          ...(personSend ? { personClicked: true } : {}),
        }),
      )
    : null;
  const identity = applicationIdentity(row.id, row.attempt);
  const sourceSite = sourceFor(job);
  const accountSite = accountSiteFor(job, sourceSite);
  const instructions = instructionsFor(
    sourceSite,
    sourceInstructionArtifacts,
    accountSite,
  );
  const applyLink = applyLinkInstruction(job);
  if (applyLink) instructions.push(applyLink);
  const fitFacts = jobFitFactsInstruction(job);
  if (fitFacts) instructions.push(fitFacts);
  if (personSend) instructions.push(PERSON_SEND_INSTRUCTION);
  if (reviewRefill) {
    instructions.push(
      "The person chose Refill for review. Restore this unsent draft for them to inspect. Do not submit. Use the earlier attempt’s answers and attachment records, check what this page has kept, and put back the same answers and files where missing. Return to the previous step if possible. Leave missing personal facts for the person, keep their outstanding questions and finish with the form open for review.",
    );
  }
  return {
    identity,
    profileDigest,
    describeForRun,
    target,
    personSend,
    reviewRefill,
    mode,
    sends,
    runSettings,
    envelope,
    accountSite,
    instructions,
  };
}

function declarationDigest(
  kinds: readonly ApplicationAttestationKind[],
): string {
  return createHash("sha256")
    .update(JSON.stringify([...new Set(kinds)].sort()))
    .digest("hex");
}
