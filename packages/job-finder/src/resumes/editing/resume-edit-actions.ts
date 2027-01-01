import type { JobStore, ResumeStore } from "@nestor/db/job-store";
import type { createResumeBookkeeping } from "../writing/resume-writer-state";
import type { ResumePipelineActions } from "../writing/resume-pipeline-actions";
import type {
  ResumeLevel,
  ResumeDraft,
  EditResumeInput,
} from "@nestor/contracts";
import { extractUserRewriteNoteFromDraft } from "../review/resume-rewrite-note";
import { stripPendingUserRewriteNote } from "../review/resume-rewrite-note";
import { attachUserRewriteNoteToDraft } from "../review/resume-rewrite-note";
import { dropsResumeContent, editResumeDraft } from "./edit-resume";
import { normalizeResumeDraftEntryOrdering } from "../content/resume-entry-ordering";
import { pendingNoteForLevel } from "../writing/resume-write-job";

export function createResumeEditActions({
  store,
  resumes,
  bookkeeping,
  pump,
}: {
  store: JobStore;
  resumes: ResumeStore;
  bookkeeping: ReturnType<typeof createResumeBookkeeping>;
} & Pick<ResumePipelineActions, "pump">) {
  function setLevelInternal(
    jobId: number,
    level: ResumeLevel,
    options?: { preserveRewriteNote?: boolean },
  ) {
    bookkeeping.rejectedRequests.delete(jobId);
    bookkeeping.deferredManual.delete(jobId);
    clearTimeout(bookkeeping.scheduled.get(jobId));
    bookkeeping.scheduled.delete(jobId);
    if (!options?.preserveRewriteNote) {
      bookkeeping.pendingRewriteNotes.delete(jobId);
      const existing = resumes.get(jobId);
      if (
        existing?.state === "ready" &&
        existing.draft &&
        extractUserRewriteNoteFromDraft(existing.draft) !== null
      ) {
        resumes.saveDraft(
          jobId,
          stripPendingUserRewriteNote(existing.draft),
          existing.updatedAt,
        );
      }
    }
    if (level === "original") {
      bookkeeping.pendingImmediate.delete(jobId);
      bookkeeping.pendingRewriteNotes.delete(jobId);
      bookkeeping.running.get(jobId)?.abort();
    } else if (bookkeeping.running.has(jobId)) {
      bookkeeping.pendingImmediate.add(jobId);
      bookkeeping.running.get(jobId)?.abort();
    }
    const resume = store.transaction(() => {
      const changed = resumes.setLevel(jobId, level);
      if (level !== "original") return changed;
      // Original reuses the imported file. Finish it in this transaction so
      // neither an old writer nor a queued command reply can hold approval up.
      const lease = resumes.startWritingLease(jobId, level);
      if (lease) resumes.finishWriting(jobId, null, lease);
      return resumes.get(jobId)!;
    });
    if (level !== "original") pump(jobId);
    return resume;
  }

  function setLevel(jobId: number, level: ResumeLevel) {
    return setLevelInternal(jobId, level);
  }

  return {
    ...createResumeDraftEdits(resumes),
    setLevel,

    undoLevel(jobId: number, changeId?: string) {
      bookkeeping.deferredManual.delete(jobId);
      clearTimeout(bookkeeping.scheduled.get(jobId));
      bookkeeping.scheduled.delete(jobId);
      bookkeeping.pendingImmediate.delete(jobId);
      bookkeeping.pendingRewriteNotes.delete(jobId);
      const restored = resumes.undoLevel(jobId, changeId);
      bookkeeping.running.get(jobId)?.abort();
      return restored;
    },

    undoChange(jobId: number, changeId: string) {
      return resumes.undoChange(jobId, changeId);
    },

    /** Writes a failed or finished resume again at its own level. */
    rewrite(jobId: number, expectedFailedAt?: string) {
      const current = resumes.get(jobId);
      // A delayed batch click must never replace a newer draft or retry a different outcome.
      if (
        expectedFailedAt !== undefined &&
        (current?.state !== "failed" ||
          current.updatedAt !== expectedFailedAt ||
          store.getJob(jobId)?.stage !== "shortlisted")
      )
        throw new Error("This job changed since the list was loaded.");
      if (!current) {
        pump(jobId);
        return null;
      }
      const persistedNote = pendingNoteForLevel(current);
      if (persistedNote) {
        bookkeeping.pendingRewriteNotes.set(jobId, persistedNote);
      }
      // Retry a parked request on the existing row. Replacing its level
      // would also replace the Undo captured before the interrupted rewrite.
      if (current.state === "queued") {
        bookkeeping.rejectedRequests.delete(jobId);
        pump(jobId);
        return resumes.get(jobId);
      }
      if (current.state === "failed") {
        bookkeeping.rejectedRequests.delete(jobId);
        if (
          resumes.requeueFailed(jobId, {
            recheckPosting: Boolean(current.postingResult),
            releaseDailyOwnership: true,
          })
        ) {
          pump(jobId);
          return resumes.get(jobId);
        }
      }
      return setLevelInternal(jobId, current.level, {
        preserveRewriteNote: true,
      });
    },

    /** Writes a job's resume again at its own level with a direct user instruction. */
    rewriteWithNote(jobId: number, note: string) {
      const trimmed = note.trim();
      const current = resumes.get(jobId);
      if (trimmed) {
        bookkeeping.pendingRewriteNotes.set(jobId, trimmed);
        if (current?.state === "ready" && current.draft) {
          resumes.saveDraft(
            jobId,
            attachUserRewriteNoteToDraft(current.draft, trimmed),
            current.updatedAt,
          );
        }
      } else {
        bookkeeping.pendingRewriteNotes.delete(jobId);
      }
      return this.rewrite(jobId);
    },
  };
}

function createResumeDraftEdits(resumes: ResumeStore) {
  return {
    saveDraft(
      jobId: number,
      draft: ResumeDraft,
      expectedUpdatedAt: string,
      allowRemoval = false,
    ) {
      if (
        !allowRemoval &&
        dropsResumeContent(resumes.get(jobId)?.draft ?? null, draft)
      )
        throw new Error(
          "This save would remove existing resume content. Use edit_resume for a targeted edit. Only set allowRemoval for an explicitly requested removal or full replacement.",
        );
      // The editor's Reset order asks for date order; saving applies it.
      return resumes.saveDraft(
        jobId,
        normalizeResumeDraftEntryOrdering(draft),
        expectedUpdatedAt,
      );
    },

    edit(input: EditResumeInput) {
      const current = resumes.get(input.jobId);
      if (!current?.draft)
        throw new Error("This resume has no editable draft.");
      return resumes.saveDraft(
        input.jobId,
        normalizeResumeDraftEntryOrdering(
          editResumeDraft(current.draft, input),
        ),
        input.expectedUpdatedAt,
      );
    },
  };
}
