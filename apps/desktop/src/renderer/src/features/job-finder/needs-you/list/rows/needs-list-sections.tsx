import { Button } from "@renderer/components/ui/button";
import { cn } from "@renderer/lib/cn";
import { ChevronRight } from "lucide-react";
import type { Dispatch, SetStateAction } from "react";
import type { useWorkThrough } from "../../../shared/notices/work-through";
import { workThrough } from "../../../shared/notices/work-through";

import type { ApplicationRow } from "@nestor/contracts";
import { SelectableRow } from "@renderer/components/ui/selectable-row";
import {
  CountFigure,
  LIST_DETAIL_REGION_ID,
  LIST_ROW_SELECT_PAD_CLASS,
} from "../../../lists";
import {
  jobFinderListRowClassName,
  jobFinderListRowLinesClassName,
  jobFinderListRowMetaClassName,
  jobFinderListRowStatusClassName,
  jobFinderListRowTitleClassName,
} from "../../../lists/rows/list-row";
import { plural } from "../../../shared/triage-format";
import type { SiteRow } from "./needs-list-items";
import { toWorkItem } from "./needs-list-items";

/** A group's heading row: what the group is, how many, and its one action. */
export function GroupHeader(props: {
  inList?: boolean;
  label: React.ReactNode;
  group: string;
  open?: boolean;
  onToggle?: () => void;
  action?: { label: string; onClick: () => void } | null;
}) {
  const Wrapper = props.inList ? "li" : "div";
  return (
    <Wrapper
      className="flex min-h-10 items-center gap-2 border-b border-(--surface-panel-border) py-1.5 pr-3 pl-4"
      data-needs-group={props.group}
    >
      {props.onToggle ? (
        <button
          aria-expanded={props.open}
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-(length:--text-small) font-medium text-foreground"
          onClick={props.onToggle}
          type="button"
        >
          <ChevronRight
            aria-hidden
            className={cn(
              "size-4 shrink-0 transition-transform",
              props.open && "rotate-90",
            )}
          />
          <span className="truncate">{props.label}</span>
        </button>
      ) : (
        <h3 className="min-w-0 flex-1 truncate text-(length:--text-small) font-medium text-foreground">
          {props.label}
        </h3>
      )}
      {props.action ? (
        <Button onClick={props.action.onClick} size="toolbar" variant="ghost">
          {props.action.label}
        </Button>
      ) : null}
    </Wrapper>
  );
}

export function siteHeaderRenderer({
  siteRows,
  kind,
  walk,
  sitesUnresolved,
  sitesFailed,
  setSitesExpanded,
  sitesOpen,
}: {
  siteRows: SiteRow[];
  kind: "other" | "question" | "sign_in" | "captcha" | "mfa" | null;
  walk: ReturnType<typeof useWorkThrough>["walk"];
  sitesUnresolved: boolean;
  sitesFailed: boolean;
  setSitesExpanded: Dispatch<SetStateAction<boolean | null>>;
  sitesOpen: boolean;
}) {
  const walkSites = () =>
    workThrough.start(siteRows.map((row) => toWorkItem(row)));
  const hasSignInSites = siteRows.some((row) => row.kind === "sign_in");
  const hasCaptchaSites = siteRows.some((row) => row.kind === "captcha");
  const sitesOnlySignIn = !hasCaptchaSites && kind !== "captcha";
  const sitesOnlyCaptcha =
    (hasCaptchaSites && !hasSignInSites) ||
    (kind === "captcha" && !hasSignInSites);
  const sitesHeader = (inList: boolean) => (
    <GroupHeader
      action={
        walk
          ? null
          : {
              label: sitesOnlySignIn
                ? "Sign in to each"
                : sitesOnlyCaptcha
                  ? "Verify each"
                  : "Open each site",
              onClick: walkSites,
            }
      }
      group="sites"
      inList={inList}
      // Counted as the rows: sign-ins merge per host and security checks stay
      // per source. Until every site page is read (or after one failed) the
      // sites are not counted, so the label never states the raw count.
      label={
        sitesUnresolved
          ? `${
              sitesOnlySignIn
                ? "Job sites need you to sign in"
                : sitesOnlyCaptcha
                  ? "Job sites need verification"
                  : "Job sites need you"
            } · ${sitesFailed ? "couldn’t count them" : "counting…"}`
          : sitesOnlySignIn
            ? `${plural(siteRows.length, "job site needs", "job sites need")} you to sign in`
            : sitesOnlyCaptcha
              ? `${plural(siteRows.length, "job site needs", "job sites need")} verification`
              : `${plural(siteRows.length, "job site needs", "job sites need")} you`
      }
      onToggle={() => setSitesExpanded(!sitesOpen)}
      open={sitesOpen}
    />
  );
  return { sitesHeader };
}

export function ReadyListSection({
  readyCount,
  visibleReadyRows,
  selectReady,
  readyRow,
}: {
  readyCount: number;
  visibleReadyRows: ApplicationRow[];
  selectReady: (id: number) => void;
  readyRow: ApplicationRow | undefined;
}) {
  return (
    <section aria-label="Ready for you to send" data-needs-group="ready">
      <GroupHeader
        group="ready"
        label={
          <>
            Ready to send{" "}
            <CountFigure count={readyCount} known slot="needs-you:ready" />
          </>
        }
      />
      <ul className="m-0 grid list-none p-0">
        {visibleReadyRows.map((row) => (
          <li key={row.id}>
            {/* Picked like any other item: its details (Send, Open
                      application, what went on the form) show beside the
                      list, never the item picked before it. */}
            <SelectableRow
              aria-controls={LIST_DETAIL_REGION_ID}
              className={cn(
                jobFinderListRowClassName,
                LIST_ROW_SELECT_PAD_CLASS,
              )}
              data-ready-application-id={row.id}
              onClick={() => selectReady(row.id)}
              selected={readyRow?.id === row.id}
              title={row.error ?? "Show the filled form's details"}
              type="button"
            >
              <span className={jobFinderListRowLinesClassName}>
                <strong className={jobFinderListRowTitleClassName}>
                  {row.title}
                </strong>
                <span className={jobFinderListRowMetaClassName}>
                  {[row.company, row.location].filter(Boolean).join(" · ")}
                </span>
                {/* Why a Send for me form waits, when it has a reason. */}
                <span
                  className={cn(
                    jobFinderListRowStatusClassName,
                    "text-foreground-soft",
                  )}
                >
                  {row.error ?? "Filled in. Review it and send."}
                </span>
              </span>
            </SelectableRow>
          </li>
        ))}
      </ul>
    </section>
  );
}
