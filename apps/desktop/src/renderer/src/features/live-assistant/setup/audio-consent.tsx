import { Button } from "@renderer/components/ui/button";
import { Dialog } from "@renderer/components/ui/dialog";
import { answerRoute } from "../models/answer-route";
import { audioModelHint, sharingNote } from "../session/question-input";
import type { FormProps, useStart } from "./use-start-call";

export function AudioConsent({
  settings,
  status,
  workspace,
  call,
}: FormProps & { call: ReturnType<typeof useStart> }) {
  const route = answerRoute(status, workspace.draft.interview);
  const reason = !settings.capture.systemAudio
    ? "Call audio is off. Turn it on in Audio & access to share clips."
    : !route.audioInput
      ? audioModelHint
      : null;
  const both = settings.questions.input === "both";
  return (
    <Dialog
      open
      size="sm"
      title={
        reason
          ? "Use the transcript for this call?"
          : "Share question audio for this call?"
      }
      onClose={call.cancelVoice}
      ignoreOutside
      footer={
        <>
          <Button
            size="sm"
            variant="soft"
            onClick={() => call.confirmVoice("transcript")}
          >
            Use transcript
          </Button>
          {reason ? null : (
            <Button
              size="sm"
              onClick={() => call.confirmVoice(settings.questions.input)}
            >
              {both ? "Share audio + transcript" : "Share audio"}
            </Button>
          )}
        </>
      }
    >
      <div className="grid gap-3 text-sm leading-5">
        <p>{reason ?? sharingNote(settings)}</p>
        {reason ? null : (
          <p>
            Live captions and text history continue. Nestor keeps up to a minute
            of call sound in memory and saves no recording. Your provider may
            retain audio and charge for it.
          </p>
        )}
      </div>
    </Dialog>
  );
}
