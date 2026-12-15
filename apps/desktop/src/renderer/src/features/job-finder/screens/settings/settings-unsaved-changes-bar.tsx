import { useEffect, useState, type Ref } from "react";
import { Button } from "@renderer/components/ui/button";
import { cn } from "@renderer/lib/utils";
import type { SettingsDirtySection } from "./settings-dirty-sections";
import { focusSettingsSection } from "./settings-section-anchor";

/**
 * Marks a section's own Save / Discard row. While every section with unsaved
 * changes has its row on screen, the bar steps aside: it adds nothing there,
 * and sticky over the row it covered Discard.
 */
const SETTINGS_COMMIT_ROW_ATTRIBUTE = "data-settings-commit-row";

/**
 * Whether each dirty section's commit row is (at least partly) on screen.
 * Rows mount and unmount with their section's changes, so the rows are
 * looked up again whenever the set of dirty sections changes.
 */
function useCommitRowsInView(anchorIds: readonly string[]): boolean {
  const [inView, setInView] = useState(false);
  const key = anchorIds.join(" ");
  useEffect(() => {
    if (!key || typeof IntersectionObserver === "undefined") {
      setInView(false);
      return undefined;
    }
    const sections = key.split(" ");
    const rows = new Map<Element, string>();
    for (const anchorId of sections)
      for (const row of document
        .getElementById(anchorId)
        ?.querySelectorAll(`[${SETTINGS_COMMIT_ROW_ATTRIBUTE}]`) ?? [])
        rows.set(row, anchorId);
    if (sections.some((anchorId) => ![...rows.values()].includes(anchorId))) {
      setInView(false);
      return undefined;
    }
    const visible = new Set<Element>();
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) visible.add(entry.target);
        else visible.delete(entry.target);
      }
      const shown = new Set([...visible].map((row) => rows.get(row)));
      setInView(sections.every((anchorId) => shown.has(anchorId)));
    });
    for (const row of rows.keys()) observer.observe(row);
    return () => observer.disconnect();
  }, [key]);
  return inView;
}

/** Contextual reminder; each save still belongs to its own section. */
export function SettingsUnsavedChangesBar({
  dirtySections,
  ref,
}: {
  dirtySections: readonly SettingsDirtySection[];
  // The screen measures the rendered bar so the scrolled sections above can
  // reserve at least its height of clearance; the bar wraps, so its height is
  // layout-dependent rather than a constant.
  ref?: Ref<HTMLDivElement>;
}) {
  const hasUnsavedChanges = dirtySections.length > 0;
  const soleDirtySection =
    dirtySections.length === 1 ? dirtySections[0] : undefined;
  const commitRowsInView = useCommitRowsInView(
    dirtySections.map((section) => section.anchorId),
  );

  if (!hasUnsavedChanges) return null;

  return (
    <div
      aria-live="polite"
      // Sticky to the bottom of the settings scroll region: the distance
      // between a control and the commit that owns it no longer grows with
      // the section's height. Fully opaque — the page must never be visible
      // scrolling through the bar the way it did through the old subnav.
      // Hidden but still in the flow while the sections' own rows show, so
      // nothing moves when it steps aside or comes back.
      className={cn(
        "sticky bottom-3 z-40 mx-auto flex w-full max-w-3xl min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-(--radius-field) border border-(--surface-panel-border) bg-(--background) px-3 py-2 shadow-sm transition-[opacity,visibility] duration-(--duration-fast) ease-(--ease-standard)",
        commitRowsInView && "invisible opacity-0",
      )}
      data-commit-rows-in-view={commitRowsInView || undefined}
      data-settings-save-state="dirty"
      data-settings-unsaved-bar
      data-settings-unsaved-count={dirtySections.length}
      ref={ref}
      role="status"
    >
      <p className="flex min-w-0 flex-1 items-center gap-2 text-xs font-medium leading-5">
        <span
          aria-hidden="true"
          className="size-2 shrink-0 rounded-full bg-(--warning-text)"
        />
        {soleDirtySection
          ? `Unsaved changes in ${soleDirtySection.label}.`
          : `Unsaved changes in ${dirtySections.length} sections: ${dirtySections.map((section) => section.label).join(", ")}.`}
      </p>
      <div className="flex min-w-0 flex-wrap items-center justify-end gap-2">
        {dirtySections.map((section) => (
          <Button
            key={section.anchorId}
            onClick={() => {
              focusSettingsSection(section.anchorId);
            }}
            size="compact"
            type="button"
            variant="secondary"
          >
            {soleDirtySection ? "Review" : `Go to ${section.label}`}
          </Button>
        ))}
        {soleDirtySection ? (
          <Button
            disabled={
              soleDirtySection.isSaving || soleDirtySection.isSaveDisabled
            }
            onClick={() => {
              void soleDirtySection.save();
            }}
            pending={soleDirtySection.isSaving}
            size="compact"
            type="button"
            variant="primary"
          >
            {soleDirtySection.isSaving
              ? `Saving ${soleDirtySection.label}`
              : soleDirtySection.saveLabel}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
