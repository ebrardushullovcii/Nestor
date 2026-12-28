import {
  useEffect,
  useRef,
  useState,
  useCallback,
  type ReactNode,
  type RefObject,
  memo,
} from "react";
import type { AppearanceTheme, LiveSettingsSection } from "@nestor/contracts";
import { useNavigate } from "react-router-dom";
import {
  WorkspaceFrame,
  SHELL_CONTENT_CLASS,
} from "@renderer/components/workspace/workspace-frame";
import { useWorkspaceSidebar } from "@renderer/components/workspace/use-workspace-sidebar";
import {
  desktopPlatform,
  type DesktopPlatform,
} from "@renderer/components/workspace/platform";
import { DialogGround } from "@renderer/components/ui/dialog";
import { TooltipProvider } from "@renderer/components/ui/tooltip";
import { ThemeProvider } from "@renderer/app/theme-provider";
import { useEnterMotion } from "@renderer/lib/motion";
import { WorkspaceSettings } from "@renderer/components/workspace/workspace-settings";
import { WorkspaceHeader } from "@renderer/components/workspace/workspace-header";
import { callStatus } from "./readiness/hearing";
import { OpenSettings, type SettingsPage } from "./shared/open-settings";
import { useCallCapture } from "./transcription/use-call-capture";
import { CallScreens } from "./session/call-screens";
import { CallLeaveGuard } from "./session/call-leave-guard";
import { ProviderDialog } from "./models/provider-dialog";
import { SettingsScreen } from "./settings/settings-screen";
import { WorkspaceNavigation } from "./workspace/workspace-navigation";
import { ShortcutGuide } from "./workspace/shortcut-guide";
import type { LiveViewState } from "./state/apply-live-event";
import { OverviewPage } from "./schedule/overview-page";
import { SchedulePage } from "./schedule/schedule-page";
import {
  useCallWorkspace,
  type CallWorkspace,
} from "./workspace/use-call-workspace";
import { useLiveStore } from "./state/live-store";
import { useUrlRequest } from "./workspace/use-url-request";
import { LoadingNote } from "./shared/loading-note";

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
  const [section, setSection] = useState<LiveSettingsSection>("answers");
  useCallCapture(view.session, {
    settings: view.settings,
    sound: view.sound,
    ready: view.status.transcription.ready,
  });
  const active = !!view.session;

  useReviewAfterCall(view, workspace);
  const [asked, ask] = useState(0);
  const navigate = useNavigate();
  const settings = useCallback(
    (id: SettingsPage) => {
      if (id === "cv")
        return void navigate("/job-finder/profile?section=files");
      close();
      setSection(id);
      setTab("settings");
      // Settings may already be open on another page, or on Job Finder's.
      ask((count) => count + 1);
    },
    [close, setTab, navigate],
  );
  useUrlRequest(workspace, settings);
  return (
    <>
      <div className="flex flex-1 min-h-0 flex-col">
        <OpenSettings.Provider value={settings}>
          <CallLeaveGuard view={view} />
          {tab === "interviews" ? <OverviewPage {...nav} /> : null}
          {tab === "schedule" ? <SchedulePage {...nav} rail={rail} /> : null}
          <CallScreens rail={rail} view={view} workspace={workspace} />
        </OpenSettings.Provider>
      </div>
      {workspace.settingsOpen ? (
        <WorkspaceSettings
          request={String(asked)}
          jobs={props.jobSettings}
          close={() => workspace.showSettings(false)}
          calls={
            <SettingsScreen
              active={active}
              settings={view.settings}
              status={view.status}
              interview={workspace.draft.interview}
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
      <ProviderDialog />
    </>
  );
}

/** When what had the keyboard went with the page before, such as "Delete call", the new page has it. */
function useKeyboardStays(main: RefObject<HTMLElement | null>, tab: string) {
  const before = useRef(tab);
  useEffect(() => {
    if (before.current === tab) return;
    before.current = tab;
    if (document.activeElement === document.body)
      main.current?.focus({ preventScroll: true });
  }, [main, tab]);
}

/** Job Finder names its pages there. During a call it says no more than the app. */
function useAppTitle() {
  useEffect(() => {
    document.title = "Nestor";
  }, []);
}

/** Nothing is shown before what was set for calls to come is back. */
function useWorkspaceView() {
  const snapshot = useLiveStore();
  const live = snapshot.status === "ready" ? snapshot.view : null;
  const workspace = useCallWorkspace(
    live?.session ?? null,
    live ? callStatus(live) : undefined,
    live?.historyVersion ?? 0,
  );
  return {
    workspace,
    view: workspace.ready ? live : null,
    problem: snapshot.status === "error" ? snapshot.message : workspace.problem,
  };
}

type PageProps = { jobSettings: ReactNode; appearance: AppearanceTheme };

export function LiveAssistantPage({ jobSettings, appearance }: PageProps) {
  const { workspace, view, problem } = useWorkspaceView();
  const [shortcuts, setShortcuts] = useState(false);
  const { tab, select, nav } = workspace;
  const sidebar = useWorkspaceSidebar(
    "nestor.live-assistant.sidebar-collapsed",
    899,
  );
  const [platform] = useState(desktopPlatform);
  const mainRef = useRef<HTMLElement>(null);
  const openShortcuts = useCallback(() => setShortcuts(true), []);
  const closeShortcuts = useCallback(() => setShortcuts(false), []);
  useEnterMotion(mainRef, tab);
  useKeyboardStays(mainRef, tab);
  useAppTitle();
  return (
    <ThemeProvider preference={appearance}>
      <DialogGround value="dim">
        {/* As in the popup: a hint never keeps a press from what it covers. */}
        <TooltipProvider disableHoverableContent>
          <WorkspaceFrame
            activeModule="live-assistant"
            platform={platform}
            rail={sidebar.rail}
            mainRef={mainRef}
          >
            <LiveAssistantHeader platform={platform} />
            {view ? (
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
                {!view && !problem ? (
                  <LoadingNote className="p-4 text-sm text-muted-foreground">
                    Loading Live Assistant…
                  </LoadingNote>
                ) : null}
                {problem ? (
                  <p role="alert" className="p-4 text-sm text-destructive">
                    {problem}
                  </p>
                ) : null}
                {view ? (
                  <Workspace
                    jobSettings={jobSettings}
                    workspace={workspace}
                    rail={sidebar.rail}
                    view={view}
                    shortcuts={shortcuts}
                    close={closeShortcuts}
                  />
                ) : null}
              </main>
            </div>
          </WorkspaceFrame>
        </TooltipProvider>
      </DialogGround>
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

const LiveAssistantHeader = memo(function LiveAssistantHeader({
  platform,
}: {
  platform: DesktopPlatform;
}) {
  const navigate = useNavigate();
  return (
    <WorkspaceHeader
      activeModule="live-assistant"
      platform={platform}
      onSelectModule={(module) => {
        if (module === "job-finder") void navigate("/job-finder/home");
      }}
    />
  );
});
