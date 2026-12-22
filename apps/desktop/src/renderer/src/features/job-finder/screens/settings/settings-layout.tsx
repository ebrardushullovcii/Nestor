import type { ReactNode, Ref } from "react";
import {
  JOB_FINDER_SETTINGS_SECTIONS,
  type JobFinderSettingsSection,
} from "@nestor/contracts";
import {
  FileText,
  Monitor,
  Send,
  Sparkles,
  type LucideIcon,
} from "lucide-react";
import { cn } from "@renderer/lib/cn";
import type { SettingsPaneId } from "./settings-section-anchor";

const PANES: readonly { id: SettingsPaneId; label: string; Icon: LucideIcon }[] =
  (
    [
      ["ai-behavior", Sparkles],
      ["application-defaults", FileText],
      ["application-authority", Send],
      ["app-device", Monitor],
    ] as const satisfies readonly (readonly [
      JobFinderSettingsSection,
      LucideIcon,
    ])[]
  ).map(([section, Icon]) => ({
    id: `settings-${section}`,
    label: JOB_FINDER_SETTINGS_SECTIONS[section].label,
    Icon,
  }));

/**
 * The inside of the Settings popup: sections on the left (across the top
 * below 740px), one section at a time on the right, and a footer that never
 * scrolls. The same shape as Live Assistant's side of the popup.
 */
export function SettingsLayout(props: {
  pane: SettingsPaneId;
  onSelectPane: (pane: SettingsPaneId) => void;
  /** Panes with unsaved changes, marked on the left. */
  dirtyPanes?: ReadonlySet<SettingsPaneId | null>;
  footer: ReactNode;
  scrollerRef?: Ref<HTMLDivElement>;
  children: ReactNode;
}) {
  return (
    <div className="grid h-full grid-cols-[10.5rem_minmax(0,1fr)] max-[740px]:grid-cols-[minmax(0,1fr)] max-[740px]:grid-rows-[auto_minmax(0,1fr)]">
      <nav
        aria-label="Settings sections"
        className="flex flex-col gap-1 overflow-auto border-r border-(--border) bg-(--sidebar-bg) px-2.5 py-3.5 max-[740px]:flex-row max-[740px]:border-r-0 max-[740px]:border-b max-[740px]:p-1.5"
        data-scroll-gutter="none"
        data-settings-subnav
      >
        {PANES.map(({ id, label, Icon }) => {
          const active = id === props.pane;
          const dirty = props.dirtyPanes?.has(id) ?? false;
          return (
            <button
              aria-current={active ? "location" : undefined}
              aria-description={dirty ? "Unsaved changes" : undefined}
              className={cn(
                "inline-flex h-8.5 shrink-0 items-center justify-start gap-2.5 rounded-(--radius-button) px-2.5 text-(length:--text-small) whitespace-nowrap transition-colors duration-(--duration-fast) outline-none focus-ring",
                active
                  ? "bg-(--nav-active-surface) font-semibold text-primary"
                  : "font-medium text-foreground-soft hover:bg-accent hover:text-foreground",
              )}
              data-settings-pane={id}
              key={id}
              onClick={() => props.onSelectPane(id)}
              type="button"
            >
              <Icon aria-hidden="true" className="size-4 shrink-0" />
              {label}
              {dirty ? (
                <span
                  aria-hidden="true"
                  className="ml-auto size-1.5 shrink-0 rounded-full bg-(--warning-text)"
                />
              ) : null}
            </button>
          );
        })}
      </nav>
      <div className="flex min-h-0 min-w-0 flex-col">
        <div
          // The shared rows draw their hairlines in the panel's colour and
          // cap a switch row's text; here every hairline is the one --border
          // and every switch ends at the pane's right edge.
          className="screen-scroll-area min-h-0 flex-1 overflow-y-auto px-6 py-5 pb-8 [mask-image:linear-gradient(to_bottom,black_calc(100%-1.5rem),transparent)] [&_[data-settings-row]]:border-(--border) [&_[data-settings-row]:has(>[role=switch])]:grid-cols-[minmax(0,1fr)_auto]"
          data-scroll-gutter="none"
          data-settings-modal-scroll
          ref={props.scrollerRef}
        >
          {props.children}
        </div>
        <div className="flex min-h-10 shrink-0 items-center justify-between gap-3 border-t border-(--border) px-5 py-2 text-xs text-muted-foreground">
          {props.footer}
        </div>
      </div>
    </div>
  );
}
