import type { EmployerNeedsYouSummary } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { useScrollEdgeFade } from "@renderer/components/ui/scroll-edge-fade";
import { useRef, type ReactNode } from "react";
import { KIND_FILTER_LABEL } from "./rows/needs-list-items";

/**
 * One row that scrolls sideways, so many employers never push the answer
 * pane down; its edge fades where more wait. The padding keeps focus rings
 * unclipped.
 */
function EmployerStrip({ children }: { children: ReactNode }) {
  const strip = useRef<HTMLDivElement>(null);
  useScrollEdgeFade(strip);
  return (
    <div
      aria-label="Filter by employer"
      className="-m-1 flex min-w-0 items-center gap-1.5 overflow-x-auto p-1 [scrollbar-width:thin] [&>button]:shrink-0"
      data-needs-employer-strip
      ref={strip}
    >
      {children}
    </div>
  );
}

export function NeedsEmployerFilters({
  tab,
  showingSheet,
  employerSummaries,
  employer,
  setEmployerFilter,
  kind,
  setSearchParams,
}: {
  tab: "tasks" | "saved";
  showingSheet: boolean;
  employerSummaries: EmployerNeedsYouSummary[];
  employer: string;
  setEmployerFilter: (nextEmployer: string) => void;
  kind: "other" | "question" | "sign_in" | "captcha" | "mfa" | null;
  setSearchParams: (
    update: (previous: URLSearchParams) => URLSearchParams,
    options?: { replace?: boolean },
  ) => void;
}) {
  return (
    <>
      {tab === "tasks" &&
      !showingSheet &&
      (employerSummaries.length > 0 || employer) ? (
        <EmployerStrip>
          <Button
            aria-pressed={!employer}
            onClick={() => setEmployerFilter("")}
            size="toolbar"
            variant={!employer ? "soft" : "ghost"}
          >
            All employers
          </Button>
          {employerSummaries.slice(0, 8).map((entry) => {
            const selected =
              employer.toLowerCase() === entry.company.toLowerCase() ||
              employer.toLowerCase() === entry.employerKey;
            return (
              <Button
                key={entry.employerKey}
                aria-pressed={selected}
                onClick={() => setEmployerFilter(selected ? "" : entry.company)}
                size="toolbar"
                title={`${entry.company}: ${entry.openTaskCount} unresolved across ${entry.waitingApplicationCount} waiting ${entry.waitingApplicationCount === 1 ? "application" : "applications"}`}
                variant={selected ? "soft" : "ghost"}
              >
                <span className="max-w-56 truncate">
                  {`${entry.company} · ${entry.openTaskCount} ${entry.openTaskCount === 1 ? "step" : "steps"}`}
                </span>
              </Button>
            );
          })}
          {employer &&
          !employerSummaries.some(
            (entry) =>
              entry.company.toLowerCase() === employer.toLowerCase() ||
              entry.employerKey === employer.toLowerCase(),
          ) ? (
            <Button
              aria-pressed
              onClick={() => setEmployerFilter("")}
              size="toolbar"
              title={employer}
              variant="soft"
            >
              <span className="max-w-56 truncate">{`${employer} ×`}</span>
            </Button>
          ) : null}
        </EmployerStrip>
      ) : null}
      {tab === "tasks" && kind ? (
        <p className="flex items-center gap-2 text-sm text-foreground-soft">
          Showing {KIND_FILTER_LABEL[kind].toLowerCase()} only.
          <Button
            onClick={() =>
              setSearchParams(
                (previous) => {
                  const next = new URLSearchParams(previous);
                  next.delete("kind");
                  return next;
                },
                { replace: true },
              )
            }
            size="toolbar"
            variant="ghost"
          >
            Show everything
          </Button>
        </p>
      ) : null}
    </>
  );
}
