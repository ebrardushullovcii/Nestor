import {
  isSettledTrackerEventStatus,
  TRACKER_STATUS_LABEL,
  type TrackerChange,
  type TrackerEvent,
  type TrackerEventStatus,
  type TrackerStatus,
} from "@nestor/contracts";
import { useId, useState, type FormEvent } from "react";
import { Button } from "@renderer/components/ui/button";
import { Checkbox } from "@renderer/components/ui/checkbox";
import { Dialog } from "@renderer/components/ui/dialog";
import { Label } from "@renderer/components/ui/label";
import { Textarea } from "@renderer/components/ui/textarea";
import { useToast } from "@renderer/components/ui/toast";
import { describeError } from "./use-application";
import {
  type TrackedRoundKind,
  effectiveEventStatus,
  eventStatusLabel,
  EventStatusSelect,
} from "./round-event-status";

type EventOutcomeFormProps = {
  target: EventOutcomeTarget;
  open: boolean;
  onClose: () => void;
  onSaved?: ((summary: string, result: OutcomeChange) => void) | undefined;
};

export interface EventOutcomeTarget {
  jobId: number;
  company: string;
  jobTitle: string;
  applicationStatus: TrackerStatus;
  kind: TrackedRoundKind;
  /** Existing event to update, or null to create an undated round entry (e.g. already-submitted assessment). */
  event: TrackerEvent | null;
}

function defaultOutcomeStatus(target: EventOutcomeTarget): TrackerEventStatus {
  if (target.event) {
    const current = effectiveEventStatus(target.event);
    if (current !== "open") return current;
    // Keep a future interview defaulted to "Scheduled" ("open") so opening the
    // dialog to jot prep notes does not accidentally mark it Completed.
    if (
      target.kind === "interview" &&
      target.event.dueAt !== null &&
      Date.parse(target.event.dueAt) > Date.now()
    ) {
      return "open";
    }
  }
  return target.kind === "assessment" ? "submitted" : "completed";
}

function suggestedStageChange(
  kind: TrackedRoundKind,
  eventStatus: TrackerEventStatus,
  applicationStatus: TrackerStatus,
): {
  status: Exclude<TrackerStatus, "applying" | "not_sent">;
  label: string;
} | null {
  if (
    eventStatus === "passed" &&
    kind === "assessment" &&
    applicationStatus === "assessment"
  ) {
    return { status: "interview", label: "Also move application to Interview" };
  }
  if (
    eventStatus === "failed" &&
    applicationStatus !== "rejected" &&
    applicationStatus !== "withdrawn" &&
    applicationStatus !== "no_reply"
  ) {
    return { status: "rejected", label: "Also mark application Rejected" };
  }
  return null;
}

/**
 * What a saved outcome hands its Undo: one tracker change, plus (only when a
 * new entry had to be logged before the stage could move) the earlier change
 * to undo right after it.
 */
interface OutcomeChange extends TrackerChange {
  alsoUndo?: readonly number[];
}

/**
 * Calm dialog to update an assessment or interview status and add optional notes.
 * Updates an existing event in place, or logs an undated entry when none exists yet
 * (e.g. an assessment completed without a due date), keeping Undo intact.
 */
export function EventOutcomeDialog(props: {
  target: EventOutcomeTarget | null;
  open: boolean;
  onClose: () => void;
  onSaved?: ((summary: string, result: OutcomeChange) => void) | undefined;
}) {
  if (!props.target) return null;
  return (
    <EventOutcomeForm
      key={`${props.target.jobId}:${props.target.event?.id ?? props.target.kind}`}
      onClose={props.onClose}
      onSaved={props.onSaved}
      open={props.open}
      target={props.target}
    />
  );
}

