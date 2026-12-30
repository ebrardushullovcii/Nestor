import { JOB_FIT_BANDS, type JobSort } from "@nestor/contracts";
import {
  SegmentedControl,
  type SegmentedControlOption,
} from "@renderer/components/ui/segmented-control";
import type { FindJobsToolbarProps } from "./find-scope-controls";

const SORT_LABEL: Record<JobSort, string> = {
  best_fit: "Best fit",
  newest: "Newest found",
  posted: "Newest posted",
  recent: "Recently moved",
};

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

export function renderFindSortAndFloor(input: { props: FindJobsToolbarProps }) {
  const { props } = input;
  const floor = props.fitFloor?.floor ?? null;
  const floorValue = floor === null ? "any" : String(floor);
  const requestedValue = String(props.fitFloor?.requested ?? "any");
  const switching = requestedValue !== floorValue;
  // A floor the assistant set that is not one of the three still shows.
  const floorOptions: readonly SegmentedControlOption<string>[] =
    floor === null ||
    FLOOR_CHOICES.some((choice) => choice.value === floorValue)
      ? FLOOR_CHOICES
      : [
          ...FLOOR_CHOICES,
          {
            value: floorValue,
            label: `${floor}+`,
            title: `Show jobs scored ${floor} or more.`,
          },
        ];
  // The fit floor and the sort keep their whole labels and travel together:
  // when the row is too narrow for both beside the filter (a narrow list, or
  // larger text), they wrap as a pair under a full-width filter, never one
  // control alone and never a sort squeezed to "E". Both rows then end at
  // the same right edge. In a window of 64rem and more (1024px at the
  // default text size) the sort is as wide as the choice it shows, so the
  // filter, the floor and the sort share one row at 1024 and up; with larger
  // text (a narrower window in rem) it keeps its longest choice's width.
  return (
    <div className="flex min-w-0 grow flex-wrap items-center gap-2">
      {props.fitFloor ? (
        <SegmentedControl
          className="shrink-0"
          data-find-jobs-fit-floor
          // Sliding across Good+ on the way to Strong would paint a
          // different fit over the new counts. Only ease the label color.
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
              props.onFloor(floor);
            }
          }}
          label="Show fit"
          onValueChange={(value) =>
            props.onFloor(value === "any" ? null : Number(value))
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
      ) : null}
      <select
        aria-label="Sort"
        // With larger text, as wide as its longest choice, so picking one
        // never resizes it; in a wide window, as wide as its choice.
        className="h-8 shrink-0 grow rounded-(--radius-button) border border-(--field-border) bg-transparent px-2 text-xs text-foreground window-wide:field-sizing-content"
        data-find-jobs-sort
        onChange={(event) => props.onSort(event.target.value as JobSort)}
        value={props.sort}
      >
        {props.sorts.map((sort) => (
          <option key={sort} value={sort}>
            {SORT_LABEL[sort]}
          </option>
        ))}
      </select>
    </div>
  );
}
