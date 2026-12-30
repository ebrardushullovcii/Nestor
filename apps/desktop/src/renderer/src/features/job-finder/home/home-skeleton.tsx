import { cn } from "@renderer/lib/cn";
import { PageHeader } from "../shared/page-header";
import { PANEL } from "./home-panel";

function Bar(props: { className: string }) {
  return <span className={cn("skeleton block", props.className)} />;
}

/**
 * Home while its numbers load: every block the loaded Home has, the same
 * size and in the same place (next up, coming up, four tiles, two charts),
 * so nothing moves when the numbers land.
 */
export function HomeSkeleton() {
  return (
    <section
      aria-busy="true"
      aria-label="Home"
      className="grid min-w-0 gap-4"
      data-home-skeleton
    >
      <PageHeader
        description="Your next step, and how your search is going."
        title="Home"
      />
      <div className="grid min-w-0 gap-4 xl:grid-cols-[minmax(0,3fr)_minmax(18rem,2fr)]">
        {[3, 2].map((rows, panel) => (
          <div className={PANEL} key={panel}>
            <div className="mb-2 flex h-5 items-center">
              <Bar className="h-3 w-20" />
            </div>
            {Array.from({ length: rows }, (_, row) => (
              <div
                className="flex min-h-14 items-center justify-between gap-3 border-t border-(--surface-panel-border) py-2.5 first:border-t-0"
                key={row}
              >
                <div className="grid flex-1 gap-1.5">
                  <Bar className={row % 2 ? "h-3 w-2/5" : "h-3 w-3/5"} />
                  <Bar className="h-2.5 w-1/4" />
                </div>
                {panel === 0 ? <Bar className="h-8 w-20" /> : null}
              </div>
            ))}
          </div>
        ))}
      </div>
      <div
        className={cn(PANEL, "grid min-w-0 p-0 sm:grid-cols-2 xl:grid-cols-4")}
      >
        {[0, 1, 2, 3].map((tile) => (
          <div
            className="grid content-start gap-1 border-(--surface-panel-border) px-4 py-3 not-first:border-t sm:nth-2:border-t-0 sm:even:border-l xl:not-first:border-t-0 xl:not-first:border-l"
            key={tile}
          >
            <span className="flex h-4 items-center">
              <Bar className="h-2.5 w-24" />
            </span>
            <span className="flex h-7 items-center">
              <Bar className="h-5 w-10" />
            </span>
            <span className="flex h-4 items-center">
              <Bar className="h-2.5 w-32" />
            </span>
          </div>
        ))}
      </div>
      <div className="grid min-w-0 gap-4 xl:grid-cols-[minmax(0,3fr)_minmax(18rem,2fr)]">
        <div className={cn(PANEL, "grid content-start gap-3")}>
          <Bar className="h-3 w-28" />
          <Bar className="h-40 w-full" />
          <Bar className="h-12 w-full" />
        </div>
        <div className={cn(PANEL, "grid content-start gap-3")}>
          <Bar className="h-3 w-28" />
          <Bar className="h-6 w-full" />
          {[0, 1, 2, 3].map((row) => (
            <Bar className="h-3 w-full" key={row} />
          ))}
        </div>
      </div>
    </section>
  );
}
