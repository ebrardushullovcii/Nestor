import { cn } from "@renderer/lib/cn";
import { useState } from "react";
import { plural } from "../../shared/triage-format";
import { uncertainSendBatch } from "./uncertain-send-batch";
import { uncertainSendCheck } from "./uncertain-send-check";
import { UncertainSendHeader } from "./uncertain-send-header";
import type { UncertainSendProps } from "./uncertain-send-props";
import { UncertainSendRows } from "./uncertain-send-rows";
import { uncertainSendSettlement } from "./uncertain-send-settlement";
import { useUncertainSendState } from "./use-uncertain-send-state";

export function UncertainSendsCard(props: UncertainSendProps) {
  const {
    showToast,
    settlingIds,
    setSettlingIds,
    checkingIds,
    setCheckingIds,
    inFlightRef,
    checkingAll,
    setCheckingAll,
    findings,
    setFindings,
    checkedUncertainIds,
    setCheckedUncertainIds,
    stopAllRef,
    mountedRef,
  } = useUncertainSendState();
  const sendCount = props.rows.reduce(
    (total, row) => total + (row.uncertainSendCount ?? 1),
    0,
  );
  const [expanded, setExpanded] = useState(false);

  const { settle } = uncertainSendSettlement({
    showToast,
    inFlightRef,
    setSettlingIds,
    props,
    mountedRef,
  });

  const { checkOneWithAi } = uncertainSendCheck({
    showToast,
    inFlightRef,
    setCheckingIds,
    props,
    mountedRef,
    setFindings,
    setCheckedUncertainIds,
  });

  const { checkAllWithAi, isAiCheckedUnclear } = uncertainSendBatch({
    showToast,
    props,
    inFlightRef,
    stopAllRef,
    setCheckingAll,
    mountedRef,
    checkOneWithAi,
    checkedUncertainIds,
    findings,
  });
  const unchecked = props.rows.filter((row) => !isAiCheckedUnclear(row));
  const uncheckedCount = unchecked.length;
  const remaining = unchecked.some((row) => (row.uncertainSendCount ?? 1) > 1)
    ? `unconfirmed sends for the ${plural(uncheckedCount, "application", "applications")}`
    : `the ${plural(uncheckedCount, "unconfirmed send", "unconfirmed sends")}`;
  const checkAllHint =
    "Re-checks every unconfirmed send in this list, including ones already checked. Never resends.";
  const allAiCheckedUnclear = props.rows.length > 0 && uncheckedCount === 0;
  const hasMixedCheckedState =
    uncheckedCount > 0 && uncheckedCount < props.rows.length;
  const showList = !props.compact || expanded;
  return (
    <section
      aria-label="Check uncertain sends"
      className={cn(
        "grid surface-panel-shell rounded-(--radius-panel) border border-(--surface-panel-border) px-3",
        showList ? "gap-2 py-2.5" : "py-2",
      )}
      data-needs-group="uncertain"
      data-needs-uncertain
      data-needs-uncertain-compact={!showList ? "true" : undefined}
    >
      <UncertainSendHeader
        showList={showList}
        sendCount={sendCount}
        props={props}
        setExpanded={setExpanded}
        expanded={expanded}
        checkingAll={checkingAll}
        stopAllRef={stopAllRef}
        setCheckingAll={setCheckingAll}
        hasMixedCheckedState={hasMixedCheckedState}
        remaining={remaining}
        checkAllWithAi={checkAllWithAi}
        uncheckedCount={uncheckedCount}
        checkAllHint={checkAllHint}
        allAiCheckedUnclear={allAiCheckedUnclear}
      />
      {showList ? (
        <UncertainSendRows
          props={props}
          settlingIds={settlingIds}
          checkingIds={checkingIds}
          findings={findings}
          isAiCheckedUnclear={isAiCheckedUnclear}
          checkOneWithAi={checkOneWithAi}
          settle={settle}
        />
      ) : null}
    </section>
  );
}
