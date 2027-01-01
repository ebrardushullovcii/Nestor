import type { NeedsYouCounts } from "@nestor/contracts";
import type {
  splitEmployerAnswers,
  useEmployerAnswers,
} from "../profile-answers/employer-answers";
import { plural } from "../../shared/triage-format";
import type { SiteRow } from "./rows/needs-list-items";
import type { useAnsweredQueues } from "../use-application-needs";
import type { useNeedsTaskPage } from "../task/use-needs-task-page";

export function needsListSummary({
  tab,
  text,
  employer,
  kind,
  countsKnown,
  total,
  totalTasks,
  queues,
  list,
  allItemsKnown,
  counts,
  readyCount,
  uncertainCount,
  allItems,
  standalone,
  sitesUnresolved,
  siteRows,
  readyLabel,
  uncertainLabel,
  employerAnswers,
  employerAnswerRows,
}: {
  tab: "tasks" | "saved";
  text: string;
  employer: string;
  kind: "other" | "question" | "sign_in" | "captcha" | "mfa" | null;
  countsKnown: boolean;
  total: number;
  totalTasks: number;
  queues: ReturnType<typeof useAnsweredQueues>;
  list: ReturnType<typeof useNeedsTaskPage>["list"];
  allItemsKnown: boolean;
  counts: NeedsYouCounts;
  readyCount: number;
  uncertainCount: number;
  allItems: number;
  standalone: number;
  sitesUnresolved: boolean;
  siteRows: SiteRow[];
  readyLabel: string;
  uncertainLabel: string;
  employerAnswers: ReturnType<typeof useEmployerAnswers>;
  employerAnswerRows: ReturnType<typeof splitEmployerAnswers>;
}) {
  const showGroups = tab === "tasks" && !text && !employer;
  // The list also includes parked tasks. Ready and uncertain forms have
  // their own sections and do not participate in task pagination.
  // Until the counts are read, the rows read so far are the only count
  // there is: never an all-clear beside items that wait.
  const filtered = Boolean(text || kind || employer);
  const blocked = filtered || !countsKnown ? total : totalTasks;
  const hasProgress = queues.progress.length > 0;
  const summary =
    tab === "tasks" ? (
      <span className="tabular-nums">
        {openItemsLabel({
          list,
          countsKnown,
          filtered,
          allItemsKnown,
          counts,
          readyCount,
          uncertainCount,
          allItems,
          blocked,
          standalone: employer ? 0 : standalone,
          hasProgress,
        })}
        {/* The badge counts every waiting item; sign-ins on one host are
            one row and one step: say how many Work through takes when the
            two differ. */}
        {!filtered &&
        countsKnown &&
        !sitesUnresolved &&
        list.nextCursor === null &&
        list.total + siteRows.length !== blocked
          ? ` · ${(list.total + siteRows.length).toLocaleString()} to work through`
          : ""}
        {readyCount > 0 ? ` · ${readyLabel} ready to send` : ""}
        {uncertainCount > 0 ? ` · ${uncertainLabel} uncertain` : ""}
      </span>
    ) : (
      // The two lists below, as filtered: answers for any employer, and
      // those kept for one employer that later forms still use. Withdrawn
      // ones are records, not answers.
      <span className="tabular-nums" data-saved-summary>
        {employerAnswers.rows === null
          ? plural(total, "saved answer", "saved answers")
          : `${plural(
              total + employerAnswerRows.inUse.length,
              "saved answer",
              "saved answers",
            )} · ${total.toLocaleString()} for any employer · ${employerAnswerRows.inUse.length.toLocaleString()} kept for one employer${
              employerAnswerRows.withdrawn.length
                ? ` · ${employerAnswerRows.withdrawn.length.toLocaleString()} withdrawn`
                : ""
            }`}
      </span>
    );
  return { showGroups, hasProgress, summary };
}

function openItemsLabel({
  list,
  countsKnown,
  filtered,
  allItemsKnown,
  counts,
  readyCount,
  uncertainCount,
  allItems,
  blocked,
  standalone,
  hasProgress,
}: {
  list: ReturnType<typeof useNeedsTaskPage>["list"];
  countsKnown: boolean;
  filtered: boolean;
  allItemsKnown: boolean;
  counts: NeedsYouCounts;
  readyCount: number;
  uncertainCount: number;
  allItems: number;
  blocked: number;
  standalone: number;
  hasProgress: boolean;
}) {
  if (!list.countsKnown || (!countsKnown && list.error !== null))
    return list.loading ? "Reading what needs you…" : "Not read yet";
  if (
    !filtered &&
    allItemsKnown &&
    (counts.parked || readyCount || uncertainCount)
  )
    return `${plural(allItems, "item", "items")}${counts.parked ? ` · ${counts.parked} parked` : ""}`;
  const waiting = blocked + standalone;
  if (waiting === 0)
    return readyCount || uncertainCount || hasProgress
      ? "No blocked steps"
      : "Nothing needs you";
  return `${plural(waiting, "item needs", "items need")} you`;
}
