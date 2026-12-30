import type { ScheduleUndatedItem } from "@nestor/contracts";

import { Input } from "@renderer/components/ui/input";
import { SegmentedControl } from "@renderer/components/ui/segmented-control";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@renderer/components/ui/select";

import { AddButton } from "./schedule-agenda";
import {
  CalendarPopoverButton,
  type MiniMonthProps,
} from "./schedule-mini-month";
import type {
  ScheduleScope,
  ScheduleTypeFilter,
} from "../application-detail/schedule-model";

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

function isTypeFilter(value: string): value is ScheduleTypeFilter {
  return TYPE_OPTIONS.some((option) => option.value === value);
}

/**
 * One row of 32px controls (K1/K2): Upcoming | Past, the type, search, and
 * on the right `Calendar` (only while the rail is hidden) and `+ Add`
 * (outline: the screen has no filled primary, C4).
 */
export function ScheduleToolbar(props: {
  scope: ScheduleScope;
  onScopeChange: (scope: ScheduleScope) => void;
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
      <SegmentedControl<ScheduleScope>
        data-schedule-scope={props.scope}
        label="Show"
        onValueChange={props.onScopeChange}
        options={SCOPE_OPTIONS}
        size="toolbar"
        value={props.scope}
      />
      <Select
        onValueChange={(value) => {
          if (isTypeFilter(value)) props.onKindChange(value);
        }}
        value={props.kind}
      >
        <SelectTrigger
          aria-label="Type"
          className="w-36"
          data-schedule-type-filter={props.kind}
          size="toolbar"
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent position="popper" sideOffset={4}>
          {TYPE_OPTIONS.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Input
        aria-label="Search the schedule"
        className="w-56 max-w-xs min-w-40 flex-1"
        data-schedule-search
        onChange={(event) => props.onTextChange(event.target.value)}
        placeholder="Search company, role, or event…"
        size="toolbar"
        type="search"
        value={props.text}
      />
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
