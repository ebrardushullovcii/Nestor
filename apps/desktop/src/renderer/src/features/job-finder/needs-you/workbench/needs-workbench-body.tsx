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

const SKELETON_CARD =
  "grid min-w-0 gap-4 surface-panel-shell rounded-(--radius-panel) border border-(--surface-panel-border) p-5";

/**
 * The workbench while its first read runs (every visit, 50-60 ms with a few
 * hundred items): its tool row, a group heading and two question cards, laid
 * out where the loaded ones land and painted on the first frame, so the page
 * never shows its header over an empty body.
 */
function WorkbenchSkeleton() {
  const bar = (className: string) => (
    <span className={`skeleton block ${className}`} />
  );
  return (
    <div aria-busy="true" data-needs-workbench-skeleton>
      <p className="sr-only" role="status">
        Loading what needs you…
      </p>
      <div aria-hidden="true" className="grid gap-6 pb-16">
        <div className="flex items-center gap-2 border-b border-(--surface-panel-border) py-3">
          {bar("h-3 w-12")}
          {bar("h-7 w-28")}
          {bar("ml-auto h-8 w-36")}
        </div>
        <div className="grid gap-4">
          <div className="grid gap-1.5">
            {bar("h-4 w-32")}
            {bar("h-3 w-3/5")}
          </div>
          {[0, 1].map((card) => (
            <div className={SKELETON_CARD} key={card}>
              <div className="grid gap-2">
                {bar("h-4 w-1/2")}
                {bar("h-5 w-44")}
              </div>
              <div className="flex gap-2">
                {bar("h-8 flex-1")}
                {bar("h-8 w-28")}
              </div>
              {bar("h-3 w-40")}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
