import { useState } from "react";
import type { ActivityFeed, ActivityMove } from "@nestor/contracts";
import { NESTOR_REQUEST_REJECTED_MESSAGE } from "@nestor/contracts";

import { Disclosure } from "@renderer/components/ui/disclosure";
import { Button } from "@renderer/components/ui/button";
import { useToast } from "@renderer/components/ui/toast";
import { describeRedactions } from "../shared/notices/handoff-text";
import { cn } from "@renderer/lib/cn";
import type { BadgeTone } from "../shared/job-finder-types";
import { readActivityFeedNow } from "./use-activity-feed";
import { useDeviceOffline } from "../shared/notices/use-device-offline";
import { JOB_FINDER_ROUTE_PATHS } from "../shared/navigation/job-finder-route-hrefs";
import {
  describeMove,
  describeMovedOn,
  describeUndo,
  toActivityItems,
  type ActivityItem,
} from "./activity-items";

const STATUS_DOT_CLASS = {
  active: "bg-(--info-text)",
  critical: "bg-destructive",
  muted: "bg-foreground-muted",
  neutral: "bg-foreground-muted",
  positive: "bg-(--success-text)",
  warning: "bg-(--warning-text)",
} satisfies Record<BadgeTone, string>;

const CLEARED_ACTIVITY_STORAGE_KEY = "nestor.job-finder.cleared-activity.v2";

function readClearedIds(): ReadonlySet<string> {
  try {
    const stored: unknown = JSON.parse(
      window.localStorage.getItem(CLEARED_ACTIVITY_STORAGE_KEY) ?? "[]",
    );
    return new Set(
      Array.isArray(stored)
        ? stored.filter((value): value is string => typeof value === "string")
        : [],
    );
  } catch {
    return new Set();
  }
}

function ActivityRow(props: {
  item: ActivityItem;
  onOpen: (item: ActivityItem) => void;
}) {
  const { item } = props;
  const detail = describeRedactions(item.detail);
  if (item.postings) {
    return (
      <li>
        <Disclosure
          size="block"
          summaryClassName="px-2 py-2 hover:bg-secondary"
          summary={
            <span className="grid min-w-0 gap-1 break-words">
              <strong className="font-semibold text-foreground tabular-nums">
                {item.title}
              </strong>
              <span
                className="line-clamp-3 text-(length:--text-small) font-normal text-foreground-soft"
                title={detail}
              >
                {detail}
              </span>
            </span>
          }
        >
          <ul className="grid divide-y divide-(--surface-panel-border) pl-4">
            {item.postings.map((posting) => (
              <ActivityRow
                key={posting.id}
                item={posting}
                onOpen={props.onOpen}
              />
            ))}
          </ul>
        </Disclosure>
      </li>
    );
  }
  return (
    <li>
      <button
        className="grid w-full gap-1 rounded-(--radius-field) px-2 py-3 text-left outline-none transition-colors hover:bg-secondary focus-ring"
        data-activity-kind={item.kind}
        data-activity-status={item.status}
        onClick={() => props.onOpen(item)}
        type="button"
      >
        <span className="flex items-start justify-between gap-2">
          <strong className="min-w-0 flex-1 break-words font-semibold text-foreground">
            {item.title}
          </strong>
          <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap text-(length:--text-small) text-foreground-soft">
            <span
              aria-hidden="true"
              className={cn(
                "size-1.5 rounded-full",
                STATUS_DOT_CLASS[item.tone],
              )}
            />
            {item.badge}
          </span>
        </span>
        <span
          className="line-clamp-3 wrap-anywhere text-(length:--text-small) text-foreground-soft"
          title={detail}
        >
          {detail}
        </span>
      </button>
    </li>
  );
}

