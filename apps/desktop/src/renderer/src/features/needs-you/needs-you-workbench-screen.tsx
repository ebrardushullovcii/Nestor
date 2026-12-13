import type { ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { Button } from "@renderer/components/ui/button";
import { SegmentedControl } from "@renderer/components/ui/segmented-control";
import { LockedScreenLayout } from "@renderer/features/job-finder/components/locked-screen-layout";
import { PageHeader } from "@renderer/features/job-finder/components/page-header";
import { AiAccountNeedItem } from "./ai-account-need";
import { TriageWorkbench } from "./triage-workbench";
import { QuestionsByApplication } from "./questions-by-application";
import type { AnswerFollowUp } from "./answer-progress";
import { useAiAccountNeeds } from "./use-ai-account-needs";
import type { useTriage } from "./use-triage";

export type NeedsYouView = "workbench" | "application" | "list";
export const PROFILE_ANSWERS_ROUTE = "/job-finder/profile?section=answers";

/** Saved answers live in Profile › Answers; Needs you keeps a link. */
export function SavedAnswersLink(props: { count?: number | undefined }) {
  const navigate = useNavigate();
  return (
    <Button
      onClick={() =>
        // Answers need no finished setup: open the tab, not the setup steps.
        void navigate(PROFILE_ANSWERS_ROUTE, {
          state: { forceFullProfile: true },
        })
      }
      size="sm"
      variant="outline"
    >
      Saved answers
      {props.count !== undefined ? ` ${props.count.toLocaleString()}` : ""}
    </Button>
  );
}

const SKELETON_CARD =
  "grid min-w-0 gap-4 rounded-(--radius-panel) border border-(--surface-panel-border) p-5";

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

/** The workbench (default) and the full list of items. */
export function NeedsYouWorkbenchScreen(props: {
  workbench: ReturnType<typeof useTriage>;
  byApplication: boolean;
  followUp: AnswerFollowUp;
  onView: (view: NeedsYouView) => void;
  applicationNeeds?: ReactNode;
  applicationCount: number | null;
}) {
  const { triage, setTriage, error, refresh } = props.workbench;
  const accountNeeds = useAiAccountNeeds();
  const navigate = useNavigate();
  const total =
    triage && props.applicationCount !== null
      ? triage.total + accountNeeds.length + props.applicationCount
      : null;
  return (
    <LockedScreenLayout
      topContent={
        <div className="grid gap-3 pb-4">
          <PageHeader
            actions={<SavedAnswersLink />}
            description={
              triage?.parked.length && total !== null
                ? `${(total - triage.parked.length).toLocaleString()} waiting for you · ${triage.parked.length.toLocaleString()} parked for later`
                : "Answer questions, finish browser steps and review applications."
            }
            title="Needs you"
          />
          <SegmentedControl
            className="self-start"
            label="Needs you view"
            onValueChange={props.onView}
            options={[
              { value: "workbench", label: "Workbench" },
              { value: "application", label: "By application" },
              {
                value: "list",
                label: total === null ? "All items" : `All items ${total}`,
              },
            ]}
            value={props.byApplication ? "application" : "workbench"}
            variant="tabs"
          />
        </div>
      }
    >
      <div className="mx-auto grid w-full max-w-3xl">
        {!triage && !props.byApplication ? props.applicationNeeds : null}
        {error && !triage ? (
          <div className="grid justify-items-start gap-3 py-10" role="alert">
            <p>{error}</p>
            <Button onClick={() => void refresh()} variant="outline">
              Try again
            </Button>
          </div>
        ) : !triage ? (
          <WorkbenchSkeleton />
        ) : props.byApplication ? (
          <QuestionsByApplication
            triage={triage}
            refresh={refresh}
            error={error}
            followUp={props.followUp}
          />
        ) : (
          <TriageWorkbench
            followUp={props.followUp}
            notices={
              error || accountNeeds.length || props.applicationNeeds ? (
                <div className="grid gap-3">
                  {error ? (
                    <div
                      className="flex flex-wrap items-center justify-between gap-2 text-sm"
                      role="alert"
                    >
                      <span>Couldn’t refresh Needs you. {error}</span>
                      <Button
                        onClick={() => void refresh()}
                        variant="outline"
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
                        void navigate(
                          "/job-finder/settings#settings-ai-behavior",
                        )
                      }
                    />
                  ))}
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
    </LockedScreenLayout>
  );
}
