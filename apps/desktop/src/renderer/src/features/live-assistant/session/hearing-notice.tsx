import { MicOff, VolumeX } from "lucide-react";
import { useContext } from "react";
import { Button } from "@renderer/components/ui/button";
import { HintTip } from "@renderer/components/ui/tooltip";
import { popupCommand } from "../popup/popup-view";
import { OpenSettings } from "../settings/open-settings";
import { useLiveValue } from "../state/live-store";
import { hearingProblem } from "./hearing";

export function useHearingProblem() {
  const sound = useLiveValue((view) => view.sound);
  const lanes = useLiveValue((view) => view.lanes);
  const running = useLiveValue((view) => view.session?.status === "active");
  return running ? hearingProblem(sound, lanes) : null;
}

/** Why the call isn't heard, with the ways to fix it. Gone once it is heard again. */
export function HearingNotice() {
  const problem = useHearingProblem();
  const chosen = useLiveValue((view) => view.settings.capture.application);
  const workspace = useContext(OpenSettings);
  if (!problem) return null;
  const { speaker, message, reconnecting } = problem;
  const Icon = speaker === "me" ? MicOff : VolumeX;
  const live = window.nestor.liveAssistant;
  const text = (reconnecting ? "Reconnecting… " : "") + message;
  return (
    <section
      aria-label="Sound problem"
      className="grid shrink-0 gap-1.5 text-xs text-(--warning-text)"
    >
      <div role="alert" className="flex items-start gap-1.5">
        <Icon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
        <HintTip content={text}>
          <p className="line-clamp-3 min-w-0 text-xs popup-short:line-clamp-2">
            {text}
          </p>
        </HintTip>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {/* It is already trying by itself. */}
        {reconnecting ? null : (
          <Button
            size="xs"
            variant="secondary"
            onClick={() => void live.retrySound(speaker).catch(() => undefined)}
          >
            Try again
          </Button>
        )}
        {speaker === "them" && chosen ? (
          <HintTip content="Hears every app on this computer, not only the call">
            <Button
              size="xs"
              variant="secondary"
              onClick={() =>
                void live
                  .updateSettings({ capture: { application: null } })
                  .catch(() => undefined)
              }
            >
              Use all computer sound
            </Button>
          </HintTip>
        ) : (
          <Button
            size="xs"
            variant="ghost"
            onClick={() =>
              workspace ? workspace("audio") : popupCommand("all-settings")
            }
          >
            Audio settings
          </Button>
        )}
      </div>
    </section>
  );
}
