import type { LiveHotkeyAction } from "@nestor/contracts";
import { Camera, PanelTop, Pause, Play, Sparkles, Eye } from "lucide-react";
import { Button } from "@renderer/components/ui/button";

import type { LiveViewState } from "../state/apply-live-event";
import { QuickSettings } from "./quick-settings";

const act = (action: LiveHotkeyAction) =>
  void window.nestor.liveAssistant.runAction(action).catch(() => undefined);

/** The running call's buttons; the same actions as the hotkeys. */
export function CallControls({ view }: { view: LiveViewState }) {
  const paused = view.session?.status === "paused";
  return (
    <div
      className="flex flex-wrap items-center gap-2"
      role="toolbar"
      aria-label="Call controls"
    >
      <Button size="sm" onClick={() => act("answer_now")}>
        <Sparkles /> Answer now
      </Button>
      <Button
        size="sm"
        variant="secondary"
        onClick={() => act("screenshot_and_answer")}
      >
        <Camera /> Screenshot
      </Button>
      <Button size="sm" variant="secondary" onClick={() => act("toggle_pause")}>
        {paused ? <Play /> : <Pause />} {paused ? "Resume" : "Pause"}
      </Button>
      {view.layerHidden ? (
        <Button
          size="sm"
          variant="secondary"
          onClick={() => act("toggle_layer")}
        >
          <Eye /> Restore popups
        </Button>
      ) : (
        <Button size="sm" variant="ghost" onClick={() => act("toggle_popup")}>
          <PanelTop /> Live popup
        </Button>
      )}
      <QuickSettings key={view.session?.id} view={view} />
    </div>
  );
}
