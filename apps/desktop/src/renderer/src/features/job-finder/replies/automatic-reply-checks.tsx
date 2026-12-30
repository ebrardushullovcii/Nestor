import type { ReplyCheckSchedule, ReplyCheckState } from "@nestor/contracts";
import { useCallback, useEffect, useId, useRef, useState } from "react";

import { Disclosure } from "@renderer/components/ui/disclosure";
import { Switch } from "@renderer/components/ui/switch";

const time = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

function status(
  schedule: ReplyCheckSchedule,
  board: boolean,
  mailboxAvailability?: ReplyCheckState["availability"],
) {
  if (!schedule.enabled) return null;
  if (schedule.checking)
    return board ? "Checking job boards…" : "Checking for replies…";
  if (schedule.paused)
    return board
      ? "Board checks are paused. They continue when you resume work in Browser, the daily run or the assistant, wherever you paused it."
      : "Checks continue when you resume work in Browser, the daily run or the assistant, wherever you paused it.";
  if (schedule.browserClosed)
    return "Checks are paused because you closed the browser.";
  const { lastCheckedAt, lastFailedAt, nextCheckAt } = schedule;
  if (nextCheckAt === null || nextCheckAt <= Date.now())
    return "Check due now.";
  const next = `Next check ${time.format(nextCheckAt)}.`;
  if (lastFailedAt !== null) {
    if (board)
      return `Some boards couldn’t be checked. See Board results for details. ${next}`;
    if (mailboxAvailability === "signed_out")
      return `Your mailbox was signed out. Sign in under Browser, then choose Check replies. ${next}`;
    if (mailboxAvailability === "ai_unavailable")
      return `AI was unavailable. Check your AI connection in Settings. ${next}`;
    return `Couldn’t finish the last automatic check. ${next}`;
  }
  if (lastCheckedAt === null) return next;
  return `Last checked ${time.format(lastCheckedAt)}. ${next}`;
}

export function useAutomaticReplyChecks(board: boolean, active: boolean) {
  const method = board ? "boardSchedule" : "replySchedule";
  const [schedule, setSchedule] = useState<ReplyCheckSchedule | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const revision = useRef(0);
  const read = useCallback(async () => {
    const current = ++revision.current;
    try {
      const state = await window.nestor.tracker[method]();
      if (revision.current !== current) return;
      setSchedule(state);
      setError("");
    } catch {
      if (revision.current === current)
        setError(
          board
            ? "Couldn’t read the job board setting."
            : "Couldn’t read the reply check setting.",
        );
    }
  }, [board, method]);
  useEffect(() => {
    if (!active) {
      setSchedule(null);
      setError("");
      return;
    }
    const stop = window.nestor.jobs.onChange((change) => {
      if (change.cause === "tracker") void read();
    });
    void read();
    return () => {
      revision.current++;
      stop();
    };
  }, [active, read]);

  async function change(enabled: boolean) {
    setSaving(true);
    setError("");
    const current = ++revision.current;
    try {
      const saved = await window.nestor.tracker[method]({ enabled });
      if (current === revision.current) setSchedule(saved);
    } catch {
      if (current === revision.current)
        setError("Couldn’t save your choice. Check the setting and try again.");
    } finally {
      setSaving(false);
    }
  }

  return { board, schedule, error, read, saving, change };
}

export function AutomaticReplyChecks({
  state,
  sharedPause = false,
  mailboxAvailability,
}: {
  state: ReturnType<typeof useAutomaticReplyChecks>;
  sharedPause?: boolean;
  mailboxAvailability?: ReplyCheckState["availability"] | undefined;
}) {
  const id = useId();
  const { board, schedule, error, read, saving, change } = state;
  return (
    <div className="grid gap-1.5">
      <div
        className="flex items-center justify-between gap-3"
        aria-busy={!schedule && !error}
      >
        <label className="cursor-pointer font-medium" htmlFor={id}>
          {board
            ? "Check job boards automatically"
            : "Check replies automatically"}
        </label>
        {schedule ? (
          <Switch
            id={id}
            checked={schedule.enabled}
            aria-busy={saving}
            aria-disabled={saving}
            aria-describedby={`${id}-help`}
            onCheckedChange={(enabled) => {
              if (!saving) void change(enabled);
            }}
          />
        ) : (
          <span aria-hidden className="h-6 w-11 shrink-0" />
        )}
      </div>
      <p className="text-foreground-muted" id={`${id}-help`}>
        {board
          ? "While Nestor is open, your AI reads your signed-in boards’ application history every 6 hours. You can undo each tracker change."
          : "While Nestor is open, your AI checks your signed-in mailbox every 6 hours. It updates your tracker and never sends email. You can undo each change. Opening a message may mark it as read."}
      </p>
      {board ? (
        <Disclosure summary="Board results">
          {schedule?.boardSummary ? (
            <p className="mt-1 text-xs text-foreground-muted">
              Results at check time, before any changes were undone.
            </p>
          ) : null}
          <p className="mt-1 whitespace-pre-line break-words text-xs">
            {schedule?.boardSummary ??
              (schedule?.enabled
                ? "The first results will appear here when a board has been checked."
                : "Nestor checks active job sites where you have a saved account or applied on the board. Sign in using the built-in browser.")}
          </p>
        </Disclosure>
      ) : null}
      {error ? (
        <p role="alert" className="text-destructive">
          {error}{" "}
          <button
            type="button"
            className="focus-ring underline"
            onClick={() => void read()}
          >
            Refresh
          </button>
        </p>
      ) : (
        sharedPause ? null : (
          <p role="status" className="min-h-[21px] text-foreground-soft">
            {schedule ? status(schedule, board, mailboxAvailability) : "Loading setting…"}
          </p>
        )
      )}
    </div>
  );
}
