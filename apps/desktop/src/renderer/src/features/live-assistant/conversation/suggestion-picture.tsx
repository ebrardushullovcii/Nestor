import type { LiveSuggestion } from "@nestor/contracts";
import { cn } from "@renderer/lib/utils";
import { SightFix } from "../meeting/sight-fix";
import type { useAttempt } from "../shell/attempt";
import { TurnImages } from "./turn-images";

const bridge = () => window.nestor.liveAssistant;

/** What goes with the question: its picture, or why there is none and one way to fix it. */
function Shown({
  suggestion: { id, picture },
  attempt,
}: Parameters<typeof SuggestionPicture>[0]) {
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

/** On the row of its Answer button. In a question of one row only a sign says so. */
export function SuggestionPicture(props: {
  suggestion: LiveSuggestion;
  attempt: ReturnType<typeof useAttempt>["attempt"];
}) {
  const { picture } = props.suggestion;
  if (!picture) return null;
  return (
    <div
      data-wide
      className={cn(
        "min-w-0 text-left font-normal group-data-brief/heard:hidden",
        picture.state === "missing"
          ? "basis-full popup-tight:contents"
          : "flex-1 basis-40 popup-tight:basis-0",
      )}
    >
      <Shown {...props} />
    </div>
  );
}
