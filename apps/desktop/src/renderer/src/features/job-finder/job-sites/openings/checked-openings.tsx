import {
  CheckedOpeningActions,
  CheckedOpeningFilters,
  CheckedOpeningFooter,
} from "./checked-opening-controls";
import { CheckedOpeningGroup, CheckedOpeningRow } from "./checked-opening-rows";
import type { CheckedOpeningsProps as Props } from "./checked-opening-types";
import { saveCheckedOpenings } from "./save-checked-openings";
import { useCheckedOpenings } from "./use-checked-openings";

export function CheckedOpenings(props: Props) {
  const {
    sites,
    opening,
    busy,
    checking = false,
    siteActions,
    onAsk,
    visit,
  } = props;
  const model = useCheckedOpenings(props);
  const save = saveCheckedOpenings(props, model);
  const {
    inventory: { hasRows, empty, repeated },
    filters,
    page,
  } = model;
  const { filter, terms, period, focus, setFocus } = filters;
  const { list, start, end, current, pager, setPage, hasMore } = page;
  // Two title lines and one metadata line fit this minimum. A page with
  // more wrapped titles must not push the footer out from under the pointer.
  const pageRowClass = hasMore ? "min-h-17 py-1" : "py-2";
  return (
    <section
      aria-label="Openings across selected sites"
      data-checked-openings
      className="@container/openings grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-1 text-sm"
    >
      {siteActions && (
        <div className="col-span-full min-w-0 @min-[21rem]/openings:col-span-1 [&_button]:px-1.5">
          {siteActions}
        </div>
      )}

      {hasRows && (
        <CheckedOpeningActions
          model={model}
          actions={{ onAsk, busy, checking }}
          save={save}
        />
      )}
      {!hasRows ? (
        <p className="col-span-full" role="status">
          {!sites.length
            ? "Select sites to see their openings."
            : empty === sites.length
              ? "All selected sites reported no openings."
              : checking
                ? "Checking public listings…"
                : "No opening details are available yet. Check the sites again or open their links."}
        </p>
      ) : (
        <>
          <CheckedOpeningFilters
            filters={filters}
            selected={model.selection.selected}
            busy={busy}
            setPage={setPage}
          />
          {!list.length ? (
            <p className="col-span-full" role="status">
              {terms.length || period !== "any" || focus
                ? "No openings match this filter."
                : filter === "saved"
                  ? "No saved jobs in these openings."
                  : filter === "selected"
                    ? "No openings selected."
                    : "All these openings are already saved."}
            </p>
          ) : (
            <ul
              ref={pager.listRef}
              className="col-span-full min-w-0 content-start divide-y divide-(--surface-panel-border)"
            >
              {list.slice(start, end).map((group) => {
                const item = group[0]!;
                return group.length > 1 ? (
                  <CheckedOpeningGroup
                    key={item.row.titleGroup}
                    group={group}
                    pageRowClass={pageRowClass}
                    busy={busy}
                    onOpen={(key, name) => {
                      setFocus({ key, name, page: current });
                      setPage(0);
                    }}
                  />
                ) : (
                  <CheckedOpeningRow
                    key={item.row.key}
                    match={item}
                    pageRowClass={pageRowClass}
                    busy={busy}
                    visit={visit}
                    opening={opening}
                    repeated={repeated}
                    focused={focus !== null}
                  />
                );
              })}
            </ul>
          )}
        </>
      )}

      <CheckedOpeningFooter model={model} busy={busy} />
    </section>
  );
}
