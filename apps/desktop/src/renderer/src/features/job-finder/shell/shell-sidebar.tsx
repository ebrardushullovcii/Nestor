import { WorkspaceSidebar } from "@renderer/components/workspace/workspace-sidebar";
import type { DesktopPlatform } from "@renderer/components/workspace/platform";
import { SpeedTip } from "./speed-tip";
import { ShellDestination } from "./shell-destination";
import type { useShellDestinations } from "./shell-destinations";
import type {
  useShellSidebar,
  useShellSidebarFeedback,
} from "./use-shell-sidebar";

type SidebarProps = {
  platform: DesktopPlatform;
  sidebar: ReturnType<typeof useShellSidebar>;
  sidebarRef: ReturnType<typeof useShellSidebarFeedback>["sidebarRef"];
  toggleSidebar: () => void;
  destinations: ReturnType<typeof useShellDestinations>;
  displayedScreen: string;
  handleScreenChange: (screen: string) => void;
  openShortcutsDialog: () => void;
};

export function ShellSidebar({
  sidebar,
  sidebarRef,
  destinations,
  displayedScreen,
  handleScreenChange,
  platform,
  toggleSidebar,
  openShortcutsDialog,
}: SidebarProps) {
  const { rail, narrow } = sidebar;
  const { primaryScreens, settingsScreen } = destinations;
  return (
    <WorkspaceSidebar
      activeModule="job-finder"
      platform={platform}
      rail={rail}
      narrow={narrow}
      group="Your job search"
      top={null}
      sidebarRef={sidebarRef}
      listOverlay={<SpeedTip collapsed={rail} />}
      settings={
        settingsScreen ? (
          <ShellDestination
            screen={settingsScreen}
            selected={displayedScreen === settingsScreen.id}
            isRail={rail}
            handleScreenChange={handleScreenChange}
          />
        ) : null
      }
      onOpenShortcuts={openShortcutsDialog}
      onToggle={toggleSidebar}
    >
      {primaryScreens.map((screen) => (
        <ShellDestination
          key={screen.id}
          screen={screen}
          selected={displayedScreen === screen.id}
          isRail={rail}
          handleScreenChange={handleScreenChange}
        />
      ))}
    </WorkspaceSidebar>
  );
}
