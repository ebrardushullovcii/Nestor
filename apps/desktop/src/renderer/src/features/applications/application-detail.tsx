import {
  applicationPageUrl,
  CLOSED_TRACKER_STATUSES,
  TRACKER_STATUS_LABEL,
  type TrackerEvent,
  type TrackerChange,
  type TrackerSelectionInput,
  type TrackerStatus,
} from "@nestor/contracts";
import { Archive, ArchiveRestore, ExternalLink, Trash2, X } from "lucide-react";
import { useId, useState, type FormEvent } from "react";

import { Button } from "@renderer/components/ui/button";
import { Checkbox } from "@renderer/components/ui/checkbox";
import { Disclosure } from "@renderer/components/ui/disclosure";
import { Input } from "@renderer/components/ui/input";
import { SegmentedControl } from "@renderer/components/ui/segmented-control";
import { Textarea } from "@renderer/components/ui/textarea";
import { useToast } from "@renderer/components/ui/toast";
import { openUrlInJobFinderBrowser } from "@renderer/features/job-finder/components/open-outside-links";
import { StatusBadge } from "@renderer/features/job-finder/components/status-badge";
import {
  effectiveApplicationWorkState,
  isUnfilledDeclinedApplication,
} from "@renderer/features/job-finder/lib/application-work-state";
import {
  DetailSheetBack,
  EmptyPane,
  type BesideList,
  LIST_DETAIL_REGION_ID,
  ListReadError,
} from "@renderer/features/job-lists";
import { cn } from "@renderer/lib/cn";

import {
  describeDue,
  describeStatus,
  formatDay,
  formatWhen,
  isQuietAppliedRow,
  OPEN_STATUSES,
  WORK_HINT,
} from "./tracker-format";
import {
  ApplicationWork,
  StopApply,
  useApplicationWork,
} from "./application-work";
import { applyFailureLine } from "./apply-failure";
import { isRecordedEmployerForm, JobPosting } from "./job-posting";
import { describeRecord } from "./sent-review";
import { describeError, useApplication } from "./use-application";

/** The one detail-pane frame, shared with Find jobs' job details. */
const DETAIL_FRAME_CLASS =
  "surface-panel-shell h-full overflow-hidden rounded-(--radius-panel) border border-(--surface-panel-border)";

/** A top-level section of the detail starts on a hairline, never in a box. */
const SECTION_RULE_CLASS =
  "min-w-0 border-t border-(--surface-panel-border) pt-5";

const JUMP_LABEL = {
  resume: "Resume",
  letter: "Cover letter",
  answers: "Answers",
  job: "Job posting",
  timeline: "Timeline",
} as const;

/**
 * Jump links over a sent record, so a long form's answers never stand
 * between the person and the posting or the timeline. Each names only a
 * section the pane draws, and moves focus to its heading.
 */
