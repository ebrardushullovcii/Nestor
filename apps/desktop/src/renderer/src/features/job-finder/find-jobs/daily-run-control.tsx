import { Popover } from "@renderer/components/ui/popover";
import { useToast } from "@renderer/components/ui/toast";
import { useNavigate } from "react-router-dom";
import { dailyRunDisplay } from "./daily-run-display";
import { DailyRunHistory } from "./daily-run-history";
import {
  renderDailyHistoryButton,
  renderDailyProgress,
  renderDailyQuickActions,
} from "./daily-run-progress";
import { renderDailyTrigger } from "./daily-run-trigger";
import {
  dailyScheduleEdits,
  renderDailyApplySettings,
  renderDailyCriteria,
  renderDailySchedule,
} from "./daily-schedule-fields";
import {
  dailyPopoverTrigger,
  useDailyPopover,
  useDailyPopoverDismissal,
} from "./use-daily-popover";
import {
  useDailyRunActions,
  useDailyRunState,
  useDailyScheduleDrafts,
} from "./use-daily-run-state";

/**
 * Compact `Daily search` toggle, status indicator, and Pause/Stop
 * controls living directly in `Find jobs` header (no extra tab or dashboard).
 */
export function DailyRunControl() {
  const bridge = window.nestor?.dailyRun;
  const navigate = useNavigate();
  const { showToast } = useToast();
  const popover = useDailyPopover();
  const drafts = useDailyScheduleDrafts();
  const connection = useDailyRunState({ bridge, drafts });
  useDailyPopoverDismissal({ popover });
  const commands = useDailyRunActions({
    bridge,
    showToast,
    connection,
    drafts,
  });
  if (!bridge) return null;
  const display = dailyRunDisplay({ connection });
  const edits = dailyScheduleEdits({ showToast, drafts, commands, display });
  const trigger = dailyPopoverTrigger({ popover });
  const { open, placement, surfaceRef, historyId, setHistoryId } = popover;
  return (
    <div className="flex shrink-0 items-center gap-1.5" data-daily-run-control>
      {renderDailyTrigger({ popover, display, trigger })}
      {renderDailyQuickActions({ connection, commands, display })}
      <Popover
        className="grid gap-3.5 p-4"
        label="Daily run settings"
        open={open}
        placement={placement ?? { top: 0, left: 0 }}
        ref={surfaceRef}
      >
        {renderDailySchedule({
          popover,
          drafts,
          connection,
          commands,
          display,
          edits,
        })}
        {renderDailyCriteria({ connection, commands, display })}
        {renderDailyApplySettings({ navigate, popover, display })}
        {renderDailyProgress({
          navigate,
          connection,
          popover,
          commands,
          display,
        })}
        {renderDailyHistoryButton({ popover, display })}
      </Popover>
      {historyId && (
        <DailyRunHistory
          initialCycleId={historyId}
          onClose={() => setHistoryId(null)}
        />
      )}
    </div>
  );
}
