import { legacyResumePostingResult } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { cn } from "@renderer/lib/cn";
import { ArrowUpRight, Pause, Play, Square } from "lucide-react";
import type { useNavigate } from "react-router-dom";
import type { dailyRunDisplay } from "./daily-run-display";
import {
  formatDailyRunInlinePhase,
  formatLastCycleSummary,
} from "./daily-run-display";
import type { useDailyPopover } from "./use-daily-popover";
import type {
  useDailyRunActions,
  useDailyRunState,
} from "./use-daily-run-state";

export function renderDailyQuickActions(input: {
  connection: ReturnType<typeof useDailyRunState>;
  commands: ReturnType<typeof useDailyRunActions>;
  display: ReturnType<typeof dailyRunDisplay>;
}) {
  const { busy } = input.connection;
  const { runAction } = input.commands;
  const { isActive, isPaused, isStopping } = input.display;
  return isActive ? (
    <>
      <Button
        aria-label={isPaused ? "Resume daily run" : "Pause daily run"}
        disabled={busy || isStopping}
        onClick={() => void runAction(isPaused ? "resume" : "pause")}
        size="sm"
        type="button"
        variant="outline"
      >
        {isPaused ? (
          <>
            <Play aria-hidden="true" className="size-3.5" />
            Resume
          </>
        ) : (
          <>
            <Pause aria-hidden="true" className="size-3.5" />
            Pause
          </>
        )}
      </Button>
      <Button
        aria-label="Stop daily run"
        disabled={busy || isStopping}
        onClick={() => void runAction("stop")}
        size="sm"
        type="button"
        variant="outline"
      >
        <Square aria-hidden="true" className="size-3" />
        Stop
      </Button>
    </>
  ) : null;
}
export function renderDailyProgress(input: {
  navigate: ReturnType<typeof useNavigate>;
  connection: ReturnType<typeof useDailyRunState>;
  popover: ReturnType<typeof useDailyPopover>;
  commands: ReturnType<typeof useDailyRunActions>;
  display: ReturnType<typeof dailyRunDisplay>;
}) {
  const { navigate, connection, popover, commands, display } = input;
  const { isActive, activeCycle } = display;
  return isActive && activeCycle
    ? renderActiveDailyRun(
        { navigate, connection, popover, commands, display },
        activeCycle,
      )
    : renderIdleDailyRun({ connection, commands, display });
}

function renderActiveDailyRun(
  {
    navigate,
    connection,
    popover,
    commands,
    display,
  }: Parameters<typeof renderDailyProgress>[0],
  activeCycle: NonNullable<ReturnType<typeof dailyRunDisplay>["activeCycle"]>,
) {
  const { busy, state } = connection;
  const { setPlacement } = popover;
  const { runAction } = commands;
  const { schedule, isPaused, isStopping } = display;
  return (
    <div className="grid gap-2 border-t border-(--surface-panel-border) pt-3">
      <div className="text-(length:--text-small)">
        <p className="font-medium text-(--headline-primary)">
          {formatDailyRunInlinePhase(
            activeCycle,
            isPaused,
            state?.scoringRemaining,
          )}
        </p>
        {!schedule?.enabled ? (
          <p className="mt-0.5 text-foreground-soft">
            Daily search is off. This run will keep going unless you click Stop.
          </p>
        ) : null}
        {state?.pauseReason ? (
          <p className="mt-0.5 text-foreground-soft break-words">
            {state.pauseReason}
          </p>
        ) : null}
        {isPaused &&
        state?.pauseReason &&
        /\b(?:Needs you|Settings\s*>\s*AI|AI account|usage limit)\b/iu.test(
          state.pauseReason,
        ) ? (
          <div className="mt-1.5 flex flex-wrap items-center gap-2">
            <button
              className="inline-flex items-center gap-1 rounded-(--radius-small) px-1 py-0.5 text-(length:--text-small) font-medium text-(--link) hover:text-(--link-hover) focus-ring"
              onClick={() => {
                setPlacement(null);
                void navigate("/job-finder/actions");
              }}
              type="button"
            >
              Needs you
              <ArrowUpRight aria-hidden="true" className="size-3" />
            </button>
            <button
              className="inline-flex items-center gap-1 rounded-(--radius-small) px-1 py-0.5 text-(length:--text-small) font-medium text-(--link) hover:text-(--link-hover) focus-ring"
              onClick={() => {
                setPlacement(null);
                void navigate("/job-finder/settings#settings-ai-behavior");
              }}
              type="button"
            >
              Settings &gt; AI
              <ArrowUpRight aria-hidden="true" className="size-3" />
            </button>
          </div>
        ) : null}
        <p className="mt-1 tabular-nums text-foreground-soft">
          {[
            `${activeCycle.foundCount} found`,
            `${activeCycle.shortlistedCount} shortlisted`,
            `${activeCycle.sentCount} sent`,
            ...(activeCycle.needsYouCount > 0
              ? [`${activeCycle.needsYouCount} needing attention`]
              : []),
          ].join(" · ")}
        </p>
      </div>
      <div className="flex items-center gap-2">
        <Button
          disabled={busy || isStopping}
          onClick={() => void runAction(isPaused ? "resume" : "pause")}
          size="sm"
          type="button"
          variant="outline"
        >
          {isPaused ? "Resume" : "Pause"}
        </Button>
        <Button
          disabled={busy || isStopping}
          onClick={() => void runAction("stop")}
          size="sm"
          type="button"
          variant="outline"
        >
          Stop
        </Button>
      </div>
    </div>
  );
}

function renderIdleDailyRun(
  input: Omit<
    Parameters<typeof renderDailyProgress>[0],
    "navigate" | "popover"
  >,
) {
  const {
    connection: { busy },
    commands: { runAction },
    display: { schedule, lastCycle, nextRun },
  } = input;
  return (
    <div className="grid gap-2 border-t border-(--surface-panel-border) pt-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-(length:--text-small) tabular-nums text-foreground-soft">
          {schedule?.enabled
            ? (nextRun ?? `Daily search at ${schedule.timeLocal}`)
            : schedule
              ? "Daily search is off"
              : "Loading daily search…"}
        </span>
        <Button
          disabled={busy}
          onClick={() => void runAction("run_now")}
          size="sm"
          type="button"
          variant="outline"
        >
          Run now
        </Button>
      </div>
      {lastCycle ? (
        <p
          className={cn(
            "text-(length:--text-small) leading-snug",
            lastCycle.status === "failed"
              ? "text-destructive"
              : "text-foreground-soft",
          )}
        >
          {formatLastCycleSummary(lastCycle)}
          {lastCycle.error &&
          (lastCycle.status !== "completed" ||
            !legacyResumePostingResult(lastCycle.error))
            ? ` — ${lastCycle.error}`
            : ""}
        </p>
      ) : null}
    </div>
  );
}
export function renderDailyHistoryButton(input: {
  popover: ReturnType<typeof useDailyPopover>;
  display: ReturnType<typeof dailyRunDisplay>;
}) {
  const { setPlacement, setHistoryId } = input.popover;
  const { activeCycle, lastCycle } = input.display;
  return activeCycle || lastCycle ? (
    <Button
      data-daily-run-history
      onClick={() => {
        setPlacement(null);
        setHistoryId(activeCycle?.id ?? lastCycle?.id ?? null);
      }}
      size="sm"
      variant="outline"
      type="button"
    >
      View run history
    </Button>
  ) : null;
}
