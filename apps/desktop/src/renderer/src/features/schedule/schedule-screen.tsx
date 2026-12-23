import type { ScheduleEventItem, ScheduleUndatedItem } from "@nestor/contracts";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useLocation, useNavigate } from "react-router-dom";

import { LoadingPlaceholder } from "@renderer/components/ui/loading-placeholder";
import { LockedScreenLayout } from "@renderer/features/job-finder/components/locked-screen-layout";
import { PageHeader } from "@renderer/features/job-finder/components/page-header";
import { getJobFinderScrollBehavior } from "@renderer/features/job-finder/lib/job-finder-scroll-behavior";
import { ListReadError } from "@renderer/features/job-lists";
import { cn } from "@renderer/lib/cn";

import { SCHEDULE_CARD_CLASS, ScheduleAgenda } from "./schedule-agenda";
import {
  ScheduleEventDialog,
  type ScheduleDialogRequest,
} from "./schedule-event-dialog";
import type { ScheduleApplicationRef } from "./schedule-event-fields";
import {
  MiniMonth,
  UndatedDisclosure,
  type MiniMonthProps,
} from "./schedule-mini-month";
import {
  buildAgenda,
  dayKey,
  imminentEventId,
  itemDayKey,
  kindsByDay,
  matchesFilters,
  parseDayKey,
  startOfMonth,
  UNDATED_KIND,
  UNDATED_TITLE,
  type ScheduleKind,
  type ScheduleScope,
  type ScheduleTypeFilter,
} from "./schedule-model";
import {
  ScheduleAgendaEmpty,
  ScheduleDayOne,
  ScheduleDetailSheet,
} from "./schedule-states";
import { ScheduleToolbar } from "./schedule-toolbar";
import { useSchedule } from "./use-schedule";
import { useScheduleRowActions } from "./use-schedule-actions";

/** Another page's "Set a date" for an interview round that has none yet. */
function askedDate(state: unknown): ScheduleDialogRequest | null {
  const { setDate } = (state ?? {}) as {
    setDate?: ScheduleApplicationRef & { round: string | null };
  };
  if (!setDate) return null;
  const { round, ...application } = setDate;
  return {
    mode: "add",
    application,
    kind: "interview",
    day: null,
    eventTitle: round ?? UNDATED_TITLE.interview,
  };
}

/**
 * Schedule: every dated interview, assessment and reminder across active
 * applications, as a calm day-by-day agenda with a mini-month beside it.
 * A row opens its application over the agenda; the agenda keeps its place.
 */
