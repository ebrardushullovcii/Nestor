import type { JobStore, ResumeStore } from "@nestor/db/job-store";
import type { AiAccessWatch } from "../../shared/ai-access-watch";
import type {
  createResumeBookkeeping,
  createResumeLifecycle,
  createResumeSettingsState,
} from "./resume-writer-state";
import {
  WRITER_BUFFER_SIZE,
  AUTOMATIC_START_DELAY_MS,
  AUTOMATIC_START_STAGGER_MS,
} from "./resume-writer-state";
import type { ResumePipelineActions } from "./resume-pipeline-actions";
import { withModelProviderProgress } from "@nestor/ai-providers";
import { resumeWriterWaitingForProfileStores as waitingForProfile } from "./resume-writer-profile-wait";
import { isAiAccessFailureRow } from "./resume-writer-errors";

export function createResumeWriteQueue({
  store,
  resumes,
  access,
  bookkeeping,
  lifecycle,
  settingsState,
  effectiveVerifyAutoLimit,
  effectiveWriteAutoLimit,
  scheduleQueueRecheck,
  promoteParkedWaiter,
  syncWriteOnShortlist,
  write,
  probeOneRefusedWrite,
}: {
  store: JobStore;
  resumes: ResumeStore;
  access: AiAccessWatch;
  bookkeeping: ReturnType<typeof createResumeBookkeeping>;
  lifecycle: ReturnType<typeof createResumeLifecycle>;
  settingsState: ReturnType<typeof createResumeSettingsState>;
} & Pick<
  ResumePipelineActions,
  | "effectiveVerifyAutoLimit"
  | "effectiveWriteAutoLimit"
  | "scheduleQueueRecheck"
  | "promoteParkedWaiter"
  | "syncWriteOnShortlist"
  | "write"
  | "probeOneRefusedWrite"
>) {
  function launch(jobId: number, immediate = false) {
    bookkeeping.scheduled.delete(jobId);
    bookkeeping.deferredManual.delete(jobId);
    if (
      lifecycle.stopped ||
      bookkeeping.running.has(jobId) ||
      bookkeeping.rejectedRequests.has(jobId) ||
      store.getJob(jobId)?.stage !== "shortlisted"
    )
      return;
    if (
      !immediate &&
      (access.status() === "blocked" || lifecycle.retryTimer !== null)
    )
      return;
    const controller = new AbortController();
    bookkeeping.running.set(jobId, controller);
    void withModelProviderProgress(
      (waiting) => resumes.setProviderWaiting(jobId, waiting),
      () => write(jobId, controller, immediate),
    );
  }

  function pump(immediateId?: number) {
    if (lifecycle.stopped) return;
    if (waitingForProfile.has(store)) {
      if (immediateId !== undefined)
        bookkeeping.deferredManual.set(immediateId, 0);
      return;
    }
    // While the AI account refuses calls, queued writes wait in the queue
    // instead of each failing; the periodic check starts one. The person's
    // own rewrite still goes, and reaches the service now.
    if (access.status() === "blocked") {
      if (
        immediateId !== undefined &&
        !bookkeeping.rejectedRequests.has(immediateId)
      ) {
        access.letCallsThrough();
        if (
          !promoteParkedWaiter(immediateId) &&
          !bookkeeping.running.has(immediateId)
        ) {
          clearTimeout(bookkeeping.scheduled.get(immediateId));
          launch(immediateId, true);
        }
      }
      return;
    }
    if (lifecycle.retryTimer) {
      if (
        immediateId !== undefined &&
        !bookkeeping.rejectedRequests.has(immediateId)
      ) {
        if (
          !promoteParkedWaiter(immediateId) &&
          !bookkeeping.running.has(immediateId)
        ) {
          clearTimeout(bookkeeping.scheduled.get(immediateId));
          launch(immediateId, true);
        }
      }
      return;
    }
    launchDueManualWrites();
    launchImmediateWrite(immediateId, {
      store,
      resumes,
      bookkeeping,
      promoteParkedWaiter,
      launch,
    });
    if (settingsState.writeOnShortlist !== true) {
      if (
        settingsState.writeOnShortlist === null &&
        !settingsState.syncWriteOnShortlistInFlight
      ) {
        syncWriteOnShortlist();
      }
      return;
    }
    scheduleAutomaticWrites({
      resumes,
      bookkeeping,
      effectiveVerifyAutoLimit,
      effectiveWriteAutoLimit,
      launch,
      probeOneRefusedWrite,
    });
  }

  function launchDueManualWrites() {
    for (const [id, retryAt] of bookkeeping.deferredManual) {
      if (bookkeeping.running.has(id)) continue;
      if (retryAt > Date.now()) {
        scheduleQueueRecheck();
        continue;
      }
      const current = resumes.get(id);
      if (current?.state === "failed" && isAiAccessFailureRow(current))
        continue;
      bookkeeping.deferredManual.delete(id);
      if (!current || current.state === "queued") {
        clearTimeout(bookkeeping.scheduled.get(id));
        launch(id, true);
      }
    }
  }

  return {
    launch,
    pump,
    stopWritesThatLeft: () => stopWritesThatLeft(store, bookkeeping),
  };
}

