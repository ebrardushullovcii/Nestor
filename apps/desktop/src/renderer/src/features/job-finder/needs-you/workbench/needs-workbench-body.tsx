import type { NeedsYouTriage } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import type { Dispatch, SetStateAction } from "react";
import type { NavigateFunction } from "react-router-dom";
import type { useAiAccountNeeds } from "../../shared/notices/use-ai-account-needs";
import type { useSiteProfileSteps } from "../../shared/notices/use-needs-you-count";
import { AiAccountNeedItem } from "../task/ai-account-need";
import type { NeedsWorkbenchProps } from "../needs-view-props";
import { QuestionsByApplication } from "../answers/shared-answers/questions-by-application";
import { SiteProfileStepsNotice } from "../profile-answers/site-profile-steps";
import { TriageWorkbench } from "./triage-workbench";
import type { workbenchWorkload } from "./workbench-counts";
import { WorkbenchSkeleton } from "./workbench-skeleton";

export function NeedsWorkbenchBody({
  triage,
  props,
  error,
  refresh,
  work,
  standalone,
  accountNeeds,
  navigate,
  siteSteps,
  setTriage,
}: {
  triage: NeedsYouTriage | null;
  props: NeedsWorkbenchProps;
  error: string | null;
  refresh: () => Promise<void>;
  work: ReturnType<typeof workbenchWorkload> | null;
  standalone: number;
  accountNeeds: ReturnType<typeof useAiAccountNeeds>;
  navigate: NavigateFunction;
  siteSteps: ReturnType<typeof useSiteProfileSteps>;
  setTriage: Dispatch<SetStateAction<NeedsYouTriage | null>>;
}) {
  return (
    <div className="grid w-full min-w-0 max-w-6xl">
      {error && !triage && !props.byApplication ? props.applicationNeeds : null}
      {error && !triage ? (
        <div className="grid justify-items-start gap-3 py-10" role="alert">
          <p>{error}</p>
          <Button onClick={() => void refresh()} variant="soft">
            Try again
          </Button>
        </div>
      ) : !triage || props.applicationsPending ? (
        // Questions, ready forms and uncertain sends come from separate
        // reads. Drawn as each arrived, one pushed the others down.
        <WorkbenchSkeleton />
      ) : props.byApplication ? (
        <div className="grid min-w-0 gap-4">
          {props.applicationNeeds}
          {work && work.blocked === 0 && props.applicationNeeds ? null : (
            <QuestionsByApplication
              triage={triage}
              refresh={refresh}
              error={error}
              followUp={props.followUp}
            />
          )}
        </div>
      ) : (
        <TriageWorkbench
          followUp={props.followUp}
          notices={
            error || standalone || props.applicationNeeds ? (
              <div className="grid gap-3">
                {error ? (
                  <div
                    className="flex flex-wrap items-center justify-between gap-2 text-sm"
                    role="alert"
                  >
                    <span>Couldn’t refresh Needs you. {error}</span>
                    <Button
                      onClick={() => void refresh()}
                      variant="soft"
                      size="sm"
                    >
                      Try again
                    </Button>
                  </div>
                ) : null}
                {props.applicationNeeds}
                {accountNeeds.map((need) => (
                  <AiAccountNeedItem
                    key={need.id}
                    need={need}
                    onOpenSettings={() =>
                      void navigate("/job-finder/settings#settings-ai-behavior")
                    }
                  />
                ))}
                <SiteProfileStepsNotice steps={siteSteps} />
              </div>
            ) : null
          }
          refresh={refresh}
          setTriage={(update) =>
            setTriage((value) => (value ? update(value) : value))
          }
          triage={triage}
        />
      )}
    </div>
  );
}
