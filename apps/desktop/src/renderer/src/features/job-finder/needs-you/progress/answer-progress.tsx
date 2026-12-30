import { type ApplicationRow } from "@nestor/contracts";
import { useEffect, useState } from "react";
import { onApplicationChanges } from "../../shared/application-changes";
import { AnswerProgressRows } from "./answer-progress-rows";
import type { AnswerProgressProps } from "./answer-progress-types";
export type {
  AnsweredWith,
  AnswerFollowUp,
  AnswerRecipient,
  RetainedAnswer,
} from "./answer-progress-types";

// Saving an answer says nothing about whether the form was filled or sent.
// Read only the exact applications that received this answer.
export function AnswerProgress(props: AnswerProgressProps) {
  const progress = useAnswerProgress(props.recipients);
  if (!props.recipients.length || !window.nestor.jobFinder?.applicationsForJobs)
    return null;
  return <AnswerProgressRows {...props} {...progress} />;
}

export function useAnswerProgress(
  recipients: AnswerProgressProps["recipients"] | null,
) {
  const [latest, setLatest] = useState<{
    recipients: AnswerProgressProps["recipients"];
    rows: Map<number, ApplicationRow> | null;
  }>();
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!recipients?.length || !window.nestor.jobFinder?.applicationsForJobs) {
      setLatest(undefined);
      return;
    }
    const jobs = new Set(recipients.map((role) => role.jobId));
    const ids = [...jobs];
    let revision = 0;
    const read = async () => {
      const own = ++revision;
      try {
        const rows = new Map<number, ApplicationRow>();
        // The read bridge accepts 200 jobs at a time, including on a bulk save.
        for (let start = 0; start < ids.length; start += 200) {
          const batch = await window.nestor.jobFinder.applicationsForJobs({
            jobIds: ids.slice(start, start + 200),
          });
          if (own !== revision) return;
          for (const row of batch) rows.set(row.id, row);
        }
        setLatest({ recipients, rows });
      } catch {
        if (own === revision) setLatest({ recipients, rows: null });
      }
    };
    const stop = onApplicationChanges(
      read,
      () => revision++,
      ["application_progress"],
      jobs,
    );
    void read();
    return () => {
      revision++;
      stop();
    };
  }, [recipients, retry]);

  return {
    rows: latest?.recipients === recipients ? latest.rows : undefined,
    retry: () => setRetry((value) => value + 1),
  };
}
