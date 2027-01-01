import type { ScheduleEventItem } from "@nestor/contracts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  buildAgenda,
  dayKey,
  imminentEventId,
  itemDayKey,
  kindsByDay,
  matchesFilters,
  parseDayKey,
  startOfMonth,
  type ScheduleScope,
  type ScheduleTypeFilter,
} from "../../application-detail/tracking/schedule-model";
import { getJobFinderScrollBehavior } from "../../shared/navigation/job-finder-scroll-behavior";
import { type MiniMonthProps } from "./schedule-mini-month";
import type { useSchedule } from "../use-schedule";

export function useScheduleAgendaView({
  data,
  now,
}: ReturnType<typeof useSchedule>) {
  const [scope, setScope] = useState<ScheduleScope>("upcoming");
  const [kind, setKind] = useState<ScheduleTypeFilter>("all");
  const [text, setText] = useState("");
  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  const [month, setMonth] = useState(() => startOfMonth(new Date()));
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

  return {
    agenda,
    agendaRef,
    scrollRequest,
    handledScroll,
    imminentId,
    dayOne,
    undated,
    miniMonth,
    filters: {
      kind,
      setKind,
      text,
      setText,
      scope,
      setScope,
      filtered,
      clearFilters,
    },
  };
}

export function useScheduleAgendaScroll(
  view: ReturnType<typeof useScheduleAgendaView>,
  now: Date,
) {
  const {
    agenda,
    agendaRef,
    scrollRequest,
    handledScroll,
    filters: { scope },
  } = view;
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
}