function MoveRow(props: { move: ActivityMove }) {
  const { move } = props;
  const [undoing, setUndoing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { showToast } = useToast();
  const { title, detail } = describeMove(move);
  const movedOn = describeMovedOn(move);
  async function undo() {
    setUndoing(true);
    setError(null);
    try {
      const result = await window.nestor.jobs.run("undo_move", {
        moveId: move.id,
      });
      const partial = describeUndo(move, result.moved);
      if (partial) showToast({ ...partial, tone: "warning" });
      // The move is spent; reading now drops it.
      readActivityFeedNow();
    } catch {
      setError("Undo did not work. Try again.");
      setUndoing(false);
    }
  }
  return (
    <li className="grid gap-1 px-2 py-2.5">
      <span className="flex items-start justify-between gap-2">
        <span className="grid min-w-0 gap-0.5">
          <strong className="break-words font-semibold text-foreground">
            {title}
          </strong>
          <span className="break-words text-(length:--text-small) text-foreground-soft">
            {detail}
          </span>
          {movedOn ? (
            <span className="text-(length:--text-small) text-foreground-muted">
              {movedOn}
            </span>
          ) : null}
        </span>
        {move.stillThere > 0 ? (
          <Button
            disabled={undoing}
            onClick={() => void undo()}
            pending={undoing}
            size="compact"
            type="button"
            variant="ghost"
          >
            Undo
          </Button>
        ) : (
          <span className="shrink-0 text-(length:--text-small) text-foreground-muted">
            Moved on since
          </span>
        )}
      </span>
      {error ? (
        <span
          className="text-(length:--text-small) text-destructive"
          role="alert"
        >
          {error}
        </span>
      ) : null}
    </li>
  );
}

/**
 * The panel while its first read is on the way: the "Running now" heading
 * and two rows shaped like `ActivityRow` (title and status, then the detail
 * line), so the rows that arrive take the same places.
 */
function ActivityPanelSkeleton() {
  return (
    <div aria-busy="true" className="grid gap-4" data-activity-loading>
      <span className="sr-only">Loading activity</span>
      <section aria-hidden="true" className="grid gap-2">
        <h3 className="text-(length:--text-tiny) tracking-(--tracking-label) text-foreground-muted">
          Running now
        </h3>
        <ul className="grid divide-y divide-(--surface-panel-border)">
          {["w-2/5", "w-1/2"].map((width) => (
            <li className="grid gap-1 px-2 py-2.5" key={width}>
              <span className="flex h-6 items-center justify-between gap-2">
                <span className={`skeleton block h-3.5 ${width}`} />
                <span className="skeleton block h-5 w-16 rounded-full" />
              </span>
              <span className="flex h-5 items-center">
                <span className="skeleton block h-3 w-3/5" />
              </span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

/**
 * The open Activity panel's rows: what Job Finder is doing, then what it
 * finished in the last day. Each opens the screen that shows that work.
 */
export function ActivityPanel(props: {
  failed: boolean;
  feed: ActivityFeed | null;
  onOpen: (href: string) => void;
}) {
  const [clearedIds, setClearedIds] = useState(readClearedIds);
  const offline = useDeviceOffline();
  if (!props.feed)
    return props.failed ? (
      <p
        className="flex flex-wrap items-center justify-between gap-2 px-1 text-(length:--text-small) text-foreground-soft"
        role="alert"
      >
        Activity could not be read.
        <Button
          onClick={readActivityFeedNow}
          size="compact"
          type="button"
          variant="soft"
        >
          Try again
        </Button>
      </p>
    ) : (
      <ActivityPanelSkeleton />
    );
  const { running, waiting, finished } = toActivityItems(
    props.feed,
    offline,
    clearedIds,
  );
  const { moreQueuedApplications = 0, moreQueuedResumes = 0 } = props.feed;
  const waitingCount =
    waiting.length + moreQueuedApplications + moreQueuedResumes;
  const visibleFinished = finished.filter((item) => !clearedIds.has(item.id));
  const open = (item: ActivityItem) => props.onOpen(item.href);

  function clearFinished() {
    const next = new Set(clearedIds);
    for (const item of visibleFinished) {
      for (const entry of item.postings ?? [item]) next.add(entry.id);
    }
    setClearedIds(next);
    try {
      window.localStorage.setItem(
        CLEARED_ACTIVITY_STORAGE_KEY,
        JSON.stringify([...next].slice(-200)),
      );
    } catch {
      // The panel still clears this session when local storage is unavailable.
    }
  }

  return (
    <div className="grid gap-4">
      {props.feed.requestRejected ? (
        <p
          className="px-1 text-(length:--text-small) text-foreground-soft"
          role="status"
        >
          {NESTOR_REQUEST_REJECTED_MESSAGE}
        </p>
      ) : null}
      <section aria-label="Running now" className="grid gap-2">
        <h3 className="text-(length:--text-tiny) tracking-(--tracking-label) text-foreground-muted">
          Running now
        </h3>
        {running.length === 0 ? (
          <p className="text-(length:--text-small) text-foreground-soft">
            Nothing is running. Searches, resume writing and applications show
            here while they work.
          </p>
        ) : (
          <ul className="grid divide-y divide-(--surface-panel-border)">
            {running.map((item) => (
              <ActivityRow item={item} key={item.id} onOpen={open} />
            ))}
          </ul>
        )}
      </section>
      {waitingCount > 0 ? (
        <section aria-label="Waiting" className="grid gap-2">
          <h3 className="text-(length:--text-tiny) tracking-(--tracking-label) text-foreground-muted">
            Waiting · {waitingCount.toLocaleString()}
          </h3>
          <ul className="grid divide-y divide-(--surface-panel-border)">
            {waiting.map((item) => (
              <ActivityRow item={item} key={item.id} onOpen={open} />
            ))}
          </ul>
          {moreQueuedApplications > 0 ? (
            <Button
              onClick={() => props.onOpen(JOB_FINDER_ROUTE_PATHS.applications)}
              size="compact"
              type="button"
              variant="ghost"
            >
              See {moreQueuedApplications.toLocaleString()} more in Applications
            </Button>
          ) : null}
          {moreQueuedResumes > 0 ? (
            <Button
              onClick={() => props.onOpen(JOB_FINDER_ROUTE_PATHS.reviewQueue)}
              size="compact"
              type="button"
              variant="ghost"
            >
              See {moreQueuedResumes.toLocaleString()} more in Shortlisted
            </Button>
          ) : null}
        </section>
      ) : null}
      {visibleFinished.length > 0 ? (
        <section aria-label="Finished in the last day" className="grid gap-2">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-(length:--text-tiny) tracking-(--tracking-label) text-foreground-muted">
              Finished in the last day
            </h3>
            <Button
              onClick={clearFinished}
              size="compact"
              type="button"
              variant="ghost"
            >
              Clear finished
            </Button>
          </div>
          <ul className="grid divide-y divide-(--surface-panel-border)">
            {visibleFinished.map((item) => (
              <ActivityRow item={item} key={item.id} onOpen={open} />
            ))}
          </ul>
        </section>
      ) : null}
      {props.feed.moves.length > 0 ? (
        <section aria-label="Your recent moves" className="grid gap-2">
          <h3 className="text-(length:--text-tiny) tracking-(--tracking-label) text-foreground-muted">
            Your recent moves
          </h3>
          <ul className="grid divide-y divide-(--surface-panel-border)">
            {props.feed.moves.map((move) => (
              <MoveRow key={move.id} move={move} />
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
