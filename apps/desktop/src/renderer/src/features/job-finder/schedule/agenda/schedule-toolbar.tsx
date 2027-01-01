import type { ScheduleUndatedItem } from "@nestor/contracts";

import { ListSearch, ListSort, ListTools } from "../../lists";
import { PageTabs } from "../../shared/layout/page-tabs";
import { AddButton } from "./schedule-agenda";
import {
  CalendarPopoverButton,
  type MiniMonthProps,
} from "./schedule-mini-month";
import type {
  ScheduleScope,
  ScheduleTypeFilter,
} from "../../application-detail/tracking/schedule-model";

const TYPE_OPTIONS: readonly { value: ScheduleTypeFilter; label: string }[] = [
  { value: "all", label: "All types" },
  { value: "interview", label: "Interviews" },
  { value: "assessment", label: "Assessments" },
  { value: "reminder", label: "Reminders" },
];

const SCOPE_OPTIONS = [
  { value: "upcoming", label: "Upcoming" },
  { value: "past", label: "Past" },
] as const satisfies readonly { value: ScheduleScope; label: string }[];

/** Upcoming | Past, beside the page's title. */
export function ScheduleTabs(props: {
  scope: ScheduleScope;
  onScopeChange: (scope: ScheduleScope) => void;
}) {
  return (
    <PageTabs<ScheduleScope>
      label="Show"
      onChange={props.onScopeChange}
      tabs={SCOPE_OPTIONS}
      value={props.scope}
    />
  );
}

/**
 * One row of 32px controls (K1/K2): search, the type, and on the right
 * `Calendar` (only while the rail is hidden) and `+ Add` (the screen has no
 * filled primary, C4).
 */
export function ScheduleToolbar(props: {
  kind: ScheduleTypeFilter;
  onKindChange: (kind: ScheduleTypeFilter) => void;
  text: string;
  onTextChange: (text: string) => void;
  miniMonth: MiniMonthProps;
  /** Roles that still need a date, listed under the narrow calendar too. */
  undated: readonly ScheduleUndatedItem[];
  onSetDate: (item: ScheduleUndatedItem) => void;
  onAdd: () => void;
}) {
  return (
    <div
      className="flex min-w-0 flex-wrap items-center gap-2"
      data-schedule-toolbar
    >
      <ListTools>
        <div className="flex min-w-0 max-w-sm flex-1">
          <ListSearch
            data={{ "data-schedule-search": "" }}
            label="Search the schedule"
            onChange={props.onTextChange}
            placeholder="Search company, role, or event"
            value={props.text}
          />
        </div>
        <ListSort
          data={{ "data-schedule-type-filter": props.kind }}
          label="Type"
          onChange={props.onKindChange}
          options={TYPE_OPTIONS}
          value={props.kind}
        />
      </ListTools>
      <div className="ml-auto flex items-center gap-2">
        <CalendarPopoverButton
          {...props.miniMonth}
          className="xl:hidden"
          onSetDate={props.onSetDate}
          undated={props.undated}
        />
        <AddButton onClick={props.onAdd} />
      </div>
    </div>
  );
}
