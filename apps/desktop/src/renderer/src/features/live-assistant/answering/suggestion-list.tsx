import { shortcutHint } from "../settings/shortcut-labels";
import type { LiveSuggestion } from "@nestor/contracts";
import { SuggestionButton } from "./suggestion-button";
import { SUGGESTION } from "../shell/call-styles";

const ACTIONS =
  "flex justify-end gap-1 popup-short:self-start popup-short:*:size-6.5";
import { Pencil, SendHorizontal, X } from "lucide-react";
import { useState, type KeyboardEvent } from "react";
import { Button } from "@renderer/components/ui/button";
import { Textarea } from "@renderer/components/ui/textarea";

const bridge = () => window.nestor.liveAssistant;
const quietly = (action: Promise<unknown>) =>
  void action.catch(() => undefined);

function EditSuggestion(props: {
  suggestion: LiveSuggestion;
  onDone: () => void;
}) {
  const [original] = useState(props.suggestion.text);
  const [draft, setDraft] = useState(props.suggestion.text);
  const [problem, setProblem] = useState("");
  const send = () => {
    if (!draft.trim()) return;
    setProblem("");
    void bridge()
      .sendSuggestion({ id: props.suggestion.id, question: draft })
      .then(props.onDone, () =>
        setProblem("Could not send. Your edit is saved here. Try again."),
      );
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      send();
    }
    if (event.key === "Escape") props.onDone();
  };
  return (
    <div className="grid gap-1.5">
      {original !== props.suggestion.text ? (
        <p className="text-xs text-muted-foreground">
          More context arrived. Your edit is preserved.{" "}
          <Button
            type="button"
            variant="link"
            size="xs"
            className="h-auto p-0 text-xs"
            onClick={() => setDraft(props.suggestion.text)}
          >
            Use latest wording
          </Button>
        </p>
      ) : null}
      {problem ? <p role="alert">{problem}</p> : null}
      <Textarea
        autoFocus
        aria-label="Edit suggestion"
        className="min-h-14 text-sm"
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={onKeyDown}
      />
      <div className="flex justify-end gap-1">
        <SuggestionButton
          label="Cancel edit"
          shortcut="Esc"
          icon={X}
          onClick={props.onDone}
        />
        <SuggestionButton
          label="Send edited"
          shortcut="Enter"
          primary
          icon={SendHorizontal}
          onClick={send}
          disabled={!draft.trim()}
        />
      </div>
    </div>
  );
}

type SuggestionKeys = {
  captureLabel?: string | undefined;
  sendShortcut?: string | null | undefined;
  dismissShortcut?: string | null | undefined;
};
function SuggestionItem({
  captureLabel,
  suggestion,
  sendShortcut,
  dismissShortcut,
}: { suggestion: LiveSuggestion } & SuggestionKeys) {
  const [editing, setEditing] = useState(false);
  return (
    <li className={SUGGESTION}>
      <div className="flex items-start justify-between gap-1">
        <span className="text-xs font-semibold text-primary">
          {suggestion.mixed
            ? "Multiple speakers · Check wording"
            : suggestion.update
              ? "Update answer"
              : suggestion.continued
                ? "Updated question"
                : suggestion.closing
                  ? "Questions to ask back"
                  : "Suggested question"}
          {suggestion.speakerName && (
            <span className="font-normal text-muted-foreground">
              {" "}
              · {suggestion.speakerName}
            </span>
          )}
        </span>
        <Button
          size="icon-xs"
          variant="ghost"
          className="-mt-1 -mr-1"
          aria-label="Dismiss suggestion"
          title={shortcutHint("Dismiss suggestion", dismissShortcut)}
          onClick={() => quietly(bridge().dismissSuggestion(suggestion.id))}
        >
          <X />
        </Button>
      </div>
      {suggestion.visual ? (
        <IncludeScreenshot
          captureLabel={captureLabel}
          suggestion={suggestion}
        />
      ) : null}
      {editing ? (
        <EditSuggestion
          suggestion={suggestion}
          onDone={() => setEditing(false)}
        />
      ) : (
        <>
          <p className="text-(length:--text-small) leading-5 [overflow-wrap:anywhere] popup-short:leading-4">
            {suggestion.text}
          </p>
          <div data-slot="suggestion-actions" className={ACTIONS}>
            <SuggestionButton
              label="Edit suggestion"
              icon={Pencil}
              onClick={() => setEditing(true)}
            />
            <SuggestionButton
              label="Send suggestion"
              shortcut={sendShortcut}
              primary
              icon={SendHorizontal}
              onClick={() =>
                quietly(
                  bridge().sendSuggestion({
                    id: suggestion.id,
                  }),
                )
              }
            />
          </div>
        </>
      )}
    </li>
  );
}
/** What they said, waiting for the person to send, edit or dismiss; newest first. */
export function SuggestionList(
  props: SuggestionKeys & {
    suggestions: readonly LiveSuggestion[];
  },
) {
  if (props.suggestions.length === 0) return null;
  return (
    <ul aria-label="Suggested questions" className="grid gap-1.5">
      {props.suggestions.map((suggestion, index) => (
        <SuggestionItem
          key={suggestion.id}
          captureLabel={props.captureLabel}
          suggestion={suggestion}
          sendShortcut={index === 0 ? props.sendShortcut : null}
          dismissShortcut={index === 0 ? props.dismissShortcut : null}
        />
      ))}
    </ul>
  );
}
function IncludeScreenshot({
  captureLabel,
  suggestion,
}: {
  captureLabel: string | undefined;
  suggestion: LiveSuggestion;
}) {
  return (
    <label
      className="flex min-w-0 items-center gap-1.5 py-1 text-xs text-muted-foreground"
      title={captureLabel}
    >
      <input
        type="checkbox"
        checked={!!suggestion.includeWindow}
        disabled={!captureLabel}
        onChange={(e) =>
          quietly(
            bridge().attachMeetingWindow({
              id: suggestion.id,
              include: e.target.checked,
            }),
          )
        }
      />
      <span className="truncate">
        {captureLabel ?? "Select a window or tab in Quick settings"}
      </span>
    </label>
  );
}
