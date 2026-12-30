import type { ReactNode, Ref } from "react";
import { Keyboard, PanelLeft, type LucideIcon } from "lucide-react";
import type { SuiteModule } from "@nestor/contracts";
import { MODULE_SWITCH_LABELS } from "@renderer/components/module-switch";
import {
  Tooltip,
  TooltipTrigger,
  TooltipContent,
} from "@renderer/components/ui/tooltip";
import { cn } from "@renderer/lib/cn";
import { SIDEBAR_EXPANDED_WIDTH } from "./use-workspace-sidebar";
import type { DesktopPlatform } from "./platform";

export const SHELL_SIDEBAR_CLASS =
  "fixed bottom-0 left-0 top-12 z-40 w-(--workspace-side-width) overflow-hidden border-r border-(--border-subtle) bg-(--sidebar-bg) transition-[width] duration-(--duration-base) ease-(--ease-standard) sm:block";
/** One-line 36px destination: icon, label, right-aligned count. */
const SHELL_SIDEBAR_ROW_CLASS =
  "relative inline-flex h-9 w-full min-w-0 max-w-full items-center gap-2.5 overflow-hidden rounded-(--radius-button) px-2.5 text-left text-sm font-normal text-foreground-soft outline-none transition-colors duration-(--duration-fast) focus-ring";
/**
 * A rail item: the icon, with its count on a line under it. Every item is
 * the same height; an icon without a count sits in the middle of it.
 */
const SHELL_SIDEBAR_ROW_COLLAPSED_CLASS =
  "h-11 flex-col justify-center gap-0.5 px-0 text-center";
// The keyboard-shortcuts reference is one small square beside Settings at the
// foot of the sidebar: it opens a dialog, so it is not a destination row.
const SHELL_SIDEBAR_SHORTCUTS_BUTTON_CLASS =
  "inline-flex size-9 shrink-0 items-center justify-center rounded-(--radius-button) text-foreground-soft outline-none transition-colors duration-(--duration-fast) focus-ring";
const SHELL_SIDEBAR_ROW_INACTIVE_CLASS =
  "hover:bg-accent hover:text-foreground active:bg-pressed";
// The selected destination: accent tint, a 2px accent bar on the leading
// edge (drawn inside the box, so nothing moves), medium weight, accent icon.
// Identical in both themes.
const SHELL_SIDEBAR_ROW_ACTIVE_CLASS =
  "bg-(--nav-active-surface) font-medium text-(--nav-active-foreground) [&>svg]:text-primary [&>span>svg]:text-primary";

/**
 * A destination's name keeps its whole width: it never shrinks for the count
 * beside it, so it is never cut short ("Shortlist…"). The sidebar is sized so
 * every name fits beside its count.
 */
const SIDEBAR_DESTINATION_LABEL_CLASS = "shrink-0 whitespace-nowrap";

function SidebarDestinationLabel({
  label,
  collapsed,
}: {
  label: string;
  collapsed: boolean;
}) {
  return (
    <span
      className={cn(SIDEBAR_DESTINATION_LABEL_CLASS, collapsed && "sr-only")}
      data-sidebar-destination-label
    >
      {label}
    </span>
  );
}

export function SidebarDestination({
  rail,
  active,
  label,
  icon: Icon,
  description,
  accessibleName,
  hint: customHint,
  selectedIndicator,
  instant,
  onSelect,
  children,
}: {
  rail: boolean;
  active: boolean;
  label: string;
  icon: LucideIcon;
  description?: string | undefined;
  accessibleName?: string;
  hint?: string | undefined;
  selectedIndicator?: ReactNode;
  instant?: boolean;
  onSelect: () => void;
  children?: ReactNode;
}) {
  const hint =
    customHint ?? (description ? label + " · " + description : label);
  const row = (
    <button
      type="button"
      aria-current={active ? "page" : undefined}
      aria-label={accessibleName ?? label}
      aria-description={description}
      data-hint-trigger={instant && (rail || customHint) ? "true" : undefined}
      title={!rail && !customHint && description ? hint : undefined}
      className={cn(
        SHELL_SIDEBAR_ROW_CLASS,
        rail && SHELL_SIDEBAR_ROW_COLLAPSED_CLASS,
        active
          ? SHELL_SIDEBAR_ROW_ACTIVE_CLASS
          : SHELL_SIDEBAR_ROW_INACTIVE_CLASS,
        active && !selectedIndicator && "selected-bar",
        instant && "transition-none focus-visible:-outline-offset-2",
      )}
      onClick={onSelect}
    >
      {active ? selectedIndicator : null}
      <Icon aria-hidden="true" className="size-4 shrink-0" />
      {rail ? (
        <span
          className="flex h-4 w-full justify-center empty:hidden"
          data-rail-count
        >
          {children}
        </span>
      ) : null}
      <SidebarDestinationLabel collapsed={rail} label={label} />
      {!rail ? children : null}
    </button>
  );
  if (!rail && !customHint) return row;
  return (
    <Tooltip {...(rail ? { delayDuration: 0 } : {})}>
      <TooltipTrigger asChild>{row}</TooltipTrigger>
      <TooltipContent side="right">{hint}</TooltipContent>
    </Tooltip>
  );
}

