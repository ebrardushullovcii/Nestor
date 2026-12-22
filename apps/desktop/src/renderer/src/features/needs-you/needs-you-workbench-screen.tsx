import { useEffect, type ReactNode } from "react";
import type { NeedsYouTriage } from "@nestor/contracts";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Button } from "@renderer/components/ui/button";
import { SegmentedControl } from "@renderer/components/ui/segmented-control";
import { CountFigure, countText } from "@renderer/features/job-lists";
import { LockedScreenLayout } from "@renderer/features/job-finder/components/locked-screen-layout";
import { PageHeader } from "@renderer/features/job-finder/components/page-header";
import { AiAccountNeedItem } from "./ai-account-need";
import { employerRows } from "./employer-review-card";
import { TriageWorkbench } from "./triage-workbench";
import { QuestionsByApplication } from "./questions-by-application";
import type { AnswerFollowUp } from "./answer-progress";
import { useAiAccountNeeds } from "./use-ai-account-needs";
import { SiteProfileStepsNotice } from "./site-profile-steps";
import {
  useNeedsYouCounts,
  useSiteProfileSteps,
} from "./use-needs-you-count";
import type { useTriage } from "./use-triage";

/**
 * The Workbench in the units it shows: its cards (an answer card covers
 * every item and application it links) and the distinct applications they
 * hold up. Parked items are neither.
 */
export function workbenchWorkload(triage: NeedsYouTriage) {
  const pageItems = triage.onPage.flatMap((group) => group.items);
  const blocked = new Set<number>();
  for (const unit of [
    ...triage.answerOnce,
    ...pageItems,
    ...triage.writeUpload,
  ])
    for (const role of unit.applications) blocked.add(role.id);
  return {
    cards:
      triage.answerOnce.length + pageItems.length + employerRows(triage).length,
    blocked: blocked.size,
    blockedIds: blocked,
  };
}

export type NeedsYouView = "workbench" | "application" | "list";
export const VIEW_HINTS = {
  workbench: "Counts cards. Answer a shared question once for several applications.",
  application: "Counts each application waiting for you once, even if it has several questions.",
  list: "Lists individual prompts, forms ready to send and unconfirmed sends, including parked items.",
};

export const PROFILE_ANSWERS_ROUTE = "/job-finder/profile?section=answers";

/**
 * Saved answers live in Profile › Answers; Needs you keeps a link. Every
 * Needs you view shows the same store-wide count on it, so the figure never
 * vanishes or jumps when the person switches views.
 */
