import {
  readPreparedApplicationSnapshot,
  verifyPreparedResumeArtifact,
} from "../applying/prepared-application-snapshot";
import type {
  ApplicationResumeArtifact,
  ApplicationRow,
  JobDetail,
} from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import type { createResumeStore } from "@nestor/db/job-store";
import { AggressiveApprovalInvalidatedError } from "./application-resume-approval";
import { waitFor } from "./application-step-runner";

export function* verifyApplicationPreparedResume(state: {
  applications: ApplicationStore;
  row: ApplicationRow;
  personSendEarly: boolean;
  job: JobDetail;
  matchesCurrentApprovedAggressive: (
    jobId: number,
    candidate: Pick<
      ApplicationResumeArtifact,
      "level" | "approvedAt" | "sha256" | "filePath" | "exportArtifactId"
    > | null,
  ) => boolean;
  resume: NonNullable<ReturnType<ReturnType<typeof createResumeStore>["get"]>>;
}): Generator<
  unknown,
  {
    previous: ReturnType<ApplicationStore["getWork"]>;
    companionOwner: NonNullable<
      ReturnType<ApplicationStore["getWork"]>
    >["execution"]["companionBrowserId"];
    preparedSnapshot: ReturnType<typeof readPreparedApplicationSnapshot>;
    existingArtifact: ApplicationResumeArtifact | null;
    verifiedPreparedArtifact: ApplicationResumeArtifact | null;
  },
  unknown
> {
  const {
    applications,
    row,
    personSendEarly,
    job,
    matchesCurrentApprovedAggressive,
    resume,
  } = state;

  const previous = applications.getWork(row.id);
  // The paired browser that holds this application's latest attempt. Kept
  // apart from `previous`, which a transferred older tab can clear, so
  // Ready, waiting and restarted forms keep running in that browser.
  const companionOwner = previous?.execution.companionBrowserId;
  const preparedSnapshot = personSendEarly
    ? readPreparedApplicationSnapshot(previous, job)
    : null;
  // An interrupted run can have a file on the employer's form before it
  // has saved any execution result. Reuse the recorded file independently.
  function readPreparedArtifact() {
    return previous?.resumeArtifact ?? applications.getResumeArtifact(row.id);
  }
  const existingArtifact = readPreparedArtifact();
  const preparedArtifactMatchesCurrentApproval = (
    candidate: ApplicationResumeArtifact,
  ): boolean => matchesCurrentApprovedAggressive(row.jobId, candidate);
  const verifiedPreparedArtifact =
    preparedSnapshot &&
    existingArtifact &&
    existingArtifact.id === preparedSnapshot.resumeArtifact.id &&
    [existingArtifact, existingArtifact.docx].some(
      (copy) =>
        copy?.filePath === preparedSnapshot.resumeArtifact.filePath &&
        copy.sha256?.toLowerCase() ===
          preparedSnapshot.resumeArtifact.sha256.toLowerCase(),
    ) &&
    preparedArtifactMatchesCurrentApproval(existingArtifact) &&
    (yield* waitFor(verifyPreparedResumeArtifact(preparedSnapshot))).ok
      ? existingArtifact
      : null;
  if (
    resume.level === "aggressive" &&
    (resume.state !== "ready" ||
      !resume.approvedAt ||
      (resume.draft && (!resume.pdfPath || !resume.pdfSha256)))
  ) {
    throw new AggressiveApprovalInvalidatedError();
  }
  if (
    personSendEarly &&
    existingArtifact?.level === "aggressive" &&
    !verifiedPreparedArtifact
  ) {
    throw new AggressiveApprovalInvalidatedError();
  }
  return {
    previous,
    companionOwner,
    preparedSnapshot,
    existingArtifact,
    verifiedPreparedArtifact,
  };
}
