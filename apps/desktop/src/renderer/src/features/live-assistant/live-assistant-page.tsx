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
import { useCallCapture } from "./capture/use-call-capture";
import { HistoryScreen } from "./history/history-screen";
import { CallLeaveGuard } from "./session/call-leave-guard";
import { LiveCallView } from "./session/live-call-view";
import { StartCallForm } from "./session/start-call-form";
import {
  SettingsScreen,
  type SettingsSectionId,
} from "./settings/settings-screen";
import { LiveAssistantHeader } from "./shell/live-assistant-header";
import { WorkspaceNavigation } from "./shell/workspace-navigation";
import { ShortcutGuide } from "./shell/shortcut-guide";
import type { LiveViewState } from "./state/apply-live-event";
import { InterviewOverview } from "./session/schedule-overview";
import {
  useCallWorkspace,
  type CallWorkspace,
} from "./state/use-call-workspace";
import { useLiveStore } from "./state/live-store";

function Workspace({
  view,
  workspace,
  rail,
  shortcuts,
  close,
}: {
  view: LiveViewState;
  workspace: CallWorkspace;
  rail: boolean;
  shortcuts: boolean;
  close: () => void;
}) {
  const { nav, tab, select: setTab } = workspace;
  const [section, setSection] = useState<SettingsSectionId>("audio");
  const capture = useCallCapture(
    view.session,
    view.settings,
    view.status.transcription.ready,
  );
  const active = !!view.session;
  const visible = tab === "call";
  const wasActive = useRef(active);
  useEffect(() => {
    if (wasActive.current && !active && view.settings.autoSummary)
      setTab("history");
    wasActive.current = active;
  }, [active, view.settings.autoSummary, setTab]);
  const settings = (id: SettingsSectionId) => {
    close();
    setSection(id);
    setTab("settings");
  };
  return (
    <>
      <CallLeaveGuard view={view} />
      {tab === "interviews" ? (
        <InterviewOverview {...nav} rail={rail} call={() => nav.open()} />
      ) : null}
      <div hidden={!visible} className="min-h-0 flex-1 overflow-y-auto">
        {active ? (
          <LiveCallView visible={visible} view={view} capture={capture} />
        ) : (
          <StartCallForm
            key={workspace.key}
            workspace={workspace}
            visible={visible}
            brief={view.brief}
            settings={view.settings}
            status={view.status}
            configure={settings}
          />
        )}
      </div>
      {tab === "history" ? (
        <HistoryScreen
          historyVersion={view.historyVersion}
          job={workspace.historyJob}
          onCall={() => (workspace.historyJob ? setTab("call") : nav.open())}
          active={active}
        />
      ) : null}
      {tab === "settings" ? (
        <SettingsScreen
          active={active}
          settings={view.settings}
          status={view.status}
          section={section}
          select={setSection}
        />
      ) : null}
      <ShortcutGuide
        open={shortcuts}
        close={close}
        hotkeys={view.settings.hotkeys}
        edit={() => settings("shortcuts")}
      />
    </>
  );
}

export function LiveAssistantPage() {
  const snapshot = useLiveStore();
  const [shortcuts, setShortcuts] = useState(false);
  const workspace = useCallWorkspace(
    snapshot.status === "ready" ? snapshot.view.session : null,
  );
  const { tab, select, nav } = workspace;
  const sidebar = useWorkspaceSidebar(
    "nestor.live-assistant.sidebar-collapsed",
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
              <p role="status" className="p-4 text-sm text-muted-foreground">
                Loading Live Assistant…
              </p>
            ) : null}
            {snapshot.status === "error" ? (
              <p role="alert" className="p-4 text-sm text-destructive">
                {snapshot.message}
              </p>
            ) : null}
            {snapshot.status === "ready" ? (
              <Workspace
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