export function SavedAnswersLink() {
  const navigate = useNavigate();
  const counts = useNeedsYouCounts();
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
      <CountFigure
        count={counts ? counts.saved + (counts.employerAnswers ?? 0) : 0}
        known={counts !== null}
        slot="needs-you:saved-link"
      />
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
  readyCount?: number | null;
  unconfirmedCount?: number | null;
  /** Distinct application IDs covered by `applicationNeeds` (ready-to-send & uncertain sends). */
  applicationIds?: readonly number[] | null;
}) {
  const { triage, setTriage, error, refresh } = props.workbench;
  const accountNeeds = useAiAccountNeeds();
  // Job site setup steps count once each and hold up no application.
  const siteSteps = useSiteProfileSteps();
  const standalone = accountNeeds.length + siteSteps.length;
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedGroup = searchParams.get("group");
  const known = triage && props.applicationCount !== null;
  useEffect(() => {
    if (!requestedGroup || !known || props.byApplication) return;
    const target = document.querySelector<HTMLElement>(
      `[data-needs-group="${CSS.escape(requestedGroup)}"]`,
    );
    if (!target) return;
    target.scrollIntoView({ behavior: "smooth", block: "start" });
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete("group");
        return next;
      },
      { replace: true },
    );
  }, [known, props.byApplication, requestedGroup, setSearchParams]);
  // All items lists every raw item, parked ones included.
  const total = known
    ? triage.total + standalone + props.applicationCount!
    : null;
  // What the Workbench shows and the badge counts: one per card.
  const work = triage ? workbenchWorkload(triage) : null;
  const actionable =
    work && known ? work.cards + standalone + props.applicationCount! : null;
  // Distinct applications across both paused-form items and application-level
  // needs (ready to send / uncertain sends), used identically in the subtitle
  // and the By application tab so the two figures always agree.
  const byApplicationKnown =
    work !== null &&
    (props.applicationIds !== undefined
      ? props.applicationIds !== null
      : props.applicationCount !== null);
  const byApplicationCount = work
    ? props.applicationIds
      ? new Set([...work.blockedIds, ...props.applicationIds]).size
      : work.blocked + (props.applicationCount ?? 0)
    : 0;
  const applicationBreakdown = (() => {
    if (!work || !byApplicationKnown || byApplicationCount <= 0) return null;
    const ready = props.readyCount ?? 0;
    const unconfirmed = props.unconfirmedCount ?? 0;
    if (byApplicationCount === work.blocked && ready === 0 && unconfirmed === 0) {
      return `holding up ${byApplicationCount.toLocaleString()} ${byApplicationCount === 1 ? "application" : "applications"}`;
    }
    const parts = [
      work.blocked > 0 ? `${work.blocked.toLocaleString()} paused` : null,
      ready > 0 ? `${ready.toLocaleString()} ready` : null,
      unconfirmed > 0 ? `${unconfirmed.toLocaleString()} to check` : null,
    ].filter(Boolean);
    const totalLabel = `${byApplicationCount.toLocaleString()} ${byApplicationCount === 1 ? "application" : "applications"}`;
    return parts.length > 1
      ? `${totalLabel} (${parts.join(", ")})`
      : `across ${totalLabel}`;
  })();
  return (
    <LockedScreenLayout
      topContent={
        <div className="grid w-full min-w-0 max-w-6xl gap-2 pb-3">
          <PageHeader
            actions={<SavedAnswersLink />}
            description={
              triage && work && actionable !== null && actionable > 0
                ? [
                    `${actionable.toLocaleString()} waiting for you`,
                    applicationBreakdown,
                    triage.parked.length
                      ? `${triage.parked.length.toLocaleString()} parked for later`
                      : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")
                : triage?.parked.length
                  ? `Nothing waiting for you · ${triage.parked.length.toLocaleString()} parked for later`
                  : "Answer questions, finish browser steps and review applications."
            }
            title="Needs you"
          />
          <SegmentedControl
            className="self-start"
            label="Needs you view"
            onValueChange={props.onView}
            options={[
              {
                value: "workbench",
                label: (
                  <span className="flex items-center gap-1.5">
                    Workbench
                    <CountFigure
                      count={actionable ?? 0}
                      known={Boolean(known && actionable !== null)}
                      slot="needs-you:workbench"
                    />
                  </span>
                ),
                title: VIEW_HINTS.workbench,
                ariaLabel: `Workbench ${countText(actionable ?? 0, Boolean(known && actionable !== null))}`,
              },
              {
                value: "application",
                label: (
                  <span className="flex items-center gap-1.5">
                    By application
                    <CountFigure
                      count={byApplicationCount}
                      known={byApplicationKnown}
                      slot="needs-you:application"
                    />
                  </span>
                ),
                title: VIEW_HINTS.application,
                ariaLabel: `By application ${countText(byApplicationCount, byApplicationKnown)}`,
              },
              {
                value: "list",
                label: (
                  <span className="flex items-center gap-1.5">
                    All items
                    <CountFigure
                      count={total ?? 0}
                      known={Boolean(known && total !== null)}
                      slot="needs-you:tasks"
                    />
                  </span>
                ),
                title: VIEW_HINTS.list,
                ariaLabel: `All items ${countText(total ?? 0, Boolean(known && total !== null))}`,
              },
            ]}
            value={props.byApplication ? "application" : "workbench"}
            variant="tabs"
          />
        </div>
      }
    >
      {/* Left-aligned with the page title and as wide as the pane allows
          (capped for very wide windows), so notes read in long lines
          instead of a narrow centred column. */}
      <div className="grid w-full min-w-0 max-w-6xl">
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
    </LockedScreenLayout>
  );
}
