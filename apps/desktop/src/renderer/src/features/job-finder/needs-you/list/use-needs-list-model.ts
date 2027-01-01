import { useToast } from "@renderer/components/ui/toast";
import { useEffect } from "react";
import { useAiAccountNeeds } from "../../shared/notices/use-ai-account-needs";
import {
  refreshNeedsYouCounts,
  useNeedsYouCounts,
  useSiteProfileSteps,
} from "../../shared/notices/use-needs-you-count";
import {
  splitEmployerAnswers,
  useEmployerAnswers,
} from "../profile-answers/employer-answers";
import { createForgetAnswers } from "../profile-answers/forget-answers";
import { needsListHeading } from "./needs-list-heading";
import { siteHeaderRenderer } from "./rows/needs-list-sections";
import { needsListSummary } from "./needs-list-summary";
import type { NeedsViewProps } from "../needs-view-props";
import { taskPaneRenderer } from "../task/task-pane-renderer";
import { useApplicationNeeds } from "../use-application-needs";
import { useNeedsAnswerReceipts } from "../progress/use-needs-answer-receipts";
import {
  useNeedsDetailSelection,
  type NeedsDetailSelection,
} from "./detail/use-needs-detail-selection";
import { useNeedsListActions } from "./use-needs-list-actions";
import { useNeedsListApplications } from "./use-needs-list-applications";
import { useNeedsListDetailState } from "./detail/use-needs-list-detail";
import { useNeedsListFilter } from "./use-needs-list-filter";
import { useNeedsSiteRows } from "./rows/use-needs-site-rows";
import { useNeedsTaskPage } from "../task/use-needs-task-page";
import { useOpenNeedsRow } from "./rows/use-open-needs-row";
import type { useTriage } from "../workbench/use-triage";
import { useWalkSelectedNeeds } from "../workbench/selection/use-walk-selected-needs";

type Props = NeedsViewProps & { workbench: ReturnType<typeof useTriage> };

export function useNeedsListModel(props: Props) {
  const {
    checkingProgress,
    refreshAfterAnswer,
    error: progressError,
  } = props.workbench;
  const { recipients, setRecipients } = props.followUp;
  const { showToast } = useToast();
  const filters = useNeedsListFilter();
  const { tab, text, employer } = filters;
  const focus = useNeedsListDetailState();
  const {
    tasks,
    receipts,
    siteSteps,
    accountNeeds,
    standalone,
    countsKnown,
    employerAnswers,
    employerAnswerRows,
    employerSummaries,
    sites,
    ready,
    uncertain,
  } = useNeedsListReads({
    filters,
    editing: focus.editing,
    props,
    showToast,
  });
  const { list, counts, setPending } = tasks;
  const walkState: NeedsDetailSelection = useNeedsDetailSelection({
    ...focus,
    ...filters,
    ...sites,
    ...tasks,
  });
  const opening = useOpenNeedsRow({
    ...focus,
    ...filters,
    ...walkState,
    setPending,
  });
  const selection = useNeedsListActions({
    ...focus,
    ...filters,
    ...sites,
    ...tasks,
    ...opening,
    ...receipts,
    setRecipients,
    walkThroughState: walkState.walkThroughState,
    showToast,
  });
  const { forget } = createForgetAnswers({ ...focus, text, list, showToast });
  const walking = useWalkSelectedNeeds({
    ...focus,
    ...filters,
    list,
    siteRows: sites.siteRows,
  });
  const heading = needsListHeading({
    counts,
    ready,
    uncertain,
    standalone,
    countsKnown,
  });
  const applications = useNeedsListApplications({
    ...focus,
    tab,
    employer,
    ready,
    uncertain,
    recipients,
    checkingProgress,
    progressError,
    setPending,
    sheet: opening.sheet,
  });
  const { taskPane } = taskPaneRenderer({
    ...tasks,
    ...focus,
    ...receipts,
    ...selection,
    searchParams: filters.searchParams,
    pendingProgress: applications.pendingProgress,
  });
  const readyCount = applications.visibleReadyRows.length;
  const uncertainCount = applications.visibleUncertainRows.length;
  const { sitesHeader } = siteHeaderRenderer({
    ...sites,
    kind: filters.kind,
    walk: walkState.walk,
  });
  const summary = needsListSummary({
    ...filters,
    ...heading,
    ...sites,
    ...selection,
    countsKnown,
    list,
    counts,
    queues: applications.queues,
    readyCount,
    uncertainCount,
    standalone,
    readyLabel: readyCount.toLocaleString(),
    uncertainLabel: uncertainCount.toLocaleString(),
    employerAnswers,
    employerAnswerRows,
  });
  const showingSheet =
    opening.sheet.open &&
    (focus.activeId !== null ||
      focus.creating ||
      Boolean(applications.readyRow));
  return {
    filters,
    focus,
    tasks,
    sites,
    selection,
    opening,
    applications,
    walkState,
    walking,
    heading: { ...heading, counts, countsKnown },
    alerts: {
      accountNeeds,
      siteSteps,
      standalone,
      checkingProgress,
      progressError,
      refreshAfterAnswer,
    },
    employers: { employerAnswers, employerSummaries },
    presentation: {
      ...summary,
      sitesHeader,
      showingSheet,
      readyCount,
      uncertainCount,
    },
    actions: { taskPane, forget, showToast, uncertain },
  };
}

export type NeedsListModel = ReturnType<typeof useNeedsListModel>;

function useNeedsListReads({
  filters,
  editing,
  props,
  showToast,
}: {
  filters: ReturnType<typeof useNeedsListFilter>;
  editing: boolean;
  props: Props;
  showToast: ReturnType<typeof useToast>["showToast"];
}) {
  const { tab, text, employer } = filters;
  const { checkingProgress, refreshAfterAnswer } = props.workbench;
  const snapshot = useNeedsYouCounts();
  const accountNeeds = useAiAccountNeeds();
  // Site setup steps count alongside tasks and applications.
  const siteSteps = useSiteProfileSteps();
  const standalone = accountNeeds.length + siteSteps.length;
  const countsKnown = snapshot !== null;
  const tasks = useNeedsTaskPage({
    ...filters,
    editing,
    snapshot,
  });
  const { list, pending } = tasks;
  const receipts = useNeedsAnswerReceipts({
    list,
    refreshAfterAnswer,
    showToast,
    pending,
    checkingProgress,
    props,
  });
  const employerAnswers = useEmployerAnswers(
    tab === "saved" ? text : null,
    employer,
  );
  const employerAnswerRows = splitEmployerAnswers(employerAnswers.rows);
  const employerSummaries = list.employerSummaries ?? [];
  // When a failed read recovers, refresh counts alongside the rows.
  useEffect(() => {
    if (list.countsKnown && !countsKnown) void refreshNeedsYouCounts();
  }, [list.countsKnown, list.rows, countsKnown]);
  const sites = useNeedsSiteRows({ ...filters, editing, list });
  const ready = useApplicationNeeds("ready");
  const uncertain = useApplicationNeeds("uncertain");
  return {
    tasks,
    receipts,
    siteSteps,
    accountNeeds,
    standalone,
    countsKnown,
    employerAnswers,
    employerAnswerRows,
    employerSummaries,
    sites,
    ready,
    uncertain,
  };
}
