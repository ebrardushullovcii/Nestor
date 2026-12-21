import { cva } from "class-variance-authority";
import {
  SegmentedControl,
  type SegmentedControlOption,
} from "@renderer/components/ui/segmented-control";

/** In the settings dialog, sections run down the left (across below 740px); on the page, tabs. */
const navVariants = cva("", {
  variants: {
    modal: {
      true: "overflow-auto border-r border-(--border) bg-(--sidebar-bg) px-2.5 py-3.5 max-[740px]:border-r-0 max-[740px]:border-b max-[740px]:p-1.5",
      false:
        "sticky top-0 z-20 overflow-x-auto border-b border-(--surface-panel-border) bg-background",
    },
  },
  defaultVariants: { modal: false },
});
const listVariants = cva("border-b-0", {
  variants: {
    modal: {
      true: "flex h-auto w-full min-w-0 flex-col max-[740px]:min-w-max max-[740px]:flex-row",
      false: "min-w-max",
    },
  },
  defaultVariants: { modal: false },
});
const itemVariants = cva("[&_svg]:size-4", {
  variants: {
    modal: {
      true: "m-0 h-8.5 justify-start gap-2.5 rounded-(--radius-button) border-0 px-2.5 text-(length:--text-small) hover:bg-accent aria-pressed:bg-(--nav-active-surface) aria-pressed:font-semibold aria-pressed:text-primary aria-pressed:hover:bg-(--nav-active-surface)",
      false: "gap-1.5",
    },
  },
  defaultVariants: { modal: false },
});

export function SettingsNavigation<T extends string>(props: {
  options: readonly SegmentedControlOption<T>[];
  section: T;
  select: (section: T) => void;
  modal?: boolean | undefined;
}) {
  const modal = !!props.modal;
  return (
    <nav aria-label="Settings sections" className={navVariants({ modal })}>
      <SegmentedControl
        label="Settings sections"
        variant="tabs"
        size="field"
        options={props.options}
        value={props.section}
        onValueChange={props.select}
        className={listVariants({ modal })}
        segmentClassName={itemVariants({ modal })}
      />
    </nav>
  );
}
