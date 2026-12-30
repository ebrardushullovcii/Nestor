const SKELETON_CARD =
  "grid min-w-0 gap-4 surface-panel-shell rounded-(--radius-panel) border border-(--surface-panel-border) p-5";

/**
 * The workbench while its first read runs (every visit, 50-60 ms with a few
 * hundred items): its tool row, a group heading and two question cards, laid
 * out where the loaded ones land and painted on the first frame, so the page
 * never shows its header over an empty body.
 */
export function WorkbenchSkeleton() {
  const bar = (className: string) => (
    <span className={`skeleton block ${className}`} />
  );
  return (
    <div aria-busy="true" data-needs-workbench-skeleton>
      <p className="sr-only" role="status">
        Loading what needs you…
      </p>
      <div aria-hidden="true" className="grid gap-6 pb-16">
        <div className="flex items-center gap-2 border-b border-(--surface-panel-border) py-3">
          {bar("h-3 w-12")}
          {bar("h-7 w-28")}
          {bar("ml-auto h-8 w-36")}
        </div>
        <div className="grid gap-4">
          <div className="grid gap-1.5">
            {bar("h-4 w-32")}
            {bar("h-3 w-3/5")}
          </div>
          {[0, 1].map((card) => (
            <div className={SKELETON_CARD} key={card}>
              <div className="grid gap-2">
                {bar("h-4 w-1/2")}
                {bar("h-5 w-44")}
              </div>
              <div className="flex gap-2">
                {bar("h-8 flex-1")}
                {bar("h-8 w-28")}
              </div>
              {bar("h-3 w-40")}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/** The workbench (default) and the full list of items. */
