import { JOB_FIT_BANDS } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import {
  SegmentedControl,
  type SegmentedControlOption,
} from "@renderer/components/ui/segmented-control";
import { FilterGroup, FilterOption, ListFilters } from "../../lists";
import {
  POSTING_DATES,
  type FindJobsToolbarProps,
  type PostingDateChoice,
} from "./find-scope-controls";

const FLOOR_CHOICES = [
  {
    value: "any",
    label: "Any fit",
    title: "Show every found job, whatever its fit.",
  },
  {
    value: String(JOB_FIT_BANDS.good),
    label: "Good+",
    title: `Show good fits and up (scored ${JOB_FIT_BANDS.good} or more). Jobs not scored yet join once they are.`,
  },
  {
    value: String(JOB_FIT_BANDS.strong),
    label: "Strong",
    title: `Show strong fits only (scored ${JOB_FIT_BANDS.strong} or more). Jobs not scored yet join once they are.`,
  },
] as const satisfies readonly SegmentedControlOption<string>[];

export const LATEST_SEARCH_HINT =
  "Filter by when Nestor first found the job, regardless of when the employer posted it";

export function FindFilters(props: FindJobsToolbarProps) {
  const { fitFloor, postingDate, latest } = props;
  if (!fitFloor && !postingDate && !latest && !props.scopeFilters) return null;
  const active =
    Number(fitFloor?.floor != null) +
    Number(Boolean(postingDate && postingDate.choice !== "all")) +
    Number(Boolean(latest?.on)) +
    props.scopeFilters;
  return (
    <ListFilters
      active={active}
      data={{ "data-find-jobs-list-filters": "" }}
      height={300}
    >
      {fitFloor ? (
        <FitChoices
          fitFloor={fitFloor}
          onFloor={props.onFloor}
          details={props.fitDetails}
        />
      ) : null}
      {postingDate ? (
        <FilterGroup label="Date posted">
          <select
            aria-label="Filter by posting date"
            className="h-8 w-full rounded-(--radius-button) border border-(--field-border) bg-(--field) px-2 text-(length:--text-small) text-foreground"
            data-find-jobs-dates
            onChange={(event) =>
              postingDate.onChange(event.target.value as PostingDateChoice)
            }
            title="Filter saved jobs by the published date. Undated jobs have no posting date."
            value={postingDate.choice}
          >
            {Object.entries(POSTING_DATES).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </FilterGroup>
      ) : null}
      {latest ? (
        <FilterOption
          data={{ "data-find-jobs-latest": "" }}
          label="New in latest search"
          on={latest.on}
          onToggle={latest.toggle}
          title={LATEST_SEARCH_HINT}
        />
      ) : null}
      <div className="border-t border-(--surface-panel-border) pt-2">
        <Button
          className="px-0"
          disabled={!active && fitFloor?.requested === fitFloor?.floor}
          onClick={props.onClearFilters}
          size="toolbar"
          type="button"
          variant="link"
        >
          Clear filters
        </Button>
      </div>
    </ListFilters>
  );
}

function FitChoices({
  fitFloor,
  onFloor,
  details,
}: {
  fitFloor: NonNullable<FindJobsToolbarProps["fitFloor"]>;
  onFloor: FindJobsToolbarProps["onFloor"];
  details: string;
}) {
  const { floor, requested } = fitFloor;
  const floorValue = String(floor ?? "any");
  const requestedValue = String(requested ?? "any");
  const switching = requestedValue !== floorValue;
  const floorOptions =
    typeof floor === "number" &&
    !FLOOR_CHOICES.some((choice) => choice.value === floorValue)
      ? [
          ...FLOOR_CHOICES,
          {
            value: floorValue,
            label: `${floor}+`,
            title: `Show jobs scored ${floor} or more.`,
          },
        ]
      : FLOOR_CHOICES;
  return (
    <FilterGroup label="Fit">
      <SegmentedControl
        className="w-full [&>button]:flex-1"
        data-find-jobs-fit-floor
        segmentClassName="data-[thumb-glide]:before:transform-none!"
        aria-busy={switching || undefined}
        // The switcher ignores the selected button. During a read it
        // also lets the person go back to the floor still on screen.
        onClick={(event) => {
          if (
            switching &&
            event.target instanceof Element &&
            event.target.closest('button[aria-pressed="true"]')
          ) {
            onFloor(floor);
          }
        }}
        label="Show fit"
        onValueChange={(value) =>
          onFloor(value === "any" ? null : Number(value))
        }
        options={
          switching
            ? floorOptions.map((option) =>
                option.value === requestedValue
                  ? {
                      ...option,
                      label: (
                        <span className="text-foreground underline underline-offset-4">
                          {option.label}
                        </span>
                      ),
                    }
                  : option,
              )
            : floorOptions
        }
        value={floorValue}
      />
      {details ? (
        <p className="text-(length:--text-small) text-foreground-muted">
          {details}
        </p>
      ) : null}
    </FilterGroup>
  );
}
