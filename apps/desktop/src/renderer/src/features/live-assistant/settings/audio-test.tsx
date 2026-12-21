import type { LiveAssistantSettings, LiveSpeaker } from "@nestor/contracts";
import { useRef, useState, useEffect } from "react";
import { Button } from "@renderer/components/ui/button";
import { cn } from "@renderer/lib/utils";
import {
  sampleAudio,
  type AudioTestProgress,
} from "../transcription/audio-sample";

export function AudioTest({ settings }: { settings: LiveAssistantSettings }) {
  const [state, setState] = useState<AudioTestProgress | null>(null);
  const cancel = useRef<() => void>(undefined);
  useEffect(() => () => cancel.current?.(), []);
  const { microphone, systemAudio } = settings.capture;
  if (!microphone && !systemAudio) return null;
  function test(speaker: LiveSpeaker) {
    setState({ message: "Opening audio…" });
    cancel.current = sampleAudio(settings, speaker, setState);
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
        <p
          role={state.error ? "alert" : "status"}
          className={cn(
            "text-sm",
            state.error ? "text-destructive" : "break-words",
          )}
        >
          {state.message}
        </p>
      ) : (
        <p className="text-xs text-muted-foreground">
          Speak or play a voice for four seconds. Test transcripts stay out of
          call history.
        </p>
      )}
    </div>
  );
}
