import { HintTip } from "@renderer/components/ui/tooltip";
import {
  DAILY_RUN_MIN_FIT_OPTIONS,
  DAILY_RUN_POSTED_WITHIN_OPTIONS,
  DEFAULT_DAILY_RUN_POSTED_WITHIN,
  DailyRunTimeLocalSchema,
  JOB_FIT_BANDS,
  legacyResumePostingResult,
  NO_DAILY_RUN_HELD_SLOTS,
  type DailyRunCycle,
  type DailyRunPostedWithin,
  type DailyRunState,
  type UpdateDailyRunInput,
} from "@nestor/contracts";
import { ArrowUpRight, Clock, Pause, Play, Square } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";

import { Button } from "@renderer/components/ui/button";
import { Input } from "@renderer/components/ui/input";
import {
  Popover,
  type PopoverPlacement,
} from "@renderer/components/ui/popover";
import {
  SegmentedControl,
  type SegmentedControlOption,
} from "@renderer/components/ui/segmented-control";
import { Switch } from "@renderer/components/ui/switch";
import { useToast } from "@renderer/components/ui/toast";
import { useEffectWhileKeptRouteShown } from "@renderer/features/job-finder/lib/kept-route-visibility";
import { cn } from "@renderer/lib/cn";
import { DailyRunHistory } from "./daily-run-history";

const POPOVER_WIDTH = 352;

const DAILY_RUN_FIT_OPTIONS = DAILY_RUN_MIN_FIT_OPTIONS.map((score) => ({
  value: String(score),
  label:
    score === JOB_FIT_BANDS.good
      ? `Good ${score}+`
      : score === JOB_FIT_BANDS.strong
        ? `Strong ${score}+`
        : `${score}+`,
  title:
    score === JOB_FIT_BANDS.good
      ? `Shortlist and apply to Good fit (${score}+) jobs`
      : score === JOB_FIT_BANDS.strong
        ? `Shortlist and apply to Strong fit (${score}+) jobs`
        : `Shortlist and apply to jobs scoring ${score}+`,
}));

const DAILY_RUN_POSTED_OPTIONS: readonly SegmentedControlOption<DailyRunPostedWithin>[] =
  DAILY_RUN_POSTED_WITHIN_OPTIONS.map((window) => ({
    value: window,
    label:
      window === "week" ? "Week" : window === "month" ? "Month" : "Any time",
    title:
      window === "week"
        ? "Keep chronological board listings posted within the last 7 days"
        : window === "month"
          ? "Keep chronological board listings posted within the last 30 days"
          : "Keep listings of any posting age",
  }));

function describeError(error: unknown): string {
  return error instanceof Error
    ? error.message.replace(
        /^Error invoking remote method '[^']+': (Error: )?/u,
        "",
      ) || "Something went wrong."
    : "Something went wrong.";
}

function formatLocalTimeOnly(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat(undefined, {
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

export function formatDailyRunNextTime(
  iso: string | null,
  nowMs = Date.now(),
): string {
  if (!iso) return "";
  const target = new Date(iso);
  if (Number.isNaN(target.getTime())) return "";
  const now = new Date(nowMs);
  const startToday = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
  ).getTime();
  const startTarget = new Date(
    target.getFullYear(),
    target.getMonth(),
    target.getDate(),
  ).getTime();
  const dayDiff = Math.round((startTarget - startToday) / 86_400_000);
  const timeText = formatLocalTimeOnly(iso);
  if (dayDiff === 0) return `Today ${timeText}`;
  if (dayDiff === 1) return `Tomorrow ${timeText}`;
  const dayText = new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
  }).format(target);
  return `${dayText}, ${timeText}`;
}

export function formatDailyRunInlinePhase(
  cycle: DailyRunCycle,
  paused: boolean,
  scoringRemaining?: number,
): string {
  if (paused || cycle.phase === "paused" || cycle.status === "paused") {
    return "Paused";
  }
  switch (cycle.phase) {
    case "searching":
      return cycle.foundCount > 0
        ? `Searching (${cycle.foundCount} found)`
        : "Searching…";
    case "scoring":
      return scoringRemaining !== undefined && scoringRemaining > 0
        ? `Rating jobs (${scoringRemaining.toLocaleString()} left)…`
        : "Rating jobs…";
    case "shortlisting":
      return cycle.shortlistedCount > 0
        ? `Shortlisting (${cycle.shortlistedCount})`
        : "Shortlisting…";
    case "writing_resumes":
      return "Writing resumes…";
    case "applying": {
      const parts: string[] = [];
      if (cycle.sentCount > 0) parts.push(`${cycle.sentCount} sent`);
      if (cycle.needsYouCount > 0)
        parts.push(`${cycle.needsYouCount} needing attention`);
      return parts.length > 0 ? `Applying · ${parts.join(", ")}` : "Applying…";
    }
    case "stopping":
      return "Stopping…";
    default:
      return "Running…";
  }
}

