import { useState } from "react";
import {
  isSettledTrackerEventStatus,
  type AddTrackerEventInput,
  type TrackerEventStatus,
} from "@nestor/contracts";

import { type DateTimeValue } from "../tracking/schedule-date-input";
import { isScheduleKind } from "../tracking/schedule-model";
import { eventDateFields, eventScheduleInput } from "../tracking/tracker-format";
import { isTrackedRoundKind } from "./event-outcome";

export type AddKind = AddTrackerEventInput["kind"];

export interface ApplicationDraft extends DateTimeValue {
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

export const ADD_LABEL: Record<AddKind, string> = {
  interview: "Interview",
  assessment: "Assessment",
  reminder: "Reminder",
  reply: "Reply",
  note: "Note",
};

export const ADD_HINT: Record<AddKind, string> = {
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

export const TITLE_HINT: Record<AddKind, string> = {
  reply: "Who wrote and what they said, in a line",
  interview: "Phone screen with the recruiter",
  assessment: "Submit the take-home assignment",
  reminder: "Follow up if no news",
  note: "Anything worth remembering",
};

export function useApplicationDraft(draftId: number | null) {
  const [drafts, setDrafts] = useState<Record<number, ApplicationDraft>>({});
  const [composer, setComposer] = useState(false);
  const draft =
    draftId === null ? EMPTY_DRAFT : (drafts[draftId] ?? EMPTY_DRAFT);
  const editDraft = (patch: Partial<ApplicationDraft>) => {
    const id = draftId;
    if (id === null) return;
    setDrafts((current) => ({
      ...current,
      [id]: { ...(current[id] ?? EMPTY_DRAFT), ...patch },
    }));
  };

  const { title, body, date, time, place } = draft;
  const composerDraft = Boolean(title || body || date || time || place);
  return {
    draft,
    editDraft,
    composerDraft,
    composerOpen: composer || composerDraft,
    setComposer,
  };
}

export function applicationDraftSchedule(draft: ApplicationDraft) {
  const { kind, eventStatus, title } = draft;
  const dated = isScheduleKind(kind);
  const trackedRound = isTrackedRoundKind(kind);
  const settledDraft = trackedRound && isSettledTrackerEventStatus(eventStatus);
  const schedule = dated ? eventScheduleInput(draft) : null;
  const canAdd = Boolean(title.trim() && (!dated || settledDraft || schedule));

  return { canAdd, schedule, trackedRound, dated };
}
