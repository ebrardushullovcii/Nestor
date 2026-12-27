import { LIVE_TAB_AUDIO } from "@nestor/contracts";
import type {
  LiveAssistantSettings,
  LivePrivacyPage,
  LiveSpeaker,
} from "@nestor/contracts";
import { useRef, useState, useEffect } from "react";
import { Button } from "@renderer/components/ui/button";
import { cn } from "@renderer/lib/utils";
import { isKeptOut, blockedMessage, PRIVACY_PAGE } from "../readiness/hearing";
import { useLiveValue } from "../state/live-store";
import {
  sampleAudio,
  type AudioTestProgress,
} from "../transcription/audio-sample";
import { OpenPrivacy } from "../readiness/privacy-access";

type Tested = AudioTestProgress & { speaker: LiveSpeaker };

/** The source the computer kept the test from. */
function useRefused(state: Tested | null) {
  const keptOut = useLiveValue(
    (view) => !!state && isKeptOut(view, state.speaker),
  );
  useEffect(() => {
    if (state?.unheard)
      void window.nestor.liveAssistant.refreshPrivacy().catch(() => {});
  }, [state?.unheard]);
  return state?.unheard && keptOut ? state.speaker : null;
}

/** How the test goes, or what it found. Refused, it says so as a call does. */
function Outcome(props: Tested & { refused: LiveSpeaker | null }) {
  const { message, error, refused } = props;
  const access = useLiveValue((view) => view.access);
  const reason = refused && blockedMessage(access, refused);
  return (
    <>
      <p
        role={error ? "alert" : "status"}
        className={cn("text-sm", error ? "text-destructive" : "break-words")}
      >
        {reason ?? message}
      </p>
      {refused ? (
        <div>
          <OpenPrivacy page={PRIVACY_PAGE[refused]} size="sm" />
        </div>
      ) : null}
    </>
  );
}

function testSource({
  systemAudio,
  application,
}: LiveAssistantSettings["capture"]) {
  const tab = systemAudio && application?.id === LIVE_TAB_AUDIO.id;
  return {
    tab,
    hint: tab
      ? "Tab audio is available only during a call."
      : "Speak or play a voice for four seconds. Test transcripts stay out of call history.",
  };
}

export function SoundCheck(props: {
  settings: LiveAssistantSettings;
  /** The privacy setting its result names, which then needs saying only there. */
  names: (page: LivePrivacyPage | null) => void;
}) {
  const { settings, names } = props;
  const [state, setState] = useState<Tested | null>(null);
  const refused = useRefused(state);
  const page = refused && PRIVACY_PAGE[refused];
  useEffect(() => {
    names(page);
    return () => names(null);
  }, [names, page]);
  const cancel = useRef<() => void>(undefined);
  useEffect(() => () => cancel.current?.(), []);
  const { microphone, systemAudio } = settings.capture;
  const { tab, hint } = testSource(settings.capture);
  if (!microphone && !systemAudio) return null;
  function test(speaker: LiveSpeaker) {
    const show = (progress: AudioTestProgress) =>
      setState({ ...progress, speaker });
    show({ message: "Opening audio…" });
    cancel.current = sampleAudio(settings, speaker, show);
  }
  return (
    <div className="grid gap-2 border-t border-(--surface-panel-border) py-3 last:pb-0">
      <div className="flex flex-wrap items-center gap-2">
        {state && !state.done ? (
          <Button
            type="button"
            size="sm"
            variant="soft"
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
                variant="soft"
                onClick={() => test("me")}
              >
                Test microphone
              </Button>
            ) : null}
            {systemAudio ? (
              <Button
                type="button"
                size="sm"
                variant="soft"
                disabled={tab}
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
        <Outcome {...state} refused={refused} />
      ) : (
        <p className="text-xs text-muted-foreground">{hint}</p>
      )}
    </div>
  );
}
