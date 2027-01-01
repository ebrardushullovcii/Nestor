import {
  type AssistantTrackerView,
  type ShortlistStatus,
} from "@nestor/contracts";
import { JOB_FINDER_ROUTE_PATHS } from "../../shared/navigation/job-finder-route-hrefs";

export const NEEDS_YOU_PATH = "/job-finder/actions";

/**
 * Shortlisted opened directly on a targeted tab and/or status filter, so a
 * Home action lands on the exact rows it counts instead of an unfiltered list.
 */
export function shortlistedViewHref(
  options: {
    tab?: "shortlisted" | "approved";
    shortlistStatus?: ShortlistStatus;
  } = {},
): string {
  const params = new URLSearchParams();
  if (options.tab) params.set("tab", options.tab);
  if (options.shortlistStatus) params.set("status", options.shortlistStatus);
  const query = params.toString();
  return query
    ? `${JOB_FINDER_ROUTE_PATHS.reviewQueue}?${query}`
    : JOB_FINDER_ROUTE_PATHS.reviewQueue;
}

/**
 * Applications opened on exactly the rows a Home number counts, through the
 * same view link the Assistant uses, so the list never shows more or fewer.
 */
export function applicationsViewHref(view: AssistantTrackerView): string {
  const full: AssistantTrackerView = {
    statuses: [],
    tag: null,
    text: "",
    due: false,
    quietForDays: null,
    archived: false,
    // Home names every row it counts: a kept-alive employer filter from an
    // earlier visit must not hide another employer's applications.
    company: null,
    ...view,
  };
  return `${JOB_FINDER_ROUTE_PATHS.applications}?applications=${encodeURIComponent(JSON.stringify(full))}`;
}
export const SETUP_PATH = "/job-finder/profile/setup";
