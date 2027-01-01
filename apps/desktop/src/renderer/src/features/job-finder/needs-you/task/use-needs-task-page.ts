import type {
  EmployerNeedsYouSummary,
  NeedsYouCounts,
} from "@nestor/contracts";
import { changesApplicationStatus } from "@nestor/contracts";
import { useLayoutEffect, useState } from "react";
import { useStoreList } from "../../lists";
import { beginNeedsYouPage } from "../../shared/notices/use-needs-you-count";
import type { Item } from "../list/rows/needs-list-items";
import { EMPTY_COUNTS } from "../list/rows/needs-list-items";

export function useNeedsTaskPage({
  tab,
  text,
  kind,
  employer,
  editing,
  snapshot,
}: {
  tab: "tasks" | "saved";
  text: string;
  kind: "other" | "question" | "sign_in" | "captcha" | "mfa" | null;
  employer: string;
  editing: boolean;
  snapshot: NeedsYouCounts | null;
}) {
  const refreshed = useStoreList<
    Item,
    NeedsYouCounts,
    {
      employerSummaries?: EmployerNeedsYouSummary[] | undefined;
      publishCounts?: () => void;
    }
  >({
    key: JSON.stringify([tab, text, kind, employer]),
    emptyCounts: EMPTY_COUNTS,
    pauseUpdates: editing,
    refreshOn: changesApplicationStatus,
    load: async ({ cursor, limit }) => {
      const after = cursor ? Number(cursor) : 0;
      if (tab === "tasks") {
        const publishCounts = beginNeedsYouPage();
        const page = await window.nestor.needsYou.run("list_needs_you", {
          after,
          limit,
          text,
          kind,
          ...(employer ? { employer } : {}),
          group: "applications",
        });
        return {
          ...page,
          publishCounts: () => publishCounts(page.counts),
          nextCursor: page.nextCursor === null ? null : String(page.nextCursor),
        };
      }
      const page = await window.nestor.needsYou.run("list_form_answers", {
        after,
        limit,
        text,
      });
      return {
        ...page,
        counts: EMPTY_COUNTS,
        employerSummaries: [],
        nextCursor: page.nextCursor === null ? null : String(page.nextCursor),
      };
    },
  });
  // Keep the outgoing row and editor together until the incoming editor
  // has read its draft. Undo may arrive before Save has finished advancing.
  const [pending, setPending] = useState<{
    before: typeof refreshed;
    id: number;
  } | null>(null);
  const [editor, setEditor] = useState(0);
  const list = pending?.before ?? refreshed;
  // Publishing in the IPC callback wakes the sidebar and summary before
  // React can show the rows, including while Undo prepares a restored draft.
  useLayoutEffect(() => list.publishCounts?.(), [list.publishCounts]);
  const counts = pending?.before.counts ?? snapshot ?? EMPTY_COUNTS;
  return { pending, setPending, editor, setEditor, list, counts };
}
