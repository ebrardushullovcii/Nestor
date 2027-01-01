import type { AssistantRunRef } from "@nestor/contracts";
import type { AssistantHostPorts } from "../turns/tool-contracts";
import {
  describeApplicationStatus,
  type ApplicationRow,
} from "@nestor/contracts";
import type { RunStatus } from "./run-watch-status";

export async function readApplicationStatus(
  ports: AssistantHostPorts,
  run: AssistantRunRef,
): Promise<RunStatus> {
  const value = await ports.readCommand("get_application_details", {
    id: Number(run.id),
  });
  if (!value)
    return {
      done: true,
      summary: "The application is no longer recorded.",
      details: null,
    };
  const row = value.application;
  const words = describeApplicationStatus(row.status);
  // Apply owns the scheduled check. Keep the conversation attached to
  // this job until the receipt arrives or the check is inconclusive.
  if (awaitingReceipt(row))
    return {
      done: false,
      summary: `${row.title} at ${row.company}: waiting for the automatic receipt check${row.receiptCheckAt ? " at " + row.receiptCheckAt : ""}.`,
      liveActivity: `${row.title} at ${row.company}: waiting for receipt check`,
      jobIds: [String(row.jobId)],
      details: value,
    };
  const waiting = row.status.lane === "needs_you";
  const needs = waiting
    ? await ports.readCommand("application_needs", { id: row.id })
    : [];
  // A page check the person asked for is Apply's work until it claims and
  // reads this application's page; the wait before then is not a result.
  let checkPending = false;
  for (const need of needs) {
    if (checkPending || need.kind === "question") continue;
    const step = await ports.readCommand("get_need", { id: need.id });
    checkPending =
      step?.applications.some(
        (application) => application.id === row.id && application.checkPending,
      ) ?? false;
  }
  if (checkPending)
    return {
      done: false,
      summary: `${row.title} at ${row.company}: Apply has yet to check the page.`,
      liveActivity: `${row.title} at ${row.company}: checking page`,
      jobIds: [String(row.jobId)],
      details: { ...value, needs },
    };
  const resultKey = `${row.attempt}:${row.status.reason}:${row.updatedAt}`;
  // Apply still has it: the run is done only once it leaves the working lane.
  const activeSingle = row.status.lane === "working";
  const unconfirmed = row.status.lane === "unconfirmed";
  return {
    done: !activeSingle,
    ...(activeSingle
      ? {
          liveActivity: `${row.title} at ${row.company}: ${words.label.toLowerCase()}`,
        }
      : {}),
    summary: `${row.title} at ${row.company}: ${waiting ? "waiting on the person" : words.label.toLowerCase()}.${needs.length ? " " + needs.map((need) => need.prompt).join("; ") : ""}${unconfirmed ? " Check the site; do not send again." : waiting || activeSingle ? "" : ` ${words.hint}`}`,
    jobIds: [String(row.jobId)],
    details: {
      ...value,
      needs,
      ...(unconfirmed
        ? {
            recovery:
              "Check the site and ask the person to record the outcome. Do not send again or change sending settings.",
            sendPermission: "blocked_until_person_checks_outcome",
          }
        : {}),
    },
    resultKey,
    ...(waiting
      ? {
          pendingHandoffKey: `${row.id}:${row.attempt}:${needs.map((need) => need.id).join(",")}`,
        }
      : {}),
  };
}
/** Nestor itself is still checking this send, or finishing its emailed code step. */
function awaitingReceipt(row: ApplicationRow): boolean {
  return (
    row.status.reason === "checking_send" || row.status.reason === "email_code"
  );
}
