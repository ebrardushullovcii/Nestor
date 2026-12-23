import type { LiveAssistantSettings, LiveSpeaker } from "@nestor/contracts";
import { useRef, useState, useEffect } from "react";
import { Button } from "@renderer/components/ui/button";
import { cn } from "@renderer/lib/utils";
import { isKeptOut, KEPT_OUT, PRIVACY_PAGE } from "../session/hearing";
import { useLiveValue } from "../state/live-store";
import {
  sampleAudio,
  type AudioTestProgress,
} from "../transcription/audio-sample";
import { OpenPrivacy } from "./privacy-access";

type Tested = AudioTestProgress & { speaker: LiveSpeaker };

/** How the test goes, or what it found. Refused, it says so as a call does. */
function Outcome({ message, error, unheard, speaker }: Tested) {
  const keptOut = !!useLiveValue((view) => isKeptOut(view, speaker));
  const refused = unheard === "refused" || (!!unheard && keptOut);
  return (
    <>
      <p
        role={error ? "alert" : "status"}
        className={cn("text-sm", error ? "text-destructive" : "break-words")}
      >
        {refused ? KEPT_OUT[speaker] : message}
      </p>
      {refused ? (
        <div>
          <OpenPrivacy page={PRIVACY_PAGE[speaker]} size="sm" />
        </div>
      ) : null}
    </>
  );
}

export function AudioTest({ settings }: { settings: LiveAssistantSettings }) {
  const [state, setState] = useState<Tested | null>(null);
  const cancel = useRef<() => void>(undefined);
  useEffect(() => () => cancel.current?.(), []);
  const { microphone, systemAudio } = settings.capture;
  if (!microphone && !systemAudio) return null;
  function test(speaker: LiveSpeaker) {
    const show = (progress: AudioTestProgress) =>
      setState({ ...progress, speaker });
    show({ message: "Opening audio…" });
    cancel.current = sampleAudio(settings, speaker, show);
  }
  return (
    <div className="grid gap-2 border-t border-(--surface-panel-border) py-4">
      <div className="flex flex-wrap items-center gap-2">
        {state && !state.done ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => {
              cancel.current?.();
              setState(null);
            }}
          >
            Cancel test
          </Button>
        ) : (
          <>
            {microphone ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => test("me")}
              >
                Test microphone
              </Button>
            ) : null}
            {systemAudio ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => test("them")}
              >
                Test call audio
              </Button>
            ) : null}
          </>
        )}
        {state?.level !== undefined ? (
          <meter aria-label="Input level" min={0} max={1} value={state.level} />
        ) : null}
      </div>
      {state ? (
        <Outcome {...state} />
      ) : (
        <p className="text-xs text-muted-foreground">
          Speak or play a voice for four seconds. Test transcripts stay out of
          call history.
        </p>
      )}
    </div>
  );
}
