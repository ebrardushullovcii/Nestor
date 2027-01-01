import type { ResumeServiceDeps } from "./resume-service-deps";
import { type ResumeStore, createResumeStore } from "@nestor/db/job-store";
import {
  createResumeBookkeeping,
  createResumeStageState,
  createResumeLifecycle,
  createResumeSettingsState,
  createResumeAccessState,
} from "./writing/resume-writer-state";
import { APP_AI_ACCESS } from "../shared/ai-access-watch";
import type { ResumePipelineActions } from "./writing/resume-pipeline-actions";
import { createResumeStageGates } from "./writing/resume-stage-gates";
import { createResumeStagePermit } from "./writing/resume-stage-permit";
import { createResumeWriterSettings } from "./writing/resume-writer-settings";
import { createResumeWriteRun } from "./writing/resume-write-run";
import { createResumeListingVerification } from "./resume-verify-listing";
import { createResumeWriteFailure } from "./writing/resume-write-failure";
import { createResumeWriteQueue } from "./writing/resume-write-queue";
import { createResumeAccessRecovery } from "./writing/resume-access-recovery";
import { createResumeEditActions } from "./editing/resume-edit-actions";
import { createResumeDocumentActions } from "./documents/resume-document-actions";
import { createResumeWriterLifecycle } from "./writing/resume-writer-lifecycle";
import { createResumeCommandReads } from "./resume-command-reads";

export type ResumeService = ReturnType<typeof createResumeService>;

export { resumeWriterWaitingForProfile } from "./writing/resume-writer-profile-wait";

/**
 * Writes a resume for every shortlisted job, several at once, and owns the
 * editor's actions on them. Approving one moves its job to the `resume`
 * stage, which is what Apply reads.
 */
export function createResumeService(deps: ResumeServiceDeps) {
  const { store } = deps;
  const resumes: ResumeStore = createResumeStore(store);
  const stageState = createResumeStageState();
  const bookkeeping = createResumeBookkeeping();
  const lifecycle = createResumeLifecycle();
  const settingsState = createResumeSettingsState();
  const accessState = createResumeAccessState();
  const listing = createResumeListingVerification({
    deps,
    store,
    resumes,
    bookkeeping,
  });
  const access = deps.aiAccess ?? APP_AI_ACCESS;
  const pump: ResumePipelineActions["pump"] = (id) => queue.pump(id);
  const retryRefusedWrites: ResumePipelineActions["retryRefusedWrites"] = () =>
    recovery.retryRefusedWrites();
  const probeOneRefusedWrite: ResumePipelineActions["probeOneRefusedWrite"] =
    () => recovery.probeOneRefusedWrite();

  const gates = createResumeStageGates({
    deps,
    store,
    access,
    stageState,
    lifecycle,
    settingsState,
    pump,
  });
  const permits = createResumeStagePermit({
    access,
    stageState,
    lifecycle,
    settingsState,
    ...gates,
  });
  const settings = createResumeWriterSettings({
    deps,
    store,
    bookkeeping,
    lifecycle,
    settingsState,
    accessState,
    ...gates,
    pump,
    retryRefusedWrites,
    probeOneRefusedWrite,
  });
  const failures = createResumeWriteFailure({
    store,
    resumes,
    access,
    bookkeeping,
    stageState,
    lifecycle,
    settingsState,
    accessState,
    ...gates,
    pump,
  });
  const runs = createResumeWriteRun({
    deps,
    store,
    resumes,
    bookkeeping,
    stageState,
    lifecycle,
    settingsState,
    accessState,
    ...gates,
    ...permits,
    ...settings,
    ...listing,
    ...failures,
    pump,
  });
  const queue = createResumeWriteQueue({
    store,
    resumes,
    access,
    bookkeeping,
    lifecycle,
    settingsState,
    ...gates,
    ...settings,
    ...runs,
    probeOneRefusedWrite,
  });
  const recovery = createResumeAccessRecovery({
    store,
    resumes,
    access,
    bookkeeping,
    lifecycle,
    settingsState,
    accessState,
    ...settings,
    ...queue,
  });
  const edits = createResumeEditActions({ store, resumes, bookkeeping, pump });
  const documents = createResumeDocumentActions({ deps, store, resumes });
  const writerLifecycle = createResumeWriterLifecycle({
    deps,
    store,
    resumes,
    access,
    bookkeeping,
    lifecycle,
    settingsState,
    accessState,
    ...gates,
    ...settings,
    ...queue,
    ...recovery,
  });
  return {
    ...writerLifecycle,
    ...createResumeCommandReads(store, () =>
      deps.documentManager.listResumeTemplates(),
    ),
    ...edits,
    ...documents,
  };
}

export type { ResumeServiceDeps } from "./resume-service-deps";
