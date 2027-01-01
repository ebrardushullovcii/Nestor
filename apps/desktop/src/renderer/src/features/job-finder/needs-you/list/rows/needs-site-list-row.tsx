import type { JSX } from "react";
import { Fragment } from "react";
import { ListRowFrame } from "../../../lists";
import type { ListRowState } from "../../../lists";
import type { useWorkThrough } from "../../../shared/notices/work-through";
import { siteCheck } from "../../../shared/notices/work-through";
import type { SiteRow } from "./needs-list-items";

export function NeedsSiteListRow({
  row,
  siteRows,
  sitesHeader,
  state,
  checks,
  openRow,
  toggle,
}: {
  row: SiteRow;
  siteRows: SiteRow[];
  sitesHeader: (inList: boolean) => JSX.Element;
  state: ListRowState;
  checks: ReturnType<typeof useWorkThrough>["checks"];
  openRow: (id: number) => void;
  toggle: (id: number, shift: boolean) => void;
}) {
  return (
    <Fragment key={row.id}>
      {row.id === siteRows[0]?.id ? sitesHeader(true) : null}
      <ListRowFrame
        {...state}
        id={row.id}
        title={
          row.kind === "captcha"
            ? `Verify ${row.label}`
            : `Sign in to ${row.label}`
        }
        meta={
          row.tasks.length > 1
            ? // Sign-ins, the unit of the items: the group
              // header counts job sites (hosts), so "51 sites"
              // under "2 job sites" read as a contradiction.
              `${row.host} · ${row.tasks.length.toLocaleString()} ${row.kind === "captcha" ? "checks" : "sign-ins"}`
            : row.host
        }
        status={
          {
            checking: "Checking…",
            still: "Still can't read it",
            none:
              row.kind === "captcha"
                ? "Security check blocked search"
                : "Search couldn't read this site",
          }[
            siteCheck(
              checks,
              row.tasks.map((task) => task.id),
            ) ?? "none"
          ]
        }
        onActivate={openRow}
        onToggle={toggle}
      />
    </Fragment>
  );
}
