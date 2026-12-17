import { screenshotLabel } from "../session/screenshot-label";
import {
  GripHorizontal,
  MousePointerClick,
  PanelLeftClose,
  PanelLeftOpen,
  ExternalLink,
  PanelRight,
  SlidersHorizontal,
  CircleStop,
  Camera,
  Contrast,
  Sun,
  Pause,
  Play,
  Sparkles,
  Minus,
} from "lucide-react";
import type { LiveHotkeyAction, LivePopupView } from "@nestor/contracts";
import { useLiveValue } from "../state/live-store";
import { activeShortcut, shortcutHint } from "../settings/shortcut-labels";
import { Button } from "@renderer/components/ui/button";
import { PopupSettings, type PopupControls } from "./popup-settings";

type Props = {
  toolOnly: boolean;
  collapsed: boolean;
  view: PopupControls;
  appearance: LivePopupView;
  error: (message: string) => void;
};

function useCameraHint() {
  return (
    useLiveValue((state) => screenshotLabel(state.meeting)) ??
    "Screenshot and answer"
  );
}

export function PopupToolbar({
  view,
  appearance,
  error,
  toolOnly,
  collapsed,
}: Props) {
  const cameraHint = useCameraHint();
  if (toolOnly && appearance === "click-through") return <RestoreToolbar />;
  const paused = view.session?.status === "paused";
  const { run, hint } = actions(view, error);
  const pause = paused ? "Resume transcription" : "Pause transcription";
  return (
    <aside
      aria-label="Popup controls"
      role="toolbar"
      aria-orientation="vertical"
      className={
        "flex shrink-0 flex-col items-center gap-1 bg-secondary/50 py-2 " +
        (toolOnly
          ? "w-full [@media(max-height:380px)]:gap-0.5 [@media(max-height:380px)]:py-1 [@media(max-height:380px)]:[&>button]:h-[30px]"
          : "w-11 border-l border-(--surface-panel-border) [@media(max-height:360px)]:gap-0.5")
      }
    >
      {toolOnly ? <ToolbarGrip /> : null}
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label="Hide popup"
        title={hint("Hide popup and toolbar. Keep pins.", "toggle_popup")}
        onClick={() => run("toggle_popup")}
      >
        <Minus />
      </Button>
      <LayoutButton action={collapsed ? "expand" : "collapse"} />
      <LayoutButton action={toolOnly ? "dock" : "detach"} />
      {toolOnly ? (
        <LayoutButton action="settings" />
      ) : (
        <PopupSettings view={view} />
      )}
      <div className="my-1 h-px w-5 bg-(--surface-panel-border)" />
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label="Screenshot and answer"
        title={hint(cameraHint, "screenshot_and_answer")}
        onClick={() => run("screenshot_and_answer")}
      >
        <Camera />
      </Button>
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label="Answer now"
        title={hint("Answer the live question now", "answer_now")}
        onClick={() => run("answer_now")}
      >
        <Sparkles />
      </Button>
      <Button
        size="icon-sm"
        variant={paused ? "secondary" : "ghost"}
        aria-label={pause}
        title={hint(pause, "toggle_pause")}
        onClick={() => run("toggle_pause")}
      >
        {paused ? <Play /> : <Pause />}
      </Button>
      <VisibilityButton appearance={appearance} />
      <LayoutButton action="end" />
    </aside>
  );
}

function ToolbarGrip() {
  return (
    <div
      className="grid w-full place-items-center py-1"
      style={{ WebkitAppRegion: "drag" } as React.CSSProperties}
      title="Drag toolbar"
    >
      <GripHorizontal className="size-4" />
    </div>
  );
}
function RestoreToolbar() {
  return (
    <aside className="flex w-full flex-col items-center gap-3 py-2">
      <ToolbarGrip />
      <button
        type="button"
        aria-label="Turn off click-through"
        title="Restore popup controls"
        className="focus-ring mx-1 flex flex-1 flex-col items-center justify-center gap-3 rounded-lg bg-primary-fill px-2 text-primary-fill-foreground"
        onPointerDown={(event) => event.stopPropagation()}
        onClick={() => void window.nestor.liveAssistant.setPopupView("restore")}
      >
        <MousePointerClick className="size-5" />
        <span className="text-sm font-semibold [writing-mode:vertical-rl]">
          Restore popups
        </span>
      </button>
    </aside>
  );
}

function VisibilityButton({ appearance }: Pick<Props, "appearance">) {
  const dim = appearance === "normal";
  const label = dim ? "Dim all popups" : "Show all popups";
  return (
    <Button
      size="icon-sm"
      variant="ghost"
      onPointerDown={(event) => event.stopPropagation()}
      aria-label={label}
      title={dim ? label : "Restore full opacity · Esc"}
      onClick={() =>
        void window.nestor.liveAssistant.setPopupView(dim ? "dim" : "restore")
      }
    >
      {dim ? <Contrast /> : <Sun />}
    </Button>
  );
}

const layouts = {
  collapse: [
    "Collapse answers",
    PanelLeftClose,
    "Collapse answers and keep the toolbar visible",
  ],
  expand: ["Show answers", PanelLeftOpen, "Show the answers window"],
  detach: ["Detach toolbar", ExternalLink, "Detach into a floating toolbar"],
  dock: ["Dock toolbar", PanelRight, "Dock beside answers"],
  settings: ["Quick settings", SlidersHorizontal, "Quick settings"],
  end: [
    "End call",
    CircleStop,
    "End Live Assistant and save this interview for review",
  ],
} as const;
function LayoutButton({ action }: { action: keyof typeof layouts }) {
  const [label, Icon, description] = layouts[action];
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      className={
        action === "end"
          ? "mt-auto text-destructive hover:text-destructive"
          : ""
      }
      title={description}
      aria-label={label}
      onClick={() =>
        void window.nestor.liveAssistant.setPopupView({ toolbar: action })
      }
    >
      <Icon />
    </Button>
  );
}

function actions(view: PopupControls, error: Props["error"]) {
  const run = (action: LiveHotkeyAction) => {
    error("");
    void window.nestor.liveAssistant
      .runAction(action)
      .catch((reason: unknown) => {
        error(
          reason instanceof Error
            ? reason.message
            : "Couldn’t run this action.",
        );
      });
  };
  function hint(label: string, action: LiveHotkeyAction) {
    return shortcutHint(label, activeShortcut(view, action));
  }
  return { run, hint };
}
