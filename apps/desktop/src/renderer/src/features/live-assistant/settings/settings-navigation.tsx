import { useEffect, useRef } from "react";
import {
  SegmentedControl,
  type SegmentedControlOption,
} from "@renderer/components/ui/segmented-control";

/** Sections run down the left of the Settings popup, and across it below 740px. */
export function SettingsNavigation<T extends string>(props: {
  options: readonly SegmentedControlOption<T>[];
  section: T;
  select: (section: T) => void;
}) {
  const nav = useRef<HTMLElement>(null);
  const { section } = props;
  // In a narrow window the strip is wider than the dialog.
  useEffect(() => {
    if (!nav.current) return;
    const strip = nav.current;
    const show = () =>
      strip
        .querySelector("[aria-pressed=true]")
        ?.scrollIntoView({ block: "nearest", inline: "nearest" });
    const resized = new ResizeObserver(show);
    resized.observe(strip);
    return () => resized.disconnect();
  }, [section]);
  return (
    <nav
      ref={nav}
      aria-label="Settings sections"
      data-scroll-gutter="none"
      className="overflow-auto border-r border-(--border) bg-(--sidebar-bg) px-2.5 py-3.5 max-[740px]:border-r-0 max-[740px]:border-b max-[740px]:p-1.5"
    >
      <SegmentedControl
        label="Settings sections"
        variant="tabs"
        size="field"
        options={props.options}
        value={section}
        onValueChange={props.select}
        className="flex h-auto w-full min-w-0 flex-col border-b-0 max-[740px]:min-w-max max-[740px]:flex-row"
        segmentClassName="m-0 h-8.5 justify-start gap-2.5 rounded-(--radius-button) border-0 px-2.5 text-(length:--text-small) hover:bg-accent aria-pressed:bg-(--nav-active-surface) aria-pressed:font-semibold aria-pressed:text-primary aria-pressed:hover:bg-(--nav-active-surface) [&_svg]:size-4"
      />
    </nav>
  );
}
