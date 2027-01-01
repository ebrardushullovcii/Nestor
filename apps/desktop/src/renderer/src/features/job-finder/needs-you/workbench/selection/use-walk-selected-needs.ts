import type { NeedsYouTask } from "@nestor/contracts";
import type { Dispatch, SetStateAction } from "react";
import { useEffect, useState } from "react";
import type { ListSelection } from "../../../lists";
import { isSelected, NO_SELECTION } from "../../../lists";
import { describeFailure } from "../../../shared/notices/describe-failure";
import { workThrough } from "../../../shared/notices/work-through";
import type { Item, SiteRow } from "../../list/rows/needs-list-items";
import { readEveryMatchingTask, toWorkItem } from "../../list/rows/needs-list-items";
import type { useNeedsTaskPage } from "../../task/use-needs-task-page";

export function useWalkSelectedNeeds({
  selection,
  list,
  siteRows,
  text,
  kind,
  employer,
  setSelection,
}: {
  selection: ListSelection;
  list: ReturnType<typeof useNeedsTaskPage>["list"];
  siteRows: SiteRow[];
  text: string;
  kind: "other" | "question" | "sign_in" | "captcha" | "mfa" | null;
  employer: string;
  setSelection: Dispatch<SetStateAction<ListSelection>>;
}) {
  // "Work through N" starts exactly the N selected items: every one the
  // filter matches (less the ones left out) when all are selected, and
  // ticked items that are not on a loaded page, read from the store first.
  // A failed read starts nothing and says so beside the button.
  const [workError, setWorkError] = useState<string | null>(null);
  const [resolvingWork, setResolvingWork] = useState(false);
  useEffect(() => setWorkError(null), [selection]);
  async function startWork() {
    const loaded = [...list.rows, ...siteRows];
    const shown = new Set(loaded.map((row) => row.id));
    const complete =
      !selection.all && [...selection.ids].every((id) => shown.has(id));
    setWorkError(null);
    let rows: readonly Item[] = loaded;
    if (!complete) {
      setResolvingWork(true);
      try {
        rows = await readEveryMatchingTask({ text, kind, employer });
      } catch (error) {
        setWorkError(
          describeFailure(error, { action: "read every selected item" })
            .userMessage,
        );
        return;
      } finally {
        setResolvingWork(false);
      }
    }
    const items = rows
      .filter((row) => isSelected(selection, row.id))
      .map((row) => toWorkItem(row as NeedsYouTask | SiteRow));
    setSelection(NO_SELECTION);
    workThrough.start(items);
  }
  return { workError, resolvingWork, startWork };
}
