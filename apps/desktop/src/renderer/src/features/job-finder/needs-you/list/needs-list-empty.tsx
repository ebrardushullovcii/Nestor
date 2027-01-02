import type { ApplicationRow, NeedsYouKind } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import type { Dispatch, SetStateAction } from "react";
import type { NavigateFunction } from "react-router-dom";
import type { ListSelection } from "../../lists";
import { NO_SELECTION } from "../../lists";
import { ListEmpty } from "../../lists/status/list-empty";
import type { useAiAccountNeeds } from "../../shared/notices/use-ai-account-needs";
import type { useEmployerAnswers } from "../profile-answers/employer-answers";
import { KIND_FILTER_LABEL } from "./rows/needs-list-items";

export function NeedsListEmpty({
  text,
  setText,
  employer,
  kind,
  tab,
  setEmployerFilter,
  hasProgress,
  readyCount,
  readyLabel,
  selectReady,
  visibleReadyRows,
  openReady,
  navigateTo,
  accountNeeds,
  siteSteps,
  uncertainCount,
  standalone,
  setCreating,
  setEditing,
  setSelection,
  employerAnswers,
}: {
  text: string;
  setText: Dispatch<SetStateAction<string>>;
  employer: string;
  kind: NeedsYouKind | null;
  tab: "tasks" | "saved";
  setEmployerFilter: (nextEmployer: string) => void;
  hasProgress: boolean;
  readyCount: number;
  readyLabel: string;
  selectReady: (id: number) => void;
  visibleReadyRows: ApplicationRow[];
  openReady: (id: number) => Promise<void>;
  navigateTo: NavigateFunction;
  accountNeeds: ReturnType<typeof useAiAccountNeeds>;
  siteSteps: {
    kind: "sign_in" | "details";
    label: string;
    siteId: number;
    instruction: string;
    reportedAt: string;
  }[];
  uncertainCount: number;
  standalone: number;
  setCreating: Dispatch<SetStateAction<boolean>>;
  setEditing: Dispatch<SetStateAction<boolean>>;
  setSelection: Dispatch<SetStateAction<ListSelection>>;
  employerAnswers: ReturnType<typeof useEmployerAnswers>;
}) {
  return text ? (
    <ListEmpty
      action={{ label: "Clear filter", onClick: () => setText("") }}
      title={`Nothing matches “${text.trim()}”`}
    />
  ) : kind && tab === "tasks" ? (
    // The line above the list says what it is narrowed to and undoes it.
    <ListEmpty title={`No ${KIND_FILTER_LABEL[kind].toLowerCase()} waiting`} />
  ) : employer && tab === "tasks" ? (
    <ListEmpty
      action={{
        label: "Show all employers",
        onClick: () => setEmployerFilter(""),
      }}
      detail={`No unresolved Needs you items remain for ${employer}.`}
      title={
        hasProgress
          ? `No more questions or site steps for ${employer}`
          : `All caught up for ${employer}`
      }
    />
  ) : tab === "tasks" && readyCount > 0 ? (
    <div className="grid justify-items-start gap-3" data-needs-ready-summary>
      <p>
        {!hasProgress && "Nothing is blocked. "}
        {readyCount === 1
          ? "1 application is"
          : `${readyLabel} applications are`}{" "}
        filled in and waiting for your Send, listed below.
      </p>
      <Button
        onClick={() => {
          selectReady(visibleReadyRows[0]!.id);
          void openReady(visibleReadyRows[0]!.id);
        }}
        size="sm"
      >
        Review and send
      </Button>
    </div>
  ) : tab === "tasks" && hasProgress ? (
    <ListEmpty
      action={{
        label: "See applications",
        onClick: () => void navigateTo("/job-finder/applications"),
      }}
      title="No more questions or site steps"
      detail="See the applications above for the next step on each form."
    />
  ) : tab === "tasks" ? (
    <ListEmpty
      action={{
        label: "See applications",
        onClick: () => void navigateTo("/job-finder/applications"),
      }}
      detail={describeWaitingAbove({
        aiAccount: accountNeeds.length > 0,
        siteSetup: siteSteps.length > 0,
        uncertain: uncertainCount > 0,
      })}
      title={
        standalone > 0 || uncertainCount > 0
          ? "Nothing else needs you"
          : "You're all caught up"
      }
    />
  ) : (
    <ListEmpty
      action={{
        label: "Add answer",
        onClick: () => {
          setCreating(true);
          setEditing(false);
          setSelection(NO_SELECTION);
        },
      }}
      detail={
        employerAnswers.rows?.length
          ? "Answers kept for one employer are below. Answers you save for any employer fill the same question on later forms."
          : "Answers you save fill the same question on later forms. Save one from a question, or add one now."
      }
      title={
        employerAnswers.rows?.length
          ? "No answers saved for any employer"
          : "No saved answers yet"
      }
    />
  );
}

/**
 * Needs you opens on the workbench. A link to one kind or employer, an
 * Assistant view, or `?view=list` opens the full list of items.
 */
/** The empty list's note on what still waits above it, in plain words. */
function describeWaitingAbove(above: {
  aiAccount: boolean;
  siteSetup: boolean;
  uncertain: boolean;
}): string {
  const later =
    "Questions from forms and site sign-ins also wait here when they come up.";
  if (above.uncertain && !above.aiAccount && !above.siteSetup)
    return `Check the uncertain sends above. ${later}`;
  const parts = [
    above.aiAccount ? "your AI account" : null,
    above.siteSetup ? "job site setup" : null,
    above.uncertain ? "uncertain sends" : null,
  ].filter((part): part is string => part !== null);
  if (!parts.length)
    return "When a form asks something your profile cannot answer, or a site needs you to sign in, it waits here. Applications keep running meanwhile.";
  const listed =
    parts.length === 1
      ? parts[0]!
      : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)!}`;
  return `${listed.charAt(0).toUpperCase()}${listed.slice(1)}, above, ${parts.length > 1 ? "are the only things" : "is the only thing"} waiting on you. ${later}`;
}
