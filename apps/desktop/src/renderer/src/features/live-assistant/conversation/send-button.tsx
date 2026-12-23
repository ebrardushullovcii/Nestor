import { SendHorizontal, Square } from "lucide-react";
import { useEffect, useRef } from "react";
import { InputGroupButton } from "@renderer/components/ui/input-group";
import { closesSomething, HintTip } from "@renderer/components/ui/tooltip";
import { shortcutHint } from "../settings/shortcut-labels";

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

/** Send, and in its place Stop while an answer is written and nothing is typed. */
export function SendButton(props: {
  /** Given while there is an answer to stop. */
  stop: (() => void) | undefined;
  /** Something is typed, so the button sends it. */
  typed: boolean;
  disabled: boolean;
}) {
  const { stop, typed } = props;
  useStopKey(stop);
  const stops = !!stop && !typed;
  const hint = stops
    ? shortcutHint("Stop", "Esc")
    : [
        shortcutHint("Send", "Enter"),
        shortcutHint("New line", "Shift+Enter"),
      ].join(", ");
  return (
    <HintTip content={hint} side="top" align="end">
      <InputGroupButton
        type={stops ? "button" : "submit"}
        variant={stops ? "outline" : "primary"}
        size="sm"
        // The word only where there is room for it.
        className={
          stops ? "in-[.call-popup]:w-8 in-[.call-popup]:px-0!" : "w-8 px-0!"
        }
        aria-label={stops ? "Stop" : "Ask"}
        disabled={!stops && props.disabled}
        // The second click of a double click on Send is not meant for its answer.
        onClick={({ detail }) => {
          if (stops && detail < 2) stop();
        }}
      >
        {stops ? (
          <>
            <Square className="fill-current" />
            <span className="in-[.call-popup]:hidden">Stop</span>
          </>
        ) : (
          <SendHorizontal />
        )}
      </InputGroupButton>
    </HintTip>
  );
}
