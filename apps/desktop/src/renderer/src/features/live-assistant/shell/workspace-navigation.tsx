import { memo } from "react";
import { InterviewJobs, type JobNavigation } from "./job-list";
import { CalendarDays, History, AudioLines, Settings } from "lucide-react";
import type { DesktopPlatform } from "@renderer/components/workspace/platform";
import {
  SidebarDestination,
  WorkspaceSidebar,
} from "@renderer/components/workspace/workspace-sidebar";
import type { useWorkspaceSidebar } from "@renderer/components/workspace/use-workspace-sidebar";
import { useWorkspaceShortcuts } from "@renderer/components/workspace/use-workspace-shortcuts";

export type LiveTab = "interviews" | "call" | "history" | "settings";

export const WorkspaceNavigation = memo(function WorkspaceNavigation(props: {
  tab: LiveTab;
  select: (tab: LiveTab) => void;
  nav: JobNavigation;
  platform: DesktopPlatform;
  sidebar: ReturnType<typeof useWorkspaceSidebar>;
  shortcuts: boolean;
  openShortcuts: () => void;
}) {
  const { rail, narrow, toggle } = props.sidebar;
  useWorkspaceShortcuts({
    blocked: props.shortcuts,
    onOpenShortcuts: props.openShortcuts,
    onToggleSidebar: toggle,
  });
  return (
    <WorkspaceSidebar
      activeModule="live-assistant"
      platform={props.platform}
      rail={rail}
      narrow={narrow}
      group="Calls"
      onToggle={toggle}
      onOpenShortcuts={props.openShortcuts}
      settings={
        <SidebarDestination
          rail={rail}
          active={props.tab === "settings"}
          icon={Settings}
          label="Settings"
          onSelect={() => props.select("settings")}
        />
      }
    >
      <SidebarDestination
        rail={rail}
        active={props.tab === "interviews"}
        icon={CalendarDays}
        label="Interviews"
        description="Schedule and search interview jobs"
        onSelect={() => props.select("interviews")}
      />
      <SidebarDestination
        rail={rail}
        active={
          props.tab === "call" &&
          (props.nav.active || !props.nav.selected || rail)
        }
        icon={AudioLines}
        label={props.nav.active ? "Current call" : "New call"}
        onSelect={() => props.nav.open()}
      />
      <SidebarDestination
        rail={rail}
        active={props.tab === "history"}
        icon={History}
        label="History"
        onSelect={() => props.select("history")}
      />
      {!rail ? <InterviewJobs {...props.nav} /> : null}
    </WorkspaceSidebar>
  );
});
