import type { ShortlistedRow } from "@nestor/contracts";
import type {
  ShortlistBusyAction,
  ShortlistApplyScope,
  ShortlistApplyOptions,
  ShortlistApproveOptions,
} from "../shortlist-screen-model";
import type { useShortlistTab } from "../list/use-shortlist-tab";
import type { useResume } from "../resume/use-resume";
import type { useDetailSheet } from "../../lists";
import type { Dispatch, SetStateAction } from "react";
import { besideList } from "../../lists";
import { endedLabelOf, canApplyToJob } from "../../shared/resume/resume-format";
import { ResumePane } from "../resume/resume-pane";

interface ShortlistDetailProps {
  nothingInTab: boolean;
  displayedRow: ShortlistedRow | undefined;
  sendsAutomatically: boolean;
  busy: ShortlistBusyAction;
  rechecking: boolean;
  list: ReturnType<typeof useShortlistTab>["list"];
  activeId: number | null;
  view: ReturnType<typeof useResume>;
  apply: (
    scope?: ShortlistApplyScope,
    options?: ShortlistApplyOptions,
  ) => Promise<void>;
  approve: (options?: ShortlistApproveOptions) => Promise<void>;
  approveAndApply: () => Promise<void>;
  sheet: ReturnType<typeof useDetailSheet>;
  setDisplayedJobId: Dispatch<SetStateAction<number | null>>;
  setCompanyFilter: Dispatch<SetStateAction<string | null>>;
  moveBack: (selected?: boolean) => Promise<void>;
  selectedCount: number;
  eligibilityNote: string | null;
}

export function ShortlistDetail({
  nothingInTab,
  displayedRow,
  sendsAutomatically,
  busy,
  rechecking,
  list,
  activeId,
  view,
  apply,
  approve,
  approveAndApply,
  sheet,
  setDisplayedJobId,
  setCompanyFilter,
  moveBack,
  selectedCount,
  eligibilityNote,
}: ShortlistDetailProps) {
  return nothingInTab ? null : (
    <div className="flex h-full min-h-0 min-w-0 flex-col">
      <div className="min-h-0 flex-1">
        <ResumePane
          application={displayedRow?.application ?? null}
          endedLabel={displayedRow ? endedLabelOf(displayedRow) : undefined}
          sendsAutomatically={sendsAutomatically}
          canApply={displayedRow ? canApplyToJob(displayedRow) : undefined}
          employerNeedsYou={displayedRow?.employerNeedsYou ?? null}
          applying={busy === "apply"}
          approving={busy === "approve"}
          approvingAndApplying={busy === "approve_apply"}
          list={rechecking ? "rows" : besideList(list)}
          listLoading={
            list.loading ||
            rechecking ||
            (activeId !== null && view.job === null)
          }
          onApply={() => void apply()}
          onApprove={() => void approve()}
          onApproveAndApply={() => void approveAndApply()}
          onBack={sheet.close}
          onDisplayedJobIdChange={setDisplayedJobId}
          onFilterCompany={(company) => {
            const trimmed = company.trim();
            if (trimmed) setCompanyFilter(trimmed);
          }}
          onMoveBack={() => void moveBack()}
          bulkActive={selectedCount > 0}
          eligibilityNote={eligibilityNote}
          view={view}
        />
      </div>
    </div>
  );
}
