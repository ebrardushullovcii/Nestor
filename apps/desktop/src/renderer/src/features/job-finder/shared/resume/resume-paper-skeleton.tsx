import { DESK_PADDING, PAGE_HEIGHT, PAGE_WIDTH, useDesk } from "./resume-zoom";

const PAPER_LINES: readonly (readonly [string, string])[] = [
  ["h-2.5", "w-11/12"],
  ["h-2.5", "w-full"],
  ["h-2.5", "w-4/5"],
  ["h-2.5", "w-10/12"],
];

export function PaperSkeletonLines() {
  return (
    <>
      <div className="grid justify-items-center gap-3">
        <span className="skeleton block h-5 w-2/5" />
        <span className="skeleton block h-2.5 w-3/5" />
      </div>
      {[0, 1, 2].map((section) => (
        <div className="grid gap-2" key={section}>
          <span className="skeleton block h-3 w-1/4" />
          {PAPER_LINES.map(([height, width], index) => (
            <span className={`skeleton block ${height} ${width}`} key={index} />
          ))}
        </div>
      ))}
    </>
  );
}

/**
 * A blank page while a resume is written, rewritten or drawn, with what is
 * happening said above it ("Rewriting the Light resume…"). It is laid out exactly like
 * the loaded page: the same toolbar bar, the same desk padding, and the paper
 * at the scale the page will open at (the person's zoom, or fit width), from
 * the same top-centre origin, so the page that arrives lands where this was.
 */
export function ResumePaperSkeleton(props: { label: string }) {
  const { deskRef, scale } = useDesk();
  return (
    <div
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-(--radius-panel) border border-(--surface-panel-border) bg-(--resume-preview-frame)"
      data-resume-writing
    >
      <div className="flex min-h-8 items-center gap-2 border-b border-(--surface-panel-border) bg-(--surface-panel) px-2 py-0.5">
        <p
          className="flex items-center gap-2 text-xs text-foreground-soft"
          role="status"
        >
          <span className="relative inline-flex h-1.5 w-6 shrink-0 overflow-hidden rounded-full bg-(--surface-progress-track)">
            <span className="progress-indeterminate absolute inset-y-0 left-0 w-2/5 rounded-full bg-primary-fill" />
          </span>
          {props.label}
        </p>
      </div>
      <div
        className="min-h-0 flex-1 overflow-auto"
        data-resume-desk
        ref={deskRef}
        style={{ padding: `4px ${DESK_PADDING}px` }}
      >
        <div
          aria-hidden="true"
          className="resume-paper-skeleton mx-auto grid content-start gap-[3.5%] overflow-hidden rounded-(--radius-small) px-[9%] py-[8%]"
          data-resume-paper-skeleton
          style={{
            boxShadow: "var(--resume-preview-shell-shadow)",
            height: PAGE_HEIGHT * scale,
            width: PAGE_WIDTH * scale,
          }}
        >
          <PaperSkeletonLines />
        </div>
      </div>
    </div>
  );
}
