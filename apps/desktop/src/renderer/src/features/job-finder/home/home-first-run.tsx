import {
  type HomeSummary,
  type JobSearchStatus,
  type ProfileSetupStatus,
} from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { cn } from "@renderer/lib/cn";
import { ArrowRight, ChartColumn, Check } from "lucide-react";
import { plural } from "../lists";
import { AiConnectionStatus } from "../shared/notices/ai-connection-status";
import { JOB_FINDER_SETTINGS_AI_HREF } from "../shared/navigation/job-finder-route-hrefs";
import { pausedSearch, stoppedSearch } from "../shared/notices/paused-search";
import type { NextStep } from "./queue/home-next-step";
import { PANEL } from "./home-panel";
import { UpcomingHeader } from "./queue/home-upcoming";
import { WarningDot } from "./home-warning-dot";

/** The path to a first application, in order, with where the person is on it. */
function firstRunPath(
  summary: HomeSummary,
  setupStatus: ProfileSetupStatus | null,
  searchStatus:
    | (Pick<JobSearchStatus, "search" | "parked"> &
        Partial<Pick<JobSearchStatus, "progress">>)
    | null = null,
): {
  id: string;
  text: string;
  detail: string;
  done: boolean;
  warning?: boolean;
}[] {
  const paused = pausedSearch(searchStatus);
  const searching = searchStatus?.search?.state === "running";
  const stopped = paused ? null : stoppedSearch(searchStatus);
  const searched =
    summary.jobs.found +
      summary.jobs.hidden +
      summary.jobs.shortlisted +
      summary.jobs.resume +
      summary.jobs.applied >
    0;
  const shortlisted =
    summary.jobs.shortlisted + summary.jobs.resume + summary.jobs.applied > 0;
  return [
    {
      id: "profile",
      text: "Set up your profile",
      detail: "From your resume, in five short steps.",
      done: setupStatus === null || setupStatus === "completed",
    },
    {
      id: "search",
      text: "Search your job sites",
      // The search line says a running, paused, or stopped search.
      detail: paused
        ? `Paused: ${paused.reason}.`
        : searching
          ? "Searching now. Every job found is checked for fit."
          : stopped
            ? stopped.sourcesFailed > 0
              ? `Stopped with ${plural(stopped.sourcesFailed, "failed site")} and ${plural(stopped.unfinished, "site")} left to search. Open Find jobs to retry.`
              : `Stopped with ${plural(stopped.unfinished, "site")} left to search. Open Find jobs to continue.`
            : "Every job found is checked for fit.",
      done: searched && !paused && !searching && !stopped,
      ...(paused || stopped ? { warning: true } : {}),
    },
    {
      id: "shortlist",
      text: "Shortlist and approve a resume",
      detail: "Each shortlisted job gets a resume written for it.",
      done: shortlisted && summary.jobs.resume + summary.jobs.applied > 0,
    },
    {
      id: "apply",
      text: "Apply",
      // Fill in for me is the default; Send for me is a Settings choice.
      detail:
        "Apply fills in the form, and sends it only if you let it in Settings.",
      done: false,
    },
  ];
}

/**
 * Home before anything was sent: no dashboard of zeros. The one next step
 * leads, large, with the path to a first application beneath it and where
 * the person is on it; the numbers and charts arrive with the first
 * application.
 */
