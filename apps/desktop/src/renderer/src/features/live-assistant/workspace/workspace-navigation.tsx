import { memo, useCallback } from "react";
import { useNavigate } from "react-router-dom";
import {
  Plus,
  LayoutDashboard,
  BriefcaseBusiness,
  AudioLines,
  Settings,
  CirclePause,
} from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { Dialog } from "@renderer/components/ui/dialog";
import { cn } from "@renderer/lib/cn";
import type { DesktopPlatform } from "@renderer/components/workspace/platform";
import {
  SidebarDestination,
  WorkspaceSidebar,
} from "@renderer/components/workspace/workspace-sidebar";
import type { useWorkspaceSidebar } from "@renderer/components/workspace/use-workspace-sidebar";
import { useHistoryNavigationShortcuts } from "@renderer/components/workspace/use-history-navigation-shortcuts";
import { useWorkspaceShortcuts } from "@renderer/components/workspace/use-workspace-shortcuts";
import { InterviewJobs, JobsTop } from "./job-list";
import type { JobNavigation } from "./use-call-workspace";
import type { LiveTab } from "./use-navigation";

/**
 * Back returns to the screen that opened this one, such as Job Finder's
 * Schedule after Prepare. The mouse's Back button already does.
 */
function useBackShortcut() {
  const navigate = useNavigate();
  const stepHistory = useCallback(
    (step: -1 | 1) => void navigate(step),
    [navigate],
  );
  useHistoryNavigationShortcuts(stepHistory, { mouse: false });
}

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
    canToggleSidebar: !narrow,
  });
  useBackShortcut();
  return (
    <WorkspaceSidebar
      activeModule="live-assistant"
      platform={props.platform}
      rail={rail}
      narrow={narrow}
      group="Calls"
      onToggle={toggle}
      onOpenShortcuts={props.openShortcuts}
      aboveFooter={
        !props.nav.active ? (
          <Button
            variant="soft"
            className={cn("mt-2 shrink-0 text-xs", rail && "self-center")}
            title="New call"
            aria-label="New call"
            size={rail ? "icon-sm" : "sm"}
            onClick={() => props.nav.open()}
          >
            <Plus />
            {rail ? null : "New call"}
          </Button>
        ) : null
      }
      top={
        <>
          <SidebarDestination
            rail={rail}
            active={props.tab === "interviews"}
            icon={LayoutDashboard}
            label="Overview"
            onSelect={() => props.select("interviews")}
          />
          {rail ? null : <JobsTop nav={props.nav} />}
        </>
      }
      settings={
        <SidebarDestination
          rail={rail}
          active={false}
          icon={Settings}
          label="Settings"
          onSelect={() => props.select("settings")}
        />
      }
    >
      {rail && props.nav.active ? (
        <SidebarDestination
          rail
          active={props.tab === "call"}
          icon={
            props.nav.session?.status === "paused" ? CirclePause : AudioLines
          }
          description={[props.nav.session?.title, props.nav.status].join(" · ")}
          label="Current call"
          onSelect={() => props.nav.open()}
        />
      ) : null}
      <RoundList rail={rail} nav={props.nav} />
    </WorkspaceSidebar>
  );
});

function RoundList({ rail, nav }: { rail: boolean; nav: JobNavigation }) {
  return rail ? (
    <>
      <SidebarDestination
        rail
        active={nav.drawer}
        icon={BriefcaseBusiness}
        label="Jobs and rounds"
        onSelect={() => nav.showDrawer(true)}
      />
      <Dialog
        className="fixed left-0 top-0 h-dvh max-w-xs rounded-none overflow-y-auto scroll-pt-32 bg-(--sidebar-bg)"
        open={nav.drawer}
        title="Jobs and rounds"
        onClose={() => nav.showDrawer(false)}
      >
        <div className="sticky top-0 z-10 bg-(--sidebar-bg)">
          <JobsTop nav={nav} />
        </div>
        <InterviewJobs {...nav} />
      </Dialog>
    </>
  ) : (
    <InterviewJobs {...nav} />
  );
}
