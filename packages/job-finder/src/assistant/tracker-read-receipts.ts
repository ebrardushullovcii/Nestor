import {
  TRACKER_STATUS_LABEL,
  type TrackerCommandOutputs,
} from "@nestor/contracts";

/** The desktop and the assistant benchmark report the same saved state. */
export const trackerReadReceipts = {
  list_applications: (page: TrackerCommandOutputs["list_applications"]) => ({
    summary: `${page.rows.length} applications on this page; ${page.total}${page.totalCapped ? "+" : ""} match.`,
    data: page,
  }),
  get_application: (value: TrackerCommandOutputs["get_application"]) => ({
    summary: value
      ? `${value.job.title} at ${value.job.company}: ${TRACKER_STATUS_LABEL[value.row.status]}.`
      : "That application was not found.",
    data: value,
  }),
};
