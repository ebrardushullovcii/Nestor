import type { NavigateFunction } from "react-router-dom";
import type { useAiAccountNeeds } from "../../shared/notices/use-ai-account-needs";
import { AiAccountNeedItem } from "../task/ai-account-need";
import { SiteProfileStepsNotice } from "../profile-answers/site-profile-steps";
import { UncertainSendsCard } from "../sends/uncertain-sends-card";
import type {
  useAnsweredQueues,
  useApplicationNeeds,
} from "../use-application-needs";
import type { useNeedsTaskPage } from "../task/use-needs-task-page";

export function NeedsListNotices({
  queues,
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
  queues: ReturnType<typeof useAnsweredQueues>;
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
