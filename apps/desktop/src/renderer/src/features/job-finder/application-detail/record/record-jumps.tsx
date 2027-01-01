import { Button } from "@renderer/components/ui/button";

import { openDetailFolds } from "../timeline/reveal-in-detail";

const JUMP_LABEL = {
  resume: "Resume",
  letter: "Cover letter",
  answers: "Answers",
  job: "Posting",
  timeline: "Timeline",
} as const;

/**
 * Jump links over a sent record, so a long form's answers never stand
 * between the person and the posting or the timeline. Each names only a
 * section the pane draws, and moves focus to its heading.
 */
export function RecordJumps(props: { letter: boolean; answers: number }) {
  const sections = (
    [
      "resume",
      props.letter ? "letter" : null,
      props.answers > 0 ? "answers" : null,
      "job",
      "timeline",
    ] as const
  ).filter((value): value is keyof typeof JUMP_LABEL => value !== null);
  const jump = (target: HTMLElement, section: keyof typeof JUMP_LABEL) => {
    const node = target
      .closest("[data-job-detail-id]")
      ?.querySelector<HTMLElement>(`[data-record-section="${section}"]`);
    if (!node) return;
    openDetailFolds(node);
    const reduce = window.matchMedia?.(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    // Only the detail's own scroll region moves: scrollIntoView would also
    // scroll the locked screen around it, taking the list and header along.
    const scroller = node.closest<HTMLElement>(
      "[data-locked-pane-scroll-region]",
    );
    if (scroller) {
      scroller.scrollTo({
        top:
          scroller.scrollTop +
          node.getBoundingClientRect().top -
          scroller.getBoundingClientRect().top -
          16,
        behavior: reduce ? "auto" : "smooth",
      });
    }
    node.querySelector<HTMLElement>("h3, h4")?.focus({ preventScroll: true });
  };
  return (
    <nav aria-label="Sections" className="contents" data-record-jumps>
      {sections.map((section) => (
        <Button
          key={section}
          onClick={(event) => jump(event.currentTarget, section)}
          size="xs"
          type="button"
          variant="ghost"
        >
          {JUMP_LABEL[section]}
          {section === "answers" ? (
            <span className="tabular-nums text-foreground-muted">
              {props.answers}
            </span>
          ) : null}
        </Button>
      ))}
    </nav>
  );
}
