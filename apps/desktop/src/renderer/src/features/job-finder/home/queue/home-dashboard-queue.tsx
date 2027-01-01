import type { HomeSummary } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { Disclosure } from "@renderer/components/ui/disclosure";
import { cn } from "@renderer/lib/cn";
import { plural } from "../../lists";

import type { NextStep } from "./home-next-step";
import { PANEL, PANEL_SUBTITLE, PANEL_TITLE } from "../home-panel";

import { WarningDot } from "../home-warning-dot";
import {
  CircleAlert,
  CircleHelp,
  Clock,
  Compass,
  FileCheck,
  FileText,
  Globe,
  Inbox,
  LogIn,
  MessageCircleQuestion,
  Search,
  Send,
  ShieldCheck,
  Sparkles,
  UserRound,
  type LucideIcon,
} from "lucide-react";

/** The order the steps are worth doing in; the rest keep their own order. */
const STEP_ORDER = [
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

/** This many smaller steps show in place; more than that fold. */
const SMALLER_SHOWN = 3;
/** With nothing holding the applications up, the list shows this many. */
const STEPS_SHOWN = 5;

const COUNT_WORDS = [
  "One",
  "Two",
  "Three",
  "Four",
  "Five",
  "Six",
  "Seven",
  "Eight",
  "Nine",
];

/** What waits in Needs you: it holds an application or a search up. */
function holdsUp(step: NextStep) {
  return (
    step.id.startsWith("needs-you-") ||
    step.id === "unconfirmed" ||
    step.id === "ai-account"
  );
}

function orderSteps(steps: readonly NextStep[]) {
  const priority = (step: NextStep) => {
    const index = STEP_ORDER.indexOf(step.id);
    return index < 0 ? STEP_ORDER.length : index;
  };
  const queue = [...steps].sort((a, b) => priority(a) - priority(b));
  const holding = queue.filter(holdsUp);
  const smaller = queue.filter((step) => !holdsUp(step));
  if (holding.length === 0)
    return {
      holding: 0,
      shown: smaller.slice(0, STEPS_SHOWN),
      folded: smaller.slice(STEPS_SHOWN),
    };
  return smaller.length > SMALLER_SHOWN
    ? { holding: holding.length, shown: holding, folded: smaller }
    : {
        holding: holding.length,
        shown: [...holding, ...smaller],
        folded: [],
      };
}

function queueSubtitle(holding: number, summary: HomeSummary, steps: number) {
  if (holding > 0)
    return `${COUNT_WORDS[holding - 1] ?? holding.toLocaleString()} ${
      holding === 1 ? "thing is" : "things are"
    } holding up your applications.`;
  if (steps > 0) return "Nothing is holding up your applications.";
  return summary.resumes.writing > 0
    ? `Nothing is waiting on you. ${plural(summary.resumes.writing, "resume")} being written.`
    : "Nothing is waiting on you.";
}

export function HomeDashboardQueue({
  summary,
  steps,
  navigate,
}: {
  summary: HomeSummary;
  steps: NextStep[];
  navigate: (to: string) => void;
}) {
  const { holding, shown, folded } = orderSteps(steps);
  return (
    <section aria-labelledby="home-next" className={PANEL}>
      <h2 className={PANEL_TITLE} id="home-next">
        What to do next
      </h2>
      <p className={cn(PANEL_SUBTITLE, "mt-1")}>
        {queueSubtitle(holding, summary, steps.length)}
      </p>
      {shown.length > 0 ? (
        <ul className="mt-3 grid min-w-0">
          {shown.map((step, index) => (
            <HomeQueueRow
              first={index === 0}
              key={step.id}
              navigate={navigate}
              step={step}
            />
          ))}
        </ul>
      ) : null}
      {folded.length > 0 ? (
        <Disclosure
          className="border-t border-(--surface-panel-border) pt-2"
          contentClassName="pt-0"
          summary={`${folded.length.toLocaleString()} smaller ${
            folded.length === 1 ? "thing" : "things"
          } worth a look`}
          summaryClassName="-ml-2"
        >
          <ul className="grid min-w-0">
            {folded.map((step) => (
              <HomeQueueRow
                first={false}
                key={step.id}
                navigate={navigate}
                step={step}
              />
            ))}
          </ul>
        </Disclosure>
      ) : null}
    </section>
  );
}

function HomeQueueRow({
  step,
  first,
  navigate,
}: {
  step: NextStep;
  first: boolean;
  navigate: (to: string) => void;
}) {
  return (
    <li
      // The text and its action share line one and wrap apart before they
      // ever touch; category links take their own full-width line under
      // both, so no button overlaps another at any width (K2, S1).
      className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-2 border-t border-(--surface-panel-border) py-3 first:border-t-0"
      data-count={step.count}
      data-home-step-id={step.id}
    >
      <div className="flex min-w-0 flex-1 basis-56 items-center gap-3">
        <HomeStepIcon id={step.id} />
        <div className="min-w-0">
          <p className="break-words text-(length:--text-item) font-medium text-(--text-headline)">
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
          {step.detail ? (
            <p className="break-words text-(length:--text-small) leading-5 text-foreground-soft">
              {step.detail}
            </p>
          ) : null}
        </div>
      </div>
      {step.links && step.links.length > 0 ? (
        <div className="order-last flex w-full min-w-0 flex-wrap items-center gap-2 pl-7">
          {step.links.map((link) => (
            <Button
              className="max-w-full min-w-0"
              key={link.to}
              onClick={() => navigate(link.to)}
              size="compact"
              title={link.label}
              variant="soft"
            >
              <span className="truncate">{link.label}</span>
            </Button>
          ))}
        </div>
      ) : null}
      <Button
        className="ml-auto min-w-21 shrink-0"
        onClick={() => navigate(step.to)}
        size="compact"
        variant={first ? "primary" : "soft"}
      >
        {step.action}
      </Button>
    </li>
  );
}

const STEP_ICONS: Record<string, LucideIcon> = {
  "ai-account": Sparkles,
  setup: UserRound,
  "needs-you-questions": MessageCircleQuestion,
  "needs-you-sign-ins": LogIn,
  "signed-out-boards": LogIn,
  "needs-you-site-profiles": Globe,
  "needs-you-checks": ShieldCheck,
  "needs-you-application-handoffs": Globe,
  "needs-you-ready": Send,
  "shortlisted-needs-approval": FileCheck,
  "reply-matches": Inbox,
  "follow-ups": Clock,
  unconfirmed: CircleHelp,
  quiet: Clock,
  apply: Send,
  triage: Compass,
  "search-paused": Search,
  "search-stopped": Search,
  "fit-pending": Search,
  review: FileText,
};

/** What kind of step it is, at a glance; the words say it too. */
function HomeStepIcon({ id }: { id: string }) {
  const Icon =
    STEP_ICONS[id] ?? (id.includes("failed") ? CircleAlert : FileText);
  return <Icon aria-hidden className="size-4 shrink-0 text-foreground-soft" />;
}
