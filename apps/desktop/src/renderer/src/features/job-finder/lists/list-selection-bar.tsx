import { Button } from "@renderer/components/ui/button";
import { Checkbox } from "@renderer/components/ui/checkbox";
import { FitText } from "@renderer/components/ui/fit-text";
import { modShortcut } from "@renderer/components/workspace/platform";
import { cn } from "@renderer/lib/cn";
import type { ListPaneProps } from "./list-pane-props";
import {
  clearSelected,
  NO_SELECTION,
  selectAll,
  SELECTING,
  stepSelectAll,
} from "./list-selection";

/**
 * "Select all"'s room: the bar's free region (it grows from nothing, so its
 * width never depends on the label in it), less the button's padding and
 * border. Not the button: the button is as wide as the label it holds.
 */
function selectAllRegion(box: HTMLElement): HTMLElement | null {
  return box.closest<HTMLElement>("[data-select-all-room]");
}
function selectAllRoom(box: HTMLElement): number {
  const region = selectAllRegion(box);
  return region ? region.clientWidth - 18 : 0;
}
function watchSelectAllRoom(box: HTMLElement) {
  return [selectAllRegion(box)];
}
export function ListSelectionBar<Row extends { id: number }>(input: {
  props: ListPaneProps<Row>;
  state: {
    rows: readonly Row[];
    noun: string;
    complete: boolean;
    totalText: string;
    nouns: string;
    allChecked: boolean;
    selectedText: string;
    offerAll: boolean;
    allMatchingLabel: string;
  };
}) {
  const {
    props,
    state: {
      rows,
      noun,
      complete,
      totalText,
      nouns,
      allChecked,
      selectedText,
      offerAll,
      allMatchingLabel,
    },
  } = input;
  const select = props.onSelectionChange;
  return (
    <div
      // Keep the count and select-all together. On narrow lists the
      // actions start below them and wrap as whole buttons.
      className={cn(
        "flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1.5",
        // Compact, the bar's own 4px padding is the room around it.
        !props.compact && "py-1.5",
      )}
      data-selection-bar
    >
      <span className="flex w-6 shrink-0 justify-center">
        <Checkbox
          aria-label={
            props.selectedCount > 0
              ? "Clear the selection"
              : complete
                ? `Select all ${totalText} ${nouns}`
                : `Select all ${rows.length.toLocaleString()} shown ${noun}${rows.length === 1 ? "" : "s"}`
          }
          checked={
            allChecked
              ? true
              : props.selectedCount > 0
                ? "indeterminate"
                : false
          }
          disabled={rows.length === 0}
          onCheckedChange={() =>
            select((current) =>
              props.selectedCount > 0
                ? clearSelected(current)
                : stepSelectAll(current, rows, complete),
            )
          }
          // The tooltip says what a click does now, like the name:
          // with anything ticked the box clears, it never selects.
          title={
            props.selectedCount > 0
              ? "Clear the selection"
              : `Select all · ${modShortcut("A")}`
          }
        />
      </span>
      {/* The count is never cut ("2 s"): it keeps its whole width,
                  and "Select all" takes the room left beside it. */}
      <span
        aria-live="polite"
        className="shrink-0 whitespace-nowrap text-(length:--text-small) font-medium tabular-nums text-foreground"
        data-selection-count
      >
        {props.countText ??
          (props.counting
            ? "Counting…"
            : props.selectedCount === 0 && !props.selection.all
              ? // Nothing ticked yet: what to do, not "0 selected".
                `Tick ${noun}s`
              : `${selectedText} selected`)}
      </span>
      <div
        className="flex min-w-0 flex-1 basis-0 items-center gap-2 overflow-hidden"
        data-select-all-room
      >
        {offerAll ? (
          <Button
            // The full words are its name; a narrow bar drops
            // "matching" so the actions keep their room, but never
            // the verb: a bare "All 60" beside "50 selected" read
            // as a count, not as a button. When neither form fits,
            // the button is not drawn at all (no blank button in
            // the Tab order); ⌘A still selects all matching.
            aria-label={allMatchingLabel}
            className="min-w-0 shrink px-2 has-[[data-fit-none]]:invisible"
            onClick={() => select(selectAll())}
            size="toolbar"
            title={`${allMatchingLabel} · ${modShortcut("A")} again`}
            type="button"
            variant="ghost"
          >
            {/* One wording on every list, "Select all N matching";
                        a cramped bar says "Select all N", whole, or leaves
                        it to the tri-state box (never "elect all"). */}
            <FitText
              boxClassName="min-w-0"
              candidates={[
                allMatchingLabel,
                props.totalCapped ? "Select all" : `Select all ${totalText}`,
              ]}
              className="text-(--link)"
              room={selectAllRoom}
              title={null}
              watch={watchSelectAllRoom}
            />
          </Button>
        ) : null}
      </div>
      <div className="flex min-w-0 max-w-full flex-wrap items-center gap-x-2 gap-y-1.5 @max-md/listbar:min-h-8 @max-md/listbar:basis-full">
        {props.selectedCount > 0 ? props.bulkActions : null}
        <Button
          disabled={props.selectedCount === 0}
          onClick={() => select(SELECTING)}
          size="toolbar"
          type="button"
          variant="ghost"
        >
          Clear
        </Button>
        <Button
          className="ml-auto"
          onClick={() => select(NO_SELECTION)}
          size="toolbar"
          title="Leave select mode · Esc"
          type="button"
          variant="outline"
        >
          Done
        </Button>
      </div>
    </div>
  );
}
