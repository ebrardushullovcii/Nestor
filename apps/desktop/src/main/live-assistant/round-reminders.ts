import {
  LIVE_ASSISTANT_CHANNELS as CHANNEL,
  LiveInterviewKey,
  LiveMeetingPlace,
  type LiveInterviewEntry,
  type LiveOpenTarget,
} from "@nestor/contracts";
import {
  getRegisteredMainWindow,
  showAppNotification,
} from "../setup/finished-work-notifier-instance";
import { listInterviews } from "./job-context-port";

/** Minutes before a round: one heads-up to prepare, one to join. */
const LEADS = [15, 60] as const;
const CHECK_MS = 60_000;

interface Reminder {
  entry: LiveInterviewEntry;
  target: LiveOpenTarget;
  key: string;
  minutes: number;
  title: string;
  body: string;
}

function inWords(minutes: number) {
  if (minutes >= 55) return "1 hour";
  return minutes <= 1 ? "1 minute" : `${minutes} minutes`;
}

/**
 * Rounds that reached a reminder: the nearest lead the start is within. A
 * round first seen 30 minutes out gets one reminder, not a late hour one.
 */
function dueReminders(
  rounds: readonly LiveInterviewEntry[],
  now: number,
  sent: ReadonlySet<string>,
): Reminder[] {
  return rounds.flatMap((entry) => {
    const { job, eventId, round, dueAt, place, done } = entry;
    const start = dueAt ? Date.parse(dueAt) : NaN;
    if (done || eventId === null || !(start > now)) return [];
    const minutes = Math.ceil((start - now) / 60_000);
    const lead = LEADS.find((value) => minutes <= value);
    const key = `${eventId}:${start}:${lead}`;
    if (!lead || sent.has(key)) return [];
    const time = new Date(start).toLocaleTimeString(undefined, {
      hour: "numeric",
      minute: "2-digit",
    });
    return [
      {
        entry,
        target: { jobId: job.id, eventId },
        key,
        minutes,
        title: `${job.company} interview in ${inWords(minutes)}`,
        body: [
          round || "Interview",
          job.title,
          time,
          LiveMeetingPlace(place)?.label,
        ]
          .filter(Boolean)
          .join(" · "),
      },
    ];
  });
}

export function openWorkspace(target: LiveOpenTarget) {
  const window = getRegisteredMainWindow();
  if (!window || window.isDestroyed()) return;
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
  window.webContents.send(CHANNEL.openRound, target);
}

/**
 * Checks the schedule every minute while the app runs. `allowed` reads the
 * person's setting and drops rounds already finished in Live Assistant, or
 * says "later" when none may show now; it runs only when a reminder is due,
 * so an idle app opens nothing extra.
 */
function startReminderChecks(
  allowed: (due: Reminder[]) => Promise<Reminder[] | "later">,
) {
  const sent = new Set<string>();
  const check = async () => {
    const due = dueReminders(listInterviews(), Date.now(), sent);
    if (!due.length) return;
    const shown = await allowed(due);
    if (shown === "later") return;
    for (const reminder of due) {
      sent.add(reminder.key);
      // The hour heads-up is not owed once the 15-minute one went out.
      sent.add(reminder.key.replace(/:15$/, ":60"));
    }
    for (const reminder of shown)
      showAppNotification(
        reminder,
        () => openWorkspace(reminder.target),
        false,
      );
  };
  const timer = setInterval(() => {
    // A busy or closing database skips one check; the next minute retries.
    check().catch(() => undefined);
  }, CHECK_MS);
  timer.unref?.();
  return () => clearInterval(timer);
}

/**
 * Reminders for the app's schedule, honoring the Live Assistant setting.
 * Starts with the app; `loadLiveAssistant` registers Live Assistant (so quit
 * shuts it down) only once a reminder is due.
 */
export function startLiveAssistantReminders(
  currentDir: string,
  loadLiveAssistant: () => Promise<void>,
) {
  return startReminderChecks(async (due) => {
    await loadLiveAssistant();
    const { getLiveAssistantHost } = await import("./live-assistant-host");
    const { core } = getLiveAssistantHost(currentDir);
    const { session, settings } = core.getState();
    if (!settings.interviewTools.reminders) return [];
    // A system notification would show in a shared screen: it waits for the call's end.
    if (session) return "later";
    const finished = core.completedRounds();
    return due.filter(({ entry }) => !finished.has(LiveInterviewKey(entry)));
  });
}
