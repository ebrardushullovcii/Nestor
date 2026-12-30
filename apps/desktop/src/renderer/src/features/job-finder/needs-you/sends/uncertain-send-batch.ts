import type { ApplicationRow } from "@nestor/contracts";
import type { ToastInput } from "@renderer/components/ui/toast";
import type { Dispatch, RefObject, SetStateAction } from "react";
import { plural } from "../../shared/triage-format";
import {
  isUncertainRowAiChecked,
  summarizeBatchReceiptCheck,
} from "./uncertain-send-helpers";
import type { UncertainSendProps } from "./uncertain-send-props";

export function uncertainSendBatch({
  showToast,
  props,
  inFlightRef,
  stopAllRef,
  setCheckingAll,
  mountedRef,
  checkOneWithAi,
  checkedUncertainIds,
  findings,
}: {
  showToast: (toast: ToastInput) => void;
  props: Pick<UncertainSendProps, "rows">;
  inFlightRef: RefObject<Set<number>>;
  stopAllRef: RefObject<boolean>;
  setCheckingAll: Dispatch<
    SetStateAction<{
      completed: number;
      total: number;
      stopping: boolean;
    } | null>
  >;
  mountedRef: RefObject<boolean>;
  checkOneWithAi: (
    id: number,
    options?: { silentToast?: boolean },
  ) => Promise<
    "submitted" | "not_submitted" | "uncertain" | "skipped" | "error"
  >;
  checkedUncertainIds: ReadonlySet<number>;
  findings: Readonly<Record<number, string>>;
}) {
  async function checkAllWithAi(onlyUnchecked = false) {
    const check = window.nestor.jobFinder?.checkUncertainSend;
    if (typeof check !== "function") {
      showToast({
        title: "Could not check uncertain sends right now.",
        tone: "warning",
      });
      return;
    }
    // Rows already being checked or marked on their own are left to finish.
    const targets = props.rows.filter(
      (row) =>
        !inFlightRef.current.has(row.id) &&
        (!onlyUnchecked || !isAiCheckedUnclear(row)),
    );
    if (targets.length === 0) return;
    stopAllRef.current = false;
    setCheckingAll({ completed: 0, total: targets.length, stopping: false });
    let confirmedSent = 0;
    let confirmedNotSent = 0;
    let stillUncertain = 0;
    let failed = 0;
    let completed = 0;
    try {
      for (const row of targets) {
        if (stopAllRef.current || !mountedRef.current) break;
        const outcome = await checkOneWithAi(row.id, { silentToast: true });
        completed += 1;
        if (outcome === "submitted") confirmedSent += 1;
        else if (outcome === "not_submitted") confirmedNotSent += 1;
        else if (outcome === "uncertain") stillUncertain += 1;
        else if (outcome === "error") failed += 1;
        if (mountedRef.current) {
          setCheckingAll((prev) => (prev ? { ...prev, completed } : null));
        }
      }
      if (!mountedRef.current) return;
      const parts = summarizeBatchReceiptCheck({
        confirmedSent,
        confirmedNotSent,
        stillUncertain,
        failed,
      });
      showToast({
        title: stopAllRef.current
          ? `Stopped after checking ${completed} of ${targets.length} applications.`
          : `Checked ${plural(completed, "application", "applications")}.`,
        ...(parts.length > 0 ? { description: parts.join(" · ") } : {}),
        tone:
          stillUncertain > 0 || failed > 0 || stopAllRef.current
            ? "warning"
            : "success",
      });
    } finally {
      if (mountedRef.current) setCheckingAll(null);
    }
  }

  const isAiCheckedUnclear = (row: ApplicationRow) =>
    isUncertainRowAiChecked(row, checkedUncertainIds, findings);
  return { checkAllWithAi, isAiCheckedUnclear };
}
