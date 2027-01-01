import { Fragment } from "react";
import { CountFigure, ListRowFrame } from "../../../lists";
import type { ListRowState } from "../../../lists";
import { handoffText } from "../../../shared/notices/handoff-text";
import type { Item, SiteRow } from "./needs-list-items";
import { KIND, siteName, waitingLabel } from "./needs-list-items";
import { GroupHeader } from "./needs-list-sections";
import { savedAnswerOptions } from "../../profile-answers/saved-answer-pane";
import type { useNeedsTaskPage } from "../../task/use-needs-task-page";

export function NeedsTaskListRow({
  row,
  showGroups,
  siteRows,
  list,
  state,
  openRow,
  toggle,
}: {
  row: Exclude<Item, SiteRow>;
  showGroups: boolean;
  siteRows: SiteRow[];
  list: ReturnType<typeof useNeedsTaskPage>["list"];
  state: ListRowState;
  openRow: (id: number) => void;
  toggle: (id: number, shift: boolean) => void;
}) {
  return (
    <Fragment key={row.id}>
      {showGroups && siteRows.length > 0 && row.id === list.rows[0]?.id ? (
        <GroupHeader
          group="applications"
          inList
          label={
            <>
              Holding up applications{" "}
              <CountFigure count={list.total} known slot="needs-you:holding" />
            </>
          }
        />
      ) : null}
      <ListRowFrame
        key={row.id}
        {...state}
        id={row.id}
        title={
          "blockedUrl" in row && row.blockedUrl
            ? "Finish in your own browser"
            : handoffText(row.prompt, null)
        }
        meta={
          "source" in row && row.source
            ? row.source.label
            : "waitingFor" in row && row.waitingFor
              ? waitingLabel(row.waitingFor)
              : [
                  row.scope.country,
                  row.scope.siteOrigin,
                  "preview" in row && savedAnswerOptions(row.options),
                ]
                  .filter(Boolean)
                  .join(" · ") ||
                ("preview" in row ? "Reusable answer" : "Application")
        }
        trailing={
          "preview" in row
            ? undefined
            : siteName(row.source?.url ?? row.scope.siteOrigin)
        }
        status={needsRowStatus(row)}
        onActivate={openRow}
        onToggle={toggle}
      />
    </Fragment>
  );
}

function needsRowStatus(row: Exclude<Item, SiteRow>) {
  return "preview" in row
    ? row.needsConfirmation
      ? "Review saved answer"
      : row.preview
    : row.parkedAt
      ? "Parked"
      : row.blockedUrl
        ? "Blocked"
        : KIND[row.kind];
}
