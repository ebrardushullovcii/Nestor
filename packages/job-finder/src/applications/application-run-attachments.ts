import {
  resumeDocumentReference,
  type ApplicationRow,
  type JobDetail,
} from "@nestor/contracts";
import {
  readSavedApplicationAnswers,
  type ApplicationStore,
} from "@nestor/db/applications";
import type { JobStore } from "@nestor/db/job-store";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resumeDocumentLabel } from "../applying/agent-application-preparation";
import { resolveApplicationAttachmentsForExecution } from "../applying/workspace-application-attachments";
import { applicationAnswerDependencies } from "./answer-dependencies";
import type { ApplicationServiceDeps } from "./application-service-deps";
import { waitFor, type ApplicationStepResult } from "./application-step-runner";
import type { loadApplicationRunResume } from "./application-run-resume";
import type { loadApplicationRunSettings } from "./application-run-settings";
import type { continueApplicationPage } from "./application-page-continuation";

type ReadApplicationRunAttachmentsInput = {
  previous: NonNullable<
    ApplicationStepResult<ReturnType<typeof loadApplicationRunResume>>
  >["previous"];
  keptPage: NonNullable<
    ApplicationStepResult<ReturnType<typeof continueApplicationPage>>
  >["keptPage"];
  applications: ApplicationStore;
  row: ApplicationRow;
  target: NonNullable<
    ApplicationStepResult<ReturnType<typeof loadApplicationRunSettings>>
  >["target"];
  job: JobDetail;
  envelope: NonNullable<
    ApplicationStepResult<ReturnType<typeof loadApplicationRunSettings>>
  >["envelope"];
  deps: ApplicationServiceDeps;
  renderedResume: NonNullable<
    ApplicationStepResult<ReturnType<typeof loadApplicationRunResume>>
  >["renderedResume"];
  artifact: NonNullable<
    ApplicationStepResult<ReturnType<typeof loadApplicationRunResume>>
  >["artifact"];
  jobs: JobStore;
};

export function* readApplicationRunAttachments(
  state: ReadApplicationRunAttachmentsInput,
) {
  const {
    previous,
    keptPage,
    applications,
    row,
    target,
    job,
    envelope,
    deps,
    renderedResume,
    artifact,
    jobs,
  } = state;

  const earlierReview = previous?.reviewCard ?? null;
  const retainedReview =
    keptPage && previous && earlierReview
      ? {
          ...earlierReview,
          attachments: earlierReview.attachments.map((file) => {
            // Older cards recorded the catalog ID without a digest.
            const reference = resumeDocumentReference(file.documentId);
            const source =
              !file.savedSha256 && !file.retained && reference
                ? applications.findResumeArtifact(
                    row.id,
                    reference.artifactId,
                    previous.attempt,
                  )
                : null;
            const savedSha256 =
              file.savedSha256 ??
              (reference?.format === "docx"
                ? source?.docx
                : source
              )?.sha256?.toLowerCase();
            return {
              ...file,
              retained: true as const,
              ...(savedSha256 ? { savedSha256 } : {}),
            };
          }),
        }
      : null;
  const origin = new URL(target).origin;
  const allowedOrigins = new Set([
    origin,
    new URL(job.url).origin,
    ...(envelope?.allowedOrigins ?? []).map((value) => new URL(value).origin),
  ]);
  const attachmentArtifacts = yield* waitFor(
    resolveApplicationAttachmentsForExecution({
      jobId: String(job.id),
      resolver: deps.candidateAssets,
      questionRecords: [],
      answerRecords: [],
    }),
  );
  if (renderedResume.docx?.ok) {
    const docx = renderedResume.docx;
    attachmentArtifacts.unshift({
      assetId: `${artifact.id}_docx`,
      questionId: null,
      sha256: docx.sha256,
      fileName: docx.fileName,
      mime: docx.mimeType,
      prompt: `${resumeDocumentLabel(artifact)} · Word version`,
      questionKind: "resume",
      assetKind: "resume",
      loadVerifiedBytes: async () => {
        const bytes = await readFile(docx.storagePath);
        if (createHash("sha256").update(bytes).digest("hex") !== docx.sha256)
          throw new Error("The resume's Word copy changed after rendering.");
        return new Uint8Array(bytes);
      },
    });
  }
  const savedAnswers = readSavedApplicationAnswers(jobs, undefined, origin);
  const answerDependencies = applicationAnswerDependencies(
    applications.needsYou,
    row.id,
    origin,
    savedAnswers,
  );
  return {
    earlierReview,
    retainedReview,
    origin,
    allowedOrigins,
    attachmentArtifacts,
    savedAnswers,
    answerDependencies,
  };
}
