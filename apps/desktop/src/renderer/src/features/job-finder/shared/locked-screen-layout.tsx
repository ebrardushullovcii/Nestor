import { cn } from "@renderer/lib/cn";
import { type CSSProperties, type ReactNode } from "react";
import { useLockedScreenScroll } from "./use-locked-screen-scroll";

interface LockedScreenLayoutProps {
  /** Always-visible chrome pinned below the scroll area (primary CTAs). */
  bottomContent?: ReactNode;
  children: ReactNode;
  contentClassName?: string;
  /**
   * Caps the whole layout at the route viewport from the locked-pane
   * breakpoint up, so a two-pane route's panes own their own scrolling.
   * Without it the grid is only `min-h-full`, its `1fr` content row resolves
   * to max-content, and every pane grows past the fold: the page scrolls as
   * one and a pane's own `overflow-y-auto` never activates.
   */
  lockContentHeight?: boolean;
  /**
   * Keep the content one window tall when stacked too: a list whose details
   * open as a sheet fills the height instead of scrolling the page.
   */
  lockStacked?: boolean;
  lockTopContent?: boolean;
  reserveRightRail?: boolean;
  /** Reset the route-owned scroll containers when the locked view changes. */
  scrollResetKey?: number | string;
  topClassName?: string;
  topContent: ReactNode;
}

export function LockedScreenLayout({
  bottomContent,
  children,
  contentClassName,
  lockContentHeight = false,
  lockStacked = false,
  lockTopContent = true,
  reserveRightRail = false,
  scrollResetKey,
  topClassName = "pb-2",
  topContent,
}: LockedScreenLayoutProps) {
  const { scrollRef, topRef, contentRef } = useLockedScreenScroll(
    lockTopContent,
    scrollResetKey,
  );
  const layoutStyle: CSSProperties = {
    ...(reserveRightRail
      ? { paddingRight: "min(31rem, calc(100vw - 32rem))" }
      : {}),
  };

  return (
    <section
      className={cn("h-full min-h-0", bottomContent ? "flex flex-col" : null)}
    >
      <div
        className={cn(
          // The scrollbar's stable lane (data-locked-screen-scroll-area) is
          // the room between the content and the window edge, as it is on
          // scrolling routes: every route's content ends 27px from the
          // window's right edge (16px page padding and the 11px lane).
          "screen-scroll-area overflow-x-hidden overflow-y-auto",
          // Over a sticky footer, a soft bottom fade marks content that
          // continues under it, so a heading cut by the footer's edge fades
          // cleanly instead of peeking as a clipped sliver (S5, S6).
          bottomContent
            ? "min-h-0 flex-1 [mask-image:linear-gradient(to_bottom,black_calc(100%-1.5rem),transparent)]"
            : "h-full",
        )}
        data-locked-screen-scroll-area
        ref={scrollRef}
      >
        <div
          className={cn(
            "grid min-h-full min-w-0 grid-rows-[auto_minmax(0,1fr)] transition-[padding-right] duration-200",
            bottomContent && "pb-6",
            lockContentHeight
              ? lockStacked
                ? "h-full"
                : "split:h-full"
              : null,
          )}
          data-locked-screen-content-height={
            lockContentHeight ? "locked" : undefined
          }
          ref={contentRef}
          style={layoutStyle}
        >
          <div
            data-locked-screen-top-content
            ref={topRef}
            // F73: one route-title offset everywhere. The shell supplies
            // 12px above scrolling routes (`pt-3` on `main`) and `pt-0` on
            // locked routes, where this layout owns the top edge — so it
            // supplies the same 12px here. Routes must not add their own top
            // padding above the header, or the offset drifts per route again.
            className={cn("min-w-0 pt-3", topClassName)}
          >
            {topContent}
          </div>
          <div className={cn("min-h-0 min-w-0", contentClassName)}>
            {children}
          </div>
        </div>
      </div>
      {bottomContent ? (
        <div
          // Match the 8px stable scrollbar lane on data-locked-screen-scroll-area
          // via right margin so the sticky footer's border and surface end flush
          // with the content cards above instead of overhanging into the gutter.
          className="z-20 mr-2 shrink-0 border-t border-(--surface-panel-border) bg-(--surface-fill-soft)/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-sm"
          data-locked-screen-bottom-content
        >
          {bottomContent}
        </div>
      ) : null}
    </section>
  );
}
