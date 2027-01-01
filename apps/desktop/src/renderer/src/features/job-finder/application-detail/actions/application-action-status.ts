import { type ApplicationDetails, type NeedsYouTask } from "@nestor/contracts";
import { useEffect, useState } from "react";
import {
  actionSite,
  doneSoFar,
  sentStatus,
  taskAction,
  type ActionNeeded,
} from "../handoff/action-needed";
import { applicationNeedRoute } from "../../shared/triage-format";

/**
 * Sent, as every screen reads it (the store's one rule): a confirmed send on
 * the row or in the send ledger, or the person's own word.
 */
export function isConfirmedSent({ application }: ApplicationDetails) {
  return application.status.lane === "sent";
}

/**
 * The first open item an application waiting on the person waits for, and
 * how many it waits on: the step its status names, so its filled action
 * leads there and its lead line names it.
 */
export function useWaitingTask(
  application: ApplicationDetails["application"] | undefined,
) {
  const [waiting, setWaiting] = useState<{
    applicationId: number;
    route: string;
    task: NeedsYouTask;
    count: number;
  } | null>(null);
  // Waiting on the person is the status rule's answer, so the step named
  // here is the one Needs you lists: an open item on this attempt.
  const lane = application?.status.lane;
  const id = application?.id;
  const attempt = application?.attempt;
  const isWaiting = lane === "needs_you" || lane === "parked";
  useEffect(() => {
    setWaiting(null);
    if (!isWaiting || id === undefined) return;
    let live = true;
    void Promise.resolve()
      .then(() => window.nestor.needsYou.run("application_needs", { id }))
      .then((tasks) => {
        const open = tasks.filter((task) => !task.parkedAt);
        const first = open[0] ?? tasks[0];
        const route = applicationNeedRoute(tasks, id);
        if (live && first && route)
          setWaiting({
            applicationId: id,
            route,
            task: first,
            count: open.length || tasks.length,
          });
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [id, attempt, isWaiting]);
  return isWaiting && waiting?.applicationId === id ? waiting : null;
}

/**
 * The lead line of an application handed to the person: what to do on which
 * site, what the run recorded doing, and whether anything was sent. A send
 * only the person can settle leads with checking the site.
 */
export function applicationActionLine(
  details: ApplicationDetails,
  waiting: { task: NeedsYouTask; count: number } | null,
  unconfirmed: boolean,
  canCheck: boolean,
): ActionNeeded | null {
  const { application } = details;
  const done = doneSoFar(details);
  const sent = sentStatus(details);
  if (unconfirmed) {
    const hasFormProgress = Boolean(
      details.reviewCard || details.earlierSendForm,
    );
    // A send on a posting that has since closed still needs settling.
    const action =
      application.state === "closed"
        ? canCheck
          ? "Posting closed, with an earlier unconfirmed send. Use “Check with AI” to check without resending, or check the site and email, then mark what you find. Checking won’t restart Apply."
          : "Posting closed, with an earlier unconfirmed send. Check the employer’s site and your email, then mark what you find. Checking won’t restart Apply."
        : canCheck
          ? "Use “Check with AI” to check without resending, or check the employer’s site and email, then mark what you find."
          : "Check the employer’s site and your email. Only mark an outcome you can verify.";
    return {
      site: application.company,
      action,
      done: hasFormProgress ? done : null,
      sent,
    };
  }
  if (!waiting) return null;
  const more = waiting.count - 1;
  return {
    site: actionSite(waiting.task, [application]),
    action: `${taskAction(waiting.task, {
      onApplication: true,
      accessDetail: details.accessDetail ?? null,
      unconfirmedSend: details.receipt?.outcome === "outcome_uncertain",
    })}${more > 0 ? ` ${more === 1 ? "1 more item waits" : `${more} more items wait`} in Needs you.` : ""}`,
    done,
    sent,
  };
}
