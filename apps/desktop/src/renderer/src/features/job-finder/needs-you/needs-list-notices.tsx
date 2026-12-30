import { Button } from "@renderer/components/ui/button";
import type { NavigateFunction } from "react-router-dom";
import type { useAiAccountNeeds } from "../shared/use-ai-account-needs";
import { AiAccountNeedItem } from "./ai-account-need";
import type { useAnswerProgress } from "./answer-progress";
import { AnswerProgressRows } from "./answer-progress-rows";
import type { NeedsViewProps } from "./needs-view-props";
import { SiteProfileStepsNotice } from "./site-profile-steps";
import { UncertainSendsCard } from "./uncertain-sends-card";
import type {
  useAnsweredQueues,
  useApplicationNeeds,
} from "./use-application-needs";
import type { useNeedsTaskPage } from "./use-needs-task-page";
import type { useTriage } from "./use-triage";

export function NeedsListNotices({
  showProgress,
  progressError,
  refreshAfterAnswer,
  checkingProgress,
  queues,
  progress,
  props,
  tab,
  accountNeeds,
  navigateTo,
  siteSteps,
  uncertainCount,
  showingSheet,
  searchParams,
  list,
  uncertain,
}: {
  showProgress: boolean;
  progressError: string | null;
  refreshAfterAnswer: () => Promise<void>;
  checkingProgress: boolean;
  queues: ReturnType<typeof useAnsweredQueues>;
  progress: ReturnType<typeof useAnswerProgress>;
  props: NeedsViewProps & { workbench: ReturnType<typeof useTriage> };
  tab: "tasks" | "saved";
  accountNeeds: ReturnType<typeof useAiAccountNeeds>;
  navigateTo: NavigateFunction;
  siteSteps: {
    kind: "sign_in" | "details";
    label: string;
    siteId: number;
    instruction: string;
    reportedAt: string;
  }[];
  uncertainCount: number;
  showingSheet: boolean;
  searchParams: URLSearchParams;
  list: ReturnType<typeof useNeedsTaskPage>["list"];
  uncertain: ReturnType<typeof useApplicationNeeds>;
}) {
  return (
    <>
      {showProgress && progressError ? (
        <div className="flex flex-wrap items-center gap-2 text-sm" role="alert">
          Couldn’t check application progress.{" "}
          <Button
            variant="outline"
            size="sm"
            onClick={() => void refreshAfterAnswer()}
          >
            Try again
          </Button>
        </div>
      ) : (
        showProgress &&
        (checkingProgress || queues.progress.length > 0) && (
          <AnswerProgressRows
            {...progress}
            recipients={queues.progress}
            onDismiss={() => props.followUp.dismiss(queues.progress)}
            retained={props.followUp.retained}
          />
        )
      )}
      {tab === "tasks"
        ? accountNeeds.map((need) => (
            <AiAccountNeedItem
              key={need.id}
              need={need}
              onOpenSettings={() =>
                void navigateTo("/job-finder/settings#settings-ai-behavior")
              }
            />
          ))
        : null}
      {tab === "tasks" ? <SiteProfileStepsNotice steps={siteSteps} /> : null}
      {tab === "tasks" && uncertainCount > 0 ? (
        <UncertainSendsCard
          compact={showingSheet || searchParams.has("stepId") || list.total > 0}
          onRefresh={() => void uncertain.refresh()}
          onSettled={uncertain.remove}
          rows={queues.uncertain}
          answered={queues.shown}
        />
      ) : null}
    </>
  );
}
