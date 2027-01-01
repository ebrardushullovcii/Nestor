import type { ScheduleEventItem } from "@nestor/contracts";
import { type ScheduleApplicationRef } from "../../application-detail/tracking/schedule-event-fields";
import { type ScheduleKind } from "../../application-detail/tracking/schedule-model";

export type ScheduleDialogRequest =
  | {
      mode: "add";
      application: ScheduleApplicationRef | null;
      kind: ScheduleKind;
      /** `YYYY-MM-DD`, or null for tomorrow. */
      day: string | null;
      eventTitle: string;
    }
  | { mode: "edit"; item: ScheduleEventItem }
  | { mode: "reschedule"; item: ScheduleEventItem }
  | { mode: "outcome"; item: ScheduleEventItem };
