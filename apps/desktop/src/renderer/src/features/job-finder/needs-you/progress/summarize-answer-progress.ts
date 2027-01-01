import type { ApplicationRow } from "@nestor/contracts";
import { describeApplicationStatus } from "@nestor/contracts";
import { applicationOutcome } from "../../application-detail/handoff/application-outcome";
import { MODEL_WAIT_WORDS } from "../../application-detail/tracking/tracker-format";
import type { AnswerRecipient, RetainedAnswer } from "./answer-progress-types";

/** A multi-select answer is kept as its exact options; show them as a list. */
function answerValueText(value: string): string {
  const trimmed = value.trim();
  if (trimmed.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (
        Array.isArray(parsed) &&
        parsed.every((entry) => typeof entry === "string")
      )
        return parsed.join(", ");
    } catch {
      // Not a list: shown as written.
    }
  }
  return trimmed.replace(/\s+/gu, " ");
}

/** Rows shown before "Show all": the list grows with the page, never in a
 * small scroll box of its own that cuts rows off beside empty space. */
const PROGRESS_ROWS_SHOWN = 6;

export function summarizeAnswerProgress({
  recipients,
  rows,
  retained,
  expanded,
}: {
  recipients: readonly AnswerRecipient[];
  rows: Map<number, ApplicationRow> | null | undefined;
  retained: RetainedAnswer | null | undefined;
  expanded: boolean;
}) {
  const applications = recipients.map((role) => {
    const record = rows?.get(role.id);
    const row = record?.jobId === role.jobId ? record : undefined;
    const resumed =
      role.startedAttempt != null && role.startedAttempt === row?.attempt;
    // Undo could not reach a form that had already started with the answer.
    const kept = Boolean(
      row &&
      role.startedAttempt != null &&
      retained?.applicationIds.has(role.id),
    );
    return { role, row, resumed, kept };
  });
  const keptApplications = applications.filter((item) => item.kept);
  const keptValue = retained ? answerValueText(retained.value) : "";
  // Count each recipient once. A resumed attempt can still be in the queue.
  const progressCounts = new Map<string, number>();
  for (const { row, resumed } of applications) {
    // Each one by where it stands, in the words every screen uses. A form
    // that started again with the answer says so until it comes to rest.
    const label = !row
      ? "unavailable"
      : resumed &&
          (row.status.reason === "filling" || row.status.reason === "sending")
        ? "resumed automatically"
        : describeApplicationStatus(row.status).label.toLowerCase();
    progressCounts.set(label, (progressCounts.get(label) ?? 0) + 1);
  }
  const describeRowStatus = (row: ApplicationRow | undefined) => {
    const status = row && applicationOutcome(row);
    return row?.status.lane === "awaiting_approval"
      ? "Answer saved. Approve the resume to continue."
      : row?.status.reason === "queued"
        ? "Queued for Apply"
        : row?.status.reason === "filling"
          ? row.modelWait
            ? `${MODEL_WAIT_WORDS[row.modelWait].detail}…`
            : "Filling in application…"
          : (status?.text ?? "Application no longer available.");
  };
  // Finished work is history: it always starts as one summary bar with counts
  // and a 1-click expand, so the items still waiting on the person are the
  // first thing they see (real profiles carry many continued applications).
  const summaryOnly = rows !== null && !expanded;
  const rowLimit = summaryOnly ? 0 : PROGRESS_ROWS_SHOWN;
  const hidden = expanded ? 0 : Math.max(0, applications.length - rowLimit);
  const shownRows = hidden ? applications.slice(0, rowLimit) : applications;
  const summaryParts =
    rows && recipients.length > 1
      ? [
          `${recipients.length.toLocaleString()} applications`,
          ...Array.from(
            progressCounts,
            ([label, count]) => `${count.toLocaleString()} ${label}`,
          ),
        ]
      : [];
  const singleCompact =
    summaryOnly && rows && applications.length === 1
      ? {
          label: [applications[0]!.role.company, applications[0]!.role.title]
            .filter(Boolean)
            .join(" · "),
          status: describeRowStatus(applications[0]!.row),
        }
      : null;
  return {
    applications,
    keptApplications,
    keptValue,
    describeRowStatus,
    summaryOnly,
    hidden,
    shownRows,
    summaryParts,
    singleCompact,
  };
}
