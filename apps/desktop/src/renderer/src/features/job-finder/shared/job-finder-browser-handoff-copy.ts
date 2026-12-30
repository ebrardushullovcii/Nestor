import { JOB_FINDER_BROWSER_LABEL } from "@nestor/contracts";

/**
 * One name for the browser, one name for each hand-off action.
 *
 * Round-eight review (F03, P0) found the same window called four different
 * things across four screens — "the open browser", "the Job Finder browser",
 * "the managed browser" and "SEARCH BROWSER" — while the action that confirms
 * the user came back had three names that changed in place: "I finished this
 * step" became "Check again" became "Step is complete". The app also never
 * said the window existed, where it was, or that the user had to switch to it
 * and come back.
 *
 * Every user-facing string that refers to that window or to the hand-off must
 * come from this module. Nothing here performs, authorizes or implies a
 * submission: Job Finder opens and fills the application, and the person
 * reviews and submits it themselves.
 */

/**
 * The window's bare name, for labels and headings that carry no article.
 * Every other form here is derived from it, so the app cannot drift back into
 * calling one window several things.
 *
 * It is defined in `@nestor/contracts` rather than here because
 * `@nestor/job-finder` writes user-facing copy about the same window and
 * cannot import from the desktop renderer — the dependency runs the other way.
 * Contracts is the one package both already depend on. This module keeps
 * ownership of every derived form and re-exports the label so renderer code has
 * a single import for all of it.
 */
export { JOB_FINDER_BROWSER_LABEL };

/**
 * The canonical name of the separate browser window Job Finder drives.
 * Used mid-sentence; {@link JOB_FINDER_BROWSER_NAME_SENTENCE_START} is the
 * capitalised form.
 */
const JOB_FINDER_BROWSER_NAME = `the ${JOB_FINDER_BROWSER_LABEL}`;

/** Opens or focuses that window on the paused application page. */
export const OPEN_JOB_FINDER_BROWSER_ACTION = `Open ${JOB_FINDER_BROWSER_NAME}`;

/**
 * The same control after the hand-off has already happened. The window is
 * open, so the action is no longer "open" and is no longer the primary path —
 * confirming is.
 */
export const REOPEN_JOB_FINDER_BROWSER_ACTION = `Reopen ${JOB_FINDER_BROWSER_NAME}`;

/**
 * The single confirm action, in every place the user comes back to. Named for
 * its object (this step) so it is distinguishable at a glance from
 * {@link RUN_PREPARATION_AGAIN_ACTION}, which re-runs preparation from
 * scratch. It never changes its own name: while the check runs the control is
 * pending, and a failed check is reported beside it rather than by renaming
 * it.
 */
export const CONFIRM_STEP_DONE_ACTION = "Check again";
