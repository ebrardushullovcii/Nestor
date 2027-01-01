import type { ShortlistStatus } from "@nestor/contracts";
import type { useShortlistTab, Tab } from "./use-shortlist-tab";
import type { NavigateFunction } from "react-router-dom";
import type { Dispatch, SetStateAction } from "react";
import { plural } from "../../lists";
import { ListEmpty } from "../../lists/status/list-empty";

interface ShortlistListEmptyProps {
  filtered: boolean;
  setText: Dispatch<SetStateAction<string>>;
  setCompanyFilter: Dispatch<SetStateAction<string | null>>;
  setShortlistStatus: (value: ShortlistStatus | undefined) => void;
  list: ReturnType<typeof useShortlistTab>["list"];
  tab: Tab;
  jobsText: (count: number, capped?: boolean) => string;
  companyFilter: string | null;
  text: string;
  approved: number;
  setTab: (tab: Tab) => void;
  navigate: NavigateFunction;
  toReview: number;
  findJobs: { label: string; onClick: () => void };
}

export function ShortlistListEmpty({
  filtered,
  setText,
  setCompanyFilter,
  setShortlistStatus,
  list,
  tab,
  jobsText,
  companyFilter,
  text,
  approved,
  setTab,
  navigate,
  toReview,
  findJobs,
}: ShortlistListEmptyProps) {
  return filtered ? (
    <ListEmpty
      action={{
        label: "Clear filter",
        onClick: () => {
          setText("");
          setCompanyFilter(null);
          setShortlistStatus(undefined);
        },
      }}
      detail={
        list.counts[tab] > 0
          ? `${jobsText(list.counts[tab])} in ${tab === "shortlisted" ? "To review" : "Approved"} don't match it.`
          : null
      }
      title={
        companyFilter
          ? `No shortlisted jobs at ${companyFilter}`
          : text
            ? `No job matches “${text.trim()}”`
            : "No jobs match this status"
      }
    />
  ) : tab === "shortlisted" ? (
    <ListEmpty
      action={
        approved > 0
          ? {
              label: `See ${plural(approved, "approved job")}`,
              onClick: () => setTab("resume"),
            }
          : {
              label: "Review strong matches",
              onClick: () => void navigate("/job-finder/discovery"),
            }
      }
      detail="Shortlist jobs in Find jobs to review them here."
      title="Nothing to review"
    />
  ) : (
    <ListEmpty
      action={
        toReview > 0
          ? {
              label: `Review ${plural(toReview, "resume")}`,
              onClick: () => setTab("shortlisted"),
            }
          : findJobs
      }
      detail="Approve a resume in To review and it waits here for Apply."
      title="No approved resumes yet"
    />
  );
}
