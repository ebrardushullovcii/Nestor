import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type {
  NeedsYouAnswerGroup,
  NeedsYouAnswerScope,
  NeedsYouTriage,
  NeedsYouTriageItem,
  ProfileAnswerTarget,
} from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import {
  FILTER_CHIP_ACTIVE_CLASS,
  FILTER_CHIP_CLASS,
} from "@renderer/components/ui/chip";
import { Disclosure } from "@renderer/components/ui/disclosure";
import { cn } from "@renderer/lib/cn";
import { runTriage, useUndoableAction } from "./use-triage";
import { AnswerCard, Bucket, WriteCard } from "./triage-cards";
import { PageGroup } from "./page-steps";
import {
  DAY_MS,
  STALE_DAYS,
  STEP_TITLE,
  companiesLine,
  plural,
} from "./triage-format";

function stale(openedAt: string, now: number): boolean {
  return now - Date.parse(openedAt) > STALE_DAYS * DAY_MS;
}

/** Every unit on the workbench, as the bulk bar and quick chips see them. */
function units(triage: NeedsYouTriage) {
  const now = Date.now();
  const answer = triage.answerOnce.map((group) => ({
    ids: group.taskIds,
    closed: group.closed,
    antiBot: false,
    roleSpecific: group.suggestedScope === "employer",
    stale: stale(group.oldestOpenedAt, now),
  }));
  const items = [
    ...triage.onPage.flatMap((group) => group.items),
    ...triage.writeUpload,
  ].map((item) => ({
    ids: [item.task.id],
    closed: item.closed,
    antiBot: item.antiBot,
    roleSpecific: item.bucket === "write_upload",
    stale: stale(item.task.openedAt, now),
  }));
  return [...answer, ...items];
}

const QUICK = [
  { key: "antiBot", label: "Anti-bot" },
  { key: "closed", label: "Closed" },
  { key: "roleSpecific", label: "Role-specific" },
  { key: "stale", label: `Stale >${STALE_DAYS}d` },
] as const;

/**
 * Needs you as three calm buckets, most leverage first: questions answered
 * once for every application that asks them, steps done on a page, and
 * employer-specific writing or uploads. Every action is one click and comes
 * with ten seconds of Undo.
 */
