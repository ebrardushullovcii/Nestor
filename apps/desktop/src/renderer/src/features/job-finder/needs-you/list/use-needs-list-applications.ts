import type { ApplicationRow } from "@nestor/contracts";
import { normalizeEmployerKey } from "@nestor/contracts";
import type { Dispatch, RefObject, SetStateAction } from "react";
import { useMemo } from "react";
import type { useDetailSheet } from "../../lists";
import type { AnswerRecipient } from "../progress/answer-progress";
import { useAnswerProgress } from "../progress/answer-progress";
import type { AnswerReceipt } from "../progress/answer-receipt";
import type { useApplicationNeeds } from "../use-application-needs";
import { useAnsweredQueues, useOpenReady } from "../use-application-needs";
import type { useNeedsTaskPage } from "../task/use-needs-task-page";

export function useNeedsListApplications({
  employer,
  ready,
  uncertain,
  recipients,
  tab,
  checkingProgress,
  progressError,
  readyId,
  returnToAnswer,
  setPending,
  setEditing,
  setCreating,
  setReadyId,
  sheet,
}: {
  employer: string;
  ready: ReturnType<typeof useApplicationNeeds>;
  uncertain: ReturnType<typeof useApplicationNeeds>;
  recipients: readonly AnswerRecipient[];
  tab: "tasks" | "saved";
  checkingProgress: boolean;
  progressError: string | null;
  readyId: number | null;
  returnToAnswer: RefObject<AnswerReceipt | null>;
  setPending: ReturnType<typeof useNeedsTaskPage>["setPending"];
  setEditing: Dispatch<SetStateAction<boolean>>;
  setCreating: Dispatch<SetStateAction<boolean>>;
  setReadyId: Dispatch<SetStateAction<number | null>>;
  sheet: ReturnType<typeof useDetailSheet>;
}) {
  const { openReady } = useOpenReady();
  const [visibleReadyRows, visibleUncertainRows] = useMemo(() => {
    if (!employer) return [ready.rows, uncertain.rows] as const;
    const employerFilterKey = normalizeEmployerKey(employer);
    const matches = (row: ApplicationRow) => {
      const trimmed = row.company?.trim() ?? "";
      if (!trimmed) return false;
      if (trimmed.toLowerCase() === employer.toLowerCase()) return true;
      return Boolean(
        employerFilterKey &&
        normalizeEmployerKey(trimmed) === employerFilterKey,
      );
    };
    return [
      ready.rows.filter(matches),
      uncertain.rows.filter(matches),
    ] as const;
  }, [ready.rows, uncertain.rows, employer]);
  // Here the ready list selects a side pane. Keep its direct review shortcut.
  const queues = useAnsweredQueues(recipients, visibleUncertainRows);
  const showProgress =
    tab === "tasks" && !!window.nestor.jobFinder?.applicationsForJobs;
  const progress = useAnswerProgress(
    showProgress && !checkingProgress && !progressError
      ? queues.progress
      : null,
  );
  const pendingProgress =
    showProgress &&
    !progressError &&
    (checkingProgress ||
      (queues.progress.length > 0 && progress.rows === undefined));
  // A form that was sent or stopped leaves the list, and its details with it.
  const readyRow =
    tab === "tasks" && readyId !== null
      ? visibleReadyRows.find((row) => row.id === readyId)
      : undefined;
  const selectReady = (id: number) => {
    returnToAnswer.current = null;
    setPending(null);
    setEditing(false);
    setCreating(false);
    setReadyId(id);
    sheet.openIfStacked();
  };
  return {
    openReady,
    visibleReadyRows,
    visibleUncertainRows,
    queues,
    showProgress,
    progress,
    pendingProgress,
    readyRow,
    selectReady,
  };
}
