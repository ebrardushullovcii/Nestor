import {
  applicationPageUrl,
  CLOSED_TRACKER_STATUSES,
  isSettledTrackerEventStatus,
  type AddTrackerEventInput,
  type ApplicationDetails,
  TRACKER_STATUS_LABEL,
  type TrackedApplication,
  type TrackerEvent,
  type TrackerEventStatus,
  type TrackerRow,
  type TrackerChange,
  type TrackerSelectionInput,
  type TrackerStatus,
} from "@nestor/contracts";
import {
  ArrowRight,
  Archive,
  ArchiveRestore,
  Check,
  ClipboardList,
  ExternalLink,
  FileText,
  Pencil,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";

import { useNavigate } from "react-router-dom";
import { Button } from "@renderer/components/ui/button";
import { useDetailSwitchMotion } from "@renderer/lib/motion";
import { describeRedactions } from "@renderer/features/needs-you/handoff-text";
import { useAiAccountRefusals } from "@renderer/features/needs-you/use-ai-account-needs";
import {
  JOB_FINDER_SETTINGS_AI_HREF,
  savedJobHref,
} from "@renderer/features/job-finder/lib/job-finder-route-hrefs";
import { Checkbox } from "@renderer/components/ui/checkbox";
import { Disclosure } from "@renderer/components/ui/disclosure";
import { LoadingPlaceholder } from "@renderer/components/ui/loading-placeholder";
import { Input } from "@renderer/components/ui/input";
import { SegmentedControl } from "@renderer/components/ui/segmented-control";
import { Textarea } from "@renderer/components/ui/textarea";
import { useToast } from "@renderer/components/ui/toast";
import { openUrlInJobFinderBrowser } from "@renderer/features/job-finder/components/open-outside-links";
import { TrackerBadge } from "./tracker-badge";
import { useDeviceOffline } from "@renderer/features/job-finder/lib/use-device-offline";
import {
  effectiveApplicationWorkState,
  isUnfilledDeclinedApplication,
} from "@renderer/features/job-finder/lib/application-work-state";
import {
  DetailSheetBack,
  EmptyPane,
  type BesideList,
  ListReadError,
  useListDetailRegionId,
} from "@renderer/features/job-lists";
import { cn } from "@renderer/lib/cn";
import {
  DateTimeFields,
  type DateTimeValue,
} from "@renderer/features/schedule/schedule-event-fields";
import {
  isScheduleKind,
  shortDayTime,
  type ScheduleKind,
} from "@renderer/features/schedule/schedule-model";

import {
  describeDue,
  describeDueDateOnly,
  describeStatus,
  eventDateFields,
  eventScheduleInput,
  formatDay,
  formatEventDue,
  formatWhen,
  isQuietAppliedRow,
  OPEN_STATUSES,
  MODEL_WAIT_WORDS,
  WORK_HINT,
} from "./tracker-format";
import {
  ApplicationWork,
  StopApply,
  useApplicationWork,
} from "./application-work";
import {
  applyFailureLine,
  describeApplyReason,
  describeStructuredFailure,
  plainApplyReason,
} from "./apply-failure";
import { splitAnswerSheetItems, splitAnswerSheetRow } from "./answer-sheet";
import { isRecordedEmployerForm, JobPosting } from "./job-posting";
import {
  effectiveEventStatus,
  EventOutcomeDialog,
  EventStatusBadge,
  EventStatusSelect,
  eventStatusLabel,
  isTrackedRoundKind,
  type EventOutcomeTarget,
} from "./event-outcome";
import { evidenceSource, isReopenedForCheck } from "./receipt-basis";
import { describeRecord, EvidenceReview } from "./sent-review";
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
  job: "Posting",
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
      className="contents"
      data-record-jumps
    >
      {sections.map((section) => (
        <button
          className="inline-flex h-6 items-center gap-1 rounded-(--radius-small) border border-(--control-border) px-2 text-xs font-medium text-foreground-soft transition-[background-color,color,border-color] duration-(--duration-fast) outline-none hover:border-(--control-border-hover) hover:bg-accent hover:text-foreground focus-ring"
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

type AddKind = AddTrackerEventInput["kind"];

interface ApplicationDraft extends DateTimeValue {
  kind: AddKind;
  title: string;
  body: string;
  place: string;
  eventStatus: TrackerEventStatus;
  tag: string;
}
const EMPTY_DRAFT: ApplicationDraft = {
  kind: "reply",
  title: "",
  body: "",
  ...eventDateFields(null),
  place: "",
  eventStatus: "open",
  tag: "",
};

const ADD_LABEL: Record<AddKind, string> = {
  interview: "Interview",
  assessment: "Assessment",
  reminder: "Reminder",
  reply: "Reply",
  note: "Note",
};

const ADD_HINT: Record<AddKind, string> = {
  reply:
    "An answer from the employer. It moves an Applied application to Heard back and counts on Home. Log an automatic “we received your application” email as a note.",
  interview:
    "Adds the interview to Schedule and shows it on Home in the week before it starts.",
  assessment:
    "Adds the deadline to Schedule and shows it on Home in the week before it’s due.",
  reminder:
    "Shows in Schedule and on Home under Follow-ups due when the reminder is due.",
  note: "Kept on the timeline. A note never changes the status or Home's numbers.",
};

/**
 * The place field takes the rest of the When line only while it still has
 * room for a meeting link; narrower, it wraps under When at full width
 * rather than shrinking to a sliver.
 */
const PLACE_FIELD_CLASS = "min-w-0 flex-[1_1_14rem]";

/**
 * Scrolls only the detail's own scroll region (never the locked screen
 * around it) so the whole of `node` is in view, its top first when it is
 * taller than the region.
 */
function revealInDetail(node: HTMLElement) {
  const scroller = node.closest<HTMLElement>(
    "[data-locked-pane-scroll-region]",
  );
  if (!scroller) return;
  const gap = 16;
  const box = node.getBoundingClientRect();
  const view = scroller.getBoundingClientRect();
  let delta = 0;
  if (box.bottom > view.bottom - gap) delta = box.bottom - view.bottom + gap;
  if (box.top - delta < view.top + gap) delta = box.top - view.top - gap;
  if (delta !== 0) scroller.scrollTop += delta;
}

const TITLE_HINT: Record<AddKind, string> = {
  reply: "Who wrote and what they said, in a line",
  interview: "Phone screen with the recruiter",
  assessment: "Submit the take-home assignment",
  reminder: "Follow up if no news",
  note: "Anything worth remembering",
};

export { toLocalInput } from "./tracker-format";

type ScheduleFields = DateTimeValue & { place: string };

function EventScheduleFields(props: {
  kind: ScheduleKind;
  draft: ScheduleFields;
  original?: TrackerEvent;
  onChange: (patch: Partial<ScheduleFields>) => void;
}) {
  const { kind, draft, onChange } = props;
  const id = useId();
  // Schedule can also supply a day-only interview. Preserve its date on edits.
  const allowDateOnly =
    kind !== "interview" || props.original?.dueAtPrecision === "day";
  const where =
    kind === "interview" ? "Where or meeting link" : "Location or link";
  return (
    <div
      className={cn(
        "min-w-0 gap-2 tabular-nums",
        allowDateOnly ? "grid" : "flex flex-wrap",
      )}
    >
      {allowDateOnly ? (
        <DateTimeFields
          dateId={`${id}-date`}
          dateOnlyId={`${id}-date-only`}
          onChange={onChange}
          timeId={`${id}-time`}
          value={draft}
        />
      ) : (
        <Input
          aria-label="When"
          className="w-56 max-w-full"
          onChange={({ target }) =>
            onChange({
              date: target.value.slice(0, 10),
              time: target.value.slice(11),
            })
          }
          type="datetime-local"
          value={draft.date && draft.time ? `${draft.date}T${draft.time}` : ""}
        />
      )}
      <Input
        aria-label={where}
        className={allowDateOnly ? undefined : PLACE_FIELD_CLASS}
        onChange={({ target }) => onChange({ place: target.value })}
        placeholder={where}
        value={draft.place}
      />
    </div>
  );
}

/** Every local tracker change offers the same guarded store Undo. */
export function useTrackerChangeToast() {
  const { showToast } = useToast();
  return (
    title: string,
    change: TrackerChange & { alsoUndo?: readonly number[] },
    description?: string,
  ) => {
    const undoId = change.undoId;
    // Newest first: a change that had to be logged in two steps (a new entry,
    // then the stage move through it) rolls back as one.
    const undoIds = undoId === null ? [] : [undoId, ...(change.alsoUndo ?? [])];
    showToast({
      ...(undoId === null ? {} : { id: `tracker-change-${undoId}` }),
      title,
      ...(description ? { description } : {}),
      tone: "success",
      ...(undoId === null
        ? {}
        : {
            action: {
              label: "Undo",
              onClick: () => {
                void undoIds
                  .reduce<Promise<{ changed: number; skipped: number }>>(
                    (done, id) =>
                      done.then(async (sum) => {
                        const next = await window.nestor.tracker.run(
                          "undo_tracker_change",
                          { undoId: id },
                        );
                        return {
                          changed: sum.changed + next.changed,
                          skipped: sum.skipped + next.skipped,
                        };
                      }),
                    Promise.resolve({ changed: 0, skipped: 0 }),
                  )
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

function ApplicationTitle({
  job,
  onFilterCompany,
}: {
  job: Pick<TrackerRow, "title" | "company" | "location" | "appliedAt">;
  onFilterCompany?: ((company: string) => void) | undefined;
}) {
  const metaItems: Array<{ key: string; node: ReactNode }> = [];
  if (job.company) {
    metaItems.push({
      key: `company:${job.company}`,
      node: onFilterCompany ? (
        <button
          className="-my-0.5 inline-flex min-h-6 min-w-6 items-center rounded-(--radius-small) font-medium text-foreground underline-offset-2 hover:underline focus-ring"
          data-filter-company-trigger
          onClick={() => onFilterCompany(job.company)}
          title={`Show all applications to ${job.company}`}
          type="button"
        >
          {job.company}
        </button>
      ) : (
        job.company
      ),
    });
  }
  if (job.location) {
    metaItems.push({ key: `location:${job.location}`, node: job.location });
  }
  if (job.appliedAt) {
    const applied = `Applied ${formatDay(job.appliedAt)}`;
    metaItems.push({ key: `applied:${applied}`, node: applied });
  }
  return (
    <div className="min-w-0 flex-1">
      <h2 className="min-w-0 wrap-anywhere font-display text-(length:--text-heading-2) font-semibold text-(--text-headline)">
        {job.title}
      </h2>
      <p className="mt-0.5 flex min-w-0 flex-wrap items-baseline gap-x-1.5 gap-y-0.5 text-(length:--text-description) text-foreground-soft">
        {metaItems.map((item, index) => (
          <span
            className="min-w-0 whitespace-normal wrap-anywhere"
            key={`${index}:${item.key}`}
          >
            {index > 0 ? (
              <span aria-hidden="true" className="mr-1.5">
                ·
              </span>
            ) : null}
            {item.node}
          </span>
        ))}
      </p>
    </div>
  );
}

/**
 * Why a send is unconfirmed, from the record: a send cut off mid-way, a
 * page waiting on email verification, a reopened send, or the last note
 * recorded from the employer's page (shown as recorded, never read for a
 * verdict).
 */
export function unconfirmedSendReason(details: ApplicationDetails): string {
  const { receipt, application } = details;
  if (!receipt) {
    const first = application.error?.trim().split(/(?<=[.!?])\s+|\n/u, 1)[0];
    return first || "Apply couldn’t tell whether the employer received it.";
  }
  if (isReopenedForCheck(receipt))
    return "You reopened this send for checking.";
  if (receipt.browserAction?.reason === "awaiting_email_verification")
    return "The site asked to verify your email before it confirms the application.";
  const entry = receipt.evidence.find(
    (item) => item.kind !== "operator_confirmation" && !item.receiptCheck,
  );
  const requested = Boolean(
    receipt.browserAction?.requestsAfterClick?.some((r) => r.finalSubmit),
  );
  const lead = requested
    ? "The browser recorded a submission request, but no receipt from the employer."
    : "No receipt from the employer was recorded after Send.";
  return entry?.summary.trim()
    ? `${lead} ${evidenceSource(entry, receipt)}: “${entry.summary.trim()}”`
    : lead;
}

/**
 * An unconfirmed send, in three parts: why it is unconfirmed, when the
 * automatic receipt check runs (if one is scheduled), and not to apply
 * again before checking.
 */
function UnconfirmedSendNote(props: {
  details: ApplicationDetails;
  offline: boolean;
}) {
  const { application } = props.details;
  return (
    <div className="grid min-w-0 gap-1.5" data-unconfirmed-send>
      <p className="min-w-0 wrap-anywhere text-sm text-foreground" data-unconfirmed-why>
        <span className="font-medium">Why unconfirmed: </span>
        {unconfirmedSendReason(props.details)}
      </p>
      {application.receiptCheckPending ? (
        <PendingReceiptCheck
          checkAt={application.receiptCheckAt}
          offline={props.offline}
        />
      ) : application.receiptCheckInterruption ? null : (
        <p className="min-w-0 wrap-anywhere text-sm text-foreground-soft" data-receipt-check-none>
          No automatic receipt check is scheduled.
        </p>
      )}
      <p className="min-w-0 wrap-anywhere text-xs text-foreground-soft" data-no-blind-resend>
        Don’t apply again until you’ve checked the employer’s site or your
        email: it may already have your application.
      </p>
    </div>
  );
}

const HANDOFF_URL = /https?:\/\/[^\s<>"]+[^\s<>".,;:!?)\]]/gu;

/** A long address as its site and a short path, for a link's text. */
function shortUrlLabel(url: string): string {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.replace(/^www\./u, "");
    const path = parsed.pathname.replace(/\/+$/u, "");
    if (!path) return host;
    const first = path.split("/").filter(Boolean)[0] ?? "";
    const more = path.split("/").filter(Boolean).length > 1 || parsed.search;
    return `${host}/${first}${more ? "/…" : ""}`;
  } catch {
    return url.length > 48 ? `${url.slice(0, 45)}…` : url;
  }
}

/** Prose with each web address drawn as a short, clickable link. */
function TextWithLinks(props: { text: string }) {
  const parts: ReactNode[] = [];
  let last = 0;
  for (const match of props.text.matchAll(HANDOFF_URL)) {
    const url = match[0];
    const at = match.index ?? 0;
    if (at > last) parts.push(props.text.slice(last, at));
    parts.push(
      <button
        className="inline p-0 text-left font-medium text-foreground underline decoration-current/40 underline-offset-2 hover:decoration-current"
        data-handoff-link
        key={`${at}:${url}`}
        onClick={() => openUrlInJobFinderBrowser(url)}
        title={url}
        type="button"
      >
        {shortUrlLabel(url)}
      </button>,
    );
    last = at + url.length;
  }
  if (last < props.text.length) parts.push(props.text.slice(last));
  return <>{parts}</>;
}

/**
 * A recorded handoff, laid out to scan: its instructions with short links,
 * then any "Answer sheet:" it carries as one item per line with a copy
 * button. Only the presentation changes; every word recorded is shown.
 */
function HandoffText(props: { text: string }) {
  const { showToast } = useToast();
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    setExpanded(false);
  }, [props.text]);
  const renderClamped = (text: string) => {
    const clean = describeRedactions(text);
    const long = clean.length > 260;
    return (
      <span className="grid min-w-0 gap-1">
        <span className={cn("min-w-0 wrap-anywhere", long && !expanded && "line-clamp-3")}>
          <TextWithLinks text={clean} />
        </span>
        {long ? (
          <button
            className="inline-flex min-h-6 w-fit items-center text-xs font-medium text-(--link) underline underline-offset-2 hover:text-(--link-hover) focus-ring"
            onClick={() => setExpanded((open) => !open)}
            type="button"
          >
            {expanded ? "Show less" : "Show full instructions"}
          </button>
        ) : null}
      </span>
    );
  };
  const marker = /answer sheet:\s*/iu.exec(props.text);
  if (!marker) return renderClamped(props.text);
  const lead = props.text.slice(0, marker.index).trim();
  const rest = props.text.slice(marker.index + marker[0].length);
  // The sheet runs to the first sentence end that is not inside an address.
  const end = /\.\s+(?=[A-Z])|\.$/u.exec(rest);
  const sheet = (end ? rest.slice(0, end.index) : rest).trim();
  const after = end ? rest.slice(end.index + 1).trim() : "";
  const items = splitAnswerSheetItems(sheet);
  return (
    <span className="grid min-w-0 gap-2" data-handoff-text>
      {lead ? renderClamped(lead) : null}
      <span className="grid min-w-0 gap-1" data-handoff-answer-sheet>
        <span className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-medium">Answer sheet</span>
          <Button
            onClick={() => {
              void Promise.resolve()
                .then(() => navigator.clipboard.writeText(items.join("\n")))
                .then(
                  () => showToast({ title: "Answer sheet copied" }),
                  () =>
                    showToast({
                      title: "Couldn’t copy the answer sheet",
                      tone: "warning",
                    }),
                );
            }}
            size="xs"
            type="button"
            variant="ghost"
          >
            Copy answers
          </Button>
        </span>
        <dl
          className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] gap-x-4 border-l-2 border-(--surface-panel-border) pl-3"
          data-handoff-answer-rows
        >
          {items.map((item, index) => {
            const row = splitAnswerSheetRow(describeRedactions(item));
            return (
              <div
                className="col-span-full grid min-w-0 grid-cols-subgrid items-baseline border-b border-(--surface-panel-border)/60 py-1 last:border-b-0"
                key={`${index}:${item}`}
              >
                {row.answer === null ? (
                  <dd className="col-span-full min-w-0 wrap-anywhere text-foreground-soft">
                    <TextWithLinks text={row.question} />
                  </dd>
                ) : (
                  <>
                    <dt className="min-w-0 wrap-anywhere text-foreground-soft">
                      <TextWithLinks text={row.question} />
                    </dt>
                    <dd className="min-w-0 max-w-64 wrap-anywhere text-right font-medium text-foreground">
                      <TextWithLinks text={row.answer} />
                    </dd>
                  </>
                )}
              </div>
            );
          })}
        </dl>
      </span>
      {after ? (
        <span className="min-w-0 wrap-anywhere text-foreground-soft">
          <TextWithLinks text={describeRedactions(after)} />
        </span>
      ) : null}
    </span>
  );
}

/**
 * Settling an unconfirmed send while the full application record is not on
 * screen (still reading, or the row came in from Needs you before it): the
 * same Check with AI / went through / didn't go through actions Apply's
 * own card offers, plus the way to Needs you, so the pane is never a dead
 * end. Nothing is sent again from here.
 */
function UnconfirmedSendFallback(props: {
  jobId: number;
  listingUrl: string | null;
}) {
  const navigate = useNavigate();
  const { showToast } = useToast();
  const [applicationId, setApplicationId] = useState<{
    jobId: number;
    id: number | null;
  } | null>(null);
  const [busy, setBusy] = useState<"check_ai" | "sent" | "not_sent" | null>(
    null,
  );
  useEffect(() => {
    let live = true;
    void Promise.resolve()
      .then(() =>
        window.nestor.jobFinder.applicationsForJobs({ jobIds: [props.jobId] }),
      )
      .then((rows) => {
        if (live) setApplicationId({ jobId: props.jobId, id: rows[0]?.id ?? null });
      })
      .catch(() => {
        if (live) setApplicationId({ jobId: props.jobId, id: null });
      });
    return () => {
      live = false;
    };
  }, [props.jobId]);
  const id = applicationId?.jobId === props.jobId ? applicationId.id : null;
  const { listingUrl } = props;
  const canCheck =
    id !== null &&
    typeof window.nestor.jobFinder?.checkUncertainSend === "function";
  const canSettle =
    id !== null &&
    typeof window.nestor.jobFinder?.resolveUncertainSend === "function";
  const checkWithAi = async () => {
    if (id === null) return;
    setBusy("check_ai");
    try {
      const result = await window.nestor.jobFinder.checkUncertainSend({ id });
      showToast(
        !result.checked
          ? {
              title: result.summary
                ? "Couldn’t finish the receipt check."
                : "It had already moved on.",
              ...(result.summary ? { description: result.summary } : {}),
              tone: "warning",
            }
          : result.outcome === "submitted"
            ? {
                title: "Confirmed sent — moved to Applied.",
                ...(result.summary ? { description: result.summary } : {}),
                tone: "success",
              }
            : result.outcome === "not_submitted"
              ? {
                  title: "Confirmed not sent.",
                  ...(result.summary ? { description: result.summary } : {}),
                  tone: "success",
                }
              : {
                  title: "Still uncertain after checking.",
                  description:
                    result.summary ??
                    "Check your email or the employer site, then mark the outcome.",
                  tone: "warning",
                },
      );
    } catch (error) {
      showToast({ title: describeError(error), tone: "warning" });
    } finally {
      setBusy(null);
    }
  };
  const settle = async (sent: boolean) => {
    if (id === null) return;
    setBusy(sent ? "sent" : "not_sent");
    try {
      const done = await window.nestor.jobFinder.resolveUncertainSend({
        id,
        sent,
      });
      showToast(
        done
          ? sent
            ? { title: "Moved to Applied", tone: "success" }
            : { title: "Marked as not sent", tone: "success" }
          : { title: "It had already moved on.", tone: "warning" },
      );
    } catch (error) {
      showToast({ title: describeError(error), tone: "warning" });
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="grid min-w-0 gap-2" data-unconfirmed-send-fallback>
      <p className="min-w-0 wrap-anywhere text-sm text-foreground-soft">
        {canCheck
          ? "Use “Check with AI” to check without resending, or check the employer’s site and your email, then mark what you find."
          : WORK_HINT.uncertain}
      </p>
      <div className="flex flex-wrap gap-2">
        {canCheck ? (
          <Button
            disabled={busy !== null}
            onClick={() => void checkWithAi()}
            pending={busy === "check_ai"}
            size="toolbar"
          >
            <Sparkles aria-hidden />
            Check with AI
          </Button>
        ) : null}
        {listingUrl ? (
          <Button
            disabled={busy !== null}
            onClick={() => openUrlInJobFinderBrowser(listingUrl)}
            size="toolbar"
            variant={canCheck ? "outline" : "primary"}
          >
            <ExternalLink aria-hidden />
            Check site
          </Button>
        ) : null}
        {canSettle ? (
          <>
            <Button
              disabled={busy !== null}
              onClick={() => void settle(true)}
              pending={busy === "sent"}
              size="toolbar"
              variant="outline"
            >
              <Check aria-hidden />
              It went through
            </Button>
            <Button
              disabled={busy !== null}
              onClick={() => void settle(false)}
              pending={busy === "not_sent"}
              size="toolbar"
              variant="outline"
            >
              <X aria-hidden />
              It didn’t go through
            </Button>
          </>
        ) : null}
        <Button
          onClick={() => void navigate("/job-finder/actions")}
          size="toolbar"
          variant="ghost"
        >
          <ArrowRight aria-hidden />
          Open in Needs you
        </Button>
      </div>
    </div>
  );
}

function PendingReceiptCheck({
  offline,
  checkAt,
}: {
  offline: boolean;
  checkAt?: string | undefined;
}) {
  const refusals = useAiAccountRefusals();
  const navigate = useNavigate();
  const person = refusals.some((need) => need.owner === "person");
  const scheduled =
    checkAt && Number.isFinite(Date.parse(checkAt)) && Date.parse(checkAt) > Date.now()
      ? formatWhen(checkAt)
      : null;
  return (
    <div className="grid gap-2">
      <p role="status" className="min-w-0 wrap-anywhere text-sm text-foreground-soft">
        {offline
          ? scheduled
            ? `The connection dropped. When you reconnect after ${scheduled}, Nestor will check the employer’s site for a receipt.`
            : "The connection dropped after Send. When you reconnect, Nestor will check the employer’s site for a receipt."
          : refusals.length > 0
            ? "The receipt check is waiting for AI access. Nestor will resume it automatically when access returns."
            : scheduled
              ? `Nestor will automatically check the employer’s site for a receipt after ${scheduled}. If needed, it can also check your mailbox if you’re signed in.`
              : "Nestor checks the employer’s site for a receipt first. If needed, it can also check your mailbox if you’re signed in."}{" "}
        It won’t send this application again.
      </p>
      {!offline && person ? (
        <div className="flex flex-wrap gap-2">
          <Button size="toolbar" onClick={() => void navigate("/job-finder/actions")}>
            Check AI account
          </Button>
          <Button size="toolbar" variant="outline" onClick={() => void navigate(JOB_FINDER_SETTINGS_AI_HREF)}>
            Open AI settings
          </Button>
        </div>
      ) : null}
    </div>
  );
}

/** One application: where it stands, what is next, and its history. */
export function ApplicationDetail(props: {
  jobId: number | null;
  /** The selected row already has the title while its full record loads. */
  rows?: readonly TrackerRow[];
  firstRead?: boolean;
  /** Explicit region id when rendered outside `ListDetailLayout` (e.g. board sheet). */
  id?: string;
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
  /** Filters Applications to every record for this employer. */
  onFilterCompany?: ((company: string) => void) | undefined;
}) {
  const regionId = useListDetailRegionId();
  const detailId = props.id ?? regionId;
  const timelineHeadingId = useId();
  const navigate = useNavigate();
  const offline = useDeviceOffline();
  const framed = props.framed ?? true;
  const headerClass = cn(
    "grid min-w-0 shrink-0 grid-cols-[minmax(0,1fr)] gap-3",
    framed && "border-b border-(--surface-panel-border) px-6 py-5",
  );
  const { application, error: readError, reload } = useApplication(props.jobId);
  const liveWork = useApplicationWork(props.jobId);
  // Moving to another application keeps the last one drawn (inert, and
  // marked busy) while the next one is read, usually within a frame, so the
  // pane never blinks to a placeholder between two applications. A read
  // still going after the placeholder's own wait (120 ms) shows the new
  // one's title over the placeholder instead, so a slow read never leaves
  // the previous application up as if it were the one picked. A read that
  // fails, or no application picked, never shows the previous one.
  const shownRef = useRef<TrackedApplication | null>(null);
  const current =
    application && application.job.id === props.jobId ? application : null;
  if (current) shownRef.current = current;
  if (props.jobId === null || (readError && !current)) shownRef.current = null;
  const reading = current === null && props.jobId !== null && !readError;
  const [heldTooLong, setHeldTooLong] = useState<number | null>(null);
  useEffect(() => {
    if (!reading) return undefined;
    const id = window.setTimeout(() => setHeldTooLong(props.jobId), 120);
    return () => {
      window.clearTimeout(id);
      setHeldTooLong(null);
    };
  }, [reading, props.jobId]);
  const holdOver = reading && heldTooLong === props.jobId;
  const shown = current ?? (holdOver ? null : shownRef.current);
  const stale = shown !== null && shown !== current;
  // Its record, read for the same job only: one read for the next job can
  // land before that job's application does.
  const work =
    liveWork && liveWork.application.jobId === shown?.job.id ? liveWork : null;
  const { showToast } = useToast();
  const setStatus = useSetStatus();
  const setArchived = useSetArchived();
  const showChange = useTrackerChangeToast();
  const [archiving, setArchiving] = useState(false);
  const [markingNoReply, setMarkingNoReply] = useState(false);
  const [drafts, setDrafts] = useState<Record<number, ApplicationDraft>>({});
  const [composer, setComposer] = useState(false);
  // One timeline entry is edited at a time.
  const [editingEventId, setEditingEventId] = useState<number | null>(null);
  const [outcomeTarget, setOutcomeTarget] = useState<EventOutcomeTarget | null>(
    null,
  );
  // An entry deleted with the keyboard (or pointer) on it takes the focus
  // with it; it goes to the entry now in its place, or the Timeline heading.
  const historyRef = useRef<HTMLOListElement>(null);
  const timelineHeadingRef = useRef<HTMLHeadingElement>(null);
  const refocusAt = useRef<number | null>(null);
  useLayoutEffect(() => {
    const at = refocusAt.current;
    if (at === null) return;
    refocusAt.current = null;
    const active = document.activeElement;
    if (active && active !== document.body) return;
    const items = [...(historyRef.current?.children ?? [])];
    const order = [...items.slice(at), ...items.slice(0, at).reverse()];
    const next = order
      .map((item) =>
        item.querySelector<HTMLElement>("[data-timeline-actions] button"),
      )
      .find((button) => button !== null);
    (next ?? timelineHeadingRef.current)?.focus({ preventScroll: true });
  });
  // Another application settles into the pane rather than snapping in.
  const detailRef = useRef<HTMLElement>(null);
  useDetailSwitchMotion(detailRef, shown?.job.id ?? null);
  const draftId = shown?.job.id ?? props.jobId;
  const draft = draftId === null ? EMPTY_DRAFT : (drafts[draftId] ?? EMPTY_DRAFT);
  const { kind, title, body, date, time, dateOnly, place, eventStatus, tag } =
    draft;
  const editDraft = (patch: Partial<ApplicationDraft>) => {
    const id = draftId;
    if (id === null) return;
    setDrafts((current) => ({
      ...current,
      [id]: { ...(current[id] ?? EMPTY_DRAFT), ...patch },
    }));
  };

  if (!shown) {
    if (props.jobId === null && !props.firstRead)
      return (
        <EmptyPane id={detailId} label="Application details" list={props.list}>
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
          id={detailId}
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
    const opening = props.rows?.find((row) => row.id === props.jobId);
    return (
      <section
        aria-busy="true"
        aria-label="Application details"
        className={cn(
          "flex min-h-0 min-w-0 flex-col",
          framed && DETAIL_FRAME_CLASS,
        )}
        id={detailId}
      >
        {props.onBack ? <DetailSheetBack onBack={props.onBack} /> : null}
        <header className={headerClass} data-detail-header-job-id={opening?.id}>
          {opening ? (
            <div className="flex min-w-0 items-start gap-3">
              <ApplicationTitle job={opening} />
              <span aria-hidden="true" className="skeleton h-8 w-20 shrink-0" />
            </div>
          ) : (
            <div aria-hidden="true" className="grid gap-2">
              <span className="skeleton h-6 w-2/3" />
              <span className="skeleton h-4 w-2/5" />
            </div>
          )}
          {props.onBack ? (
            <div aria-hidden="true" className="grid gap-2">
              <span className="skeleton h-10 w-60 max-w-full" />
              <span className="skeleton h-1.5 w-full" />
              <span className="skeleton h-3 w-2/3" />
            </div>
          ) : null}
        </header>
        <LoadingPlaceholder
          immediate={!opening || Boolean(props.onBack) || holdOver}
        >
          <div
            aria-label="Loading application"
            className="grid gap-3 overflow-hidden p-6"
            role="status"
          >
            <span className="skeleton h-7 w-72 max-w-full" />
            <span className="skeleton h-5 w-36" />
            <span className="skeleton h-4 w-3/4" />
            <span className="skeleton h-4 w-1/2" />
          </div>
        </LoadingPlaceholder>
      </section>
    );
  }

  const { job, row, events } = shown;
  // The open entry the row's next step comes from, for its kind and
  // precision: an interview that already happened awaits its outcome and a
  // passed deadline is past due, never "Due now" hours later.
  const nextMatches = row.nextAt
    ? events.filter(
        (event) =>
          !event.doneAt &&
          event.dueAt === row.nextAt &&
          event.title === row.nextTitle,
      )
    : [];
  const nextEvent =
    nextMatches.find((event) => event.dueAtPrecision === "day") ??
    nextMatches[0];
  const nextKind =
    nextEvent && isScheduleKind(nextEvent.kind) ? nextEvent.kind : undefined;
  const nextDay =
    row.nextAt && nextEvent?.dueAtPrecision === "day"
      ? describeDueDateOnly(row.nextAt, Date.now(), { kind: nextKind })
      : null;
  // The full date and time follow a timed label, so it never repeats the day.
  const nextLabel = row.nextAt
    ? (nextDay?.label ??
      describeDue(row.nextAt, Date.now(), {
        kind: nextKind,
        passedDay: false,
      }))
    : "";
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
  const structuredOutcome =
    work &&
    effectiveWork !== "submitted" &&
    effectiveWork !== "uncertain" &&
    (effectiveWork === "failed" || effectiveWork === "stopped")
      ? describeStructuredFailure(work)
      : null;
  const rawStopReason =
    work?.application.state === "stopped"
      ? work.application.error?.trim() || null
      : !work && row.work === "stopped"
        ? row.workError?.trim() || null
        : null;
  const stopReason =
    effectiveWork === "uncertain" &&
    rawStopReason ===
      "Stopped before submitting (reason not recorded in earlier build)."
      ? null
      : rawStopReason;
  // A stop's own reason leads under the badge, in plain words with its
  // next step; a machine code never reaches the screen.
  const stopCopy =
    effectiveWork === "stopped" && !structuredOutcome && !unfilledDeclined
      ? describeApplyReason(stopReason, "stopped")
      : null;
  const applyOwned = row.status === "applying" || row.status === "not_sent";
  // The tracker follows live progress. The full form and receipt are only
  // read again when saved application details change.
  const modelWait = effectiveWork === "running" ? row.modelWait : undefined;
  const baseStatus = describeStatus(
    applyOwned ? { ...row, work: effectiveWork } : row,
  );
  const status =
    structuredOutcome?.badgeLabel && applyOwned
      ? {
          ...baseStatus,
          label: structuredOutcome.badgeLabel,
          ...(structuredOutcome.kind === "person_not_sent" ? { tone: "neutral" as const } : {}),
        }
      : baseStatus;
  const canRetryOutcome =
    work !== null &&
    (work.receipt === null || work.receipt.outcome === "not_submitted");
  const dated = isScheduleKind(kind);
  const trackedRound = isTrackedRoundKind(kind);
  const settledDraft = trackedRound && isSettledTrackerEventStatus(eventStatus);
  const schedule = dated ? eventScheduleInput(draft) : null;
  const canAdd = Boolean(title.trim() && (!dated || settledDraft || schedule));
  const stageRoundKind = isTrackedRoundKind(row.status) ? row.status : null;
  const activeStageEvent = stageRoundKind
    ? (events.find((e) => e.kind === stageRoundKind && e.doneAt === null) ??
      events.find((e) => e.kind === stageRoundKind) ??
      null)
    : null;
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
    if (!canAdd) return;
    const ok = await run(
      () =>
        window.nestor.tracker.run("add_event", {
          jobId: job.id,
          kind,
          title: title.trim(),
          body: body.trim() || null,
          ...(schedule ?? { dueAt: null, place: place.trim() || null }),
          ...(trackedRound ? { eventStatus } : {}),
        }),
      `${ADD_LABEL[kind]} added`,
    );
    if (ok) {
      // Done: the form closes (keeping the kind for the next one), so the
      // new entry is the only thing that reads as open below.
      editDraft({
        title: "",
        body: "",
        ...eventDateFields(null),
        place: "",
        eventStatus: "open",
      });
      setComposer(false);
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

  // A sent record's section links already offer Resume and Job posting
  // (with its link) a few lines below: the header pair would repeat them.
  const recordJumpsShown = Boolean(work && record?.sent);
  const composerDraft = Boolean(title || body || date || time || place);
  const composerOpen = composer || composerDraft;
  const identityActions = (
    <>
      <Button
        data-open-resume
        onClick={() => void navigate(savedJobHref(job.id, "shortlisted"))}
        size="toolbar"
        title="Open resume and cover letter in Shortlisted"
        type="button"
        variant="ghost"
      >
        <FileText aria-hidden />
        Resume
      </Button>
      {!hideListingLink ? (
        <Button
          onClick={() => openUrlInJobFinderBrowser(job.url)}
          size="toolbar"
          variant="ghost"
        >
          <ExternalLink aria-hidden />
          Listing
        </Button>
      ) : null}
    </>
  );

  return (
    <section
      aria-busy={stale || undefined}
      aria-label={`Application to ${job.company}`}
      data-job-detail-id={job.id}
      inert={stale || undefined}
      ref={detailRef}
      className={cn(
        "flex min-h-0 min-w-0 flex-col",
        framed
          ? DETAIL_FRAME_CLASS
          : "gap-4 overflow-y-auto stacked:rounded-(--radius-panel) stacked:bg-(--background) stacked:p-3",
      )}
      data-locked-pane-scroll-region={framed ? undefined : true}
      id={detailId}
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
      {/* Keep the pinned header compact (identity + single-line status/actions)
          so multi-paragraph status or handoff narratives scroll cleanly below. */}
      <header className={headerClass} data-detail-header-job-id={job.id}>
        <ApplicationTitle job={row} onFilterCompany={props.onFilterCompany} />
        {applyOwned ? (
          <div className="flex min-h-8 min-w-0 flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              <TrackerBadge detail status={status} />
              {recordJumpsShown ? null : identityActions}
            </div>
            <div className="flex shrink-0 items-center gap-2">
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
        ) : (
          <>
            {recordJumpsShown ? null : (
              <div className="-ml-2.5 flex flex-wrap items-center gap-1">
                {identityActions}
              </div>
            )}
            <StageStatus
              archived={Boolean(row.archivedAt)}
              archiving={archiving}
              canArchive={!row.archivedAt && isArchivableStatus(row.status)}
              canMarkNoReply={isQuietAppliedRow(row)}
              markingNoReply={markingNoReply}
              statusSource={row.statusSource}
              stageEventStatus={row.stageEventStatus}
              hasFutureRoundEvent={Boolean(
                activeStageEvent &&
                  activeStageEvent.doneAt === null &&
                  activeStageEvent.dueAt !== null &&
                  Date.parse(activeStageEvent.dueAt) > Date.now(),
              )}
              onUpdateRoundStatus={
                stageRoundKind && !row.archivedAt
                  ? () =>
                      setOutcomeTarget({
                        jobId: job.id,
                        company: row.company,
                        jobTitle: row.title,
                        applicationStatus: row.status,
                        kind: stageRoundKind,
                        event: activeStageEvent,
                      })
                  : undefined
              }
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
          </>
        )}
      </header>

      <div
        className={cn(
          // Inherited: notes, quotes and long URLs anywhere in the body
          // wrap inside the pane rather than clip at its right edge.
          "grid min-w-0 grid-cols-[minmax(0,1fr)] content-start gap-4 wrap-anywhere",
          framed && "min-h-0 flex-1 overflow-y-auto px-6 py-5",
        )}
        data-detail-body-job-id={job.id}
        data-detail-body-state="loaded"
        data-locked-pane-scroll-region={framed ? true : undefined}
      >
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
          <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-1.5 empty:hidden">
            {effectiveWork === "uncertain" && work ? (
              <UnconfirmedSendNote details={work} offline={offline} />
            ) : effectiveWork === "uncertain" && row.receiptCheckPending ? (
              <PendingReceiptCheck
                offline={offline}
                checkAt={work?.application.receiptCheckAt ?? row.receiptCheckAt}
              />
            ) : effectiveWork === "uncertain" && !work ? (
              <UnconfirmedSendFallback
                jobId={job.id}
                listingUrl={applicationPageUrl(job)}
              />
            ) : effectiveWork === "failed" ? (
              <div
                className="grid gap-0.5"
                data-outcome-kind={structuredOutcome?.kind}
              >
                <p
                  className="min-w-0 wrap-anywhere text-sm text-foreground"
                  data-apply-failed
                >
                  {structuredOutcome?.cause ??
                    applyFailureLine(
                      work?.application.error?.trim() ||
                        row.workError?.trim() ||
                        work?.detail ||
                        work?.summary,
                    )}
                </p>
                {structuredOutcome?.recovery ? (
                  <p className="min-w-0 wrap-anywhere text-xs text-foreground-soft">
                    {structuredOutcome.recovery}
                  </p>
                ) : canRetryOutcome ? (
                  <p className="min-w-0 wrap-anywhere text-xs text-foreground-soft">
                    Use Apply again, or Apply by hand.
                  </p>
                ) : null}
              </div>
            ) : work &&
              (effectiveWork === "uncertain" ||
                effectiveWork === "skipped") ? null : effectiveWork ===
                "stopped" && structuredOutcome ? (
              <div
                className="grid gap-0.5"
                data-outcome-kind={structuredOutcome.kind}
              >
                <p className="min-w-0 wrap-anywhere text-sm text-foreground">
                  {structuredOutcome.cause}
                </p>
                {structuredOutcome.recovery ? (
                  <p className="min-w-0 wrap-anywhere text-xs text-foreground-soft">
                    {structuredOutcome.recovery}
                  </p>
                ) : null}
              </div>
            ) : (
              <div className="grid gap-0.5 empty:hidden">
                {((effectiveWork === "blocked" &&
                  work &&
                  row.workError?.trim()) ||
                  (effectiveWork === "needs_you" && work)) &&
                !stopCopy ? null : (
                <p
                  className={cn(
                    "min-w-0 whitespace-pre-line wrap-anywhere text-sm",
                    stopCopy ? "text-foreground" : "text-foreground-soft",
                  )}
                  data-stop-reason={stopCopy ? true : undefined}
                >
                  {stopCopy
                    ? stopCopy.cause
                    : unfilledDeclined
                    ? "Apply stopped without filling the form."
                    : effectiveWork === "queued" && row.resumeApprovalRequired
                      ? "Your application will continue after you approve the resume."
                      : effectiveWork === "queued" && offline && !row.workError
                        ? "You’re offline. This application stays in the queue and can continue when you reconnect."
                        : effectiveWork === "stopped" && !stopReason
                          ? "Apply stopped (no reason recorded)."
                          : modelWait
                            ? MODEL_WAIT_WORDS[modelWait].hint
                            : WORK_HINT[effectiveWork ?? "queued"]}
                </p>
                )}
                {stopCopy?.recovery ? (
                  <p className="min-w-0 wrap-anywhere text-xs text-foreground-soft">
                    {stopCopy.recovery}
                  </p>
                ) : effectiveWork === "stopped" &&
                  canRetryOutcome &&
                  !unfilledDeclined ? (
                  <p className="min-w-0 wrap-anywhere text-xs text-foreground-soft">
                    Use Apply again to start a new attempt, or Apply by hand.
                  </p>
                ) : null}
              </div>
            )}
            {row.workError?.trim() &&
            !stopReason &&
            effectiveWork !== "failed" &&
            effectiveWork !== "uncertain" &&
            row.work !== "skipped" &&
            !unfilledDeclined ? (
              <div className="flex min-w-0 max-w-[70ch] items-baseline gap-2 text-sm text-foreground">
                <span
                  aria-hidden="true"
                  className="size-1.5 shrink-0 -translate-y-0.5 rounded-full bg-(--warning-text)"
                />
                <div className="min-w-0 flex-1 wrap-anywhere">
                  <HandoffText text={plainApplyReason(row.workError)} />
                </div>
              </div>
            ) : null}
          </div>
        ) : null}
        {stopReason &&
        !(applyOwned && stopCopy) &&
        structuredOutcome?.kind !== "person_not_sent" &&
        stopReason !== structuredOutcome?.cause ? (
          <p className="min-w-0 whitespace-pre-line wrap-anywhere text-sm text-foreground">
            {stopCopy?.cause ?? plainApplyReason(stopReason)}
          </p>
        ) : null}
        {row.nextAt ? (
          <p className="min-w-0 wrap-anywhere text-sm tabular-nums">
            <span className="font-semibold">
              {nextLabel}:
            </span>{" "}
            {row.nextTitle}
            {nextDay ? null : ` · ${formatWhen(row.nextAt)}`}
          </p>
        ) : null}
        {work && (record?.sent || hideFormLinks) ? (
          <EvidenceReview
            key={work.application.id}
            details={work}
            job={job}
            hideFormLinks={hideFormLinks}
            jumps={
              record?.sent ? (
                <RecordJumps
                  answers={record.card?.answers.length ?? 0}
                  letter={Boolean(record.card?.letter)}
                />
              ) : undefined
            }
          />
        ) : null}
        <ApplicationWork
          applyUrl={applicationPageUrl(job)}
          details={work}
          hideActionNeededLine={
            applyOwned &&
            effectiveWork === "blocked" &&
            Boolean(row.workError?.trim())
          }
          showStop={!applyOwned}
          trackerStatus={row.status}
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
              className="inline-flex h-8 items-center gap-0.5 rounded-full border border-(--surface-panel-border) pr-0.5 pl-2.5 text-(length:--text-small)"
              key={value}
            >
              {value}
              {/* A 24px target inside the 32px chip, not the bare 12px ×. */}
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
          <form className="min-w-0 max-w-full" onSubmit={(event) => void addTag(event)}>
            <Input
              aria-label="Add a tag"
              className="w-48 max-w-full"
              onChange={(event) => editDraft({ tag: event.target.value })}
              placeholder="Add a tag"
              size="toolbar"
              value={tag}
            />
          </form>
        </div>

        <section
          aria-labelledby={timelineHeadingId}
          className={cn(SECTION_RULE_CLASS, "grid gap-3")}
          data-record-section="timeline"
        >
          <h3
            className="font-display text-(length:--text-heading-3) font-semibold text-(--text-headline) outline-none"
            id={timelineHeadingId}
            ref={timelineHeadingRef}
            tabIndex={-1}
          >
            Timeline
          </h3>
          {events.some((event) => event.atPrecision === "unknown") ? (
            <p className="text-sm text-foreground-muted">
              The tracker currently shows {TRACKER_STATUS_LABEL[row.status]}. A “Recorded” date
              shows when Nestor saw the update. The actual order may differ.
            </p>
          ) : null}
          <Disclosure
            className="text-sm"
            contentClassName="pl-7.5"
            onOpenChange={setComposer}
            open={composerOpen}
            summary="Log an interview, assessment, reminder, reply or note"
            summaryClassName="max-w-full whitespace-normal"
          >
            <form
              className="grid min-w-0 gap-2"
              onSubmit={(event) => void add(event)}
            >
              <SegmentedControl<AddKind>
                className="min-w-0 self-start overflow-x-auto"
                segmentClassName="px-1.5"
                label="What to add"
                onValueChange={(nextKind) =>
                  editDraft({
                    kind: nextKind,
                    dateOnly: nextKind !== "interview" && dateOnly,
                    eventStatus: "open",
                  })
                }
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
              {trackedRound ? (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-(length:--text-small) text-foreground-soft">
                    Status
                  </span>
                  <EventStatusSelect
                    ariaLabel={`${ADD_LABEL[kind]} status`}
                    kind={kind}
                    onChange={(nextStatus) =>
                      editDraft({ eventStatus: nextStatus })
                    }
                    value={eventStatus}
                  />
                </div>
              ) : null}
              {dated ? (
                <EventScheduleFields
                  draft={draft}
                  kind={kind}
                  onChange={editDraft}
                />
              ) : null}
              <Textarea
                aria-label="Notes"
                onChange={(event) => editDraft({ body: event.target.value })}
                placeholder={
                  dated ? "Notes (optional)" : "Details (optional)"
                }
                rows={2}
                value={body}
              />
              {/* What each kind does to the status and Home's numbers, so an
                  automatic receipt is not counted as hearing back. */}
              <p className="text-xs text-foreground-soft" data-add-kind-hint>
                {ADD_HINT[kind]}
              </p>
              <Button
                className="justify-self-start"
                disabled={!canAdd}
                size="toolbar"
                type="submit"
              >
                Add {ADD_LABEL[kind].toLowerCase()}
              </Button>
            </form>
          </Disclosure>

          {events.length > 0 ? (
            <ol aria-label="History" className="grid gap-2" ref={historyRef}>
              {events.map((event, index) => (
                <TimelineItem
                  editing={editingEventId === event.id}
                  event={event}
                  key={event.id}
                  onLeaveWithFocus={() => {
                    refocusAt.current = index;
                  }}
                  onEditingChange={(open) => {
                    setEditingEventId(open ? event.id : null);
                    // An empty add form would read as a second editor.
                    if (open && !composerDraft) setComposer(false);
                  }}
                  onUpdateStatus={
                    isTrackedRoundKind(event.kind) && !row.archivedAt
                      ? () =>
                          setOutcomeTarget({
                            jobId: job.id,
                            company: row.company,
                            jobTitle: row.title,
                            applicationStatus: row.status,
                            kind: event.kind as "assessment" | "interview",
                            event,
                          })
                      : undefined
                  }
                />
              ))}
            </ol>
          ) : (
            <p className="text-sm text-foreground-soft">Nothing logged yet.</p>
          )}
        </section>
      </div>
      <EventOutcomeDialog
        onClose={() => setOutcomeTarget(null)}
        onSaved={(summary, result) =>
          showChange(summary, result, `${row.company} · ${row.title}`)
        }
        open={outcomeTarget !== null}
        target={outcomeTarget}
      />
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
  statusSource?: TrackerRow["statusSource"];
  stageEventStatus?: TrackerRow["stageEventStatus"];
  hasFutureRoundEvent?: boolean;
  onUpdateRoundStatus?: (() => void) | undefined;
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
  const roundKind = isTrackedRoundKind(props.status) ? props.status : null;
  const roundSubLabel =
    roundKind && props.stageEventStatus && props.stageEventStatus !== "open"
      ? eventStatusLabel(roundKind, props.stageEventStatus)
      : null;
  const roundButtonLabel = roundSubLabel
    ? "Update status"
    : roundKind === "assessment"
      ? "Mark submitted"
      : props.hasFutureRoundEvent
        ? "Update status"
        : "Log outcome";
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
          // Matches the 32px toolbar rowmates ("Mark no reply", "Archive")
          // beside it (K1/K2) in both height and corner radius, with the shared
          // inset chevron (globals.css).
          className="h-8 w-48 max-w-full rounded-(--radius-button) border border-(--field-border) bg-(--field) px-2.5 text-(length:--text-small) font-medium text-foreground transition-[border-color] duration-(--duration-fast) outline-none hover:border-(--field-border-hover) focus-visible:border-(--field-focus-border) focus-visible:shadow-(--field-focus-shadow) disabled:cursor-not-allowed disabled:opacity-60"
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
        {roundKind && props.onUpdateRoundStatus ? (
          <Button
            data-update-round-status
            onClick={props.onUpdateRoundStatus}
            size="toolbar"
            title={
              roundKind === "assessment"
                ? "Update assessment status and optional notes"
                : "Log interview status and optional notes"
            }
            type="button"
            variant="outline"
          >
            {roundButtonLabel}
          </Button>
        ) : null}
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
        {closed ? null : (
          <ol
            aria-label={`Stage ${at + 1} of ${OPEN_STATUSES.length}: ${TRACKER_STATUS_LABEL[props.status]}`}
            className="m-0 flex list-none gap-1 p-0"
            data-stage-progress
          >
            {OPEN_STATUSES.map((value, index) => (
              <li
                className={cn(
                  "h-1.5 flex-1 rounded-full",
                  index <= at
                    ? "bg-primary"
                    : "bg-(--surface-progress-track)",
                )}
                data-reached={index <= at ? "" : undefined}
                key={value}
                title={TRACKER_STATUS_LABEL[value]}
              />
            ))}
          </ol>
        )}
        <p className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 text-xs text-foreground-muted">
          {closed ? (
            <span>Closed · {TRACKER_STATUS_LABEL[props.status]}</span>
          ) : (
            <span className="inline-flex flex-wrap items-baseline gap-x-1">
              {OPEN_STATUSES.map((value, index) => (
                <span className="whitespace-nowrap" key={value}>
                  {index > 0 ? "→ " : ""}
                  <span
                    className={cn(
                      index === at && "font-medium text-foreground",
                    )}
                  >
                    {TRACKER_STATUS_LABEL[value]}
                    {index === at && roundSubLabel ? ` · ${roundSubLabel}` : ""}
                  </span>
                </span>
              ))}
            </span>
          )}
          {props.statusSource === "mailbox" || props.statusSource === "board" ? (
            <span
              className="whitespace-nowrap rounded-(--radius-small) bg-(--surface-panel) px-1.5 py-0.5 text-xs text-foreground-muted"
              data-status-source={props.statusSource}
            >
              Updated from {props.statusSource === "board" ? "job board" : "mailbox"}
            </span>
          ) : null}
        </p>
      </div>
    </div>
  );
}

function TimelineItem(props: {
  event: TrackerEvent;
  editing: boolean;
  onEditingChange: (open: boolean) => void;
  onUpdateStatus?: (() => void) | undefined;
  /** Gone (deleted) while focus was in it. */
  onLeaveWithFocus: () => void;
}) {
  const { event, onEditingChange } = props;
  const { showToast } = useToast();
  const showChange = useTrackerChangeToast();
  const { kind } = event;
  const dated = isScheduleKind(kind);
  const trackedRound = isTrackedRoundKind(kind);
  const currentEventStatus = trackedRound ? effectiveEventStatus(event) : null;
  const [draft, setDraft] = useState<Omit<ApplicationDraft, "kind" | "tag"> | null>(
    null,
  );
  const editing = props.editing && draft !== null ? draft : null;
  const schedule = editing && dated ? eventScheduleInput(editing, event) : null;
  const allowUndatedEdit =
    !dated ||
    event.dueAt === null ||
    (trackedRound && editing !== null && isSettledTrackerEventStatus(editing.eventStatus));
  const canSave = Boolean(editing?.title.trim() && (allowUndatedEdit || schedule));
  const formRef = useRef<HTMLFormElement>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const editButtonRef = useRef<HTMLButtonElement>(null);
  // Set when the editor closes from inside it, so focus goes back to the
  // entry's Edit button rather than being dropped on the page.
  const returnFocus = useRef(false);
  // The entry's element (view or editor), kept after React lets go of it.
  const itemRef = useRef<HTMLLIElement | null>(null);
  const keepItem = (node: HTMLLIElement | null) => {
    if (node) itemRef.current = node;
  };
  const onLeave = useRef(props.onLeaveWithFocus);
  onLeave.current = props.onLeaveWithFocus;
  // Runs while the removed entry is still in the page, focus still in it.
  useLayoutEffect(
    () => () => {
      if (itemRef.current?.contains(document.activeElement)) onLeave.current();
    },
    [],
  );
  const isOpen = editing !== null;
  // The whole form, Save and Cancel included, scrolls into the detail's view
  // and the title takes the keyboard, before the first paint.
  useLayoutEffect(() => {
    if (!isOpen) return;
    const form = formRef.current;
    if (form) revealInDetail(form);
    titleRef.current?.focus({ preventScroll: true });
  }, [isOpen]);
  useEffect(() => {
    if (isOpen || !returnFocus.current) return;
    returnFocus.current = false;
    editButtonRef.current?.focus({ preventScroll: true });
  }, [isOpen]);
  const open = () => {
    setDraft({
      title: event.title,
      ...eventDateFields(event.dueAt, event.dueAtPrecision === "day"),
      place: event.place ?? "",
      body: event.body ?? "",
      eventStatus: effectiveEventStatus(event),
    });
    onEditingChange(true);
  };
  const close = () => {
    returnFocus.current = true;
    setDraft(null);
    onEditingChange(false);
  };
  const toggle = async (done: boolean) => {
    try {
      const result = await window.nestor.tracker.run("update_event", {
        id: event.id,
        done,
      });
      showChange(
        done
          ? event.kind === "assessment"
            ? "Marked submitted"
            : event.kind === "interview"
              ? "Marked completed"
              : "Marked done"
          : "Reopened",
        result,
      );
    } catch (error) {
      showToast({ title: describeError(error), tone: "warning" });
    }
  };
  // Corrects a title, date, place, status or notes in place; Undo puts it back.
  const save = async (formEvent: FormEvent) => {
    formEvent.preventDefault();
    if (!editing || !canSave) return;
    try {
      const result = await window.nestor.tracker.run("update_event", {
        id: event.id,
        title: editing.title.trim(),
        body: editing.body.trim() || null,
        ...(dated
          ? (schedule ?? {
              dueAt: null,
              place: editing.place.trim() || null,
            })
          : {}),
        ...(trackedRound ? { eventStatus: editing.eventStatus } : {}),
      });
      showChange("Saved your change", result);
      close();
    } catch (error) {
      showToast({ title: describeError(error), tone: "warning" });
    }
  };
  // Deleting is one press: the toast's Undo brings the entry back.
  const remove = () =>
    void window.nestor.tracker
      .run("delete_event", { id: event.id })
      .then((result) => showChange("Deleted tracker entry", result))
      .catch((error: unknown) =>
        showToast({ title: describeError(error), tone: "warning" }),
      );
  if (editing)
    return (
      <li
        className="rounded-(--radius-field) border border-(--surface-panel-border) px-2 py-2 text-sm"
        ref={keepItem}
      >
        <form
          aria-label={`Edit ${event.title}`}
          className="grid scroll-my-4 gap-2"
          data-timeline-edit
          onKeyDown={(keyEvent) => {
            if (keyEvent.key === "Escape") {
              keyEvent.preventDefault();
              keyEvent.stopPropagation();
              close();
            }
          }}
          onSubmit={(formEvent) => void save(formEvent)}
          ref={formRef}
        >
          <Input
            aria-label="Title"
            onChange={(e) => setDraft({ ...editing, title: e.target.value })}
            ref={titleRef}
            value={editing.title}
          />
          {trackedRound ? (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-(length:--text-small) text-foreground-soft">
                Status
              </span>
              <EventStatusSelect
                ariaLabel={`${ADD_LABEL[kind]} status`}
                kind={kind}
                onChange={(nextStatus) =>
                  setDraft({ ...editing, eventStatus: nextStatus })
                }
                value={editing.eventStatus}
              />
            </div>
          ) : null}
          {dated ? (
            <EventScheduleFields
              draft={editing}
              kind={kind}
              original={event}
              onChange={(patch) => setDraft({ ...editing, ...patch })}
            />
          ) : null}
          <Textarea
            aria-label="Notes"
            onChange={(e) => setDraft({ ...editing, body: e.target.value })}
            placeholder={dated ? "Notes (optional)" : "Details (optional)"}
            rows={2}
            value={editing.body}
          />
          <div className="flex gap-2">
            <Button
              disabled={!canSave}
              size="toolbar"
              type="submit"
            >
              Save
            </Button>
            <Button
              onClick={close}
              size="toolbar"
              type="button"
              variant="ghost"
            >
              Cancel
            </Button>
          </div>
        </form>
      </li>
    );
  // A tracked round reads its own status, never doneAt: only a cancelled
  // round is struck through, and a settled one is never shown as cancelled.
  const strikeDone = trackedRound
    ? currentEventStatus === "cancelled"
    : event.doneAt !== null;
  return (
    <li
      className={cn(
        "flex items-start gap-3 rounded-(--radius-field) px-2 py-1.5 text-sm",
        event.kind !== "status" && "border border-(--surface-panel-border)",
      )}
      ref={keepItem}
    >
      {dated ? (
        <Checkbox
          aria-label={`${event.title} done`}
          checked={event.doneAt !== null}
          className="translate-y-0.5"
          onCheckedChange={(checked) => void toggle(checked === true)}
        />
      ) : null}
      <div className="min-w-0 flex-1">
        <p className={cn(strikeDone && "text-foreground-muted line-through")}>
          {event.kind === "status" ? (
            <span className="text-foreground-soft">
              Moved to {event.title}
              {event.source === "mailbox" || event.source === "board" ? (
                <span
                  className="ml-1.5 text-xs text-foreground-muted"
                  data-event-source={event.source}
                >
                  · from {event.source === "board" ? "job board" : "mailbox"}
                </span>
              ) : null}
            </span>
          ) : (
            <>
              {event.kind === "assessment" ? (
                <ClipboardList
                  aria-hidden
                  className="mr-1 inline size-4 text-foreground-soft"
                />
              ) : null}
              <span className="font-semibold">{ADD_LABEL[event.kind]}</span>{" "}
              {event.title}
              {trackedRound && currentEventStatus ? (
                <EventStatusBadge kind={kind} status={currentEventStatus} />
              ) : null}
              {event.source === "mailbox" || event.source === "board" ? (
                <span
                  className="ml-2 inline-flex items-center rounded-full border border-(--surface-panel-border) px-1.5 py-0.5 align-middle text-xs font-normal text-foreground-muted no-underline"
                  data-event-source={event.source}
                >
                  {event.source === "board" ? "From job board" : "From mailbox"}{event.editedAt ? " · edited" : ""}
                </span>
              ) : null}
            </>
          )}
        </p>
        {event.dueAt ? (
          <p className="wrap-anywhere text-(length:--text-small) tabular-nums text-foreground-soft">
            {formatEventDue(event)}
            {event.place ? ` · ${event.place}` : ""}
          </p>
        ) : null}
        {event.kind === "interview" && event.previousDueAt ? (
          <p className="text-(length:--text-small) tabular-nums text-foreground-muted">
            Moved from {shortDayTime(event.previousDueAt, new Date())}
          </p>
        ) : null}
        {event.body ? (
          <p className="whitespace-pre-wrap text-foreground-soft">
            {event.body}
          </p>
        ) : null}
      </div>
      <span className="shrink-0 pt-0.5 text-xs text-foreground-muted">
        {event.atPrecision === "unknown" ? "Recorded " : null}{formatDay(event.at)}
      </span>
      {event.kind !== "status" ? (
        // 32px targets with room between them, on the app's focus ring.
        <span className="-my-1 -mr-1 flex shrink-0 items-center gap-1" data-timeline-actions>
          {props.onUpdateStatus ? (
            <Button
              onClick={props.onUpdateStatus}
              size="toolbar"
              title="Update status and optional notes"
              type="button"
              variant="ghost"
            >
              Status
            </Button>
          ) : null}
          <Button
            aria-label={`Edit ${event.title}`}
            onClick={open}
            ref={editButtonRef}
            size="icon-sm"
            title="Edit"
            type="button"
            variant="ghost"
          >
            <Pencil aria-hidden />
          </Button>
          <Button
            aria-label={`Delete ${event.title}`}
            onClick={remove}
            size="icon-sm"
            title="Delete (Undo in the notice)"
            type="button"
            variant="ghost"
          >
            <Trash2 aria-hidden />
          </Button>
        </span>
      ) : null}
    </li>
  );
}
