import type { ScheduleEventItem, ScheduleUndatedItem } from "@nestor/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import type { ScheduleApplicationRef } from "../../application-detail/tracking/schedule-event-fields";
import {
  dayKey,
  UNDATED_KIND,
  UNDATED_TITLE,
  type ScheduleKind,
} from "../../application-detail/tracking/schedule-model";
import { type ScheduleDialogRequest } from "./schedule-event-dialog";
import { useScheduleRowActions } from "../use-schedule-actions";

/**
 * What another page asked for: "Set a date" for an interview round that has
 * none yet, or "Add outcome" for an interview that was held. An outcome waits
 * for the entries to load; one that is gone by then asks for nothing.
 */
function askedRequest(
  state: unknown,
  events: readonly ScheduleEventItem[] | null,
): ScheduleDialogRequest | null {
  const { setDate, addOutcome } = (state ?? {}) as {
    setDate?: ScheduleApplicationRef & { round: string | null };
    addOutcome?: { jobId: number; at: string; what: string };
  };
  if (addOutcome) {
    const item = events?.find(
      ({ jobId, event }) =>
        jobId === addOutcome.jobId &&
        event.dueAt === addOutcome.at &&
        event.title === addOutcome.what,
    );
    return item ? { mode: "outcome", item } : null;
  }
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

export function useScheduleDialogs(
  now: Date,
  selectedDay: string | null,
  events: readonly ScheduleEventItem[] | null,
) {
  const navigate = useNavigate();
  const location = useLocation();
  const asked = askedRequest(location.state, events);
  const [sheet, setSheet] = useState<{
    jobId: number;
    eventId: number | null;
  } | null>(null);
  const [dialog, setDialog] = useState<{
    request: ScheduleDialogRequest;
    open: boolean;
    key: number;
  } | null>(null);
  const openDialog = useCallback((request: ScheduleDialogRequest) => {
    setDialog((current) => ({
      request,
      open: true,
      key: (current?.key ?? 0) + 1,
    }));
  }, []);
  // Once per visit that asks; this screen stays alive behind the others.
  const answered = useRef<string | null>(null);
  useEffect(() => {
    if (!asked || answered.current === location.key) return;
    answered.current = location.key;
    openDialog(asked);
  }, [asked, location.key, openDialog]);
  const closeDialog = () => {
    setDialog((current) => current && { ...current, open: false });
    // Asked once: coming back to this page doesn't open it again.
    if (asked) void navigate("..", { replace: true, state: null });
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

  return {
    sheet,
    closeSheet: () => setSheet(null),
    dialog,
    closeDialog,
    actions,
    addEvent,
    setDate,
  };
}