export function TriageWorkbench(props: {
  triage: NeedsYouTriage;
  setTriage: (update: (value: NeedsYouTriage) => NeedsYouTriage) => void;
  refresh: () => Promise<void>;
  /** Above the buckets: AI account and other notices. */
  notices?: ReactNode;
}) {
  const { triage, setTriage, refresh } = props;
  const undoable = useUndoableAction(refresh);
  const [selected, setSelected] = useState<ReadonlySet<number>>(new Set());
  const [busy, setBusy] = useState(false);
  const inputs = useRef(new Map<string, HTMLElement>());
  const [focusNext, setFocusNext] = useState<string | null>(null);
  const all = useMemo(() => units(triage), [triage]);
  // Items that closed since they were picked are no longer selected.
  const open = useMemo(() => new Set(all.flatMap((unit) => unit.ids)), [all]);
  const chosen = useMemo(
    () => [...selected].filter((id) => open.has(id)),
    [selected, open],
  );
  useEffect(() => {
    if (!focusNext) return;
    // The next card, or the first one left when it closed too (a linked
    // question answered along with this one).
    const first = triage.answerOnce[0]?.key;
    const target =
      inputs.current.get(focusNext) ??
      (first ? inputs.current.get(first) : undefined);
    setFocusNext(null);
    target?.focus();
  }, [focusNext, triage]);

  /** Takes items off the screen at once; the next read confirms it. */
  const drop = (ids: readonly number[]) => {
    const gone = new Set(ids);
    const keep = (item: NeedsYouTriageItem) => !gone.has(item.task.id);
    setTriage((value) => ({
      ...value,
      answerOnce: value.answerOnce.filter(
        (group) => !group.taskIds.some((id) => gone.has(id)),
      ),
      onPage: value.onPage
        .map((group) => ({ ...group, items: group.items.filter(keep) }))
        .filter((group) => group.items.length > 0),
      writeUpload: value.writeUpload.filter(keep),
    }));
    setSelected((value) => new Set([...value].filter((id) => !gone.has(id))));
  };
  const act = async (work: () => Promise<boolean>) => {
    setBusy(true);
    try {
      return await work();
    } finally {
      setBusy(false);
    }
  };
  const skip = (ids: readonly number[]) =>
    act(async () => {
      const result = await undoable(
        () => runTriage("skip_needs_you", { taskIds: [...ids] }),
        (result) => {
          const kept = result.kept
            ? ` ${plural(result.kept, "application is", "applications are")} left as they are: running, waiting for a sent form's proof, or closed.`
            : "";
          if (result.skipped)
            return `Skipped ${plural(result.skipped, "application", "applications")}.${kept}`;
          if (result.closedItems)
            return "Closed. No application was waiting on it.";
          return {
            title: kept
              ? `Nothing skipped.${kept}`
              : "Nothing skipped: a job site sign-in stays until you sign in.",
            tone: "warning",
          };
        },
      );
      // Cards leave only when something closed; the next read shows the rest.
      if (result && (result.skipped || result.closedItems)) drop(ids);
      return result !== null;
    });
  const park = (ids: readonly number[], parked: boolean) =>
    act(async () => {
      const done = await undoable(
        () => runTriage("park_needs_you", { taskIds: [...ids], parked }),
        (result) =>
          parked
            ? `Parked ${plural(result.changed, "item", "items")}. Other jobs at these employers continue.`
            : `Brought back ${plural(result.changed, "item", "items")}.`,
      );
      if (done && parked) drop(ids);
      return done !== null;
    });
  const archive = (ids: readonly number[]) =>
    act(
      async () =>
        (await undoable(
          () => runTriage("archive_closed_needs_you", { taskIds: [...ids] }),
          (result) =>
            `Archived ${plural(result.archived, "closed item", "closed items")}.`,
        )) !== null,
    );
  const answerGroup = (
    group: NeedsYouAnswerGroup,
    answer: string,
    scope: NeedsYouAnswerScope,
    target: ProfileAnswerTarget | null,
  ) =>
    act(async () => {
      const index = triage.answerOnce.findIndex(
        (entry) => entry.key === group.key,
      );
      const next =
        triage.answerOnce[index + 1]?.key ??
        triage.answerOnce[index - 1]?.key ??
        null;
      const done = await undoable(
        () =>
          runTriage("answer_needs_you_group", {
            taskIds: group.taskIds,
            answer,
            answerScope: scope,
            // null keeps it to saved answers; no Profile field is written.
            ...(scope === "global" ? { profileTarget: target } : {}),
          }),
        (result) =>
          [
            result.savedToProfile ? "Saved to Profile." : "Saved.",
            result.queued
              ? `${plural(result.queued, "application continues", "applications continue")}.`
              : "",
            result.leftOpen.length
              ? `${plural(result.leftOpen.length, "item needs", "items need")} a different answer.`
              : "",
          ]
            .filter(Boolean)
            .join(" "),
      );
      if (done) {
        drop(group.taskIds);
        setFocusNext(next);
      }
      return done !== null;
    });
  const answerItem = (item: NeedsYouTriageItem, answer: string) =>
    act(async () => {
      const done = await undoable(
        () =>
          runTriage("answer_needs_you_group", {
            taskIds: [item.task.id],
            answer,
            answerScope: "employer",
          }),
        (result) =>
          result.queued
            ? `Saved. ${plural(result.queued, "application continues", "applications continue")}.`
            : "Saved.",
      );
      if (done) drop([item.task.id]);
      return done !== null;
    });

  const toggle = (ids: readonly number[], on: boolean) =>
    setSelected((value) => {
      const next = new Set(value);
      for (const id of ids) {
        if (on) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  const isOn = (ids: readonly number[]) =>
    ids.length > 0 && ids.every((id) => selected.has(id));
  const closedChosen = all
    .filter((unit) => unit.closed && unit.ids.some((id) => selected.has(id)))
    .flatMap((unit) => unit.ids);
  // Parked items count too: the sweep archives every closed one.
  const closedAll = [
    ...all.filter((unit) => unit.closed).flatMap((u) => u.ids),
    ...triage.parked.filter((item) => item.closed).map((item) => item.task.id),
  ];
  const empty =
    triage.answerOnce.length === 0 &&
    triage.onPage.length === 0 &&
    triage.writeUpload.length === 0;

  return (
    <div className="grid gap-10 pb-16" data-needs-workbench>
      {props.notices}
      {empty ? (
        <p className="py-10 text-center text-foreground-soft" role="status">
          {triage.parked.length
            ? "Nothing else needs you. Parked items wait below."
            : "Nothing needs you."}
        </p>
      ) : (
        <div
          aria-label="Bulk actions"
          className="sticky top-0 z-10 -mx-1 grid gap-3 border-b border-(--surface-panel-border) bg-background px-1 py-3"
          role="toolbar"
        >
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-(length:--text-small) text-foreground-muted">
              Select
            </span>
            {QUICK.map((quick) => {
              const ids = all
                .filter((unit) => unit[quick.key])
                .flatMap((unit) => unit.ids);
              const on = isOn(ids);
              return (
                <button
                  aria-pressed={on}
                  className={cn(
                    FILTER_CHIP_CLASS,
                    on && FILTER_CHIP_ACTIVE_CLASS,
                  )}
                  disabled={ids.length === 0}
                  key={quick.key}
                  onClick={() => toggle(ids, !on)}
                  type="button"
                >
                  {quick.label} {ids.length.toLocaleString()}
                </button>
              );
            })}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span
              aria-live="polite"
              className="min-w-24 text-(length:--text-small) text-foreground-soft"
            >
              {chosen.length
                ? `${plural(chosen.length, "item", "items")} selected`
                : "Nothing selected"}
            </span>
            <Button
              disabled={busy || chosen.length === 0}
              onClick={() => void skip(chosen)}
              size="sm"
              variant="outline"
            >
              Skip selected
            </Button>
            <Button
              disabled={busy || chosen.length === 0}
              onClick={() => void park(chosen, true)}
              size="sm"
              variant="outline"
            >
              Park
            </Button>
            <Button
              disabled={
                busy ||
                (chosen.length ? closedChosen.length : closedAll.length) === 0
              }
              onClick={() =>
                void archive(chosen.length ? closedChosen : closedAll)
              }
              size="sm"
              variant="outline"
            >
              Archive closed{" "}
              {(chosen.length
                ? closedChosen.length
                : closedAll.length
              ).toLocaleString()}
            </Button>
            {chosen.length ? (
              <Button
                onClick={() => setSelected(new Set())}
                size="sm"
                variant="ghost"
              >
                Clear
              </Button>
            ) : null}
          </div>
        </div>
      )}

      {triage.answerOnce.length ? (
        <Bucket
          count={triage.answerOnce.length}
          description="One answer continues every application that asks it."
          title="Answer once"
        >
          {triage.answerOnce.map((group) => (
            <AnswerCard
              busy={busy}
              group={group}
              inputRef={(element) => {
                if (element) inputs.current.set(group.key, element);
                else inputs.current.delete(group.key);
              }}
              key={group.key}
              onSave={(answer, scope, target) =>
                answerGroup(group, answer, scope, target)
              }
              onSelect={(on) => toggle(group.taskIds, on)}
              onSkip={() => void skip(group.taskIds)}
              selected={isOn(group.taskIds)}
            />
          ))}
        </Bucket>
      ) : null}

      {triage.onPage.length ? (
        <Bucket
          count={triage.onPage.reduce((sum, g) => sum + g.items.length, 0)}
          description="Open the page, do the step yourself, then tell Nestor to check."
          title="Do on a page"
        >
          {triage.onPage.map((group) => (
            <PageGroup
              busy={busy}
              group={group}
              isOn={isOn}
              key={group.key}
              onPark={(ids) => void park(ids, true)}
              onResolved={(id) => drop([id])}
              onSelect={toggle}
              onSkip={(ids) => void skip(ids)}
            />
          ))}
        </Bucket>
      ) : null}

      {triage.writeUpload.length ? (
        <Bucket
          count={triage.writeUpload.length}
          description="Answers and files for one employer."
          title="Write or upload"
        >
          {triage.writeUpload.map((item) => (
            <WriteCard
              busy={busy}
              item={item}
              key={item.task.id}
              onAnswer={(answer) => answerItem(item, answer)}
              onSelect={(on) => toggle([item.task.id], on)}
              onSkip={() => void skip([item.task.id])}
              selected={isOn([item.task.id])}
            />
          ))}
        </Bucket>
      ) : null}

      {triage.parked.length ? (
        <Disclosure
          summary={`Parked ${triage.parked.length.toLocaleString()}`}
          contentClassName="grid gap-3 pt-3"
        >
          {triage.parked.map((item) => (
            <div
              className="flex flex-wrap items-center justify-between gap-3 rounded-(--radius-panel) border border-(--surface-panel-border) px-4 py-3"
              key={item.task.id}
            >
              <div className="grid min-w-0 gap-0.5">
                <span className="break-words text-sm">
                  {item.task.prompt.trim() || STEP_TITLE[item.task.kind]}
                </span>
                {item.companies.length ? (
                  <span className="text-(length:--text-small) text-foreground-muted">
                    {companiesLine(item.companies)}
                  </span>
                ) : null}
              </div>
              <div className="flex gap-2">
                <Button
                  disabled={busy}
                  onClick={() => void park([item.task.id], false)}
                  size="sm"
                  variant="outline"
                >
                  Unpark
                </Button>
                <Button
                  disabled={busy}
                  onClick={() => void skip([item.task.id])}
                  size="sm"
                  variant="ghost"
                >
                  Skip
                </Button>
              </div>
            </div>
          ))}
        </Disclosure>
      ) : null}
    </div>
  );
}