const plural = (n: number, one: string, many: string) =>
  `${n} ${n === 1 ? one : many}`;

/**
 * Today's cap usage. Sent means confirmed. Held work is listed separately,
 * and a send confirmed later counts toward the day it was made.
 */
export function formatDailySendUsage(
  state: Pick<DailyRunState, "sentToday" | "heldToday">,
  cap: number | null,
): { summary: string; detail: string | null } {
  const sent = state.sentToday;
  const { uncertain, sending, review, filling } = state.heldToday;
  const held = uncertain + sending + review + filling;
  const parts = [
    uncertain > 0 &&
      `${plural(uncertain, "send", "sends")} attempted today, not confirmed yet`,
    sending > 0 && plural(sending, "send in progress", "sends in progress"),
    review > 0 &&
      `${plural(review, "Daily form", "Daily forms")} waiting for your review`,
    filling > 0 &&
      plural(filling, "form queued or being filled", "forms queued or being filled"),
  ].filter((part): part is string => Boolean(part));
  const later =
    uncertain > 0
      ? " A send confirmed later counts toward the day it was made."
      : "";
  if (cap === null) {
    return {
      summary: `${sent} sent today · No daily send limit`,
      detail:
        held > 0 ? `Not counted as sent yet: ${parts.join(", ")}.${later}` : null,
    };
  }
  if (held === 0) {
    return { summary: `${sent} of ${cap} sent today`, detail: null };
  }
  return {
    summary: `${sent + held} of ${cap} daily slots used · ${sent} sent, ${held} held`,
    detail: `Held by ${parts.join(", ")}.${later}`,
  };
}

function formatLastCycleSummary(cycle: DailyRunCycle): string {
  const parts: string[] = [];
  if (cycle.sentCount > 0) parts.push(`${cycle.sentCount} sent`);
  if (cycle.needsYouCount > 0)
    parts.push(`${cycle.needsYouCount} needed attention at the time`);
  if (parts.length === 0 && cycle.appliedCount > 0) {
    parts.push(`${cycle.appliedCount} queued`);
  }
  if (parts.length === 0 && cycle.shortlistedCount > 0) {
    parts.push(`${cycle.shortlistedCount} shortlisted`);
  }
  if (parts.length === 0 && cycle.foundCount > 0) {
    parts.push(`${cycle.foundCount} found`);
  }
  const when = cycle.finishedAt
    ? formatDailyRunNextTime(cycle.finishedAt)
    : formatDailyRunNextTime(cycle.startedAt);
  const statusPrefix =
    cycle.status === "failed"
      ? "Last run failed"
      : cycle.status === "stopped"
        ? "Last run stopped"
        : "Last run";
  const detail =
    parts.length > 0
      ? parts.join(", ")
      : cycle.status === "completed"
        ? "no new matches"
        : "";
  return [statusPrefix, detail, when].filter(Boolean).join(" · ");
}

/**
 * Compact `Daily search` toggle, status indicator, and Pause/Stop
 * controls living directly in `Find jobs` header (no extra tab or dashboard).
 */
