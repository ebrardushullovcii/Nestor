import { ArrowUp, SendHorizontal, Square } from "lucide-react";
import { useEffect, useRef } from "react";
import { InputGroupButton } from "@renderer/components/ui/input-group";
import { closesSomething, HintTip } from "@renderer/components/ui/tooltip";
import { shortcutHint } from "../shared/shortcut-labels";
import { pressed } from "../shared/pressed";

/** Escape stops the answer when nothing else in the window has a use for it. */
function useStopKey(stop: (() => void) | undefined) {
  const latest = useRef(stop);
  latest.current = stop;
  useEffect(() => {
    const pressed = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      if (!closesSomething(event)) latest.current?.();
    };
    window.addEventListener("keydown", pressed);
    return () => window.removeEventListener("keydown", pressed);
  }, []);
}

const StopSign = (props: { above: boolean | undefined }) => (
  <>
    {props.above ? <ArrowUp /> : null}
    <Square className="fill-current" />
    <span className="in-[.call-popup]:hidden">Stop</span>
  </>
);

const SENDS = (
  <>
    <span className="block">{shortcutHint("Send", "Enter")}</span>
    <span className="block">{shortcutHint("New line", "Shift+Enter")}</span>
  </>
);

/** Send, and in its place Stop while an answer is written and nothing is typed. */
export function SendButton(props: {
  /** Given while there is an answer to stop. */
  stop: (() => void) | undefined;
  /** That is an older one, above the newest. */
  above?: boolean;
  /** Something is typed, so the button sends it. */
  typed: boolean;
  disabled: boolean;
}) {
  const { stop, typed } = props;
  useStopKey(stop);
  const stops = !!stop && !typed;
  const stopping = props.above ? "Stop the answer above" : "Stop";
  const idle = !stops && props.disabled;
  const look = idle ? "ghost" : "primary";
  const hint = stops ? shortcutHint(stopping, "Esc") : SENDS;
  return (
    <HintTip content={hint} side="top" align="end">
      <InputGroupButton
        type={stops ? "button" : "submit"}
        // Nothing to send yet: no colour beside the Answer above.
        variant={stops ? "soft" : look}
        size="sm"
        // The word only where there is room for it.
        className={
          stops
            ? "in-[.call-popup]:min-w-8 in-[.call-popup]:px-1!"
            : "w-8 px-0!"
        }
        aria-label={stops ? stopping : "Ask"}
        disabled={idle}
        onClick={stops ? pressed(stop) : undefined}
      >
        {stops ? <StopSign above={props.above} /> : <SendHorizontal />}
      </InputGroupButton>
    </HintTip>
  );
}