/** A job moved off Shortlisted mid-write stops writing; it resumes if it comes back. */
function stopWritesThatLeft(
  store: JobStore,
  bookkeeping: ReturnType<typeof createResumeBookkeeping>,
) {
  if (
    bookkeeping.deferredManual.size === 0 &&
    bookkeeping.scheduled.size === 0 &&
    bookkeeping.running.size === 0
  )
    return;
  const activeIds = new Set<number>([
    ...bookkeeping.deferredManual.keys(),
    ...bookkeeping.scheduled.keys(),
    ...bookkeeping.running.keys(),
  ]);
  const shortlisted = new Set(
    store
      .sql(
        `SELECT id FROM jobs WHERE stage = 'shortlisted'
         AND id IN (SELECT value FROM json_each(?))`,
      )
      .all(JSON.stringify([...activeIds]))
      .map((row) => (row as { id: number }).id),
  );
  for (const id of [...bookkeeping.deferredManual.keys()]) {
    if (!shortlisted.has(id)) bookkeeping.deferredManual.delete(id);
  }
  for (const [jobId, timer] of [...bookkeeping.scheduled]) {
    if (shortlisted.has(jobId)) continue;
    clearTimeout(timer);
    bookkeeping.scheduled.delete(jobId);
  }
  for (const [jobId, controller] of bookkeeping.running) {
    if (!shortlisted.has(jobId)) controller.abort();
  }
}

function scheduleAutomaticWrites({
  resumes,
  bookkeeping,
  effectiveVerifyAutoLimit,
  effectiveWriteAutoLimit,
  launch,
  probeOneRefusedWrite,
}: {
  resumes: ResumeStore;
  bookkeeping: ReturnType<typeof createResumeBookkeeping>;
} & Pick<
  ResumePipelineActions,
  | "effectiveVerifyAutoLimit"
  | "effectiveWriteAutoLimit"
  | "launch"
  | "probeOneRefusedWrite"
>) {
  let queuedAny = false;
  let staggerIndex = 0;
  const batchLimit = Math.min(
    50,
    Math.max(
      effectiveVerifyAutoLimit() +
        effectiveWriteAutoLimit() +
        WRITER_BUFFER_SIZE,
      12,
    ),
  );
  for (const jobId of resumes.listUnwritten(
    batchLimit,
    bookkeeping.rejectedRequests,
  )) {
    queuedAny = true;
    if (bookkeeping.running.has(jobId) || bookkeeping.deferredManual.has(jobId))
      continue;
    if (!bookkeeping.scheduled.has(jobId)) {
      const delayMs =
        AUTOMATIC_START_DELAY_MS + staggerIndex * AUTOMATIC_START_STAGGER_MS;
      staggerIndex += 1;
      bookkeeping.scheduled.set(
        jobId,
        setTimeout(() => launch(jobId, false), delayMs),
      );
    }
  }
  if (!queuedAny) probeOneRefusedWrite();
}

function launchImmediateWrite(
  immediateId: number | undefined,
  {
    store,
    resumes,
    bookkeeping,
    promoteParkedWaiter,
    launch,
  }: {
    store: JobStore;
    resumes: ResumeStore;
    bookkeeping: ReturnType<typeof createResumeBookkeeping>;
  } & Pick<ResumePipelineActions, "promoteParkedWaiter" | "launch">,
) {
  if (
    immediateId !== undefined &&
    !bookkeeping.rejectedRequests.has(immediateId)
  ) {
    if (
      !promoteParkedWaiter(immediateId) &&
      !bookkeeping.running.has(immediateId)
    ) {
      const targetJob = store.getJob(immediateId);
      const targetResume = resumes.get(immediateId);
      if (
        targetJob?.stage === "shortlisted" &&
        (!targetResume || targetResume.state === "queued")
      ) {
        clearTimeout(bookkeeping.scheduled.get(immediateId));
        launch(immediateId, true);
      }
    }
  }
}