export function DailyRunControl() {
  const bridge = window.nestor?.dailyRun;
  const navigate = useNavigate();
  const { showToast } = useToast();
  const timeInputId = useId();
  const capInputId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const surfaceRef = useRef<HTMLDivElement>(null);

  const [state, setState] = useState<DailyRunState | null>(null);
  const [placement, setPlacement] = useState<PopoverPlacement | null>(null);
  const [historyId, setHistoryId] = useState<string | null>(null);
  const [timeDraft, setTimeDraft] = useState("09:00");
  const [capDraft, setCapDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const lastPersistedTimeRef = useRef<string | null>(null);
  const lastPersistedCapRef = useRef<number | null | undefined>(undefined);

  const open = placement !== null;
  useEffectWhileKeptRouteShown(
    () => () => {
      setPlacement(null);
      setHistoryId(null);
    },
    [],
  );

  const syncDrafts = useCallback((next: DailyRunState, force = false) => {
    if (force || next.schedule.timeLocal !== lastPersistedTimeRef.current) {
      lastPersistedTimeRef.current = next.schedule.timeLocal;
      setTimeDraft(next.schedule.timeLocal);
    }
    if (force || next.schedule.dailySendCap !== lastPersistedCapRef.current) {
      lastPersistedCapRef.current = next.schedule.dailySendCap;
      setCapDraft(
        next.schedule.dailySendCap === null
          ? ""
          : String(next.schedule.dailySendCap),
      );
    }
  }, []);

  useEffect(() => {
    if (!bridge) return undefined;
    let cancelled = false;
    void bridge
      .getState()
      .then((initial) => {
        if (cancelled) return;
        setState(initial);
        syncDrafts(initial, true);
      })
      .catch(() => undefined);
    const unsub = bridge.onChange((next) => {
      if (cancelled) return;
      setState(next);
      syncDrafts(next);
    });
    return () => {
      cancelled = true;
      unsub();
    };
  }, [bridge, syncDrafts]);

  useEffect(() => {
    if (!open) return undefined;
    const onDismiss = (event: MouseEvent | KeyboardEvent) => {
      if (event instanceof KeyboardEvent) {
        if (event.key === "Escape") {
          setPlacement(null);
          triggerRef.current?.focus();
        }
        return;
      }
      const target = event.target as Node;
      if (
        !surfaceRef.current?.contains(target) &&
        !triggerRef.current?.contains(target)
      ) {
        setPlacement(null);
      }
    };
    window.addEventListener("mousedown", onDismiss);
    window.addEventListener("keydown", onDismiss);
    return () => {
      window.removeEventListener("mousedown", onDismiss);
      window.removeEventListener("keydown", onDismiss);
    };
  }, [open]);

  const applyUpdate = useCallback(
    async (patch: UpdateDailyRunInput) => {
      if (!bridge) return;
      setBusy(true);
      try {
        const next = await bridge.update(patch);
        setState(next);
        syncDrafts(next);
      } catch (error) {
        showToast({ title: describeError(error), tone: "warning" });
      } finally {
        setBusy(false);
      }
    },
    [bridge, showToast, syncDrafts],
  );

  const runAction = useCallback(
    async (action: "run_now" | "pause" | "resume" | "stop") => {
      if (!bridge) return;
      setBusy(true);
      try {
        const next = await bridge.action({ action });
        setState(next);
      } catch (error) {
        showToast({ title: describeError(error), tone: "warning" });
      } finally {
        setBusy(false);
      }
    },
    [bridge, showToast],
  );

  if (!bridge) return null;

  const schedule = state?.schedule;
  const activeCycle = state?.activeCycle ?? null;
  const lastCycle = state?.lastCycle ?? null;
  const isActive =
    activeCycle !== null &&
    (activeCycle.status === "running" || activeCycle.status === "paused");
  const isPaused = Boolean(state?.paused || activeCycle?.status === "paused");
  const isStopping = activeCycle?.phase === "stopping";
  const applyModeLabel =
    state?.applyMode === "autonomous_submit" ? "Send for me" : "Fill in for me";
  const effectiveMinFit = state?.effectiveMinFit ?? JOB_FIT_BANDS.good;
  const effectivePostedWithin: DailyRunPostedWithin =
    schedule?.postedWithin ?? DEFAULT_DAILY_RUN_POSTED_WITHIN;

  const sendUsage = formatDailySendUsage(
    {
      sentToday: state?.sentToday ?? 0,
      heldToday: state?.heldToday ?? NO_DAILY_RUN_HELD_SLOTS,
    },
    schedule?.dailySendCap ?? null,
  );

  const commitTime = (raw: string) => {
    setTimeDraft(raw);
    const parsed = DailyRunTimeLocalSchema.safeParse(raw);
    if (parsed.success && parsed.data !== schedule?.timeLocal) {
      void applyUpdate({ timeLocal: parsed.data });
    }
  };

  const commitCap = () => {
    const trimmed = capDraft.trim();
    if (!trimmed) {
      if (schedule?.dailySendCap !== null) {
        void applyUpdate({ dailySendCap: null });
      }
      return;
    }
    const parsed = Number.parseInt(trimmed, 10);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 1000) {
      showToast({
        title: "Daily send cap must be between 1 and 1,000, or left blank.",
        tone: "warning",
      });
      setCapDraft(
        schedule?.dailySendCap === null || schedule?.dailySendCap === undefined
          ? ""
          : String(schedule.dailySendCap),
      );
      return;
    }
    if (parsed !== schedule?.dailySendCap) {
      void applyUpdate({ dailySendCap: parsed });
    }
  };

  const togglePopover = () => {
    if (open) {
      setPlacement(null);
      return;
    }
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const width = Math.min(
      POPOVER_WIDTH,
      Math.max(260, window.innerWidth - 16),
    );
    const left = Math.max(
      8,
      Math.min(rect.right - width, window.innerWidth - width - 8),
    );
    setPlacement({
      top: rect.bottom + 6,
      left,
      width,
      maxHeight: Math.max(240, window.innerHeight - rect.bottom - 20),
    });
  };

  const inlineSummary =
    isActive && activeCycle
      ? formatDailyRunInlinePhase(
          activeCycle,
          isPaused,
          state?.scoringRemaining,
        )
      : schedule?.enabled
        ? schedule.timeLocal
        : null;
  const nextRun = schedule?.enabled && schedule.nextRunAt
    ? `Next run: ${formatDailyRunNextTime(schedule.nextRunAt)}`
    : null;
  const hint = isActive ? inlineSummary : nextRun ?? inlineSummary;

  return (
    <div className="flex shrink-0 items-center gap-1.5" data-daily-run-control>
      <HintTip content={`${hint ? `${hint} · ` : ""}Set a daily search time and choose which matches to shortlist or apply to.`}>
        <Button
          aria-expanded={open}
          aria-haspopup="dialog"
          className={cn(
            "gap-1.5 tabular-nums",
            isActive &&
              !isPaused &&
              "border-(--primary-fill) bg-(--info-surface) text-(--headline-primary)",
            schedule?.enabled &&
              !isActive &&
              "border-(--control-border) text-(--headline-primary)",
          )}
          data-daily-run-trigger
          onClick={togglePopover}
          ref={triggerRef}
          size="sm"
          type="button"
          variant="outline"
        >
          {isActive ? (
            <span
              aria-hidden="true"
              className={cn(
                "size-2 shrink-0 rounded-full",
                isPaused
                  ? "bg-(--warning-text)"
                  : "animate-pulse bg-(--primary-fill)",
              )}
            />
          ) : schedule?.enabled ? (
            <span
              aria-hidden="true"
              className="size-2 shrink-0 rounded-full bg-(--primary-fill)"
            />
          ) : (
            <Clock aria-hidden="true" className="size-3.5 text-foreground-soft" />
          )}
          <span>Daily search</span>
          {inlineSummary ? (
            <span className="hidden max-w-44 truncate font-normal text-foreground-soft xl:inline">
              · {inlineSummary}
            </span>
          ) : null}
        </Button>
      </HintTip>

      {isActive ? (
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
      ) : null}

      <Popover
        className="grid gap-3.5 p-4"
        label="Daily run settings"
        open={open}
        placement={placement ?? { top: 0, left: 0 }}
        ref={surfaceRef}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-(length:--text-body) font-medium text-(--headline-primary)">
              Daily search
            </p>
            <p className="mt-0.5 text-(length:--text-small) leading-snug text-foreground-soft">
              Search enabled sites, shortlist matching jobs, and apply in the
              background.
            </p>
          </div>
          <Switch
            aria-label="Run daily"
            checked={Boolean(schedule?.enabled)}
            disabled={busy}
            onCheckedChange={(checked) =>
              void applyUpdate({ enabled: checked })
            }
            size="sm"
          />
        </div>

        <div className="grid grid-cols-2 gap-3">
          <label
            className="grid gap-1 text-(length:--text-small) text-foreground-soft"
            htmlFor={timeInputId}
          >
            <span>Local time</span>
            <Input
              className="h-8 tabular-nums"
              disabled={busy}
              id={timeInputId}
              onChange={(event) => commitTime(event.target.value)}
              type="time"
              value={timeDraft}
            />
          </label>
          <label
            className="grid gap-1 text-(length:--text-small) text-foreground-soft"
            htmlFor={capInputId}
          >
            <span>Daily send cap</span>
            <Input
              className="h-8 tabular-nums"
              disabled={busy}
              id={capInputId}
              max={1000}
              min={1}
              onBlur={commitCap}
              onChange={(event) => setCapDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  commitCap();
                }
              }}
              placeholder="No limit"
              type="number"
              value={capDraft}
            />
          </label>
        </div>

        <div className="grid gap-1.5">
          <div className="flex items-center justify-between gap-2 text-(length:--text-small)">
            <span className="text-foreground-soft">Minimum fit</span>
            <span className="tabular-nums text-foreground-soft">
              {schedule?.minFit === null || schedule?.minFit === undefined
                ? `Default (${effectiveMinFit}+)`
                : `${effectiveMinFit}+`}
            </span>
          </div>
          <SegmentedControl
            className="w-full"
            data-daily-run-min-fit
            label="Daily run minimum fit"
            onValueChange={(next) => {
              const parsed = Number.parseInt(next, 10);
              if (Number.isInteger(parsed)) {
                void applyUpdate({ minFit: parsed });
              }
            }}
            options={DAILY_RUN_FIT_OPTIONS.map((option) => ({
              ...option,
              disabled: busy,
            }))}
            segmentClassName="flex-1 justify-center px-2"
            size="toolbar"
            value={String(effectiveMinFit)}
          />
        </div>

        <div className="grid gap-1.5">
          <div className="flex items-center justify-between gap-2 text-(length:--text-small)">
            <span className="text-foreground-soft">Posted within</span>
          </div>
          <SegmentedControl
            className="w-full"
            data-daily-run-posted-within
            label="Daily run posted within"
            onValueChange={(next) => {
              if (next !== effectivePostedWithin) {
                void applyUpdate({ postedWithin: next });
              }
            }}
            options={DAILY_RUN_POSTED_OPTIONS.map((option) => ({
              ...option,
              disabled: busy,
            }))}
            segmentClassName="flex-1 justify-center px-2"
            size="toolbar"
            value={effectivePostedWithin}
          />
        </div>

        <div
          className="grid gap-0.5 text-(length:--text-small) text-foreground-soft"
          data-daily-send-usage
        >
          <p className="tabular-nums">{sendUsage.summary}</p>
          {sendUsage.detail ? (
            <p className="leading-snug">{sendUsage.detail}</p>
          ) : null}
        </div>

        <div className="flex items-center justify-between gap-2 rounded-(--radius-control) border border-(--surface-panel-border) bg-(--surface-muted) px-3 py-2 text-(length:--text-small)">
          <div className="min-w-0">
            <span className="block text-foreground-soft">
              Applying authority
            </span>
            <span className="font-medium text-(--headline-primary)">
              {applyModeLabel}
            </span>
          </div>
          <button
            className="inline-flex shrink-0 items-center gap-1 rounded-(--radius-small) px-1.5 py-1 text-(length:--text-small) font-medium text-(--link) hover:text-(--link-hover) focus-ring"
            onClick={() => {
              setPlacement(null);
              void navigate(
                "/job-finder/settings#settings-application-authority",
              );
            }}
            type="button"
          >
            Settings &gt; Applying
            <ArrowUpRight aria-hidden="true" className="size-3.5" />
          </button>
        </div>

        {isActive && activeCycle ? (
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
                  Daily search is off. This run will keep going unless you
                  click Stop.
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
                      void navigate(
                        "/job-finder/settings#settings-ai-behavior",
                      );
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
        ) : (
          <div className="grid gap-2 border-t border-(--surface-panel-border) pt-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-(length:--text-small) tabular-nums text-foreground-soft">
                {schedule?.enabled
                  ? nextRun ?? `Daily search at ${schedule.timeLocal}`
                  : schedule ? "Daily search is off" : "Loading daily search…"}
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
                (lastCycle.status !== "completed" || !legacyResumePostingResult(lastCycle.error))
                  ? ` — ${lastCycle.error}`
                  : ""}
              </p>
            ) : null}
          </div>
        )}
        {activeCycle || lastCycle ? (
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
        ) : null}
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
