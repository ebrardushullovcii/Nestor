import type { HomeSummary } from "@nestor/contracts";

/**
 * Applications sent in Home's last 30 days: one per tracked job whose send
 * date falls in the window, whatever it stands at now. Home's header,
 * pipeline and Settings' cost per application all count this one number.
 */
export function sentInLastThirtyDays(
  recent: HomeSummary["recent"],
): number {
  return Object.entries(recent)
    .filter(([status]) => status !== "applying" && status !== "not_sent")
    .reduce((sum, [, count]) => sum + count, 0);
}

/**
 * Of those, the ones the employer answered in any way: a reply, an
 * assessment, an interview, an offer or a rejection. Waiting, withdrawn and
 * closed-without-reply ones are not answers.
 */
export function answeredInLastThirtyDays(
  recent: HomeSummary["recent"],
): number {
  return (
    sentInLastThirtyDays(recent) -
    recent.applied -
    recent.no_reply -
    recent.withdrawn
  );
}
