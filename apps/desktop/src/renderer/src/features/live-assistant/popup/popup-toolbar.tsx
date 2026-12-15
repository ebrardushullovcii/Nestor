import {
  Camera,
  CircleDashed,
  Eye,
  Pause,
  Play,
  Sparkles,
  X,
} from "lucide-react";
import type { LiveHotkeyAction, LivePopupView } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { PopupSettings, type PopupControls } from "./popup-settings";

type Props = {
  view: PopupControls;
  appearance: LivePopupView;
  error: (message: string) => void;
};

export function PopupToolbar({ view, appearance, error }: Props) {
  const paused = view.session?.status === "paused";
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
    const shortcut = view.settings.hotkeys[action];
    return shortcut ? label + " · " + shortcut : label;
  }
  const pause = paused ? "Resume transcription" : "Pause transcription";
  return (
    <aside
      aria-label="Popup controls"
      role="toolbar"
      aria-orientation="vertical"
      className="flex w-11 shrink-0 flex-col items-center gap-1 border-l border-(--surface-panel-border) bg-secondary/50 py-2"
    >
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label="Hide popup"
        title={hint("Hide popup", "toggle_popup")}
        onClick={() => run("toggle_popup")}
      >
        <X />
      </Button>
      <PopupSettings view={view} />
      <div className="my-1 h-px w-5 bg-(--surface-panel-border)" />
      <Button
        size="icon-sm"
        variant="primary"
        aria-label="Screenshot and answer"
        title={hint(
          "Capture this display and send to chat",
          "screenshot_and_answer",
        )}
        onClick={() => run("screenshot_and_answer")}
      >
        <Camera />
      </Button>
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label="Answer now"
        title={hint("Answer now", "answer_now")}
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
      className="mt-auto"
      onPointerDown={(event) => event.stopPropagation()}
      aria-label={label}
      title={dim ? label : label + " · Esc"}
      onClick={() =>
        void window.nestor.liveAssistant.setPopupView(dim ? "dim" : "restore")
      }
    >
      {dim ? <CircleDashed /> : <Eye />}
    </Button>
  );
}
