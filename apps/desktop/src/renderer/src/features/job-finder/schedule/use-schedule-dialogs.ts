import type { ScheduleEventItem, ScheduleUndatedItem } from "@nestor/contracts";
import { useCallback, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import type { ScheduleApplicationRef } from "../application-detail/schedule-event-fields";
import {
  dayKey,
  UNDATED_KIND,
  UNDATED_TITLE,
  type ScheduleKind,
} from "../application-detail/schedule-model";
import { type ScheduleDialogRequest } from "./schedule-event-dialog";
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

export function useScheduleDialogs(now: Date, selectedDay: string | null) {
  const navigate = useNavigate();
  const asked = askedDate(useLocation().state);
  const [sheet, setSheet] = useState<{
    jobId: number;
    eventId: number | null;
  } | null>(null);
  const [dialog, setDialog] = useState<{
    request: ScheduleDialogRequest;
    open: boolean;
    key: number;
  } | null>(() => (asked ? { request: asked, open: true, key: 0 } : null));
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
