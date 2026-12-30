import {
  DAILY_RUN_MIN_FIT_OPTIONS,
  DAILY_RUN_POSTED_WITHIN_OPTIONS,
  DailyRunTimeLocalSchema,
  JOB_FIT_BANDS,
  type DailyRunPostedWithin,
} from "@nestor/contracts";
import { Input } from "@renderer/components/ui/input";
import {
  SegmentedControl,
  type SegmentedControlOption,
} from "@renderer/components/ui/segmented-control";
import { Switch } from "@renderer/components/ui/switch";
import type { useToast } from "@renderer/components/ui/toast";
import { ArrowUpRight } from "lucide-react";
import type { useNavigate } from "react-router-dom";
import type { dailyRunDisplay } from "./daily-run-display";
import type { useDailyPopover } from "./use-daily-popover";
import type {
  useDailyRunActions,
  useDailyRunState,
  useDailyScheduleDrafts,
} from "./use-daily-run-state";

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
export function dailyScheduleEdits(input: {
  showToast: ReturnType<typeof useToast>["showToast"];
  drafts: ReturnType<typeof useDailyScheduleDrafts>;
  commands: ReturnType<typeof useDailyRunActions>;
  display: ReturnType<typeof dailyRunDisplay>;
}) {
  const { showToast } = input;
  const { setTimeDraft, capDraft, setCapDraft } = input.drafts;
  const { applyUpdate } = input.commands;
  const { schedule } = input.display;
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
  return { commitTime, commitCap };
}
export function renderDailySchedule(input: {
  popover: ReturnType<typeof useDailyPopover>;
  drafts: ReturnType<typeof useDailyScheduleDrafts>;
  connection: ReturnType<typeof useDailyRunState>;
  commands: ReturnType<typeof useDailyRunActions>;
  display: ReturnType<typeof dailyRunDisplay>;
  edits: ReturnType<typeof dailyScheduleEdits>;
}) {
  const { timeInputId, capInputId } = input.popover;
  const { timeDraft, capDraft, setCapDraft } = input.drafts;
  const { busy } = input.connection;
  const { applyUpdate } = input.commands;
  const { schedule } = input.display;
  const { commitTime, commitCap } = input.edits;
  return (
    <>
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
          onCheckedChange={(checked) => void applyUpdate({ enabled: checked })}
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
    </>
  );
}
export function renderDailyCriteria(input: {
  connection: ReturnType<typeof useDailyRunState>;
  commands: ReturnType<typeof useDailyRunActions>;
  display: ReturnType<typeof dailyRunDisplay>;
}) {
  const { busy } = input.connection;
  const { applyUpdate } = input.commands;
  const { schedule, effectiveMinFit, effectivePostedWithin, sendUsage } =
    input.display;
  return (
    <>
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
    </>
  );
}
export function renderDailyApplySettings(input: {
  navigate: ReturnType<typeof useNavigate>;
  popover: ReturnType<typeof useDailyPopover>;
  display: ReturnType<typeof dailyRunDisplay>;
}) {
  const { navigate } = input;
  const { setPlacement } = input.popover;
  const { applyModeLabel } = input.display;
  return (
    <div className="flex items-center justify-between gap-2 rounded-(--radius-control) border border-(--surface-panel-border) bg-(--surface-muted) px-3 py-2 text-(length:--text-small)">
      <div className="min-w-0">
        <span className="block text-foreground-soft">Applying authority</span>
        <span className="font-medium text-(--headline-primary)">
          {applyModeLabel}
        </span>
      </div>
      <button
        className="inline-flex shrink-0 items-center gap-1 rounded-(--radius-small) px-1.5 py-1 text-(length:--text-small) font-medium text-(--link) hover:text-(--link-hover) focus-ring"
        onClick={() => {
          setPlacement(null);
          void navigate("/job-finder/settings#settings-application-authority");
        }}
        type="button"
      >
        Settings &gt; Applying
        <ArrowUpRight aria-hidden="true" className="size-3.5" />
      </button>
    </div>
  );
}
