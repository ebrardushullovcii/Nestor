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

const source = { me: "Microphone", them: "Call audio" } as const;

/** The source the computer kept the test from. */
function useRefused(state: Tested | null, clear: (value: null) => void) {
  const keptOut = useLiveValue(
    (view) => !!state && isKeptOut(view, state.speaker),
  );
  useEffect(() => {
    if (state?.unheard)
      void window.nestor.liveAssistant.refreshPrivacy().catch(() => {});
  }, [state?.unheard]);
  const permission = useLiveValue((view) =>
    state ? view.access?.[PRIVACY_PAGE[state.speaker]] : undefined,
  );
  const blockedTest = useRef<Tested | null>(null);
  useEffect(() => {
    if (!state?.unheard) blockedTest.current = null;
    else if (keptOut) blockedTest.current = state;
    else if (permission === "granted" && blockedTest.current === state)
      clear(null);
  }, [state, keptOut, permission, clear]);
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
        {reason ?? source[props.speaker] + " · " + message}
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
  microphone,
  systemAudio,
  application,
}: LiveAssistantSettings["capture"]) {
  const tab = systemAudio && application?.id === LIVE_TAB_AUDIO.id;
  return {
    tab,
    hint: [
      microphone && "Speak for the microphone test.",
      tab && "Tab audio is available only during a call.",
      systemAudio &&
        !tab &&
        (application
          ? "Play speech in " + application.label + " for the call audio test."
          : "Play speech on this computer for the call audio test."),
      "Tests stay out of call history.",
    ]
      .filter(Boolean)
      .join(" "),
  };
}

export function SoundCheck(props: {
  settings: LiveAssistantSettings;
  /** The privacy setting its result names, which then needs saying only there. */
  names?: (page: LivePrivacyPage | null) => void;
}) {
  const { settings, names } = props;
  const [state, setState] = useState<Tested | null>(null);
  const [heard, remember] = useState<Partial<Record<LiveSpeaker, string>>>({});
  const refused = useRefused(state, setState);
  const page = refused && PRIVACY_PAGE[refused];
  useEffect(() => {
    names?.(page);
    return () => names?.(null);
  }, [names, page]);
  const cancel = useRef<() => void>(undefined);
  useEffect(() => () => cancel.current?.(), []);
  const { microphone, systemAudio } = settings.capture;
  const { tab, hint } = testSource(settings.capture);
  if (!microphone && !systemAudio) return null;
  function test(speaker: LiveSpeaker) {
    remember((previous) => ({ ...previous, [speaker]: "" }));
    const show = (progress: AudioTestProgress) => {
      if (progress.done && !progress.error)
        remember((previous) => ({ ...previous, [speaker]: progress.message }));
      setState({ ...progress, speaker });
    };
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
      <TestResults state={state} heard={heard} refused={refused} hint={hint} />
    </div>
  );
}

function TestResults({
  state,
  heard,
  refused,
  hint,
}: {
  state: Tested | null;
  heard: Partial<Record<LiveSpeaker, string>>;
  refused: LiveSpeaker | null;
  hint: string;
}) {
  return (
    <>
      {(["me", "them"] as const).map((speaker) =>
        heard[speaker] ? (
          <p key={speaker} role="status" className="text-sm break-words">
            {source[speaker]} working · {heard[speaker]}
          </p>
        ) : null,
      )}
      {state && (!state.done || state.error) ? (
        <Outcome {...state} refused={refused} />
      ) : !heard.me || !heard.them ? (
        <p className="text-xs text-muted-foreground">{hint}</p>
      ) : null}
    </>
  );
}
