import { useToast } from "@renderer/components/ui/toast";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import {
  type AnswerFollowUp,
  type AnswerRecipient,
  type AnsweredWith,
  type RetainedAnswer,
} from "./progress/answer-progress";
import { failureToast } from "./needs-action-error";
import type { NeedsYouView, NeedsViewProps } from "./needs-view-props";
import { Workbench } from "./workbench/needs-workbench";

import { runTriage, useTriage } from "./workbench/use-triage";
import { LIST_DETAIL_REGION_ID, ListDetailLayout } from "../lists/index";
import { LockedScreenLayout } from "../shared/layout/locked-screen-layout";
import { NeedsListDetail } from "./list/detail/needs-list-detail";
import { NeedsListRows } from "./list/rows/needs-list-rows";
import { NeedsListTop } from "./list/needs-list-top";
import { useNeedsListModel } from "./list/use-needs-list-model";

export function NeedsYouScreen() {
  const [recent, setRecent] = useState<AnswerRecipient[]>([]);
  const { showToast } = useToast();
  const [searchParams, setSearchParams] = useSearchParams();
  const view = searchParams.get("view");
  const list =
    view === "list" ||
    (view !== "workbench" &&
      view !== "application" &&
      ["kind", "employer", "needs"].some((key) => searchParams.has(key)));
  const workbench = useTriage(list);
  const { progress, refresh } = workbench;
  // Show the reply right away, including a partial answer which hasn't
  // queued a run. Once queued, SQLite owns its lifetime, including Undo.
  useEffect(() => {
    if (!progress.length || !recent.length) return;
    const persisted = new Set(progress.map((role) => role.id));
    const remaining = recent.filter((role) => !persisted.has(role.id));
    if (remaining.length !== recent.length) setRecent(remaining);
  }, [progress, recent]);
  const recipients = useMemo(() => {
    if (!recent.length) return progress;
    const persisted = new Set(progress.map((role) => role.id));
    const partial = recent.filter((role) => !persisted.has(role.id));
    return partial.length ? [...partial, ...progress] : progress;
  }, [recent, progress]);
  const dismiss = (shown: readonly AnswerRecipient[]) => {
    // The first frame after saving can precede the workbench refresh.
    // Dismiss only these updates, never a separate Review or receipt card.
    const hide = async () => {
      const missing = new Set(
        shown.filter((r) => !r.progressId).map((r) => r.id),
      );
      const progressIds = shown.flatMap((r) =>
        r.progressId ? [r.progressId] : [],
      );
      if (missing.size) {
        for (const row of await runTriage("answer_progress", {}))
          if (missing.has(row.id)) progressIds.push(row.progressId);
      }
      if (progressIds.length)
        await runTriage("dismiss_answer_progress", { progressIds });
      setRecent((current) => current.filter((role) => !shown.includes(role)));
      await refresh();
    };
    void hide().catch((reason: unknown) =>
      showToast(failureToast(reason, "dismiss application progress")),
    );
  };
  // Partial answers have no durable queue row. A delayed Undo must remove
  // only its own preview, even when two saves were for the same role.
  const recentEdit = useRef<number | null>(null);
  // The answer each Undo would withdraw, to name it on any form that keeps it.
  const answeredBy = useRef(
    new Map<number, { answered: AnsweredWith; ids: number[] }>(),
  );
  const [retained, setRetained] = useState<RetainedAnswer | null>(null);
  const setRecipients = useCallback<AnswerFollowUp["setRecipients"]>(
    (roles, undoId, answered) => {
      recentEdit.current = undoId;
      setRecent(roles);
      if (undoId && answered)
        answeredBy.current.set(undoId, {
          answered,
          ids: roles.map((role) => role.id),
        });
    },
    [],
  );
  const onUndo = useCallback<NonNullable<AnswerFollowUp["onUndo"]>>(
    (undoId, outcome) => {
      if ((outcome?.changed ?? 1) > 0 && recentEdit.current === undoId)
        setRecent([]);
      const source = answeredBy.current.get(undoId);
      answeredBy.current.delete(undoId);
      if (outcome?.alreadyResumed && source)
        setRetained({
          ...source.answered,
          undoId,
          applicationIds: new Set(source.ids),
        });
    },
    [],
  );
  const dismissAll = (shown: readonly AnswerRecipient[]) => {
    if (retained && shown.some((role) => retained.applicationIds.has(role.id)))
      setRetained(null);
    dismiss(shown);
  };
  const followUp = {
    recipients,
    setRecipients,
    dismiss: dismissAll,
    onUndo,
    retained,
  };
  const onView = useCallback(
    (next: NeedsYouView) =>
      setSearchParams(
        next === "workbench" ? {} : new URLSearchParams({ view: next }),
      ),
    [setSearchParams],
  );
  return list ? (
    <NeedsYouList onView={onView} followUp={followUp} workbench={workbench} />
  ) : (
    <Workbench
      workbench={workbench}
      byApplication={view === "application"}
      onView={onView}
      followUp={followUp}
    />
  );
}

function NeedsYouList(
  props: NeedsViewProps & { workbench: ReturnType<typeof useTriage> },
) {
  const model = useNeedsListModel(props);
  const {
    opening: { sheet },
    presentation: { showingSheet },
  } = model;
  return (
    <LockedScreenLayout
      contentClassName="flex flex-col overflow-hidden"
      lockContentHeight
      lockStacked
      topContent={<NeedsListTop model={model} props={props} />}
    >
      <ListDetailLayout
        detailId={LIST_DETAIL_REGION_ID}
        sheet={{ open: showingSheet, onClose: sheet.close }}
        list={<NeedsListRows model={model} />}
        detail={
          <NeedsListDetail
            {...model.filters}
            {...model.focus}
            {...model.tasks}
            {...model.actions}
            {...model.applications}
            {...model.selection}
            {...model.walkState}
            rows={model.sites.rows}
            sheet={sheet}
          />
        }
      />
    </LockedScreenLayout>
  );
}
