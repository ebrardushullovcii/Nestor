import type { LiveSuggestion } from "@nestor/contracts";
import { SightFix } from "../meeting/sight-fix";
import type { useAttempt } from "../shell/attempt";
import { TurnImages } from "./turn-images";

const bridge = () => window.nestor.liveAssistant;

/** What goes with the question: its picture, or why there is none and one way to fix it. */
export function SuggestionPicture({
  suggestion,
  attempt,
}: {
  suggestion: LiveSuggestion;
  attempt: ReturnType<typeof useAttempt>["attempt"];
}) {
  const { id, picture } = suggestion;
  if (!picture) return null;
  if (picture.state === "taking")
    return (
      <p role="status" className="flex min-h-11 items-center text-xs">
        Taking a picture of the meeting…
      </p>
    );
  if (picture.state === "ready")
    return (
      <TurnImages
        brief
        id={picture.id}
        label="From the meeting screen"
        align="start"
        remove={() =>
          void attempt(() =>
            bridge().suggestionPicture({ id, action: "remove" }),
          )
        }
      />
    );
  return (
    <SightFix
      brief
      problem={picture}
      wholeTab={() => bridge().suggestionPicture({ id, action: "whole-tab" })}
      fixed={() =>
        void attempt(() => bridge().suggestionPicture({ id, action: "retry" }))
      }
    />
  );
}
