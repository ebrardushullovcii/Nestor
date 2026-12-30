import { AGGRESSIVE_APPROVAL_REQUIRED_ERROR } from "@nestor/contracts";
import { type ResumeWriteLease } from "@nestor/db/job-store";
import type { resolveProfileResumeLevel } from "../resumes/write-resume";
import { writeResume } from "../resumes/write-resume";
import type { ApplicationServiceDeps } from "./application-service-deps";
import { waitFor } from "./application-step-runner";

import type { RefreshApplicationPostingAndResumeInput } from "./application-posting-refresh-input";
type ResumeWriteInputs = {
  writeProfile: Awaited<
    ReturnType<ApplicationServiceDeps["readInputs"]>
  >["profile"];
  writeSettings: Awaited<
    ReturnType<ApplicationServiceDeps["readInputs"]>
  >["settings"];
  writeSearchPreferences: Awaited<
    ReturnType<ApplicationServiceDeps["readInputs"]>
  >["searchPreferences"];
  freshTargetLevel: ReturnType<typeof resolveProfileResumeLevel>;
};
export function* writeApplicationResumeOnDemand(
  state: RefreshApplicationPostingAndResumeInput,
  inputs: ResumeWriteInputs,
) {
  const { resumes, row, recoverableReadRetry, jobs } = state;
  const { freshTargetLevel } = inputs;
  if (recoverableReadRetry) resumes.requeueFailed(row.jobId);
  const lease = resumes.startWritingLease(row.jobId, freshTargetLevel);
  if (!lease) {
    const latest = resumes.get(row.jobId);
    if (latest?.state === "ready") {
      state.resume = latest;
    } else {
      throw new Error(
        "This job's resume is being written again. Apply again once it is ready.",
      );
    }
  } else {
    const settled = yield* writeOwnedResumeLease(state, inputs, lease);
    if (settled === undefined) return;
    if (!settled) {
      const latest = resumes.get(row.jobId);
      if (latest?.state === "ready") {
        state.resume = latest;
      } else if (jobs.getJob(row.jobId)?.stage !== "shortlisted") {
        throw new Error(
          "This job left Shortlisted while its resume was being written.",
        );
      } else {
        throw new Error(
          "This job's resume is being written again. Apply again once it is ready.",
        );
      }
    } else {
      state.resume = resumes.get(row.jobId);
      if (!state.resume || state.resume.state !== "ready")
        throw new Error(
          "This job's resume is being written again. Apply again once it is ready.",
        );
    }
  }
  return true;
}
function* writeOwnedResumeLease(
  state: RefreshApplicationPostingAndResumeInput,
  inputs: ResumeWriteInputs,
  lease: ResumeWriteLease,
) {
  const { activeWriteLeases, row, signal, jobs, resumes, deps, current } =
    state;
  const { writeProfile, writeSettings, writeSearchPreferences } = inputs;
  function finishOwnedResumeDraft(
    draft: Awaited<ReturnType<typeof writeResume>>,
  ) {
    if (!draft) {
      throw new Error(
        "The resume writer returned no draft. Nothing was attached.",
      );
    }
    return resumes.finishWriting(row.jobId, draft, lease);
  }
  activeWriteLeases.set(row.jobId, lease);
  const writeController = new AbortController();
  const onParentAbort = () => writeController.abort(signal.reason);
  if (signal.aborted) writeController.abort(signal.reason);
  else signal.addEventListener("abort", onParentAbort, { once: true });
  let supersededByResumeChange = false;
  const stopWatchingLease = jobs.onChange((change) => {
    if (
      change.cause !== "resume" ||
      (change.ids !== null && !change.ids.includes(row.jobId))
    )
      return;
    const currentRow = jobs
      .sql("SELECT level, state, updated_at FROM resumes WHERE job_id = ?")
      .get(row.jobId) as
      | { level: string; state: string; updated_at: number }
      | undefined;
    if (
      !currentRow ||
      currentRow.state !== "writing" ||
      currentRow.level !== lease.level ||
      new Date(currentRow.updated_at).toISOString() !== lease.updatedAt
    ) {
      supersededByResumeChange = true;
      writeController.abort();
    }
  });
  let settled = false;
  try {
    if (lease.level === "original") {
      if (resumes.finishWriting(row.jobId, null, lease)) {
        settled = true;
      }
    } else {
      let draft: Awaited<ReturnType<typeof writeResume>>;
      try {
        draft = yield* waitFor(
          writeResume(deps, {
            profile: writeProfile,
            settings: writeSettings,
            searchPreferences: writeSearchPreferences,
            job: state.job,
            level: lease.level,
            signal: writeController.signal,
          }),
        );
      } catch (writeError) {
        if (supersededByResumeChange && !signal.aborted) {
          draft = null;
        } else {
          throw writeError;
        }
      }
      signal.throwIfAborted();
      if (!current(row)) return;
      if (!supersededByResumeChange) {
        settled = finishOwnedResumeDraft(draft);
      }
    }
  } finally {
    stopWatchingLease();
    signal.removeEventListener("abort", onParentAbort);
    if (activeWriteLeases.get(row.jobId) === lease) {
      activeWriteLeases.delete(row.jobId);
    }
    if (!settled) {
      resumes.requeue(row.jobId, lease);
    }
  }
  return settled;
}
export function* rewriteLegacyApplicationResume(
  state: RefreshApplicationPostingAndResumeInput,
  inputs: ResumeWriteInputs,
) {
  const { deps, signal, current, resumes, row, applications } = state;
  const { writeProfile, writeSettings, writeSearchPreferences } = inputs;
  const draft = yield* waitFor(
    writeResume(deps, {
      profile: writeProfile,
      settings: writeSettings,
      searchPreferences: writeSearchPreferences,
      job: state.job,
      level: state.resume!.level,
      signal,
    }),
  );
  signal.throwIfAborted();
  if (!current(row)) return;
  if (!draft)
    throw new Error(
      "The resume writer returned no draft. Nothing was attached.",
    );
  state.resume = resumes.saveDraft(row.jobId, draft, state.resume!.updatedAt);
  if (state.resume.level === "aggressive") {
    applications.finishPreparation({
      id: row.id,
      attempt: row.attempt,
      state: "stopped",
      error: AGGRESSIVE_APPROVAL_REQUIRED_ERROR,
    });
    return;
  }

  return true;
}
