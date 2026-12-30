import { isTrackedRoundKind, EventStatusSelect } from "./event-outcome";
import { isScheduleKind } from "./schedule-model";
import {
  type Dispatch,
  type SetStateAction,
  type RefObject,
  type FormEvent,
} from "react";
import { type TrackerEvent } from "@nestor/contracts";

import { Button } from "@renderer/components/ui/button";
import { Input } from "@renderer/components/ui/input";
import { Textarea } from "@renderer/components/ui/textarea";

import { type ApplicationDraft, ADD_LABEL } from "./application-event-draft";

import { EventScheduleFields } from "./event-schedule-fields";

export function renderTimelineEditForm({
  keepItem,
  event,
  close,
  save,
  formRef,
  setDraft,
  editing,
  titleRef,
  kind,
  canSave,
}: {
  keepItem: (node: HTMLLIElement | null) => void;
  event: TrackerEvent;
  close: () => void;
  save: (formEvent: FormEvent) => Promise<void>;
  formRef: RefObject<HTMLFormElement | null>;
  setDraft: Dispatch<
    SetStateAction<Omit<ApplicationDraft, "kind" | "tag"> | null>
  >;
  editing: Omit<ApplicationDraft, "kind" | "tag">;
  titleRef: RefObject<HTMLInputElement | null>;
  kind: TrackerEvent["kind"];
  canSave: boolean;
}) {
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
        {isTrackedRoundKind(kind) ? (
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
        {isScheduleKind(kind) ? (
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
          placeholder={
            isScheduleKind(kind) ? "Notes (optional)" : "Details (optional)"
          }
          rows={2}
          value={editing.body}
        />
        <div className="flex gap-2">
          <Button disabled={!canSave} size="toolbar" type="submit">
            Save
          </Button>
          <Button onClick={close} size="toolbar" type="button" variant="ghost">
            Cancel
          </Button>
        </div>
      </form>
    </li>
  );
}
