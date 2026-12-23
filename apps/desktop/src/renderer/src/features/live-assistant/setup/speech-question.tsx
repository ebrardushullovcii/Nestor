import type { LiveEarlierSpeech } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { Dialog } from "@renderer/components/ui/dialog";

const sent = (yes: boolean) => (yes ? "sent" : "not sent");

/** Asked once after the update that made one choice of it. Until then the earlier one holds. */
export function SpeechQuestion(props: {
  earlier: LiveEarlierSpeech;
  close: () => void;
  answer: (send: boolean) => void;
}) {
  const { interviews, general, checkUnclear } = props.earlier;
  return (
    <Dialog
      open
      size="sm"
      title="Send what you say to your AI?"
      onClose={props.close}
      footer={
        <>
          <Button variant="outline" onClick={() => props.answer(false)}>
            Don’t send it
          </Button>
          <Button variant="outline" onClick={() => props.answer(true)}>
            Send it
          </Button>
        </>
      }
    >
      <div className="grid gap-3 text-sm leading-6">
        <p>
          If you send it, your AI provider also gets your own words, as text,
          and answers fit what you already said. One choice now covers all
          calls. Until now:{" "}
          {interviews === general
            ? `${sent(general)} in any call.`
            : `${sent(interviews)} in interviews, ${sent(general)} in other calls.`}{" "}
          Settings → AI model changes it later.
        </p>
        {checkUnclear ? null : (
          <p>
            Also new: when it isn’t clear whether they asked something, your AI
            provider gets those sentences by itself and decides. This was off
            for you. From your next call it is always on, except in Manual mode.
          </p>
        )}
      </div>
    </Dialog>
  );
}