export function FirstRunHome(props: {
  hasAiAccountNeed: boolean;
  steps: NextStep[];
  summary: HomeSummary;
  searchStatus: Pick<JobSearchStatus, "search" | "parked"> | null;
  setupStatus: ProfileSetupStatus | null;
  navigate: (to: string) => void;
}) {
  const next = props.steps[0] ?? null;
  const later = props.steps.slice(1);
  const path = firstRunPath(
    props.summary,
    props.setupStatus,
    props.searchStatus,
  );
  const current = path.findIndex((step) => !step.done);
  // The next step is the path's current one ("Set up your profile" in Next
  // up and again as step 1): say it once, in the path, with its action.
  const nextInPath =
    next !== null && current >= 0 && path[current]?.text === next.text;
  return (
    // The same frame as the Home it grows into: the path where Next up
    // will be, Coming up beside it, and the week's four numbers under them,
    // waiting ("–") for the first application. The first screen reads as
    // one composed page, not one card in a corner.
    // Container queries, not viewport ones: the Assistant drawer narrows
    // <main> at the same window width.
    <div className="@container/firstrun grid min-w-0 gap-4" data-home-first-run>
      {props.hasAiAccountNeed ? null : (
        <AiConnectionStatus
          onOpenSettings={() => props.navigate(JOB_FINDER_SETTINGS_AI_HREF)}
          surface="home"
        />
      )}
      <div className="grid min-w-0 items-start gap-4 @4xl/firstrun:grid-cols-[minmax(0,3fr)_minmax(18rem,2fr)]">
        <div className="grid min-w-0 gap-4">
          <FirstRunNextStep
            next={next}
            later={later}
            nextInPath={nextInPath}
            navigate={props.navigate}
          />
          <section aria-labelledby="home-path" className={PANEL}>
            <h2
              className="mb-3 text-sm font-semibold text-(--text-headline)"
              id="home-path"
            >
              Your first application
            </h2>
            <ol className="grid gap-3">
              {path.map((step, index) => (
                <li
                  aria-current={index === current ? "step" : undefined}
                  className="flex min-w-0 items-start gap-3"
                  data-home-path-step={
                    step.done ? "done" : index === current ? "current" : "later"
                  }
                  key={step.id}
                >
                  <span
                    aria-hidden="true"
                    className={cn(
                      "mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-full border text-xs tabular-nums",
                      step.done
                        ? "border-transparent bg-primary-fill text-primary-fill-foreground"
                        : index === current
                          ? "border-primary text-primary"
                          : "border-(--surface-panel-border) text-foreground-muted",
                    )}
                  >
                    {step.done ? <Check className="size-3" /> : index + 1}
                  </span>
                  <span className="grid min-w-0">
                    <span
                      className={cn(
                        "text-sm",
                        index === current
                          ? "font-medium text-(--text-headline)"
                          : "text-foreground-soft",
                      )}
                    >
                      {step.text}
                      <span className="sr-only">
                        {step.done
                          ? " (done)"
                          : index === current
                            ? " (next)"
                            : ""}
                      </span>
                    </span>
                    <span
                      className={cn(
                        "text-xs",
                        step.warning
                          ? "flex items-start gap-1.5 text-foreground"
                          : "text-foreground-soft",
                      )}
                    >
                      {step.warning ? <WarningDot /> : null}
                      <span className="min-w-0">{step.detail}</span>
                    </span>
                  </span>
                  {nextInPath && index === current && next ? (
                    <Button
                      className="ml-auto shrink-0 self-center"
                      onClick={() => props.navigate(next.to)}
                    >
                      {next.action}
                      <ArrowRight aria-hidden />
                    </Button>
                  ) : null}
                </li>
              ))}
            </ol>
          </section>
        </div>
        <section aria-labelledby="home-upcoming" className={PANEL}>
          <UpcomingHeader />
          <p className="py-2 text-sm text-foreground-soft">
            Interviews, assessments and reminders show here once you apply.
          </p>
        </section>
      </div>
      {/* One calm line instead of four empty "–" tiles and a note saying
          they are empty: the numbers arrive with the first application. */}
      <section
        aria-label="Your numbers"
        className={cn(
          PANEL,
          "flex min-w-0 items-start gap-3 text-sm text-foreground-soft",
        )}
      >
        <ChartColumn aria-hidden className="mt-0.5 size-4 shrink-0" />
        <p className="min-w-0">
          After your first application, this shows what you sent this week, how
          many employers answered, and your assessments, interviews and offers.
        </p>
      </section>
    </div>
  );
}

function FirstRunNextStep({
  next,
  later,
  nextInPath,
  navigate,
}: {
  next: NextStep | null;
  later: NextStep[];
  nextInPath: boolean;
  navigate: (to: string) => void;
}) {
  return nextInPath && later.length === 0 ? null : (
    <section aria-labelledby="home-next" className={cn(PANEL, "p-6")}>
      <h2 className="text-xs font-medium text-foreground-soft" id="home-next">
        {nextInPath ? "Also waiting" : "What to do next"}
      </h2>
      {nextInPath ? null : next ? (
        <div
          className="mt-2 flex min-w-0 flex-wrap items-end justify-between gap-4"
          data-count={next.count}
          data-home-step-id={next.id}
        >
          <div className="grid min-w-0 gap-1">
            <p className="font-display text-(length:--text-heading-2) font-semibold text-(--text-headline)">
              {next.text}
            </p>
            {next.detail ? (
              <p className="text-sm text-foreground-soft">{next.detail}</p>
            ) : null}
            {next.links && next.links.length > 0 ? (
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {next.links.map((link) => (
                  <Button
                    key={link.to}
                    onClick={() => navigate(link.to)}
                    size="compact"
                    variant="soft"
                  >
                    {link.label}
                  </Button>
                ))}
              </div>
            ) : null}
          </div>
          <Button onClick={() => navigate(next.to)}>
            {next.action}
            <ArrowRight aria-hidden />
          </Button>
        </div>
      ) : (
        <p className="mt-2 text-sm text-foreground-soft">
          Nothing is waiting on you.
        </p>
      )}
      {later.length > 0 ? (
        <ul className="mt-4 grid border-t border-(--surface-panel-border) pt-2">
          {later.map((step) => (
            <li
              className="flex min-w-0 items-center justify-between gap-3 py-2"
              data-count={step.count}
              data-home-step-id={step.id}
              key={step.id}
            >
              <div className="min-w-0">
                <p className="text-sm text-(--text-headline)">{step.text}</p>
                {step.detail ? (
                  <p className="mt-0.5 text-xs text-foreground-soft">
                    {step.detail}
                  </p>
                ) : null}
                {step.links && step.links.length > 0 ? (
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {step.links.map((link) => (
                      <Button
                        key={link.to}
                        onClick={() => navigate(link.to)}
                        size="compact"
                        variant="soft"
                      >
                        {link.label}
                      </Button>
                    ))}
                  </div>
                ) : null}
              </div>
              <Button
                onClick={() => navigate(step.to)}
                size="compact"
                variant="soft"
              >
                {step.action}
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
