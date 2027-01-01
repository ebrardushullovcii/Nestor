import {
  TRACKER_STATUS_LABEL,
  type TrackerCommandOutputs,
} from "@nestor/contracts";

const count = (n: number, one: string, many: string) =>
  `${n} ${n === 1 ? one : many}`;

/** The desktop and the assistant benchmark report the same saved state. */
export const trackerReadReceipts = {
  list_applications: (page: TrackerCommandOutputs["list_applications"]) => ({
    summary: `${count(page.rows.length, "application", "applications")} on this page; ${page.total}${page.totalCapped ? "+" : ""} match.`,
    data: page,
  }),
  get_application: (value: TrackerCommandOutputs["get_application"]) => ({
    summary: value
      ? `${value.job.title} at ${value.job.company}: ${TRACKER_STATUS_LABEL[value.row.status]}.`
      : "That application was not found.",
    data: value,
  }),
  get_application_outcomes: (
    value: TrackerCommandOutputs["get_application_outcomes"],
  ) => ({
    summary: `${count(value.total.sent, "sent application", "sent applications")}; ${value.total.invited} reached an assessment, interview or offer at some point. A count under known is how many have that fact on record; the rest are unknown, not zero.`,
    data: value,
  }),
};
