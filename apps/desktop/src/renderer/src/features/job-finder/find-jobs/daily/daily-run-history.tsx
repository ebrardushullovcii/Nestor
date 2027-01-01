import { Button } from "@renderer/components/ui/button";
import { Dialog } from "@renderer/components/ui/dialog";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { useJobFinderOverlayOwnership } from "../../shared/navigation/job-finder-overlay-ownership";
import { renderDailyApplications } from "./daily-history-applications";
import { renderDailyHistorySummary } from "./daily-history-summary";
import { useDailyHistory } from "./use-daily-history";

export function DailyRunHistory({
  initialCycleId,
  onClose,
}: {
  initialCycleId: string;
  onClose: () => void;
}) {
  useJobFinderOverlayOwnership({ active: true, close: onClose, modal: true });
  const navigate = useNavigate();
  const history = useDailyHistory({ initialCycleId });
  const { error, report, setError, setRevision, goTo } = history;
  const show = (target: string) => {
    onClose();
    void navigate(target);
  };
  const cycle = report?.cycle;
  return (
    <Dialog
      open
      onClose={onClose}
      title="Daily run history"
      size="lg"
      footer={
        <>
          <Button
            size="sm"
            variant="soft"
            disabled={!report?.previousCycleId}
            onClick={() => goTo(report?.previousCycleId ?? null)}
          >
            <ChevronLeft aria-hidden="true" className="size-4" /> Older run
          </Button>
          <Button
            size="sm"
            variant="soft"
            disabled={!report?.nextCycleId}
            onClick={() => goTo(report?.nextCycleId ?? null)}
          >
            Newer run <ChevronRight aria-hidden="true" className="size-4" />
          </Button>
          <Button size="sm" className="ml-auto" onClick={onClose}>
            Done
          </Button>
        </>
      }
    >
      {error && (
        <div role="alert" className="flex items-center gap-3">
          <span className="text-destructive">{error}</span>
          <Button
            variant="soft"
            size="sm"
            onClick={() => {
              setError("");
              setRevision((n) => n + 1);
            }}
          >
            Try again
          </Button>
        </div>
      )}
      {!error && !report && <p role="status">Loading run…</p>}
      {cycle && report && (
        <div
          className="grid gap-4 text-(length:--text-small)"
          data-daily-run-report={cycle.id}
        >
          {renderDailyHistorySummary({ show, cycle, onClose, history, report })}
          {renderDailyApplications({ show, cycle, onClose, history, report })}
          {cycle.appliedCount > report.total && (
            <p className="text-foreground-soft">
              {report.total
                ? "Some applications from this run have no saved link."
                : "Only totals are available for this run."}
            </p>
          )}
        </div>
      )}
    </Dialog>
  );
}
