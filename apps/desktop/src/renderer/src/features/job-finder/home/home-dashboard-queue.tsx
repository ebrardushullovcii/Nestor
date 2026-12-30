import { type HomeSummary } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { Disclosure } from "@renderer/components/ui/disclosure";
import { ArrowRight } from "lucide-react";
import { plural } from "../lists";

import type { NextStep } from "./home-next-step";
import { PANEL } from "./home-panel";
import { WarningDot } from "./home-warning-dot";

export function HomeDashboardQueue({
  summary,
  steps,
  needsYouBadge,
  navigate,
}: {
  summary: HomeSummary;
  steps: NextStep[];
  needsYouBadge: number;
  navigate: (to: string) => void;
}) {
  const order = [
    "ai-account",
    "setup",
    "needs-you-questions",
    "needs-you-sign-ins",
    "signed-out-boards",
    "needs-you-site-profiles",
    "needs-you-checks",
    "needs-you-application-handoffs",
    "needs-you-ready",
    "shortlisted-needs-approval",
    "reply-matches",
    "follow-ups",
    "unconfirmed",
    "quiet",
  ];
  const priority = (step: NextStep) => {
    const index = order.indexOf(step.id);
    return index < 0 ? order.length : index;
  };
  const queue = [...steps].sort((a, b) => priority(a) - priority(b));
  // Keep genuine Needs you workbench items first and separate
  // advisory/other next actions below so the Needs you count
  // matches the header badge and never contradicts the rows listed.
  type QueueStep = (typeof queue)[number];
  const isNeedsYouStep = (step: QueueStep) =>
    step.id.startsWith("needs-you-") ||
    step.id === "unconfirmed" ||
    step.id === "ai-account";
  const needsYouSteps = queue.filter(isNeedsYouStep);
  const otherSteps = queue.filter((step) => !isNeedsYouStep(step));
  const orderedQueue = [...needsYouSteps, ...otherSteps];
  // The applications behind those items: the three lanes that wait
  // in Needs you, each counted once.
  const needsYouApplications =
    summary.applications.lanes.needs_you +
    summary.applications.lanes.ready +
    summary.applications.lanes.unconfirmed;
  const subtitleParts = [
    needsYouBadge > 0
      ? needsYouApplications > needsYouBadge
        ? `${plural(needsYouBadge, "item")} in Needs you (across ${plural(needsYouApplications, "application")})`
        : `${plural(needsYouBadge, "item")} in Needs you`
      : null,
    otherSteps.length > 0
      ? needsYouBadge > 0
        ? `${otherSteps.length.toLocaleString()} other ${otherSteps.length === 1 ? "step" : "steps"}`
        : plural(otherSteps.length, "action")
      : null,
  ].filter(Boolean);

  const renderStepRow = (step: QueueStep, index: number) => (
    <HomeQueueRow key={step.id} step={step} index={index} navigate={navigate} />
  );
  return (
    <section aria-labelledby="home-next" className={PANEL}>
      <h2
        className="mb-2 flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-sm font-semibold text-(--text-headline)"
        id="home-next"
      >
        Next up
        {subtitleParts.length > 0 ? (
          <span
            className="text-xs font-normal tabular-nums text-foreground-soft"
            title="Needs you count matches the Needs you button; other actions are listed below."
          >
            {subtitleParts.join(" · ")}
          </span>
        ) : null}
      </h2>
      {orderedQueue.length === 0 ? (
        <p className="py-2 text-sm text-foreground-soft">
          Nothing is waiting on you.
          {summary.resumes.writing > 0
            ? ` ${plural(summary.resumes.writing, "resume")} being written.`
            : ""}
        </p>
      ) : needsYouSteps.length > 0 && otherSteps.length > 0 ? (
        <div className="grid min-w-0">
          <ul className="grid min-w-0">
            {needsYouSteps.map((step, index) => renderStepRow(step, index))}
          </ul>
          {otherSteps.length > 3 ? (
            <div className="mt-2 border-t border-(--surface-panel-border) pt-2">
              <Disclosure
                summary={`Also worth checking (${otherSteps.length.toLocaleString()})`}
              >
                <ul className="grid min-w-0">
                  {otherSteps.map((step, index) =>
                    renderStepRow(step, needsYouSteps.length + index),
                  )}
                </ul>
              </Disclosure>
            </div>
          ) : (
            <>
              <p className="mt-2 border-t border-(--surface-panel-border) pt-2.5 pb-0.5 text-xs font-medium text-foreground-muted">
                Also worth checking
              </p>
              <ul className="grid min-w-0">
                {otherSteps.map((step, index) =>
                  renderStepRow(step, needsYouSteps.length + index),
                )}
              </ul>
            </>
          )}
        </div>
      ) : (
        <ul className="grid min-w-0">
          {orderedQueue.map((step, index) => renderStepRow(step, index))}
        </ul>
      )}
    </section>
  );
}

function HomeQueueRow({
  step,
  index,
  navigate,
}: {
  step: NextStep;
  index: number;
  navigate: (to: string) => void;
}) {
  return (
    <li
      // The text and its action share line one and wrap apart
      // before they ever touch; category links take their own
      // full-width line under both, so no button overlaps
      // another at any width (K2, S1).
      className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-2 border-t border-(--surface-panel-border) py-2.5 first:border-t-0"
      data-count={step.count}
      data-home-step-id={step.id}
    >
      <div className="min-w-0 flex-1 basis-56">
        <p className="break-words text-sm font-medium text-(--text-headline)">
          {step.text}
          {/* Their times have passed, often hours or days ago:
                          "Due", never "Due now". */}
          {step.id === "follow-ups" ? (
            <span className="ml-2 inline-flex items-center gap-1.5 whitespace-nowrap text-xs font-semibold text-foreground">
              <WarningDot />
              Due
            </span>
          ) : null}
        </p>
        {step.detail &&
        !step.id.startsWith("needs-you-") &&
        step.id !== "shortlisted-needs-approval" ? (
          <p className="mt-0.5 break-words text-xs text-foreground-soft">
            {step.detail}
          </p>
        ) : null}
      </div>
      {step.links && step.links.length > 0 ? (
        <div className="order-last flex w-full min-w-0 flex-wrap items-center gap-2">
          {step.links.map((link) => (
            <Button
              className="max-w-full min-w-0"
              key={link.to}
              onClick={() => navigate(link.to)}
              size="compact"
              title={link.label}
              variant="outline"
            >
              <span className="truncate">{link.label}</span>
            </Button>
          ))}
        </div>
      ) : null}
      <Button
        className="ml-auto shrink-0"
        onClick={() => navigate(step.to)}
        size="compact"
        variant={index === 0 ? "primary" : "outline"}
      >
        {step.action}
        <ArrowRight aria-hidden />
      </Button>
    </li>
  );
}