export function ScheduleScreen() {
  const schedule = useSchedule();
  const { data, now } = schedule;

  const navigate = useNavigate();
  const asked = askedDate(useLocation().state);
  const [scope, setScope] = useState<ScheduleScope>("upcoming");
  const [kind, setKind] = useState<ScheduleTypeFilter>("all");
  const [text, setText] = useState("");
  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  const [month, setMonth] = useState(() => startOfMonth(new Date()));
  const [sheet, setSheet] = useState<{
    jobId: number;
    eventId: number | null;
  } | null>(null);
  const [dialog, setDialog] = useState<{
    request: ScheduleDialogRequest;
    open: boolean;
    key: number;
  } | null>(() => (asked ? { request: asked, open: true, key: 0 } : null));
  const [scrollRequest, setScrollRequest] = useState<{
    key: string;
    seq: number;
  } | null>(null);
  const handledScroll = useRef(0);
  const agendaRef = useRef<HTMLDivElement>(null);

  const agenda = useMemo(
    () =>
      data
        ? buildAgenda({
            open: data.open,
            done: data.done,
            scope,
            now,
            kind,
            text,
          })
        : null,
    [data, scope, now, kind, text],
  );
  const dots = useMemo(
    () =>
      kindsByDay(
        data
          ? [...data.open, ...data.done].filter((item) =>
              matchesFilters(item, kind, text),
            )
          : [],
      ),
    [data, kind, text],
  );
  const imminentId = useMemo(
    () =>
      data
        ? imminentEventId(
            data.open.filter((item) => matchesFilters(item, kind, text)),
            now,
          )
        : null,
    [data, kind, text, now],
  );

  const openDialog = useCallback((request: ScheduleDialogRequest) => {
    setDialog((current) => ({
      request,
      open: true,
      key: (current?.key ?? 0) + 1,
    }));
  }, []);
  const closeDialog = () => {
    setDialog((current) => current && { ...current, open: false });
    // Asked once: coming back to this page doesn't open it again.
    if (asked) void navigate(".", { replace: true, state: null });
  };
  const openApplication = useCallback(
    (item: ScheduleEventItem) =>
      setSheet({ jobId: item.jobId, eventId: item.event.id }),
    [],
  );
  const actions = useScheduleRowActions({
    onOpen: openApplication,
    openDialog,
  });

  const addEvent = useCallback(
    (preset?: { application: ScheduleUndatedItem; kind: ScheduleKind }) => {
      const today = dayKey(now);
      openDialog({
        mode: "add",
        application: preset
          ? {
              jobId: preset.application.jobId,
              company: preset.application.company,
              title: preset.application.title,
            }
          : null,
        kind: preset?.kind ?? "interview",
        day:
          !preset && selectedDay && selectedDay >= today ? selectedDay : null,
        eventTitle: preset ? UNDATED_TITLE[preset.application.status] : "",
      });
    },
    [now, openDialog, selectedDay],
  );
  const setDate = useCallback(
    (item: ScheduleUndatedItem) =>
      addEvent({ application: item, kind: UNDATED_KIND[item.status] }),
    [addEvent],
  );

  // A day picked in the mini-month: highlight its group and scroll to it,
  // switching to Past (or back to Upcoming) when that is where it shows.
  // Upcoming holds every open entry (passed ones in Past due / Awaiting
  // outcome), Past only completed ones.
  const selectDay = useCallback(
    (key: string) => {
      setSelectedDay(key);
      setMonth(startOfMonth(parseDayKey(key)));
      if (data) {
        const onDay = (item: ScheduleEventItem) =>
          itemDayKey(item) === key && matchesFilters(item, kind, text);
        const inUpcoming = data.open.some(onDay);
        const inPast = data.done.some(onDay);
        if (scope === "upcoming" && !inUpcoming && inPast) setScope("past");
        else if (scope === "past" && !inPast && inUpcoming)
          setScope("upcoming");
      }
      setScrollRequest((current) => ({ key, seq: (current?.seq ?? 0) + 1 }));
    },
    [data, kind, scope, text],
  );

  useEffect(() => {
    if (!scrollRequest || handledScroll.current === scrollRequest.seq) return;
    const root = agendaRef.current;
    if (!root || !agenda) return;
    handledScroll.current = scrollRequest.seq;
    const groups = [
      ...root.querySelectorAll<HTMLElement>("[data-schedule-day-group]"),
    ];
    const key = scrollRequest.key;
    // On Upcoming, an earlier day's open entries sit in the Past due and
    // Awaiting outcome sections at the top, not in a day group.
    const passedSection =
      scope === "upcoming" && key < dayKey(now)
        ? root.querySelector<HTMLElement>("[data-schedule-section]")
        : null;
    const target =
      groups.find((group) => group.dataset.scheduleDayGroup === key) ??
      passedSection ??
      groups.find((group) => {
        const groupKey = group.dataset.scheduleDayGroup ?? "";
        return scope === "past" ? groupKey <= key : groupKey >= key;
      });
    if (!target) return;
    const offset =
      target.getBoundingClientRect().top - root.getBoundingClientRect().top;
    root.scrollTo({
      behavior: getJobFinderScrollBehavior(),
      top: Math.max(0, root.scrollTop + offset - 8),
    });
  }, [agenda, now, scope, scrollRequest]);

  const filtered = kind !== "all" || text.trim().length > 0;
  const clearFilters = () => {
    setKind("all");
    setText("");
  };
  const dayOne =
    data !== null &&
    data.totalApplications === 0 &&
    data.open.length === 0 &&
    data.done.length === 0 &&
    data.undated.length === 0;
  const undated = data?.undated ?? [];
  const miniMonth: MiniMonthProps = {
    month,
    now,
    kindsByDay: dots,
    onMonthChange: setMonth,
    onSelectDay: selectDay,
    selectedDay,
  };

  const toolbar = (
    <ScheduleToolbar
      kind={kind}
      miniMonth={miniMonth}
      onAdd={() => addEvent()}
      onKindChange={setKind}
      onScopeChange={setScope}
      onSetDate={setDate}
      onTextChange={setText}
      scope={scope}
      text={text}
      // On narrow empty Schedule, Needs a date is already expanded right
      // beneath the empty card; keep it out of the Calendar popover to avoid
      // duplicating it on screen.
      undated={agenda && agenda.total > 0 ? undated : []}
    />
  );

  const empty =
    agenda && agenda.total === 0 ? (
      <ScheduleAgendaEmpty
        filtered={filtered}
        onClearFilters={clearFilters}
        scope={scope}
        undatedCount={undated.length}
      />
    ) : null;

  let body: ReactNode;
  if (!data) {
    body = schedule.error ? (
      <ListReadError
        error={schedule.error}
        onRetry={schedule.reload}
        what="Schedule"
      />
    ) : (
      <LoadingPlaceholder>
        <p className="px-2 text-sm text-foreground-soft" role="status">
          Loading schedule…
        </p>
      </LoadingPlaceholder>
    );
  } else if (dayOne) {
    body = <ScheduleDayOne />;
  } else {
    body = (
      <div className="relative flex min-h-0 min-w-0 flex-1">
        <div className="grid min-h-0 min-w-0 flex-1 grid-cols-[minmax(0,1fr)] gap-4 xl:grid-cols-[minmax(0,1fr)_18rem] min-[1400px]:grid-cols-[minmax(0,1fr)_19.5rem]">
          {/* pt-2 inside each scroller: rows scroll away right at the
              header's hairline, 8px clear of it at rest (S3, S5), and a soft
              fade inside the final 24px of bottom padding. Both tabs
              reserve the same scrollbar gutter, even when one is short. */}
          <div
            className="min-h-0 min-w-0 overflow-y-auto overscroll-contain pt-2 pb-6 xl:pr-1 [mask-image:linear-gradient(to_bottom,black_calc(100%-1.5rem),transparent)]"
            data-locked-pane-scroll-region
            data-schedule-agenda
            ref={agendaRef}
          >
            {schedule.error ? (
              <ListReadError
                error={schedule.error}
                inline
                onRetry={schedule.reload}
                what="Schedule"
              />
            ) : null}
            {empty ??
              (agenda ? (
                <ScheduleAgenda
                  actions={actions}
                  agenda={agenda}
                  imminentId={imminentId}
                  now={now}
                  scope={scope}
                  selectedDay={selectedDay}
                  selectedEventId={sheet?.eventId ?? null}
                />
              ) : null)}
            {/* Narrow: after the dated entries, never above them; open
                when the agenda is empty so it is never missed. */}
            <UndatedDisclosure
              className={cn(SCHEDULE_CARD_CLASS, "mt-4 mb-4 p-3 xl:hidden")}
              defaultOpen={agenda?.total === 0}
              items={undated}
              onSetDate={setDate}
            />
          </div>
          <aside
            aria-label="Calendar"
            className="hidden min-h-0 min-w-0 flex-col gap-3 pt-2 pb-3 xl:flex"
            data-schedule-rail
          >
            <div className={cn(SCHEDULE_CARD_CLASS, "shrink-0 p-3")}>
              <MiniMonth {...miniMonth} />
            </div>
            <UndatedDisclosure
              className={cn(SCHEDULE_CARD_CLASS, "min-h-0 p-3")}
              defaultOpen
              items={undated}
              onSetDate={setDate}
            />
          </aside>
        </div>
        {sheet ? (
          <ScheduleDetailSheet
            jobId={sheet.jobId}
            onClose={() => setSheet(null)}
          />
        ) : null}
      </div>
    );
  }

  return (
    <div className="h-full min-h-0" data-schedule-screen>
      <LockedScreenLayout
        contentClassName="flex flex-col overflow-hidden"
        lockContentHeight
        lockStacked
        // A hairline under the toolbar: scrolled rows pass under a crisp
        // edge, never sliced mid-letter in open space (S5).
        topClassName={
          data && !dayOne
            ? "border-b border-(--surface-panel-border) pb-3"
            : "pb-3"
        }
        topContent={
          <div className="flex min-w-0 flex-col gap-3" data-schedule-header>
            <PageHeader
              description="Interviews, assignments and follow-ups"
              title="Schedule"
            />
            {data && !dayOne ? toolbar : null}
          </div>
        }
      >
        {body}
        {dialog ? (
          <ScheduleEventDialog
            key={dialog.key}
            now={now}
            onClose={closeDialog}
            open={dialog.open}
            request={dialog.request}
          />
        ) : null}
      </LockedScreenLayout>
    </div>
  );
}
