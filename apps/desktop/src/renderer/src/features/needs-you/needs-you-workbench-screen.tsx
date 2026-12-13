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
          <p className="py-10 text-foreground-soft" role="status">
            Loading what needs you…
          </p>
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
