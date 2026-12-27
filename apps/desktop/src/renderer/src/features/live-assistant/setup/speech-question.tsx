import type { LiveEarlierSpeech } from "@nestor/contracts";
import { useEffect, useRef, useState } from "react";
import { Button } from "@renderer/components/ui/button";
import { Dialog } from "@renderer/components/ui/dialog";
import { pressed } from "../shared/pressed";

const sent = (yes: boolean) => (yes ? "sent" : "not sent");

/** What an earlier version was told about the person's own words, which still holds. */
export const sentUntilNow = ({ interviews, general }: LiveEarlierSpeech) =>
  interviews === general
    ? `${sent(general)} in any call`
    : `${sent(interviews)} in interviews, ${sent(general)} in other calls`;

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
  const agree = () => {
    if (allowed) answer(true);
    else if (interviews === general) answer(general);
    else allow(true);
  };
  // The next question is read from its beginning, also by keyboard.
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
        <>
          <Button
            size="sm"
            variant="soft"
            onClick={pressed(() => (allowed ? answer(false) : props.notNow()))}
          >
            {allowed ? "Don’t send it" : "Not now"}
          </Button>
          <Button size="sm" variant="soft" onClick={pressed(agree)}>
            {allowed ? "Send it" : "Allow"}
          </Button>
        </>
      }
    >
      <div
        key={allowed ? "question" : "check"}
        ref={question}
        tabIndex={-1}
        className="grid gap-3 text-sm leading-6 outline-none"
      >
        {allowed ? (
          <p>
            Your AI provider then gets your own words as text in every call, so
            answers fit what you already said. Until now:{" "}
            {sentUntilNow(earlier)}.
          </p>
        ) : (
          <p>
            When it isn’t clear whether they asked something, your AI provider
            gets those sentences and decides. That goes for every call, except
            in On demand mode. Until now it was off for you.
          </p>
        )}
        <p className="text-xs text-foreground-soft">
          Not sure? Close this. Nothing changes, and Nestor asks next time.
        </p>
      </div>
    </Dialog>
  );
}
