import { Button } from "@renderer/components/ui/button";
import { HintTip } from "@renderer/components/ui/tooltip";
import { Sparkles } from "lucide-react";
import type { Dispatch, RefObject, SetStateAction } from "react";
import { CountFigure } from "../../lists";
import { plural } from "../../shared/triage-format";
import type { UncertainSendProps } from "./uncertain-send-props";

type UncertainSendHeaderProps = {
  showList: boolean;
  sendCount: number;
  props: Pick<UncertainSendProps, "compact" | "rows">;
  setExpanded: Dispatch<SetStateAction<boolean>>;
  expanded: boolean;
  checkingAll: { completed: number; total: number; stopping: boolean } | null;
  stopAllRef: RefObject<boolean>;
  setCheckingAll: Dispatch<
    SetStateAction<{
      completed: number;
      total: number;
      stopping: boolean;
    } | null>
  >;
  hasMixedCheckedState: boolean;
  remaining: string;
  checkAllWithAi: (onlyUnchecked?: boolean) => Promise<void>;
  uncheckedCount: number;
  checkAllHint: "Re-checks every unconfirmed send in this list, including ones already checked. Never resends.";
  allAiCheckedUnclear: boolean;
};

export function UncertainSendHeader({
  showList,
  sendCount,
  props,
  setExpanded,
  expanded,
  checkingAll,
  stopAllRef,
  setCheckingAll,
  hasMixedCheckedState,
  remaining,
  checkAllWithAi,
  uncheckedCount,
  checkAllHint,
  allAiCheckedUnclear,
}: UncertainSendHeaderProps) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div
        className={
          showList
            ? "grid min-w-0 flex-1 gap-0.5"
            : "flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2.5 gap-y-0.5"
        }
      >
        <h2 className="text-sm font-medium text-foreground tabular-nums">
          Check uncertain sends{" "}
          <CountFigure count={sendCount} known slot="needs-you:uncertain" />
          {sendCount !== props.rows.length
            ? ` across ${plural(props.rows.length, "application", "applications")}`
            : null}
        </h2>
        {showList ? (
          <p className="text-(length:--text-small) leading-5 text-foreground-soft">
            Ask AI to look for a receipt, or mark what you verified. Each answer
            covers all unconfirmed sends for that application. Checking won’t
            send it again.
          </p>
        ) : (
          <p className="text-(length:--text-small) leading-5 text-foreground-soft">
            Checking won’t send again.
          </p>
        )}
      </div>
      {props.compact ? (
        <Button
          aria-expanded={showList}
          size="toolbar"
          variant="ghost"
          onClick={() => setExpanded(!expanded)}
        >
          {showList ? "Hide list" : "Show list"}
        </Button>
      ) : null}
      {checkingAll || (showList && props.rows.length > 1) ? (
        <div className="flex shrink-0 items-center gap-2">
          {checkingAll ? (
            <>
              <span
                className="text-xs text-foreground-soft tabular-nums"
                role="status"
              >
                {checkingAll.stopping
                  ? `Stopping (${checkingAll.completed}/${checkingAll.total})…`
                  : `Checking ${Math.min(checkingAll.completed + 1, checkingAll.total)} of ${checkingAll.total}…`}
              </span>
              <Button
                disabled={checkingAll.stopping}
                onClick={() => {
                  stopAllRef.current = true;
                  setCheckingAll((prev) =>
                    prev ? { ...prev, stopping: true } : null,
                  );
                }}
                size="toolbar"
                variant="ghost"
              >
                Stop
              </Button>
            </>
          ) : hasMixedCheckedState ? (
            <>
              <HintTip
                content={`Checks only ${remaining} AI hasn’t checked yet. Never resends.`}
              >
                <Button
                  onClick={() => void checkAllWithAi(true)}
                  size="toolbar"
                  className="tabular-nums"
                  variant="soft"
                >
                  <Sparkles aria-hidden />
                  {`Check remaining (${uncheckedCount.toLocaleString()})`}
                </Button>
              </HintTip>
              <HintTip content={checkAllHint}>
                <Button
                  onClick={() => void checkAllWithAi(false)}
                  size="toolbar"
                  variant="ghost"
                >
                  Check all
                </Button>
              </HintTip>
            </>
          ) : (
            <HintTip
              content={
                allAiCheckedUnclear
                  ? checkAllHint
                  : "Checks every unconfirmed send in this list. Never resends."
              }
            >
              <Button
                onClick={() => void checkAllWithAi(false)}
                size="toolbar"
                variant={allAiCheckedUnclear ? "ghost" : "soft"}
              >
                <Sparkles aria-hidden />
                Check all with AI
              </Button>
            </HintTip>
          )}
        </div>
      ) : null}
    </div>
  );
}
