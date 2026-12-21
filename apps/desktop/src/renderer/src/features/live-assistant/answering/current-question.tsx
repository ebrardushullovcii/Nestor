import { activeShortcut, shortcutHint } from "../settings/shortcut-labels";
import { useState } from "react";
import { CircleAlert, Sparkles } from "lucide-react";
import { Alert, AlertDescription } from "@renderer/components/ui/alert";
import { Button } from "@renderer/components/ui/button";
import { captionSpeaker } from "../state/apply-live-event";
import { useLiveValue } from "../state/live-store";

export function CurrentQuestion() {
  const speaker = useLiveValue(captionSpeaker);
  const shortcut = useLiveValue((view) => activeShortcut(view, "answer_now"));
  const text = useLiveValue((view) => {
    if (view.questionPreview !== undefined)
      return view.questionPreview || view.pendingQuestion;
    if (view.captions.them) return view.captions.them;
    const latest = view.lines.findLast((line) => line.speaker === "them")?.text;
    return latest === view.suggestions[0]?.text ? "" : latest;
  });
  const [failed, setFailed] = useState(false);
  const answer = () => {
    setFailed(false);
    void window.nestor.liveAssistant
      .runAction("answer_now")
      .catch(() => setFailed(true));
  };
  if (!text?.trim() && !failed) return null;
  return (
    <div className="grid shrink-0 gap-1.5 rounded-(--radius-panel) border border-(--surface-panel-border) bg-(--surface-panel-raised) p-2.5 text-sm popup-short:gap-0.5 popup-short:px-1.5 popup-short:py-1 popup-short:[&_p]:max-h-8 popup-short:[&_p]:leading-4">
      {text ? (
        <>
          <div className="flex items-center justify-between gap-1">
            <span className="text-xs font-medium text-primary">
              {speaker ?? "Interviewer"}
            </span>
            <Button
              size="xs"
              title={shortcutHint(
                "Answer what the interviewer has said so far",
                shortcut,
              )}
              onClick={answer}
            >
              <Sparkles />
              Answer now
            </Button>
          </div>
          <p
            className="max-h-16 overflow-auto [overflow-wrap:anywhere]"
            ref={(node) => {
              if (node) node.scrollTop = node.scrollHeight;
            }}
          >
            {text}
          </p>
        </>
      ) : null}
      {failed ? (
        <Alert variant="destructive" size="inline">
          <CircleAlert aria-hidden />
          <AlertDescription>
            Couldn’t answer.
            <Button
              type="button"
              variant="link"
              size="xs"
              onClick={() => setFailed(false)}
            >
              Dismiss
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}
    </div>
  );
}
