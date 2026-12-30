import type { ReactNode } from "react";
/**
 * One part of the list summary ("5 of 11 jobs", "Show all", "New in latest
 * search"). The parts wrap as whole items, and each one after the first
 * carries its " · " in the column gap before it. The summary line clips
 * everything left of its own edge, so a part that starts a wrapped line
 * never shows a dot in front of it, and no line ends in one. The text stays
 * in the DOM, so the summary still reads "5 jobs · Show all".
 */
export function SummaryPart(props: {
  children: ReactNode;
  className?: string;
  first?: boolean;
}) {
  return (
    <span
      className={
        props.className
          ? `relative max-w-full ${props.className}`
          : "relative max-w-full"
      }
    >
      {props.first ? null : (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 right-full flex w-3.5 items-center justify-center select-none"
        >
          {" · "}
        </span>
      )}
      {props.children}
    </span>
  );
}

// The gap is the separator's room (w-3.5). The 4px pad keeps a left-edge
// link's focus outline inside the clip, while a leading dot (centred 7px out)
// falls outside it.
// One flowing line of parts: the counts, then the list's own toggles. They
// share a line when it has room and wrap part by part when it does not; a
// wrapped part's leading " · " falls outside the clip at the left edge.
