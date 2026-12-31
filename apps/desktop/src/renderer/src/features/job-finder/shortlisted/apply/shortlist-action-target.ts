/**
 * Whether the pane still shows the job selected before. Approving or applying
 * in that moment would act on one the person has not seen.
 */
export const showsAnotherJob = (now: {
  activeId: number | null;
  displayedJobId: number | null;
}) => now.displayedJobId !== null && now.displayedJobId !== now.activeId;

/**
 * What stands between the open job and Approve or Apply: text that is not
 * saved (a cover letter, a request for changes, a line in Changes, a new
 * section's title) or a letter still being written. They would use the older
 * version, however they are pressed. The editors mark themselves, and keep
 * the mark while another view hides them.
 */
export const unsavedText = () =>
  document
    .querySelector("main [data-resume-job-id] [data-unsaved-text]")
    ?.getAttribute("data-unsaved-text") ?? null;
