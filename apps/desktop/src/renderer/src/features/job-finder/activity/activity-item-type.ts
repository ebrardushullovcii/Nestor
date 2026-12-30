import type { BadgeTone } from "../shared/job-finder-types";
/**
 * Waiting work is saved for its turn or held by a pause. Only an active
 * worker belongs under Running now.
 */
export type ActivityStatus =
  | "running"
  | "waiting"
  | "done"
  | "stopped"
  | "failed";

/** One row of the Activity panel, in the words it shows. */
export interface ActivityItem {
  id: string;
  kind: "search" | "resume" | "application";
  status: ActivityStatus;
  title: string;
  detail: string;
  badge: string;
  tone: BadgeTone;
  /** The screen that shows this work. */
  href: string;
  at: string;
  /** Individual jobs remain reachable from the collapsed posting summary. */
  postings?: ActivityItem[];
}
