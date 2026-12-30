import type { readPreparedApplicationSnapshot } from "../applying/prepared-application-snapshot";
import {
  ApplicationResumeArtifactSchema,
  type ApplicationResumeArtifact,
  type ApplicationRow,
  type JobDetail,
  type JobFinderSettings,
} from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import type { createResumeStore } from "@nestor/db/job-store";
import { createHash } from "node:crypto";
import { basename } from "node:path";
import {
  approvedJobResumeIdentity,
  loadApprovedJobResumeBytes,
  loadOriginalResumeBytes,
  originalResumeFileName,
  renderApplicationResume,
  renderReadyJobResume,
} from "../applying/resume-artifacts";
import { toResumeJob } from "../resumes/write-resume";
import type { ApplicationServiceDeps } from "./application-service-deps";
import { AggressiveApprovalInvalidatedError } from "./application-resume-approval";
import type { createApplicationWorkers } from "./application-workers";
import { waitFor } from "./application-step-runner";
import { verifyApplicationPreparedResume } from "./prepared-resume-verification";
import type { readApplicationAdmission } from "./application-admission";

type LoadApplicationRunResumeInput = {
  applications: ApplicationStore;
  row: ApplicationRow;
  personSendEarly: NonNullable<
    ReturnType<typeof readApplicationAdmission>
  >["personSendEarly"];
  job: JobDetail;
  matchesCurrentApprovedAggressive: (
    jobId: number,
    candidate: Pick<
      ApplicationResumeArtifact,
      "level" | "approvedAt" | "sha256" | "filePath" | "exportArtifactId"
    > | null,
  ) => boolean;
  resume: NonNullable<ReturnType<ReturnType<typeof createResumeStore>["get"]>>;
  profile: NonNullable<ReturnType<typeof readApplicationAdmission>>["profile"];
  settings: JobFinderSettings;
  deps: ApplicationServiceDeps;
  signal: AbortSignal;
  current: (row: ApplicationRow) => boolean;
  activeRunState: ReturnType<typeof createApplicationWorkers>["activeRunState"];
};

export function* loadApplicationRunResume(
  state: LoadApplicationRunResumeInput,
): Generator<
  unknown,
  | {
      previous: ReturnType<ApplicationStore["getWork"]>;
      companionOwner: NonNullable<
        ReturnType<ApplicationStore["getWork"]>
      >["execution"]["companionBrowserId"];
      preparedSnapshot: ReturnType<typeof readPreparedApplicationSnapshot>;
      artifact: ApplicationResumeArtifact;
      renderedResume: Awaited<ReturnType<typeof renderApplicationResume>>;
    }
  | undefined,
  unknown
> {
  const {
    applications,
    row,
    personSendEarly,
    job,
    matchesCurrentApprovedAggressive,
    resume,
    profile,
    settings,
    deps,
    signal,
    current,
    activeRunState,
  } = state;

  const {
    previous,
    companionOwner,
    preparedSnapshot,
    existingArtifact,
    verifiedPreparedArtifact,
  } = yield* verifyApplicationPreparedResume({
    applications,
    row,
    personSendEarly,
    job,
    matchesCurrentApprovedAggressive,
    resume,
  });
  let artifact: ApplicationResumeArtifact;
  if (verifiedPreparedArtifact) {
    artifact = verifiedPreparedArtifact;
  } else if (resume.draft && !resume.pdfPath) {
    // Written and not approved: rendered now, as approval would render it.
    artifact = yield* waitFor(
      renderReadyJobResume({
        resume,
        profile,
        job: toResumeJob(job),
        settings,
        documentManager: deps.documentManager,
        existingArtifact,
        signal,
      }),
    );
  } else {
    // The PDF made at approval, or the imported file for Original.
    const filePath = resume.pdfPath ?? profile.baseResume.storagePath;
    if (!filePath)
      throw new Error(
        "Your resume file is unavailable. Import or export it again.",
      );
    const exportIdentity = resume.pdfPath
      ? approvedJobResumeIdentity(resume)
      : null;
    const bytes = exportIdentity
      ? yield* waitFor(
          loadApprovedJobResumeBytes(
            resume,
            exportIdentity,
            resume.pdfSha256!.toLowerCase(),
          ),
        )
      : yield* waitFor(loadOriginalResumeBytes(profile.baseResume));
    const digest = createHash("sha256").update(bytes).digest("hex");
    artifact = ApplicationResumeArtifactSchema.parse({
      id: `resume_${row.jobId}_${digest}`,
      jobId: String(row.jobId),
      source: resume.pdfPath === null ? "original_upload" : "tailored_export",
      sourceDocumentId: resume.pdfPath === null ? profile.baseResume.id : null,
      exportArtifactId: exportIdentity,
      fileName: resume.pdfPath
        ? basename(filePath)
        : originalResumeFileName(profile.baseResume),
      filePath,
      sha256: digest,
      approvedAt: resume.approvedAt,
      level: resume.level,
    });
  }
  const renderedResume = yield* waitFor(
    renderApplicationResume({
      artifact,
      resume,
      profile,
      job: toResumeJob(job),
      settings,
      documentManager: deps.documentManager,
      existingArtifact,
      signal,
    }),
  );
  artifact = renderedResume.artifact;
  signal.throwIfAborted();
  if (!current(row)) return;
  if (!matchesCurrentApprovedAggressive(row.jobId, artifact)) {
    throw new AggressiveApprovalInvalidatedError();
  }
  const runTracker = activeRunState.get(row.id);
  if (runTracker && runTracker.attempt === row.attempt) {
    runTracker.artifact = artifact;
  }
  return {
    previous,
    companionOwner,
    preparedSnapshot,
    artifact,
    renderedResume,
  };
}
