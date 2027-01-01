import {
  type Dispatch,
  type SetStateAction,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import {
  isSettledTrackerEventStatus,
  type TrackerEvent,
} from "@nestor/contracts";

import type { useToast } from "@renderer/components/ui/toast";
import { isScheduleKind } from "../tracking/schedule-model";
import { eventDateFields, eventScheduleInput } from "../tracking/tracker-format";
import { effectiveEventStatus, isTrackedRoundKind } from "./event-outcome";
import { describeError } from "../use-application";
import type { TimelineItemProps } from "./timeline-item-props";
import type { ApplicationDraft } from "./application-event-draft";
import { revealInDetail } from "./reveal-in-detail";
import type { useTrackerChangeToast } from "../tracking/tracker-change-toast";

export function useTimelineEditDraft({
  event,
  props,
}: {
  event: TrackerEvent;
  props: TimelineItemProps;
}) {
  const { kind } = event;
  const dated = isScheduleKind(kind);
  const trackedRound = isTrackedRoundKind(kind);
  const currentEventStatus = trackedRound ? effectiveEventStatus(event) : null;
  const [draft, setDraft] = useState<Omit<
    ApplicationDraft,
    "kind" | "tag"
  > | null>(null);
  const editing = props.editing && draft !== null ? draft : null;
  const schedule = editing && dated ? eventScheduleInput(editing, event) : null;
  const allowUndatedEdit =
    !dated ||
    event.dueAt === null ||
    (trackedRound &&
      editing !== null &&
      isSettledTrackerEventStatus(editing.eventStatus));
  const canSave = Boolean(
    editing?.title.trim() && (allowUndatedEdit || schedule),
  );

  return {
    editing,
    setDraft,
    canSave,
    dated,
    schedule,
    trackedRound,
    kind,
    currentEventStatus,
  };
}

export function useTimelineItemFocus({
  props,
  editing,
  setDraft,
  event,
  onEditingChange,
}: {
  props: TimelineItemProps;
  editing: Omit<ApplicationDraft, "kind" | "tag"> | null;
  setDraft: Dispatch<
    SetStateAction<Omit<ApplicationDraft, "kind" | "tag"> | null>
  >;
  event: TrackerEvent;
  onEditingChange: (open: boolean) => void;
}) {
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

  return { close, keepItem, formRef, titleRef, open, editButtonRef };
}

export function timelineItemCommands({
  event,
  showChange,
  showToast,
  editing,
  canSave,
  dated,
  schedule,
  trackedRound,
  close,
}: {
  event: TrackerEvent;
  showChange: ReturnType<typeof useTrackerChangeToast>;
  showToast: ReturnType<typeof useToast>["showToast"];
  editing: Omit<ApplicationDraft, "kind" | "tag"> | null;
  canSave: boolean;
  dated: boolean;
  schedule: ReturnType<typeof eventScheduleInput>;
  trackedRound: boolean;
  close: () => void;
}) {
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

  return { save, toggle, remove };
}
