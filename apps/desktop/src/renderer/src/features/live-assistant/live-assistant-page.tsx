import {
  WorkspaceFrame,
  SHELL_CONTENT_CLASS,
} from "@renderer/components/workspace/workspace-frame";
import { useWorkspaceSidebar } from "@renderer/components/workspace/use-workspace-sidebar";
import { desktopPlatform } from "@renderer/components/workspace/platform";
import { ThemeProvider } from "@renderer/app/theme-provider";
import { readStoredAppearanceTheme } from "@renderer/lib/theme";
import { useEnterMotion } from "@renderer/lib/motion";
import { useEffect, useRef, useState, useCallback } from "react";
import type { ReactNode } from "react";
import { WorkspaceSettings } from "@renderer/components/workspace/workspace-settings";
import { callStatus } from "./session/call-status";
import { OpenAutomation } from "./settings/automation";
import { OpenSettings } from "./settings/open-settings";
import type { AutomationKey } from "./settings/automation-options";
import { useCallCapture } from "./transcription/use-call-capture";
import { CallScreens } from "./session/call-screens";
import { CallLeaveGuard } from "./session/call-leave-guard";

import {
  SettingsScreen,
  type SettingsSectionId,
} from "./settings/settings-screen";
import { LiveAssistantHeader } from "./shell/live-assistant-header";
import { WorkspaceNavigation } from "./shell/workspace-navigation";
import { ShortcutGuide } from "./shell/shortcut-guide";
import type { LiveViewState } from "./state/apply-live-event";
import { InterviewOverview } from "./schedule/schedule-overview";
import {
  useCallWorkspace,
  type CallWorkspace,
} from "./state/use-call-workspace";
import { useLiveStore } from "./state/live-store";
import { useOpenRound } from "./state/use-open-round";
import { LoadingNote } from "./shell/loading-note";

type WorkspaceProps = {
  jobSettings: ReactNode;
  view: LiveViewState;
  workspace: CallWorkspace;
  rail: boolean;
  shortcuts: boolean;
  close: () => void;
};
function Workspace(props: WorkspaceProps) {
  const { view, workspace, rail, shortcuts, close } = props;
  const { nav, tab, select: setTab } = workspace;
  const [section, setSection] = useState<SettingsSectionId>("audio");
  const capture = useCallCapture(
    view.session,
    view.settings,
    view.status.transcription.ready,
  );
  const active = !!view.session;

  const [focus, setFocus] = useState<AutomationKey>();
  useEffect(() => {
    if (!workspace.settingsOpen) setFocus(undefined);
  }, [workspace.settingsOpen]);
  useReviewAfterCall(view, workspace);
  const settings = (id: SettingsSectionId, key?: AutomationKey) => {
    setFocus(key);

    close();
    setSection(id);
    setTab("settings");
  };
  return (
    <>
      <div className="flex flex-1 min-h-0 flex-col">
        <OpenSettings.Provider value={settings}>
          <OpenAutomation.Provider value={(key) => settings("automation", key)}>
            <CallLeaveGuard view={view} />
            {tab === "interviews" ? (
              <InterviewOverview {...nav} rail={rail} />
            ) : null}
            <CallScreens
              rail={rail}
              view={view}
              workspace={workspace}
              settings={settings}
              capture={capture}
            />
          </OpenAutomation.Provider>
        </OpenSettings.Provider>
      </div>
      {workspace.settingsOpen ? (
        <WorkspaceSettings
          jobs={props.jobSettings}
          close={() => workspace.showSettings(false)}
          calls={
            <SettingsScreen
              modal
              active={active}
              settings={view.settings}
              status={view.status}
              focus={focus}
              section={section}
              select={setSection}
            />
          }
        />
      ) : null}
      <ShortcutGuide
        open={shortcuts}
        close={close}
        hotkeys={view.settings.hotkeys}
        conflicts={view.status.hotkeyConflicts}
        edit={() => settings("shortcuts")}
      />
    </>
  );
}

export function LiveAssistantPage({ jobSettings }: { jobSettings: ReactNode }) {
  const snapshot = useLiveStore();
  const [shortcuts, setShortcuts] = useState(false);
  const workspace = useCallWorkspace(
    snapshot.status === "ready" ? snapshot.view.session : null,
    snapshot.status === "ready" ? callStatus(snapshot.view) : undefined,
    snapshot.status === "ready" ? snapshot.view.historyVersion : 0,
  );
  const { tab, select, nav } = workspace;
  useOpenRound(nav);
  const sidebar = useWorkspaceSidebar(
    "nestor.live-assistant.sidebar-collapsed",
    899,
  );
  const [platform] = useState(desktopPlatform);
  const [appearance] = useState(readStoredAppearanceTheme);
  const mainRef = useRef<HTMLElement>(null);
  const openShortcuts = useCallback(() => setShortcuts(true), []);
  useEnterMotion(mainRef, tab);
  return (
    <ThemeProvider preference={appearance ?? "system"}>
      <WorkspaceFrame
        activeModule="live-assistant"
        platform={platform}
        rail={sidebar.rail}
        mainRef={mainRef}
      >
        <LiveAssistantHeader platform={platform} />
        {snapshot.status === "ready" ? (
          <WorkspaceNavigation
            nav={nav}
            tab={tab}
            select={select}
            platform={platform}
            sidebar={sidebar}
            shortcuts={shortcuts}
            openShortcuts={openShortcuts}
          />
        ) : null}
        <div className={SHELL_CONTENT_CLASS}>
          <main
            ref={mainRef}
            tabIndex={-1}
            aria-label="Live Assistant"
            className="flex min-h-0 min-w-0 flex-1 flex-col outline-none"
          >
            {snapshot.status === "loading" ? (
              <LoadingNote className="p-4 text-sm text-muted-foreground">
                Loading Live Assistant…
              </LoadingNote>
            ) : null}
            {snapshot.status === "error" ? (
              <p role="alert" className="p-4 text-sm text-destructive">
                {snapshot.message}
              </p>
            ) : null}
            {snapshot.status === "ready" ? (
              <Workspace
                jobSettings={jobSettings}
                workspace={workspace}
                rail={sidebar.rail}
                view={snapshot.view}
                shortcuts={shortcuts}
                close={() => setShortcuts(false)}
              />
            ) : null}
          </main>
        </div>
      </WorkspaceFrame>
    </ThemeProvider>
  );
}

function useReviewAfterCall(view: LiveViewState, workspace: CallWorkspace) {
  const last = useRef(view.session);
  const { review } = workspace;
  useEffect(() => {
    const prior = last.current;
    if (prior && !view.session) review(prior);
    last.current = view.session;
  }, [view.session, review]);
}
