import type { ReplyCheckSchedule } from "@nestor/contracts";
import { useCallback, useEffect, useId, useRef, useState } from "react";

import { Switch } from "@renderer/components/ui/switch";

const time = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

function status(schedule: ReplyCheckSchedule) {
  if (!schedule.enabled) return null;
  if (schedule.checking) return "Checking for replies…";
  if (schedule.paused)
    return "Checks will continue when you resume work on Home.";
  if (schedule.browserClosed)
    return "Checks are paused because you closed the browser.";
  const { lastCheckedAt, lastFailedAt, nextCheckAt } = schedule;
  if (nextCheckAt === null || nextCheckAt <= Date.now())
    return "Check due now.";
  const next = `Next check ${time.format(nextCheckAt)}.`;
  if (lastFailedAt !== null) return `Couldn’t finish the last check. ${next}`;
  if (lastCheckedAt === null) return next;
  return `Last checked ${time.format(lastCheckedAt)}. ${next}`;
}

export function AutomaticReplyChecks() {
  const id = useId();
  const [schedule, setSchedule] = useState<ReplyCheckSchedule | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const revision = useRef(0);
  const read = useCallback(async () => {
    const current = ++revision.current;
    try {
      const state = await window.nestor.tracker.replySchedule();
      if (revision.current !== current) return;
      setSchedule(state);
      setError("");
    } catch {
      if (revision.current === current)
        setError("Couldn’t read the reply check setting.");
    }
  }, []);
  useEffect(() => {
    const stop = window.nestor.jobs.onChange((change) => {
      if (change.cause === "tracker") void read();
    });
    void read();
    return () => {
      revision.current++;
      stop();
    };
  }, [read]);

  async function change(enabled: boolean) {
    setSaving(true);
    setError("");
    const current = ++revision.current;
    try {
      const saved = await window.nestor.tracker.replySchedule({ enabled });
      if (current === revision.current) setSchedule(saved);
    } catch {
      setError("Couldn’t save your choice. Check the setting and try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="grid gap-1.5">
      <div className="flex items-center justify-between gap-3">
        <label className="cursor-pointer font-medium" htmlFor={id}>
          Check replies automatically
        </label>
        <Switch
          id={id}
          checked={schedule?.enabled ?? false}
          disabled={!schedule || saving}
          aria-describedby={`${id}-help`}
          onCheckedChange={(enabled) => void change(enabled)}
        />
      </div>
      <p className="text-foreground-muted" id={`${id}-help`}>
        While Nestor is open, your AI checks your signed-in mailbox every 6
        hours for replies to applications. It updates your tracker and never
        sends email. You can undo each change. Opening a message may mark it as read.
      </p>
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
        <p role="status" className="text-foreground-soft empty:hidden">
          {schedule && status(schedule)}
        </p>
      )}
    </div>
  );
}
