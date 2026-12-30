import type { Dispatch, SetStateAction } from "react";
import { Archive, X } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import type {
  useSetArchived,
  useSetStatus,
} from "../application-detail/application-detail";
import type { FilterState } from "./application-list-filter";
import type { useApplicationsList } from "./use-applications-list";

export function renderApplicationListNotices({
  filter,
  groupId,
  selecting,
  list,
  setFilter,
  moving,
  setMoving,
  setArchived,
  setStatus,
}: {
  filter: FilterState;
  groupId: string | null;
  selecting: boolean;
  list: ReturnType<typeof useApplicationsList>["list"];
  setFilter: Dispatch<SetStateAction<FilterState>>;
  moving: boolean;
  setMoving: (moving: boolean) => void;
  setArchived: ReturnType<typeof useSetArchived>;
  setStatus: ReturnType<typeof useSetStatus>;
}) {
  const canEditGroup = !filter.archived && !selecting && list.total > 0;
  return filter.company ||
    (groupId === "not_sent" && canEditGroup) ||
    (filter.quietForDays !== null && canEditGroup) ? (
    <div className="grid min-w-0 gap-2">
      {filter.company ? (
        <div
          className="flex min-w-0 items-center justify-between gap-2 text-(length:--text-small) text-foreground-soft"
          data-company-filter-bar
        >
          <span className="min-w-0 truncate">
            Employer:{" "}
            <strong className="font-medium text-foreground">
              {filter.company}
            </strong>
          </span>
          <Button
            aria-label={`Clear employer filter ${filter.company}`}
            onClick={() => setFilter((f) => ({ ...f, company: null }))}
            size="xs"
            type="button"
            variant="outline"
          >
            <X aria-hidden="true" />
            All employers
          </Button>
        </div>
      ) : null}
      {groupId === "not_sent" && canEditGroup ? (
        <div
          className="flex min-w-0 flex-wrap items-center justify-between gap-2 text-(length:--text-small) text-foreground-soft"
          data-not-sent-archive
        >
          <span className="min-w-0">
            These weren’t sent. Archive them to clear the list; receipts and
            history are kept.
          </span>
          <Button
            disabled={moving}
            onClick={() => {
              setMoving(true);
              void setArchived(
                {
                  filter: {
                    statuses: filter.statuses,
                    tag: filter.tag,
                    company: filter.company,
                    text: filter.text,
                    due: filter.due,
                    activity: filter.activity,
                    quietForDays: filter.quietForDays,
                    archived: false,
                  },
                  except: [],
                },
                true,
              ).finally(() => setMoving(false));
            }}
            size="toolbar"
            title="Archive every Not sent application shown (receipts and history are kept)"
            variant="outline"
          >
            <Archive aria-hidden />
            {list.totalCapped
              ? "Archive all"
              : `Archive all ${list.total.toLocaleString()}`}
          </Button>
        </div>
      ) : null}
      {filter.quietForDays !== null && canEditGroup ? (
        <div
          className="flex min-w-0 flex-wrap items-center justify-between gap-2 text-(length:--text-small) text-foreground-soft"
          data-quiet-mark-no-reply
        >
          <span className="min-w-0">
            No news for {filter.quietForDays}+ days. Follow up, or close them
            all as No reply (Undo available).
          </span>
          <Button
            disabled={moving}
            onClick={() => {
              setMoving(true);
              void setStatus(
                {
                  filter: {
                    statuses: filter.statuses,
                    tag: filter.tag,
                    company: filter.company,
                    text: filter.text,
                    due: filter.due,
                    activity: filter.activity,
                    quietForDays: filter.quietForDays,
                    archived: false,
                  },
                  except: [],
                },
                "no_reply",
              ).finally(() => setMoving(false));
            }}
            size="toolbar"
            title="Close every quiet application shown as No reply (receipts kept, Undo available)"
            variant="outline"
          >
            {list.totalCapped
              ? "Mark all as No reply"
              : `Mark all ${list.total.toLocaleString()} as No reply`}
          </Button>
        </div>
      ) : null}
    </div>
  ) : null;
}
