import { cn } from "@renderer/lib/cn";
import { PageHeader } from "../shared/layout/page-header";
import { PANEL } from "./home-panel";

function Bar(props: { className: string }) {
  return <span className={cn("skeleton block", props.className)} />;
}

/** A card's title and the line under it. */
function CardTitle() {
  return (
    <div className="grid gap-1">
      <span className="flex h-6 items-center">
        <Bar className="h-3.5 w-32" />
      </span>
      <span className="flex h-5 items-center">
        <Bar className="h-2.5 w-48" />
      </span>
    </div>
  );
}

/**
 * Home while its numbers load: every block the loaded Home has, the same
 * size and in the same place (what to do next, coming up, how it's going),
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
        descriptionHidden
        title="Home"
      />
      <div className="@container/queues">
        <div className="grid min-w-0 gap-4 @4xl/queues:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
          {["next", "upcoming"].map((panel) => (
            <div className={PANEL} key={panel}>
              <CardTitle />
              <div className="mt-3 grid">
                {[0, 1, 2, 3].map((row) => (
                  <div
                    className="flex min-h-16 items-center justify-between gap-3 border-t border-(--surface-panel-border) py-3 first:border-t-0"
                    key={row}
                  >
                    <div className="grid flex-1 gap-2">
                      <Bar className={row % 2 ? "h-3 w-2/5" : "h-3 w-3/5"} />
                      <Bar className="h-2.5 w-1/4" />
                    </div>
                    <Bar
                      className={panel === "next" ? "h-8 w-21" : "h-3 w-12"}
                    />
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
      <div className={PANEL}>
        <span className="flex h-6 items-center">
          <Bar className="h-3.5 w-40" />
        </span>
        <div className="mt-3 flex h-8 min-w-0 items-center gap-8">
          <Bar className="h-5 w-32" />
          <Bar className="h-5 w-40" />
          <Bar className="h-2 flex-1" />
        </div>
      </div>
    </section>
  );
}
