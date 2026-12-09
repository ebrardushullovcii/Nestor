import { useNavigate } from "react-router-dom";
import { Button } from "@renderer/components/ui/button";
import { SegmentedControl } from "@renderer/components/ui/segmented-control";
import { LockedScreenLayout } from "@renderer/features/job-finder/components/locked-screen-layout";
import { PageHeader } from "@renderer/features/job-finder/components/page-header";
import { AiAccountNeedItem } from "./ai-account-need";
import { TriageWorkbench } from "./triage-workbench";
import { useAiAccountNeeds } from "./use-ai-account-needs";
import { useTriage } from "./use-triage";

export type NeedsYouView = "workbench" | "list";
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
  onView: (view: NeedsYouView) => void;
}) {
  const { triage, setTriage, error, refresh } = useTriage();
  const accountNeeds = useAiAccountNeeds();
  const navigate = useNavigate();
  const total = triage ? triage.total + accountNeeds.length : null;
  return (
    <LockedScreenLayout
      topContent={
        <div className="grid gap-3 pb-4">
          <PageHeader
            actions={<SavedAnswersLink />}
            description="Answer once. Finish the steps only you can do."
            title="Needs you"
          />
          <SegmentedControl
            className="self-start"
            label="Needs you view"
            onValueChange={props.onView}
            options={[
              { value: "workbench", label: "Workbench" },
              {
                value: "list",
                label: total === null ? "All items" : `All items ${total}`,
              },
            ]}
            value="workbench"
            variant="tabs"
          />
        </div>
      }
    >
      <div className="mx-auto grid w-full max-w-3xl">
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
        ) : (
          <TriageWorkbench
            notices={
              accountNeeds.length ? (
                <div className="grid gap-3">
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
