import {
  CheckboxBox,
  checkboxTargetClassName,
} from "@renderer/components/ui/checkbox";
import { memo } from "react";

const LIST_ROW_CHECK_TOP_CLASS =
  "invisible absolute inset-y-0 left-0 z-20 flex w-11 cursor-pointer justify-center opacity-0 transition-[opacity,visibility] duration-(--duration-base) ease-(--ease-standard) group-data-[selecting=true]/list:visible group-data-[selecting=true]/list:opacity-100 items-start pt-4 group-data-[density=compact]/list:pt-2.5";
const LIST_ROW_CHECK_CENTER_CLASS =
  "invisible absolute inset-y-0 left-0 z-20 flex w-11 cursor-pointer justify-center opacity-0 transition-[opacity,visibility] duration-(--duration-base) ease-(--ease-standard) group-data-[selecting=true]/list:visible group-data-[selecting=true]/list:opacity-100 items-center";
/**
 * A row's tick box, in the leading slot it gets in select mode. Hidden (and
 * out of reach) outside the mode; its whole 44px strip is the click target.
 * It sits above the row (z-20), which rises to z-10 when focused, so the open
 * row's tint never covers its own box.
 *
 * Uses a plain checkbox button rather than Radix's form-aware primitive so
 * mounting newly scrolled or triaged rows never mounts/unmounts a hidden
 * bubble `<input>` or attaches a per-row `ResizeObserver`.
 */
export const ListRowCheck = memo(function ListRowCheck(props: {
  id: number;
  label: string;
  checked: boolean;
  onToggle: (id: number, shiftKey: boolean) => void;
  align?: "top" | "center";
}) {
  return (
    <div
      className={
        props.align === "center"
          ? LIST_ROW_CHECK_CENTER_CLASS
          : LIST_ROW_CHECK_TOP_CLASS
      }
      data-list-row-check
      onClick={(event) => {
        if (event.target === event.currentTarget)
          props.onToggle(props.id, event.shiftKey);
      }}
      onMouseDown={(event) => {
        if (event.shiftKey) event.preventDefault();
      }}
    >
      <button
        aria-checked={props.checked}
        aria-label={`Select ${props.label}`}
        className={checkboxTargetClassName}
        data-slot="checkbox"
        data-state={props.checked ? "checked" : "unchecked"}
        onClick={(event) => {
          event.preventDefault();
          props.onToggle(props.id, event.shiftKey);
        }}
        role="checkbox"
        // X and Space tick the open row; fifty boxes in the tab order would
        // bury the toolbar.
        tabIndex={-1}
        type="button"
      >
        <CheckboxBox checked={props.checked} />
      </button>
    </div>
  );
});
