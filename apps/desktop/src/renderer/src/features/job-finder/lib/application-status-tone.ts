import type { ApplicationWorkState } from "@nestor/contracts";

import type { BadgeTone } from "./job-finder-types";

/**
 * One colour per application state, on every screen that shows one
 * (Shortlisted, Applications, Activity, the board): a sent application is
 * "Applied" and neutral everywhere (as the Applications stage is), blue is
 * Apply at work, amber is a step the person must unblock (an answer, a
 * browser step, a send to check), red is a failure, grey is waiting or set
 * aside. "Ready to send" is the calm positive green of its Board column
 * marker: a filled form is good news, not a warning, and a long list of
 * them must not read as a wall of amber.
 */
export const APPLICATION_WORK_TONE: Record<ApplicationWorkState, BadgeTone> = {
  queued: "muted",
  running: "active",
  submitting: "active",
  needs_you: "warning",
  ready: "positive",
  uncertain: "warning",
  blocked: "warning",
  submitted: "neutral",
  failed: "critical",
  closed: "muted",
  stopped: "muted",
  skipped: "muted",
};
