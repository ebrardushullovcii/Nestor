import type { ApplicationRow } from "@nestor/contracts";
import { cn } from "@renderer/lib/cn";
import { Button } from "@renderer/components/ui/button";
import { LoadingPlaceholder } from "@renderer/components/ui/loading-placeholder";
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { savedJobHref } from "../../shared/navigation/job-finder-route-hrefs";
import { applicationNeedRoute } from "../../shared/triage-format";
import { AnswerProgressApplications } from "./answer-progress-applications";
import { AnswerProgressHeading } from "./answer-progress-heading";
import type {
  AnswerProgressProps,
  AnswerRecipient,
} from "./answer-progress-types";
import { summarizeAnswerProgress } from "./summarize-answer-progress";

export function AnswerProgressRows({
  recipients,
  rows,
  retry,
  onLeave,
  onDismiss,
  retained,
  defaultExpanded,
  inDialog = false,
}: AnswerProgressProps & {
  rows: Map<number, ApplicationRow> | null | undefined;
  retry: () => void;
  inDialog?: boolean;
}) {
  const { error, open } = useAnswerProgressNavigation(recipients, onLeave);
  const [expanded, setExpanded] = useState(Boolean(defaultExpanded));
  if (rows === undefined)
    return (
      <LoadingPlaceholder>
        <p role="status">Checking applications…</p>
      </LoadingPlaceholder>
    );

  const {
    applications,
    keptApplications,
    keptValue,
    describeRowStatus,
    summaryOnly,
    hidden,
    shownRows,
    summaryParts,
    singleCompact,
  } = summarizeAnswerProgress({
    recipients,
    rows,
    retained,
    expanded,
  });
  const { keptInline, keptLink, keptSummary } = keptAnswerSummary({
    summaryOnly,
    keptApplications,
    keptValue,
    singleCompact,
    setExpanded,
    open,
  });
  return (
    <section
      data-answer-progress
      data-answer-progress-compact={summaryOnly ? "true" : undefined}
      aria-label="Applications continued from Needs you"
      className={cn(
        "min-w-0 gap-2 text-sm",
        summaryOnly ? "flex flex-wrap items-center justify-between" : "grid",
        summaryOnly &&
          !inDialog &&
          "rounded-(--radius-panel) border border-(--surface-panel-border) bg-(--surface-panel-shell) px-3 py-2",
      )}
    >
      <AnswerProgressHeading
        showTitle={!inDialog}
        summaryOnly={summaryOnly}
        singleCompact={singleCompact}
        applications={applications}
        keptInline={keptInline}
        keptValue={keptValue}
        rows={rows}
        recipients={recipients}
        summaryParts={summaryParts}
        keptSummary={keptSummary}
        keptLink={keptLink}
        setExpanded={setExpanded}
        onDismiss={onDismiss}
      />
      {summaryOnly ? null : rows === null ? (
        <div className="flex flex-wrap items-center gap-2" role="alert">
          Couldn’t check application progress.
          <Button size="sm" variant="soft" onClick={retry}>
            Try again
          </Button>
        </div>
      ) : (
        <AnswerProgressApplications
          shownRows={shownRows}
          retained={retained}
          keptValue={keptValue}
          describeRowStatus={describeRowStatus}
          open={open}
        />
      )}
      {!summaryOnly && rows ? (
        <Button
          aria-expanded={expanded}
          className="justify-self-start"
          onClick={() => setExpanded(!expanded)}
          size="sm"
          variant="ghost"
        >
          {hidden
            ? `Show all ${applications.length.toLocaleString()}`
            : "Show fewer"}
        </Button>
      ) : null}
      {error && (
        <p role="alert">
          Couldn’t open the next step. Try again or open Needs you.
        </p>
      )}
    </section>
  );
}

function useAnswerProgressNavigation(
  recipients: readonly AnswerRecipient[],
  onLeave: (() => void) | undefined,
) {
  const navigate = useNavigate();
  const [error, setError] = useState(false);
  const navigation = useRef(0);
  useEffect(() => {
    setError(false);
    return () => {
      navigation.current++;
    };
  }, [recipients]);
  const open = async (role: AnswerRecipient, { status }: ApplicationRow) => {
    const action = ++navigation.current;
    setError(false);
    let to = `/job-finder/applications?jobId=${role.jobId}`;
    if (status.lane === "awaiting_approval") {
      to = savedJobHref(role.jobId, "shortlisted");
    } else if (status.lane === "needs_you") {
      try {
        const steps = await window.nestor.needsYou.run("application_needs", {
          id: role.id,
        });
        if (action !== navigation.current) return;
        to = applicationNeedRoute(steps, role.id) ?? to;
      } catch {
        if (action === navigation.current) setError(true);
        return;
      }
    }
    onLeave?.();
    void navigate(to);
  };
  return { error, open };
}

function keptAnswerSummary({
  summaryOnly,
  keptApplications,
  keptValue,
  singleCompact,
  setExpanded,
  open,
}: {
  summaryOnly: boolean;
  keptApplications: ReturnType<
    typeof summarizeAnswerProgress
  >["keptApplications"];
  keptValue: string;
  singleCompact: ReturnType<typeof summarizeAnswerProgress>["singleCompact"];
  setExpanded: (expanded: boolean) => void;
  open: (role: AnswerRecipient, row: ApplicationRow) => Promise<void>;
}) {
  const firstKept = keptApplications[0];
  // One press from the bar to the running form that kept the earlier answer.
  const keptLink =
    summaryOnly && firstKept?.row ? (
      <Button
        size="sm"
        variant="soft"
        data-answer-retained-open={firstKept.role.id}
        onClick={() => {
          if (keptApplications.length === 1)
            void open(firstKept.role, firstKept.row!);
          else setExpanded(true);
        }}
      >
        {keptApplications.length === 1
          ? "Review kept answer"
          : `Review ${keptApplications.length.toLocaleString()} kept answers`}
      </Button>
    ) : null;
  // One application: the kept value joins its status line, never a third row.
  const keptInline = Boolean(singleCompact && keptApplications.length === 1);
  const keptSummary =
    summaryOnly && firstKept && !keptInline ? (
      <span
        className="min-w-0 max-w-full truncate text-xs text-foreground-muted"
        data-answer-retained-summary
        title={`Undo kept “${keptValue}” on ${keptApplications.length === 1 ? [firstKept.role.company, firstKept.role.title].filter(Boolean).join(" · ") : `${keptApplications.length} running forms`}`}
      >
        <span className="font-medium text-foreground">Kept “{keptValue}”</span>{" "}
        on{" "}
        {keptApplications.length === 1
          ? firstKept.role.company || firstKept.role.title
          : `${keptApplications.length.toLocaleString()} running forms`}
      </span>
    ) : null;
  return { keptInline, keptLink, keptSummary };
}
