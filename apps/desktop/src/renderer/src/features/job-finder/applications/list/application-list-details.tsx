import type { useNavigate } from "react-router-dom";
import { type useDetailSheet, plural, besideList } from "../../lists";

import { ListEmpty } from "../../lists/status/list-empty";
import { useStageCounts } from "../../lists/status/use-stage-counts";
import { JOB_FINDER_ROUTE_PATHS } from "../../shared/navigation/job-finder-route-hrefs";
import { useLaunchReads } from "../../shared/launch-reads";
import { ApplicationDetail } from "../../application-detail/application-detail";
import type { useApplicationsList } from "./use-applications-list";

/**
 * With no applications yet, the empty list leads to the step that comes
 * next from where the person is. Opening a shortlist doesn't start Apply.
 */
export function useFirstApplicationStep(empty: boolean): {
  label: string;
  detail: string;
  to: string;
} {
  const stages = useStageCounts(empty);
  const setup = useLaunchReads().context?.profileSetupState?.status ?? null;
  if (setup === "not_started" || setup === "in_progress")
    return {
      label: setup === "not_started" ? "Set up your profile" : "Finish setup",
      detail:
        "Set up your profile so Apply can use your details on job applications.",
      to: "/job-finder/profile/setup",
    };
  if (stages && stages.resume > 0)
    return {
      label: `See ${plural(stages.resume, "approved job")}`,
      detail: "Choose a job in Shortlisted and select Apply to track it here.",
      to: "/job-finder/review-queue?tab=approved",
    };
  if (stages && stages.shortlisted > 0)
    return {
      label: `See ${plural(stages.shortlisted, "shortlisted job")}`,
      detail:
        "Choose a job and select Apply. Resume approval is optional except for Aggressive drafts.",
      to: "/job-finder/review-queue",
    };
  if (stages && stages.found > 0)
    return {
      label: "Sort found jobs",
      detail:
        "Shortlist a job to prepare a resume. Track it here when you start Apply.",
      to: JOB_FINDER_ROUTE_PATHS.discovery,
    };
  return {
    label: "Find jobs",
    detail:
      "Find a job and add it to Shortlisted. Applications appear here when you start Apply.",
    to: JOB_FINDER_ROUTE_PATHS.discovery,
  };
}

export function applicationListDetails({
  activeId,
  handleFilterCompany,
  setSheetOpen,
  list,
  firstStep,
  navigate,
  listSheet,
}: {
  activeId: number | null;
  handleFilterCompany: (company: string) => void;
  setSheetOpen: (open: boolean) => void;
  list: ReturnType<typeof useApplicationsList>["list"];
  firstStep: ReturnType<typeof useFirstApplicationStep>;
  navigate: ReturnType<typeof useNavigate>;
  listSheet: ReturnType<typeof useDetailSheet>;
}) {
  const detail = (
    <ApplicationDetail
      framed={false}
      id="applications-board-detail"
      jobId={activeId}
      onFilterCompany={(company) => {
        handleFilterCompany(company);
        setSheetOpen(false);
      }}
      rows={list.rows}
    />
  );
  const emptyApplications = (
    <ListEmpty
      action={{
        label: firstStep.label,
        onClick: () => void navigate(firstStep.to),
      }}
      detail={firstStep.detail}
      title="No applications yet"
    />
  );
  const listDetail = (
    <ApplicationDetail
      firstRead={!list.countsKnown && list.loading}
      jobId={activeId}
      list={besideList(list)}
      onBack={listSheet.close}
      onFilterCompany={handleFilterCompany}
      rows={list.rows}
    />
  );

  return { emptyApplications, detail, listDetail };
}
