import { lazy, Suspense, type CSSProperties, type ReactNode } from "react";

import { AssistantSidebarSlot } from "../assistant/assistant-sidebar-slot";

import { cn } from "@renderer/lib/cn";

import {
  SHELL_HEADER_MASK_HEIGHT_CLASS,
  SHELL_SCROLLING_ROUTE_BOTTOM_GUTTER_CLASS,
  SHELL_SCROLLING_ROUTE_TOP_GUTTER_CLASS,
} from "./job-finder-shell-gutters";

import type { Location } from "react-router-dom";

import { type useShellRouteRefs } from "./shell-route-focus";
const AiServicePausedLine = lazy(async () => ({
  default: (await import("../shared/ai-service-paused-line"))
    .AiServicePausedLine,
}));
const StartupResetRecoveryBanner = lazy(async () => ({
  default: (await import("./startup-reset-recovery-banner"))
    .StartupResetRecoveryBanner,
}));
const CompanionUpdateBanner = lazy(async () => ({
  default: (await import("./companion-update-banner")).CompanionUpdateBanner,
}));

/**
 * Folding or opening the sidebar changes its width and the page's inset in
 * the same frame. Neither is eased: an eased width kept the sidebar and the
 * page out of step, cut labels and the Speed note mid-word, and made the
 * whole page reflow on every frame. The fold control's own icon settles
 * instead (SIDEBAR_TOGGLE_SETTLE_FROM).
 */
const SHELL_CONTENT_CLASS =
  "flex min-h-0 min-w-0 flex-1 flex-col sm:pt-12 sm:pl-(--workspace-side-width)";
const SHELL_MAIN_SCROLLING_CLASS = cn(
  "relative min-h-0 min-w-0 flex-1 overflow-x-hidden outline-none",
  "screen-scroll-area overflow-y-auto px-4 [scrollbar-gutter:stable]",
  SHELL_SCROLLING_ROUTE_TOP_GUTTER_CLASS,
  SHELL_SCROLLING_ROUTE_BOTTOM_GUTTER_CLASS,
);
const SHELL_MAIN_LOCKED_CLASS = cn(
  "relative min-h-0 min-w-0 flex-1 overflow-x-hidden outline-none",
  "overflow-hidden px-3 pb-3 pt-0 sm:px-4",
);
const SHELL_ROUTE_CONTAINER_BASE_CLASS = "mx-auto w-full max-w-472 min-w-0";
/**
 * One vertical rhythm for every route root, declared by the wrapper so every
 * route root spends the same value.
 */
const SHELL_ROUTE_SECTION_GAP_STYLE = {
  "--gap-route-section": "var(--gap-card)",
} as CSSProperties;

export function ShellContent({
  children,
  location,
  activeScreenLabel,
  usesLockedScreenLayout,
  refs,
}: {
  children: ReactNode;
  location: Location;
  activeScreenLabel: string;
  usesLockedScreenLayout: boolean;
  refs: ReturnType<typeof useShellRouteRefs>;
}) {
  const { mainRef, isMainScrolledRef, routeContainerRef } = refs;
  return (
    <>
      {/* Content passes under the fixed header with no seam; the mask is
          opaque across exactly the shell's 12px top gutter and stops there. */}
      <div
        aria-hidden="true"
        className={cn(
          "pointer-events-none fixed right-0 top-12 left-(--workspace-side-width) z-30 hidden sm:block",
          SHELL_HEADER_MASK_HEIGHT_CLASS,
          "bg-(--background)",
        )}
        data-job-finder-shell-header-mask
      />
      {/* The assistant docks on the right; the content gives it its width
          instead of being covered (ADR 0037). */}
      <AssistantSidebarSlot />
      <div
        className={SHELL_CONTENT_CLASS}
        data-job-finder-shell-content
        style={{
          paddingRight: "var(--assistant-sidebar-reserved, 0px)",
          // With enlarged text a toast takes a band below the content
          // instead of covering it (components/ui/toast.tsx).
          paddingBottom: "var(--toast-band, 0px)",
        }}
      >
        <main
          aria-label={activeScreenLabel}
          className={
            usesLockedScreenLayout
              ? SHELL_MAIN_LOCKED_CLASS
              : SHELL_MAIN_SCROLLING_CLASS
          }
          onScroll={(event) => {
            isMainScrolledRef.current = event.currentTarget.scrollTop > 0;
          }}
          ref={mainRef}
          tabIndex={-1}
        >
          <div
            className={cn(
              SHELL_ROUTE_CONTAINER_BASE_CLASS,
              usesLockedScreenLayout
                ? "flex h-full min-h-0 flex-col"
                : "min-h-full",
            )}
            data-job-finder-route-container
            ref={routeContainerRef}
            style={SHELL_ROUTE_SECTION_GAP_STYLE}
          >
            {/* Shell-wide notices sit in their own row above the screen. On a
                locked screen the screen gets only the height left below them,
                so a notice never pushes the screen past the window and gets
                scrolled under the header. */}
            <div
              className={cn(
                "grid shrink-0 gap-3 pb-3 empty:hidden",
                usesLockedScreenLayout && "pt-3",
              )}
              data-shell-notices
            >
              <Suspense fallback={null}>
                <StartupResetRecoveryBanner key={location.pathname} />
                <CompanionUpdateBanner />
                <AiServicePausedLine />
              </Suspense>
            </div>
            {/* Each screen mounts fresh per path inside the outlet, except
                the kept lists, so the container itself is not keyed. The
                wrapper is always rendered (layout-transparent on scrolling
                screens) so switching between locked and scrolling screens
                never re-parents, and so never remounts, the kept routes. */}
            <div
              className={
                usesLockedScreenLayout
                  ? "relative isolate flex min-h-0 flex-1 flex-col"
                  : "contents"
              }
              data-shell-screen-slot
            >
              {children}
            </div>
          </div>
        </main>
      </div>
    </>
  );
}
