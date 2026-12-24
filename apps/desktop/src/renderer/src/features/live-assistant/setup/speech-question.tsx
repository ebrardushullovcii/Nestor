import type { LiveEarlierSpeech } from "@nestor/contracts";
import { useEffect, useRef, useState, type MouseEvent } from "react";
import { Button } from "@renderer/components/ui/button";
import { Dialog } from "@renderer/components/ui/dialog";

const sent = (yes: boolean) => (yes ? "sent" : "not sent");

/** What an earlier version was told about the person's own words, which still holds. */
export const sentUntilNow = ({ interviews, general }: LiveEarlierSpeech) =>
  interviews === general
    ? `${sent(general)} in any call`
    : `${sent(interviews)} in interviews, ${sent(general)} in other calls`;

/** Not the second half of a double click that began on what stood there before. */
const pressed = (act: () => void) => (event: MouseEvent) => {
  if (event.detail < 2) act();
};

/**
 * Asked before a call until they answer, after the update that made one choice
 * of it. Who had the check of unclear sentences off is asked about that first,
 * on its own. Who had the same choice for every call keeps it and is only asked
 * that. Until they are through, all of it stays as it was, also after "Not now".
 */
export function SpeechQuestion(props: {
  earlier: LiveEarlierSpeech;
  close: () => void;
  notNow: () => void;
  answer: (send: boolean) => void;
}) {
  const { earlier, answer } = props;
  const { interviews, general } = earlier;
  const [allowed, allow] = useState(earlier.checkUnclear);
  const question = useRef<HTMLDivElement>(null);
  // The button that led here is gone; the keyboard stays in the dialog.
  useEffect(() => {
    if (allowed) question.current?.focus();
  }, [allowed]);
  return (
    <Dialog
      open
      size="sm"
      title={
        allowed
          ? "Send what you say to your AI?"
          : "Let your AI check unclear sentences?"
      }
      // Else a double click on what opened it closes it again.
      ignoreOutside
      onClose={props.close}
      footer={
        allowed ? (
          <>
            <Button variant="outline" onClick={pressed(() => answer(false))}>
              Don’t send it
            </Button>
            <Button variant="outline" onClick={pressed(() => answer(true))}>
              Send it
            </Button>
          </>
        ) : null
      }
    >
      {allowed ? (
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
          <p className="text-xs text-foreground-soft">
            Not sure? Close this. Nothing changes, and Nestor asks next time.
          </p>
        </div>
      ) : (
        <div key="check" className="grid gap-4 text-sm leading-6">
          <p>
            When it isn’t clear whether they asked something, your AI provider
            gets those sentences and decides. That goes for every call, except
            in Manual mode. Until now it was off for you.
          </p>
          {/* On the left, away from the answers that follow. */}
          <div className="flex gap-2">
            <Button variant="outline" onClick={pressed(props.notNow)}>
              Not now
            </Button>
            <Button
              variant="outline"
              onClick={pressed(() =>
                interviews === general ? answer(general) : allow(true),
              )}
            >
              Allow
            </Button>
          </div>
        </div>
      )}
    </Dialog>
  );
}
