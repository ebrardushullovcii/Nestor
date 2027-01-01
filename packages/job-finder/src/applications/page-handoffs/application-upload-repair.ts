import { applicationIdentity } from "../application-identity";
import {
  buildApplyFormObservation,
  fileUploadProblems,
  questionPrompt,
  UPLOAD_REPAIR_QUESTION_ID,
} from "@nestor/browser-agent";
import type { BrowserSessionRuntime } from "@nestor/browser-runtime";
import {
  isUploadRepairPrompt,
  UPLOAD_ATTACHED_ANSWER,
  type ApplicationReviewCard,
  type ApplicationRow,
  type ApplyExecutionResult,
} from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";

export function createApplicationUploadRepair({
  applications,
  browser,
  current,
  wake,
}: {
  applications: ApplicationStore;
  browser: BrowserSessionRuntime;
  current: (row: ApplicationRow) => boolean;
  wake: () => void;
}) {
  /** The file fields an upload item names, from its words. */
  function uploadRepairFields(prompt: string): string[] {
    return prompt
      .replace(/ — upload (?:failed|not confirmed)$/u, "")
      .split(", ")
      .filter(Boolean);
  }

  function confirmedUploadFields(row: ApplicationRow): string[] {
    const said = applications.needsYou.fieldAnswer(
      row.id,
      UPLOAD_REPAIR_QUESTION_ID,
    );
    if (
      said?.answer !== UPLOAD_ATTACHED_ANSWER ||
      said.attempt !== row.attempt - 1
    )
      return [];
    return uploadRepairFields(said.prompt);
  }

  /**
   * The upload item is done when this run attached a file to every field it
   * names. A run that settled a different field's file, or resumed past the
   * file's step, leaves it alone.
   */
  function uploadRepaired(
    row: ApplicationRow,
    result: ApplyExecutionResult,
    review: ApplicationReviewCard | null,
  ): boolean {
    if (
      result.questions.some(
        (question) =>
          question.id === UPLOAD_REPAIR_QUESTION_ID &&
          question.status === "detected",
      )
    )
      return false;
    const prompt = applications.needsYou.openPrompt(
      row.id,
      UPLOAD_REPAIR_QUESTION_ID,
    );
    if (!prompt) return false;
    const attached = new Set(
      (review?.attachments ?? []).map((attachment) => attachment.field),
    );
    const fields = uploadRepairFields(prompt);
    return fields.length > 0 && fields.every((field) => attached.has(field));
  }

  /** The person fixed the upload on the page: drop its item, finish the rest. */
  async function checkUploadRepair(
    row: ApplicationRow,
    readUnheld = true,
  ): Promise<boolean> {
    if (
      row.state !== "needs_you" ||
      !applications.needsYou.waitsOn(row.id, UPLOAD_REPAIR_QUESTION_ID)
    )
      return false;
    const key = applicationIdentity(row.id, row.attempt).resultId;
    const raw =
      (await browser
        .readApplicationPageWithPerson?.("target_site", key)
        .catch(() => null)) ??
      (readUnheld
        ? await browser
            .readApplicationPageBinding?.("target_site", key)
            .catch(() => null)
        : null);
    if (!raw || raw.loading || !current(row)) return false;
    const page = buildApplyFormObservation(raw, new Date().toISOString());
    // The item names the fields whose upload failed; only a confirmed file
    // in each of those same fields clears it. Another field's upload (a
    // cover letter) succeeding says nothing about the resume.
    const item = applications.needsYou
      .forApplication(row.id)
      .find((task) => isUploadRepairPrompt(task.prompt));
    const fields = (item?.prompt ?? "")
      .replace(/ — upload (?:failed|not confirmed)$/u, "")
      .split(", ")
      .filter(Boolean);
    const problems = new Set(
      fileUploadProblems(page).map((problem) => problem.control.ref),
    );
    const accepted =
      fields.length > 0 &&
      fields.every((label) =>
        page.controls.some(
          (control) =>
            control.kind === "file" &&
            !control.disabled &&
            questionPrompt(control) === label &&
            (control.answered || control.upload?.network === "accepted") &&
            !problems.has(control.ref),
        ),
      ) &&
      applications.needsYou.dropQuestion(
        row.id,
        row.attempt,
        UPLOAD_REPAIR_QUESTION_ID,
      );
    if (accepted) wake();
    return accepted;
  }
  return { confirmedUploadFields, uploadRepaired, checkUploadRepair };
}