function RecordJumps(props: { letter: boolean; answers: number }) {
  const sections = (
    [
      "resume",
      props.letter ? "letter" : null,
      props.answers > 0 ? "answers" : null,
      "job",
      "timeline",
    ] as const
  ).filter((value): value is keyof typeof JUMP_LABEL => value !== null);
  const jump = (target: HTMLElement, section: keyof typeof JUMP_LABEL) => {
    const node = target
      .closest("[data-job-detail-id]")
      ?.querySelector<HTMLElement>(`[data-record-section="${section}"]`);
    if (!node) return;
    const reduce = window.matchMedia?.(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    // Only the detail's own scroll region moves: scrollIntoView would also
    // scroll the locked screen around it, taking the list and header along.
    const scroller = node.closest<HTMLElement>(
      "[data-locked-pane-scroll-region]",
    );
    if (scroller) {
      scroller.scrollTo({
        top:
          scroller.scrollTop +
          node.getBoundingClientRect().top -
          scroller.getBoundingClientRect().top -
          16,
        behavior: reduce ? "auto" : "smooth",
      });
    }
    node.querySelector<HTMLElement>("h3, h4")?.focus({ preventScroll: true });
  };
  return (
    <nav
      aria-label="Sections"
      className="-mb-1 flex min-w-0 flex-wrap items-center gap-1.5"
      data-record-jumps
    >
      {sections.map((section) => (
        <button
          className="inline-flex h-7 items-center gap-1.5 rounded-full border border-(--surface-panel-border) px-2.5 text-xs font-medium text-foreground-soft transition-[background-color,color,border-color] duration-(--duration-fast) outline-none hover:border-(--control-border-hover) hover:bg-accent hover:text-foreground focus-ring"
          key={section}
          onClick={(event) => jump(event.currentTarget, section)}
          type="button"
        >
          {JUMP_LABEL[section]}
          {section === "answers" ? (
            <span className="tabular-nums text-foreground-muted">
              {props.answers}
            </span>
          ) : null}
        </button>
      ))}
    </nav>
  );
}

type AddKind = "reply" | "interview" | "reminder" | "note";

interface ApplicationDraft {
  kind: AddKind;
  title: string;
  body: string;
  due: string;
  place: string;
  tag: string;
}
const EMPTY_DRAFT: ApplicationDraft = {
  kind: "reply",
  title: "",
  body: "",
  due: "",
  place: "",
  tag: "",
};

const ADD_LABEL: Record<AddKind, string> = {
  reply: "Reply",
  interview: "Interview",
  reminder: "Reminder",
  note: "Note",
};

const TITLE_HINT: Record<AddKind, string> = {
  reply: "Who wrote and what they said, in a line",
  interview: "Phone screen with the recruiter",
  reminder: "Follow up if no news",
  note: "Anything worth remembering",
};

/** Every local tracker change offers the same guarded store Undo. */
export function useTrackerChangeToast() {
  const { showToast } = useToast();
  return (title: string, change: TrackerChange) => {
    const undoId = change.undoId;
    showToast({
      ...(undoId === null ? {} : { id: `tracker-change-${undoId}` }),
      title,
      tone: "success",
      ...(undoId === null
        ? {}
        : {
            action: {
              label: "Undo",
              onClick: () => {
                void window.nestor.tracker
                  .run("undo_tracker_change", { undoId })
                  .then((result) =>
                    showToast({
                      title: result.changed
                        ? "Tracker change undone"
                        : "Nothing changed",
                      ...(result.changed ? { tone: "success" as const } : {}),
                      ...(result.skipped
                        ? { description: "Later edits were kept." }
                        : {}),
                    }),
                  )
                  .catch((error: unknown) =>
                    showToast({ title: describeError(error), tone: "warning" }),
                  );
              },
            },
          }),
    });
  };
}

/** Moves applications to a status, says so, and offers Undo. */
export function useSetStatus() {
  const { showToast } = useToast();
  const showChange = useTrackerChangeToast();
  return async (selection: TrackerSelectionInput, status: TrackerStatus) => {
    if (status === "applying" || status === "not_sent") return;
    try {
      const result = await window.nestor.tracker.run("set_status", {
        selection,
        status,
      });
      showChange(
        result.changed === 0
          ? "Nothing changed"
          : `${result.changed === 1 ? "Moved" : `Moved ${result.changed} applications`} to ${TRACKER_STATUS_LABEL[status]}`,
        result,
      );
    } catch (error) {
      showToast({ title: describeError(error), tone: "warning" });
    }
  };
}

export function isArchivableStatus(status: TrackerStatus): boolean {
  return status === "not_sent" || CLOSED_TRACKER_STATUSES.includes(status);
}

/** Archives or restores inactive/closed applications while preserving receipts and history. */
export function useSetArchived() {
  const { showToast } = useToast();
  const showChange = useTrackerChangeToast();
  return async (selection: TrackerSelectionInput, archived: boolean) => {
    try {
      const result = await window.nestor.tracker.run("set_archived", {
        selection,
        archived,
      });
      showChange(
        result.changed === 0
          ? archived
            ? "Nothing to archive (only inactive or closed applications can be archived)"
            : "Nothing changed"
          : archived
            ? `${result.changed === 1 ? "Archived application" : `Archived ${result.changed} applications`} (receipts kept)`
            : `${result.changed === 1 ? "Restored application" : `Restored ${result.changed} applications`}`,
        result,
      );
      return result.changed;
    } catch (error) {
      showToast({ title: describeError(error), tone: "warning" });
      return 0;
    }
  };
}

/** One application: where it stands, what is next, and its history. */
export function ApplicationDetail(props: {
  jobId: number | null;
  /** Stacked under a sheet: closes the sheet back to the list. */
  onBack?: () => void;
  /**
   * Draw the shared detail frame (bordered panel, header over a scrolling
   * body), as Find jobs, Shortlisted and Needs you do. Off inside the
   * board's sheet, which is that frame already.
   */
  framed?: boolean;
  /** The list beside it: with nothing in it, there is nothing to pick. */
  list?: BesideList;
}) {
  const framed = props.framed ?? true;
  const { application, error: readError, reload } = useApplication(props.jobId);
  const work = useApplicationWork(props.jobId);
  const { showToast } = useToast();
  const setStatus = useSetStatus();
  const setArchived = useSetArchived();
  const showChange = useTrackerChangeToast();
  const [archiving, setArchiving] = useState(false);
  const [markingNoReply, setMarkingNoReply] = useState(false);
  const [drafts, setDrafts] = useState<Record<number, ApplicationDraft>>({});
  const [composer, setComposer] = useState(false);
  const { kind, title, body, due, place, tag } =
    props.jobId === null ? EMPTY_DRAFT : (drafts[props.jobId] ?? EMPTY_DRAFT);
  const editDraft = (patch: Partial<ApplicationDraft>) => {
    const id = props.jobId;
    if (id === null) return;
    setDrafts((current) => ({
      ...current,
      [id]: { ...(current[id] ?? EMPTY_DRAFT), ...patch },
    }));
  };

  if (!application || application.job.id !== props.jobId) {
    if (props.jobId === null)
      return (
        <EmptyPane label="Application details" list={props.list}>
          Pick an application to see where it stands.
        </EmptyPane>
      );
    if (readError)
      return (
        <section
          aria-label="Application details"
          className={cn(
            "flex min-h-0 min-w-0 flex-col",
            framed && DETAIL_FRAME_CLASS,
          )}
          data-application-read-error
          id={LIST_DETAIL_REGION_ID}
        >
          {props.onBack ? <DetailSheetBack onBack={props.onBack} /> : null}
          <div className="grid flex-1 place-items-center p-6">
            <ListReadError
              error={readError}
              kept="The application is unchanged, and anything you were writing in it is kept."
              onRetry={() => void reload()}
              what="This application"
            />
          </div>
        </section>
      );
    return (
      <section
        aria-busy="true"
        className={cn(
          "grid min-h-0 place-items-center p-8 text-sm text-foreground-soft",
          framed && DETAIL_FRAME_CLASS,
        )}
        id={LIST_DETAIL_REGION_ID}
      >
        Opening…
      </section>
    );
  }

  const { job, row, events } = application;
  const record = work ? describeRecord(work) : null;
  const unfilledDeclined = work
    ? isUnfilledDeclinedApplication(work)
    : isUnfilledDeclinedApplication({ state: row.work, error: row.workError });
  const effectiveWork = record?.sent
    ? "submitted"
    : work?.receipt?.outcome === "outcome_uncertain"
      ? "uncertain"
      : work?.receipt?.outcome === "not_submitted" && row.work === "stopped"
        ? "stopped"
        : work
          ? effectiveApplicationWorkState(work)
          : effectiveApplicationWorkState({
              state: row.work,
              error: row.workError,
            });
  const stopReason =
    work?.application.state === "stopped"
      ? work.application.error?.trim() || null
      : !work && row.work === "stopped"
        ? row.workError?.trim() || null
        : null;
  const applyOwned = row.status === "applying" || row.status === "not_sent";
  const status = describeStatus(
    applyOwned
      ? { status: row.status, work: effectiveWork, workError: row.workError }
      : row,
  );
  const dated = kind === "interview" || kind === "reminder";
  const formUrl = work?.reviewCard?.pageUrl ?? null;
  const hideFormLinks =
    row.work === "uncertain" ||
    (work?.application.state === "uncertain" && !work.receipt) ||
    work?.receipt?.outcome === "outcome_uncertain";
  const hideListingLink =
    hideFormLinks &&
    isRecordedEmployerForm(job.url, formUrl ? URL.parse(formUrl) : null);

  const run = async (work: () => Promise<TrackerChange>, done: string) => {
    try {
      const result = await work();
      showChange(done, result);
      return true;
    } catch (error) {
      showToast({ title: describeError(error), tone: "warning" });
      return false;
    }
  };

  const add = async (event: FormEvent) => {
    event.preventDefault();
    if (!title.trim() || (dated && !due)) return;
    const ok = await run(
      () =>
        window.nestor.tracker.run("add_event", {
          jobId: job.id,
          kind,
          title: title.trim(),
          body: body.trim() || null,
          dueAt: dated ? new Date(due).toISOString() : null,
          place: kind === "interview" ? place.trim() || null : null,
        }),
      `${ADD_LABEL[kind]} added`,
    );
    if (ok) {
      editDraft({ title: "", body: "", due: "", place: "" });
    }
  };

  const addTag = async (event: FormEvent) => {
    event.preventDefault();
    const value = tag.trim();
    if (!value) return;
    const ok = await run(
      () =>
        window.nestor.tracker.run("set_tags", {
          selection: { ids: [job.id] },
          add: [value],
        }),
      `Tagged ${value}`,
    );
    if (ok) editDraft({ tag: "" });
  };

  const composerOpen = composer || Boolean(title || body || due || place);

  return (
    <section
      aria-label={`Application to ${job.company}`}
      data-job-detail-id={job.id}
      className={cn(
        "flex min-h-0 min-w-0 flex-col",
        framed
          ? DETAIL_FRAME_CLASS
          : "gap-4 overflow-y-auto stacked:rounded-(--radius-panel) stacked:bg-(--background) stacked:p-3",
      )}
      data-locked-pane-scroll-region={framed ? undefined : true}
      id={LIST_DETAIL_REGION_ID}
    >
      {props.onBack ? <DetailSheetBack onBack={props.onBack} /> : null}
      {readError ? (
        <ListReadError
          error={readError}
          inline
          inlineText="Couldn’t read the latest for this application. What you see, and anything you were writing, is kept."
          onRetry={() => void reload()}
          what="This application"
        />
      ) : null}
      {/* Led by where it stands and what is next; logging a reply or an
          interview is one step away, not the biggest thing on the pane. */}
      <header
        className={cn(
          "grid min-w-0 shrink-0 grid-cols-[minmax(0,1fr)] gap-4",
          framed && "border-b border-(--surface-panel-border) px-6 py-5",
        )}
      >
        <div className="flex min-w-0 items-start gap-3">
          <div className="min-w-0 flex-1">
            <h2 className="min-w-0 break-words font-display text-(length:--text-heading-2) font-semibold text-(--text-headline)">
              {job.title}
            </h2>
            <p className="mt-0.5 flex min-w-0 flex-wrap items-baseline gap-x-1.5 gap-y-0.5 text-(length:--text-description) text-foreground-soft">
              {[
                job.company,
                job.location,
                row.appliedAt ? `Applied ${formatDay(row.appliedAt)}` : null,
              ]
                .filter((item): item is string => Boolean(item))
                .map((item, index) => (
                  <span
                    className="min-w-0 whitespace-normal break-words"
                    key={`${index}:${item}`}
                  >
                    {index > 0 ? (
                      <span aria-hidden="true" className="mr-1.5">
                        ·
                      </span>
                    ) : null}
                    {item}
                  </span>
                ))}
            </p>
          </div>
          {!hideListingLink ? (
            <Button
              className="shrink-0"
              onClick={() => openUrlInJobFinderBrowser(job.url)}
              size="toolbar"
              variant="ghost"
            >
              <ExternalLink aria-hidden />
              Listing
            </Button>
          ) : null}
        </div>

        {row.archivedAt ? (
          <div
            className="flex flex-wrap items-center justify-between gap-2 rounded-(--radius-field) border border-(--surface-panel-border) bg-(--surface-muted) px-3 py-2 text-sm"
            data-archived-banner
          >
            <span className="min-w-0 text-foreground-soft">
              Archived {formatDay(row.archivedAt)} · Receipts, answers, and
              timeline are preserved.
            </span>
            <Button
              data-restore-application
              disabled={archiving}
              onClick={() => {
                setArchiving(true);
                void setArchived({ ids: [job.id] }, false).finally(() =>
                  setArchiving(false),
                );
              }}
              size="toolbar"
              type="button"
              variant="outline"
            >
              <ArchiveRestore aria-hidden />
              Restore
            </Button>
          </div>
        ) : null}

        {applyOwned ? (
          <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-1">
            {/* Stop rides on Apply's status line, quiet, so the forward
                actions below keep one row. */}
            <div className="flex min-h-6 min-w-0 flex-wrap items-center justify-between gap-2">
              <StatusBadge tone={status.tone}>{status.label}</StatusBadge>
              <div className="flex items-center gap-2">
                {!row.archivedAt && row.status === "not_sent" ? (
                  <Button
                    data-archive-application
                    disabled={archiving}
                    onClick={() => {
                      setArchiving(true);
                      void setArchived({ ids: [job.id] }, true).finally(() =>
                        setArchiving(false),
                      );
                    }}
                    size="toolbar"
                    title="Archive out of the active queue (receipts and history are preserved)"
                    type="button"
                    variant="outline"
                  >
                    <Archive aria-hidden />
                    Archive
                  </Button>
                ) : null}
                <StopApply details={work} />
              </div>
            </div>
            {effectiveWork === "failed" ? (
              <p
                className="min-w-0 break-words text-sm text-foreground"
                data-apply-failed
              >
                {applyFailureLine(
                  work?.application.error?.trim() ||
                    row.workError?.trim() ||
                    work?.detail ||
                    work?.summary,
                )}
              </p>
            ) : work &&
              (effectiveWork === "uncertain" ||
                effectiveWork === "skipped") ? null : (
              <p className="min-w-0 break-words text-sm text-foreground-soft">
                {unfilledDeclined
                  ? "Apply stopped without filling the form."
                  : WORK_HINT[effectiveWork ?? "queued"]}
              </p>
            )}
            {row.workError?.trim() &&
            !stopReason &&
            effectiveWork !== "failed" &&
            effectiveWork !== "uncertain" &&
            row.work !== "skipped" &&
            !unfilledDeclined ? (
              <p className="flex min-w-0 max-w-[70ch] items-baseline gap-2 text-sm text-foreground">
                <span
                  aria-hidden="true"
                  className="size-1.5 shrink-0 -translate-y-0.5 rounded-full bg-(--warning-text)"
                />
                <span className="min-w-0 break-words">{row.workError}</span>
              </p>
            ) : null}
          </div>
        ) : (
          <StageStatus
            archived={Boolean(row.archivedAt)}
            archiving={archiving}
            canArchive={!row.archivedAt && isArchivableStatus(row.status)}
            canMarkNoReply={isQuietAppliedRow(row)}
            markingNoReply={markingNoReply}
            onArchive={() => {
              setArchiving(true);
              void setArchived({ ids: [job.id] }, true).finally(() =>
                setArchiving(false),
              );
            }}
            onChange={(next) => void setStatus({ ids: [job.id] }, next)}
            onMarkNoReply={() => {
              setMarkingNoReply(true);
              void setStatus({ ids: [job.id] }, "no_reply").finally(() =>
                setMarkingNoReply(false),
              );
            }}
            status={row.status}
          />
        )}

        {stopReason ? (
          <p className="min-w-0 whitespace-pre-line break-words text-sm text-foreground">
            {stopReason}
          </p>
        ) : null}
        {row.nextAt ? (
          <p className="min-w-0 break-words text-sm">
            <span className="font-semibold">{describeDue(row.nextAt)}:</span>{" "}
            {row.nextTitle} · {formatWhen(row.nextAt)}
          </p>
        ) : null}
      </header>

      <div
        className={cn(
          "grid min-w-0 grid-cols-[minmax(0,1fr)] content-start gap-4",
          framed && "min-h-0 flex-1 overflow-y-auto px-6 py-5",
        )}
        data-locked-pane-scroll-region={framed ? true : undefined}
      >
        {record?.sent ? (
          <RecordJumps
            answers={record.card?.answers.length ?? 0}
            letter={Boolean(record.card?.letter)}
          />
        ) : null}
        <ApplicationWork
          applyUrl={applicationPageUrl(job)}
          details={work}
          showStop={!applyOwned}
        />

        <div className={SECTION_RULE_CLASS}>
          <JobPosting
            formUrl={formUrl}
            hideFormLinks={hideFormLinks}
            job={job}
          />
        </div>

        {/* Laid out like Status above it: a label column, then the field at
            the same width, so the detail's two fields share one right edge. */}
        <div className="flex flex-wrap items-center gap-2">
          <span
            aria-hidden="true"
            className="w-12 shrink-0 text-(length:--text-small) text-foreground-soft"
          >
            Tags
          </span>
          {row.tags.map((value) => (
            <span
              className="inline-flex h-7 items-center gap-0.5 rounded-full border border-(--surface-panel-border) pr-0.5 pl-2.5 text-xs"
              key={value}
            >
              {value}
              {/* A 24px target inside the 28px chip, not the bare 12px ×. */}
              <button
                aria-label={`Remove tag ${value}`}
                className="inline-flex size-6 items-center justify-center rounded-full text-foreground-muted outline-none hover:bg-accent hover:text-foreground focus-ring"
                onClick={() =>
                  void run(
                    () =>
                      window.nestor.tracker.run("set_tags", {
                        selection: { ids: [job.id] },
                        remove: [value],
                      }),
                    `Removed ${value}`,
                  )
                }
                type="button"
              >
                <X aria-hidden className="size-3" />
              </button>
            </span>
          ))}
          <form onSubmit={(event) => void addTag(event)}>
            <Input
              aria-label="Add a tag"
              className="h-8 w-48 text-xs"
              onChange={(event) => editDraft({ tag: event.target.value })}
              placeholder="Add a tag"
              value={tag}
            />
          </form>
        </div>

        <section
          aria-labelledby={`timeline-${job.id}`}
          className={cn(SECTION_RULE_CLASS, "grid gap-3")}
          data-record-section="timeline"
        >
          <h3
            className="font-display text-(length:--text-heading-3) font-semibold text-(--text-headline) outline-none"
            id={`timeline-${job.id}`}
            tabIndex={-1}
          >
            Timeline
          </h3>
          <Disclosure
            className="text-sm"
            contentClassName="pl-7.5"
            onOpenChange={setComposer}
            open={composerOpen}
            summary="Log a reply, interview, reminder or note"
          >
            <form className="grid gap-2" onSubmit={(event) => void add(event)}>
              <SegmentedControl<AddKind>
                className="self-start"
                label="What to add"
                onValueChange={(kind) => editDraft({ kind })}
                options={(Object.keys(ADD_LABEL) as AddKind[]).map((value) => ({
                  value,
                  label: ADD_LABEL[value],
                }))}
                value={kind}
              />
              <Input
                aria-label={`${ADD_LABEL[kind]} title`}
                onChange={(event) => editDraft({ title: event.target.value })}
                placeholder={TITLE_HINT[kind]}
                value={title}
              />
              {dated ? (
                <div className="flex flex-wrap gap-2">
                  <Input
                    aria-label="When"
                    className="w-56"
                    onChange={(event) => editDraft({ due: event.target.value })}
                    type="datetime-local"
                    value={due}
                  />
                  {kind === "interview" ? (
                    <Input
                      aria-label="Where or meeting link"
                      className="min-w-0 flex-1"
                      onChange={(event) =>
                        editDraft({ place: event.target.value })
                      }
                      placeholder="Where, or the meeting link"
                      value={place}
                    />
                  ) : null}
                </div>
              ) : null}
              {kind === "reply" || kind === "note" ? (
                <Textarea
                  aria-label="Details"
                  onChange={(event) => editDraft({ body: event.target.value })}
                  placeholder="Details (optional)"
                  rows={2}
                  value={body}
                />
              ) : null}
              <Button
                className="justify-self-start"
                disabled={!title.trim() || (dated && !due)}
                size="toolbar"
                type="submit"
              >
                Add {ADD_LABEL[kind].toLowerCase()}
              </Button>
            </form>
          </Disclosure>

          {events.length > 0 ? (
            <ol aria-label="History" className="grid gap-2">
              {events.map((event) => (
                <TimelineItem event={event} key={event.id} />
              ))}
            </ol>
          ) : (
            <p className="text-sm text-foreground-soft">Nothing logged yet.</p>
          )}
        </section>
      </div>
    </section>
  );
}

/**
 * Where an application stands: one status menu, and under it a progress
 * line through the open stages (Applied to Offer) with the current one
 * named. A closed application shows the line quiet and says how it closed.
 */
function StageStatus(props: {
  status: TrackerStatus;
  onChange: (status: Exclude<TrackerStatus, "applying" | "not_sent">) => void;
  archived?: boolean;
  canArchive?: boolean;
  archiving?: boolean;
  onArchive?: () => void;
  canMarkNoReply?: boolean;
  markingNoReply?: boolean;
  onMarkNoReply?: () => void;
}) {
  const closed = CLOSED_TRACKER_STATUSES.includes(props.status);
  const at = OPEN_STATUSES.indexOf(props.status);
  const id = useId();
  return (
    <div className="grid gap-2" data-application-stage>
      <div className="flex flex-wrap items-center gap-2">
        <label
          className="w-12 shrink-0 text-(length:--text-small) text-foreground-soft"
          htmlFor={id}
        >
          Status
        </label>
        <select
          // A form field in the detail: the field height and type, with the
          // shared inset chevron every select draws (globals.css).
          className="h-10 w-48 rounded-(--radius-field) border border-(--field-border) bg-(--field) px-3 text-(length:--text-field) font-medium text-foreground transition-[border-color] duration-(--duration-fast) outline-none hover:border-(--field-border-hover) focus-visible:border-(--field-focus-border) focus-visible:shadow-(--field-focus-shadow) disabled:cursor-not-allowed disabled:opacity-60"
          disabled={props.archived}
          id={id}
          onChange={(event) =>
            props.onChange(
              event.target.value as Exclude<
                TrackerStatus,
                "applying" | "not_sent"
              >,
            )
          }
          value={props.status}
        >
          <optgroup label="In progress">
            {OPEN_STATUSES.map((value) => (
              <option key={value} value={value}>
                {TRACKER_STATUS_LABEL[value]}
              </option>
            ))}
          </optgroup>
          <optgroup label="Closed">
            {CLOSED_TRACKER_STATUSES.map((value) => (
              <option key={value} value={value}>
                {TRACKER_STATUS_LABEL[value]}
              </option>
            ))}
          </optgroup>
        </select>
        {props.canMarkNoReply && props.onMarkNoReply ? (
          <Button
            data-mark-no-reply
            disabled={props.markingNoReply}
            onClick={props.onMarkNoReply}
            size="toolbar"
            title="Close as No reply (receipts and history are preserved)"
            type="button"
            variant="outline"
          >
            Mark no reply
          </Button>
        ) : null}
        {props.canArchive && props.onArchive ? (
          <Button
            data-archive-application
            disabled={props.archiving}
            onClick={props.onArchive}
            size="toolbar"
            title="Archive out of the active queue (receipts and history are preserved)"
            type="button"
            variant="outline"
          >
            <Archive aria-hidden />
            Archive
          </Button>
        ) : null}
      </div>
      <div className="grid gap-1">
        <ol
          aria-label={
            closed
              ? `Closed: ${TRACKER_STATUS_LABEL[props.status]}`
              : `Stage ${at + 1} of ${OPEN_STATUSES.length}: ${TRACKER_STATUS_LABEL[props.status]}`
          }
          className="m-0 flex list-none gap-1 p-0"
          data-stage-progress
        >
          {OPEN_STATUSES.map((value, index) => (
            <li
              className={cn(
                "h-1.5 flex-1 rounded-full",
                !closed && index <= at
                  ? "bg-primary"
                  : "bg-(--surface-progress-track)",
              )}
              data-reached={!closed && index <= at ? "" : undefined}
              key={value}
              title={TRACKER_STATUS_LABEL[value]}
            />
          ))}
        </ol>
        <p className="text-xs text-foreground-muted">
          {closed
            ? `Closed · ${TRACKER_STATUS_LABEL[props.status]}`
            : OPEN_STATUSES.map((value, index) => (
                <span key={value}>
                  {index > 0 ? " → " : ""}
                  <span
                    className={cn(
                      index === at && "font-medium text-foreground",
                    )}
                  >
                    {TRACKER_STATUS_LABEL[value]}
                  </span>
                </span>
              ))}
        </p>
      </div>
    </div>
  );
}

function TimelineItem({ event }: { event: TrackerEvent }) {
  const { showToast } = useToast();
  const showChange = useTrackerChangeToast();
  const dated = event.kind === "interview" || event.kind === "reminder";
  const toggle = async (done: boolean) => {
    try {
      const result = await window.nestor.tracker.run("update_event", {
        id: event.id,
        done,
      });
      showChange(done ? "Marked done" : "Reopened", result);
    } catch (error) {
      showToast({ title: describeError(error), tone: "warning" });
    }
  };
  return (
    <li
      className={cn(
        "flex gap-3 rounded-(--radius-field) px-2 py-1.5 text-sm",
        event.kind !== "status" && "border border-(--surface-panel-border)",
      )}
    >
      {dated ? (
        <Checkbox
          aria-label={`${event.title} done`}
          checked={event.doneAt !== null}
          className="mt-0.5"
          onCheckedChange={(checked) => void toggle(checked === true)}
        />
      ) : null}
      <div className="min-w-0 flex-1">
        <p className={cn(event.doneAt && "text-foreground-muted line-through")}>
          {event.kind === "status" ? (
            <span className="text-foreground-soft">Moved to {event.title}</span>
          ) : (
            <>
              <span className="font-semibold capitalize">{event.kind}</span>{" "}
              {event.title}
            </>
          )}
        </p>
        {event.dueAt ? (
          <p className="text-xs text-foreground-soft">
            {formatWhen(event.dueAt)}
            {event.place ? ` · ${event.place}` : ""}
          </p>
        ) : null}
        {event.body ? (
          <p className="whitespace-pre-wrap text-foreground-soft">
            {event.body}
          </p>
        ) : null}
      </div>
      <span className="shrink-0 text-xs text-foreground-muted">
        {formatDay(event.at)}
      </span>
      {event.kind !== "status" ? (
        <button
          aria-label={`Delete ${event.title}`}
          className="shrink-0 text-foreground-muted hover:text-foreground"
          onClick={() =>
            void window.nestor.tracker
              .run("delete_event", { id: event.id })
              .then((result) => showChange("Deleted tracker entry", result))
              .catch((error: unknown) =>
                showToast({ title: describeError(error), tone: "warning" }),
              )
          }
          type="button"
        >
          <Trash2 aria-hidden className="size-4" />
        </button>
      ) : null}
    </li>
  );
}