function FooterControl(props: {
  rail: boolean;
  label: string;
  combo: string;
  shortcut: string;
  onClick: () => void;
  icon: LucideIcon;
  marker: string;
}) {
  return (
    <Tooltip delayDuration={0}>
      <TooltipTrigger asChild>
        <button
          {...{ [props.marker]: "" }}
          aria-keyshortcuts={props.shortcut}
          aria-label={props.label}
          className={cn(
            props.rail
              ? cn(SHELL_SIDEBAR_ROW_CLASS, SHELL_SIDEBAR_ROW_COLLAPSED_CLASS)
              : SHELL_SIDEBAR_SHORTCUTS_BUTTON_CLASS,
            SHELL_SIDEBAR_ROW_INACTIVE_CLASS,
          )}
          onClick={props.onClick}
          type="button"
        >
          <props.icon aria-hidden="true" className="size-4 shrink-0" />
        </button>
      </TooltipTrigger>
      <TooltipContent side={props.rail ? "right" : "top"}>
        {props.label} · {props.combo}
      </TooltipContent>
    </Tooltip>
  );
}

export function WorkspaceSidebar(props: {
  activeModule: SuiteModule;
  platform: DesktopPlatform;
  rail: boolean;
  narrow: boolean;
  group: string;
  /** Stays in place above the list. */
  top: ReactNode;
  children: ReactNode;
  settings: ReactNode;
  aboveFooter?: ReactNode;
  /** A note over the free space beneath the destinations, outside their scroll. */
  listOverlay?: ReactNode;
  sidebarRef?: Ref<HTMLElement>;
  onOpenShortcuts: () => void;
  onToggle: () => void;
}) {
  const { rail: isRail, activeModule } = props;
  const name = MODULE_SWITCH_LABELS[activeModule];
  const marker = "data-" + activeModule + "-sidebar";
  const mac = props.platform === "darwin";
  const jobs = activeModule === "job-finder";
  const list = (
    <nav
      aria-label={name + " sidebar destinations"}
      className="flex min-h-0 min-w-0 flex-1 flex-col gap-0.5"
    >
      {!jobs || props.top ? (
        <div className="grid min-w-0 shrink-0 gap-0.5">{props.top}</div>
      ) : null}
      <div
        data-scroll-gutter="none"
        className="min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain scroll-edge-shadow [--scroll-edge-inset:0px]"
        {...{ [marker + "-scroll-region"]: "" }}
      >
        <section
          aria-label={props.group}
          className={cn("grid min-w-0 gap-0.5", isRail && "overflow-visible")}
          role="group"
        >
          {props.children}
        </section>
      </div>
    </nav>
  );
  return (
    <aside
      aria-label={name + " sidebar"}
      // The sidebar owns its own vertical scrolling: at short window heights
      // the journey is taller than the column, and a clipped list hides
      // real destinations. The pinned foot stays out of that scroller.
      className={cn(SHELL_SIDEBAR_CLASS, jobs && "hidden transition-none")}
      ref={props.sidebarRef}
      data-workspace-sidebar
      {...{ [marker]: "" }}
    >
      <div
        className="flex h-full min-h-0 flex-col px-2 py-2"
        // Expanded, the menu is laid out at its full width from the first
        // frame and the sidebar's growing edge uncovers it, as a drawer
        // opens: labels never show cut short ("Fin…") while it widens.
        style={
          isRail
            ? undefined
            : { width: `calc(${SIDEBAR_EXPANDED_WIDTH} - 1px)` }
        }
      >
        {props.listOverlay ? (
          <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
            {list}
            {props.listOverlay}
          </div>
        ) : (
          list
        )}
        {props.aboveFooter}
        <div
          aria-label="Workspace"
          className={cn(
            "mt-2 flex min-w-0 shrink-0 border-t border-(--border-subtle) pt-2",
            isRail ? "flex-col gap-0.5" : "items-center gap-0.5",
          )}
          {...{ [marker + "-footer"]: "" }}
          role="group"
        >
          <div className={cn("min-w-0", !isRail && "flex-1")}>
            {props.settings}
          </div>

          <FooterControl
            rail={isRail}
            label="Keyboard shortcuts"
            shortcut="?"
            combo="?"
            icon={Keyboard}
            onClick={props.onOpenShortcuts}
            marker={marker + "-shortcuts-entry"}
          />
          {props.narrow ? null : (
            <FooterControl
              rail={isRail}
              label={isRail ? "Expand sidebar" : "Collapse sidebar"}
              shortcut={mac ? "Meta+b" : "Control+b"}
              combo={mac ? "⌘ + B" : "Ctrl + B"}
              icon={PanelLeft}
              onClick={props.onToggle}
              marker={marker + "-toggle"}
            />
          )}
        </div>
      </div>
    </aside>
  );
}
