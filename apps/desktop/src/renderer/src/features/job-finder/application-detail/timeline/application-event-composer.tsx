import {
  type useApplicationDraft,
  type AddKind,
  ADD_LABEL,
  TITLE_HINT,
  ADD_HINT,
} from "./application-event-draft";
import { isTrackedRoundKind, EventStatusSelect } from "./event-outcome";
import { isScheduleKind } from "../tracking/schedule-model";
import { type FormEvent } from "react";
import { Button } from "@renderer/components/ui/button";
import { Disclosure } from "@renderer/components/ui/disclosure";
import { Input } from "@renderer/components/ui/input";
import { SegmentedControl } from "@renderer/components/ui/segmented-control";
import { Textarea } from "@renderer/components/ui/textarea";

import { EventScheduleFields } from "./event-schedule-fields";

export function ApplicationEventComposer({
  current,
  add,
  canAdd,
}: {
  current: ReturnType<typeof useApplicationDraft>;
  add: (event: FormEvent) => Promise<void>;
  canAdd: boolean;
}) {
  const { composerOpen, setComposer, editDraft, draft } = current;
  const { dateOnly, kind, title, eventStatus, body } = draft;
  return (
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
        {isTrackedRoundKind(kind) ? (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-(length:--text-small) text-foreground-soft">
              Status
            </span>
            <EventStatusSelect
              ariaLabel={`${ADD_LABEL[kind]} status`}
              kind={kind}
              onChange={(nextStatus) => editDraft({ eventStatus: nextStatus })}
              value={eventStatus}
            />
          </div>
        ) : null}
        {isScheduleKind(kind) ? (
          <EventScheduleFields draft={draft} kind={kind} onChange={editDraft} />
        ) : null}
        <Textarea
          aria-label="Notes"
          onChange={(event) => editDraft({ body: event.target.value })}
          placeholder={
            isScheduleKind(kind) ? "Notes (optional)" : "Details (optional)"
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
  );
}