function EventOutcomeForm(props: EventOutcomeFormProps) {
  const { target } = props;
  const [status, setStatus] = useState<TrackerEventStatus>(() =>
    defaultOutcomeStatus(target),
  );
  const [notes, setNotes] = useState(() => target.event?.body ?? "");
  const [alsoMoveStage, setAlsoMoveStage] = useState(false);
  const [saving, setSaving] = useState(false);
  const { showToast } = useToast();
  const statusId = useId();
  const notesId = useId();
  const stageCheckId = useId();

  const stageSuggestion = suggestedStageChange(
    target.kind,
    status,
    target.applicationStatus,
  );
  const kindWord = target.kind === "assessment" ? "assessment" : "interview";
  const statusLabel = eventStatusLabel(target.kind, status);
  const { save } = eventOutcomeSave({
    saving,
    setSaving,
    notes,
    alsoMoveStage,
    stageSuggestion,
    target,
    status,
    statusLabel,
    props,
    showToast,
  });

  return (
    <Dialog
      closeLabel="Cancel"
      description={`${target.company} · ${target.jobTitle}`}
      footer={
        <>
          <Button
            onClick={props.onClose}
            size="sm"
            type="button"
            variant="outline"
          >
            Cancel
          </Button>
          <Button
            disabled={saving}
            onClick={() => void save()}
            pending={saving}
            size="sm"
            type="button"
          >
            Save
          </Button>
        </>
      }
      initialFocus="first-focusable"
      onClose={props.onClose}
      open={props.open}
      size="md"
      title={
        target.event ? `Update ${kindWord} status` : `Log ${kindWord} status`
      }
    >
      <form
        className="grid min-w-0 gap-3 py-0.5"
        data-event-outcome-form
        onSubmit={(event) => void save(event)}
      >
        {target.event ? (
          <p className="text-sm font-medium text-foreground">
            {target.event.title}
          </p>
        ) : null}
        <div className="grid gap-1.5">
          <Label htmlFor={statusId}>
            {target.kind === "assessment"
              ? "Assessment status"
              : "Interview status"}
          </Label>
          <EventStatusSelect
            id={statusId}
            kind={target.kind}
            onChange={(next) => {
              setStatus(next);
              setAlsoMoveStage(false);
            }}
            value={status}
          />
          <p className="text-xs text-foreground-soft">
            {isSettledTrackerEventStatus(status)
              ? target.kind === "assessment"
                ? "Keeps the application in Assessment and clears it from Schedule’s Needs a date."
                : "Moves this interview to Past on Schedule while keeping the application’s stage."
              : target.kind === "assessment"
                ? "Stays open until you mark it submitted, completed, or closed."
                : "Stays open until you mark it completed or closed."}
          </p>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={notesId}>Notes (optional)</Label>
          <Textarea
            className="min-h-20"
            id={notesId}
            maxLength={5000}
            onChange={(event) => setNotes(event.target.value)}
            placeholder={
              target.kind === "assessment"
                ? "What the test covered, how it went, when to expect results…"
                : "How the conversation went, interviewer names, next steps…"
            }
            rows={3}
            value={notes}
          />
        </div>
        {stageSuggestion ? (
          <label
            className="flex cursor-pointer items-center gap-2 text-sm text-foreground"
            htmlFor={stageCheckId}
          >
            <Checkbox
              checked={alsoMoveStage}
              id={stageCheckId}
              onCheckedChange={(checked) => setAlsoMoveStage(checked === true)}
            />
            <span>{stageSuggestion.label}</span>
          </label>
        ) : null}
        <button className="hidden" tabIndex={-1} type="submit" />
      </form>
    </Dialog>
  );
}

function eventOutcomeSave({
  saving,
  setSaving,
  notes,
  alsoMoveStage,
  stageSuggestion,
  target,
  status,
  statusLabel,
  props,
  showToast,
}: {
  saving: boolean;
  setSaving: (value: boolean) => void;
  notes: string;
  alsoMoveStage: boolean;
  stageSuggestion: ReturnType<typeof suggestedStageChange>;
  target: EventOutcomeTarget;
  status: TrackerEventStatus;
  statusLabel: string;
  props: EventOutcomeFormProps;
  showToast: ReturnType<typeof useToast>["showToast"];
}) {
  const save = async (formEvent?: FormEvent) => {
    formEvent?.preventDefault();
    if (saving) return;
    setSaving(true);
    try {
      const trimmedNotes = notes.trim() || null;
      const nextStatus =
        alsoMoveStage && stageSuggestion ? stageSuggestion.status : undefined;
      let result: OutcomeChange;
      if (target.event) {
        // One command, one transaction, one Undo: the outcome, the notes and
        // the optional stage move land and roll back together.
        result = await window.nestor.tracker.run("update_event", {
          id: target.event.id,
          eventStatus: status,
          body: trimmedNotes,
          ...(nextStatus ? { nextStatus } : {}),
        });
      } else {
        const added = await window.nestor.tracker.run("add_event", {
          jobId: target.jobId,
          kind: target.kind,
          title:
            target.kind === "assessment"
              ? `Assessment · ${statusLabel}`
              : `Interview · ${statusLabel}`,
          body: trimmedNotes,
          dueAt: null,
          place: null,
          eventStatus: status,
        });
        result = added;
        if (nextStatus) {
          // A new entry has nothing to update yet: the stage moves through the
          // new entry, and Undo reverses the move and then the entry itself.
          const moved = await window.nestor.tracker.run("update_event", {
            id: added.id,
            nextStatus,
          });
          result = {
            undoId: moved.undoId ?? added.undoId,
            undoCount: moved.undoCount + added.undoCount,
            ...(moved.undoId !== null && added.undoId !== null
              ? { alsoUndo: [added.undoId] }
              : {}),
          };
        }
      }
      const message =
        alsoMoveStage && stageSuggestion
          ? `${statusLabel} · moved to ${TRACKER_STATUS_LABEL[stageSuggestion.status]}`
          : `${target.kind === "assessment" ? "Assessment" : "Interview"} marked ${statusLabel.toLowerCase()}`;
      if (props.onSaved) {
        props.onSaved(message, result);
      } else {
        showToast({
          title: message,
          description: `${target.company} · ${target.jobTitle}`,
          tone: "success",
        });
      }
      props.onClose();
    } catch (error) {
      showToast({ title: describeError(error), tone: "warning" });
    } finally {
      setSaving(false);
    }
  };

  return { save };
}

export {
  isTrackedRoundKind,
  effectiveEventStatus,
  eventStatusLabel,
  EventStatusBadge,
  EventStatusSelect,
} from "./round-event-status";
