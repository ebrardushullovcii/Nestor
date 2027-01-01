import type { useResume } from "../use-resume";
import type { useToast } from "@renderer/components/ui/toast";
import type { JobDetail, ResumeDraft } from "@nestor/contracts";
import type { Dispatch, SetStateAction } from "react";
import { type ResumeLevel, type StoredResume } from "@nestor/contracts";
import { attachUserRewriteNoteToDraft } from "../../changes/diff/resume-diff-edits";
import { LEVEL_LABEL } from "../../../shared/resume/resume-format";
import { describeError } from "../notices/resume-command-error";
import { savedFileToast } from "../../../shared/notices/saved-file-toast";

interface ResumePaneCommandsInput {
  setBusy: (value: boolean) => void;
  view: ReturnType<typeof useResume>;
  showToast: ReturnType<typeof useToast>["showToast"];
  job: JobDetail;
  resume: StoredResume | null;
  setWriteRequested: (value: number | null) => void;
  level: ResumeLevel | null;
  approved: boolean;
  setPendingLevel: (value: ResumeLevel | null) => void;
  exportingFormat: "pdf" | "docx" | null;
  setExportingFormat: (format: "pdf" | "docx" | null) => void;
  draft: ResumeDraft | null;
  setRegeneratingJobId: Dispatch<SetStateAction<number | null>>;
}

export function resumePaneCommands({
  setBusy,
  view,
  showToast,
  job,
  resume,
  setWriteRequested,
  level,
  approved,
  setPendingLevel,
  exportingFormat,
  setExportingFormat,
  draft,
  setRegeneratingJobId,
}: ResumePaneCommandsInput) {
  const run = async (work: () => Promise<StoredResume | null>) => {
    setBusy(true);
    try {
      const next = await work();
      if (next) await view.refresh();
      return next;
    } catch (error) {
      showToast({ title: describeError(error), tone: "warning" });
      return null;
    } finally {
      setBusy(false);
    }
  };

  const requestResume = () =>
    run(async () => {
      const result = await window.nestor.resumes.run("rewrite_resume", {
        jobId: job.id,
        ...(resume?.state === "failed" && resume.failedAt
          ? { expectedFailedAt: resume.failedAt }
          : {}),
      });
      // A first write returns null until the writer takes the job.
      setWriteRequested(job.id);
      return result;
    });

  const changeLevel = async (next: ResumeLevel) => {
    if (next === level) return;
    try {
      await view.flush();
    } catch (error) {
      showToast({ title: describeError(error), tone: "warning" });
      return;
    }
    const wasApproved = approved;
    setPendingLevel(next);
    const changed = await run(() =>
      window.nestor.resumes.run("set_resume_level", {
        jobId: job.id,
        level: next,
      }),
    ).finally(() => setPendingLevel(null));
    if (!changed) return;
    if (changed.state === "queued") setWriteRequested(job.id);
    showToast({
      id: `resume-level-${job.id}`,
      title:
        next === "original"
          ? "Using your original resume"
          : `Rewriting the ${LEVEL_LABEL[next]} resume…`,
      ...(wasApproved
        ? {
            description:
              "Its approval comes off until you approve the new one.",
          }
        : {}),
      ...(changed.levelChangeId
        ? {
            action: {
              label: "Undo",
              onClick: () =>
                void run(() =>
                  window.nestor.resumes.run("undo_resume_level", {
                    jobId: job.id,
                    changeId: changed.levelChangeId!,
                  }),
                ).then((undone) => {
                  if (undone) void view.refresh();
                }),
            },
          }
        : {}),
    });
  };

  const download = prepareResumeDownload({
    exportingFormat,
    setExportingFormat,
    view,
    job,
    showToast,
  });
  const regenerateWithNote = async (note: string): Promise<boolean> => {
    const trimmed = note.trim();
    if (!trimmed || !draft) return false;
    const targetJobId = job.id;
    try {
      await view.flush();
    } catch (error) {
      showToast({ title: describeError(error), tone: "warning" });
      return false;
    }
    setRegeneratingJobId(targetJobId);
    const updated = await run(async () => {
      let currentResume = resume;
      let currentDraft = draft;
      try {
        const fresh = await window.nestor.resumes.run("get_resume", {
          jobId: targetJobId,
        });
        if (fresh?.resume?.draft) {
          currentResume = fresh.resume;
          currentDraft = fresh.resume.draft;
        }
      } catch {
        // Fall back to the in-memory draft if get_resume is unavailable.
      }
      const notedDraft = attachUserRewriteNoteToDraft(currentDraft, trimmed);
      if (currentResume) {
        await window.nestor.resumes.run("save_resume", {
          jobId: targetJobId,
          draft: notedDraft,
          expectedUpdatedAt: currentResume.updatedAt,
          allowRemoval: true,
        });
      }
      const rewritten = await window.nestor.resumes.run("rewrite_resume", {
        jobId: targetJobId,
      });
      if (rewritten?.state === "queued") setWriteRequested(targetJobId);
      return rewritten;
    }).finally(() =>
      setRegeneratingJobId((current) =>
        current === targetJobId ? null : current,
      ),
    );
    if (updated) {
      showToast({
        id: `resume-note-${targetJobId}`,
        title: "Regenerating resume with your note…",
        description: trimmed,
      });
      return true;
    }
    return false;
  };

  return { run, requestResume, changeLevel, download, regenerateWithNote };
}

function prepareResumeDownload({
  exportingFormat,
  setExportingFormat,
  view,
  job,
  showToast,
}: Pick<
  ResumePaneCommandsInput,
  "exportingFormat" | "setExportingFormat" | "view" | "job" | "showToast"
>) {
  return async (format: "pdf" | "docx") => {
    if (exportingFormat !== null) return;
    setExportingFormat(format);
    try {
      await view.flush();
      const { outputPath } =
        format === "docx"
          ? await window.nestor.resumes.exportDocx(job.id)
          : await window.nestor.resumes.exportPdf(job.id);
      showToast(
        outputPath
          ? savedFileToast(
              format === "docx"
                ? "Saved your Word resume"
                : "Saved your resume PDF",
              outputPath,
              showToast,
            )
          : { title: "Download cancelled. Nothing was saved." },
      );
    } catch (error) {
      showToast({ title: describeError(error), tone: "warning" });
    } finally {
      setExportingFormat(null);
    }
  };
}
