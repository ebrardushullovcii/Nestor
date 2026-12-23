import type { LiveEarlierSpeech } from "@nestor/contracts";
import { useEffect, useRef, useState } from "react";
import { Button } from "@renderer/components/ui/button";
import { Dialog } from "@renderer/components/ui/dialog";

const sent = (yes: boolean) => (yes ? "sent" : "not sent");

/** What an earlier version was told about the person's own words, which still holds. */
export const sentUntilNow = ({ interviews, general }: LiveEarlierSpeech) =>
  interviews === general
    ? `${sent(general)} in any call`
    : `${sent(interviews)} in interviews, ${sent(general)} in other calls`;

/**
 * Asked once after the update that made one choice of it. Who had the check of
 * unclear sentences off reads about that first, on its own: there is nothing
 * to choose there. Until the question is answered all of it stays as it was.
 */
export function SpeechQuestion(props: {
  earlier: LiveEarlierSpeech;
  close: () => void;
  answer: (send: boolean) => void;
}) {
  const { earlier, answer } = props;
  const [told, tell] = useState(earlier.checkUnclear);
  const question = useRef<HTMLDivElement>(null);
  // The button that led here is gone; the keyboard stays in the dialog.
  useEffect(() => {
    if (told) question.current?.focus();
  }, [told]);
  return (
    <Dialog
      open
      size="sm"
      title={
        told
          ? "Send what you say to your AI?"
          : "Your AI now checks unclear sentences"
      }
      closeLabel="Ask me next time"
      onClose={props.close}
      footer={
        told ? (
          <>
            <Button variant="outline" onClick={() => answer(false)}>
              Don’t send it
            </Button>
            <Button variant="outline" onClick={() => answer(true)}>
              Send it
            </Button>
          </>
        ) : null
      }
    >
      {told ? (
        <div
          key="question"
          ref={question}
          tabIndex={-1}
          className="grid gap-3 text-sm leading-6 outline-none"
        >
          <p>
            Your AI provider then gets your own words as text in every call, so
            answers fit what you already said. Until now:{" "}
            {sentUntilNow(earlier)}.
          </p>
          <Later />
        </div>
      ) : (
        <div key="notice" className="grid gap-3 text-sm leading-6">
          <p>
            When it isn’t clear whether they asked something, your AI provider
            gets those sentences and decides. This was off for you. From your
            next call it is always on, except in Manual mode.
          </p>
          <Later />
          {/* On the left, so a double click can't answer the question that follows. */}
          <Button className="justify-self-start" onClick={() => tell(true)}>
            Continue
          </Button>
        </div>
      )}
    </Dialog>
  );
}

const Later = () => (
  <p className="text-xs text-foreground-soft">
    Not now? Close this. Nothing changes, and Nestor asks next time.
  </p>
);
