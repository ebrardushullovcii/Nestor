import { MeetingMessages } from "./meeting-messages";
import { shortcutHint } from "../settings/shortcut-labels";
import {
  AttachedImages,
  AttachImageButton,
  useImages,
} from "./image-attachments";
import { useAnswerDraft } from "./use-answer-draft";
import { SendNote } from "./chat-parts";
import { ModelSwitch } from "./model-switch";
import { SendHorizontal } from "lucide-react";
import {
  useState,
  type ClipboardEvent,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import { Button } from "@renderer/components/ui/button";
import { Textarea } from "@renderer/components/ui/textarea";
import { cn } from "@renderer/lib/utils";
import {
  CALL_COMPOSER,
  COMPOSER_FIELD,
  COMPOSER_SEND,
} from "../shell/call-styles";

/** Type a question, attach or paste images, or answer from a screenshot. */
function useQuestion() {
  const { question, setQuestion, failed } = useAnswerDraft();
  const { images, setImages, attach: readImages, reading } = useImages();
  const [error, setError] = useState<string | null>(null);
  const empty = reading || (!question.trim() && images.length === 0);

  const run = (action: () => Promise<void>) => {
    setError(null);
    action().catch((reason: unknown) =>
      setError(reason instanceof Error ? reason.message : String(reason)),
    );
  };
  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    if (empty) return;
    const input = { question, images: images.map((image) => image.input) };
    setQuestion("");
    setImages([]);
    run(() => window.nestor.liveAssistant.ask(input));
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey) submit(event);
  };
  const attach = (files: File[]) => run(() => readImages(files));
  const onPaste = (event: ClipboardEvent) => {
    if (event.clipboardData.files.length)
      attach([...event.clipboardData.files]);
  };
  return {
    images,
    setImages,
    attach,
    question,
    setQuestion,
    error: error ?? (failed ? "Draft could not sync. Edit to retry." : null),
    empty,
    run,
    submit,
    onKeyDown,
    onPaste,
  };
}

export function AskBox(props: { disabled: boolean; compact?: boolean }) {
  const draft = useQuestion();
  const { images, error, empty, submit } = draft;
  const attachments = (
    <AttachedImages
      images={images}
      onRemove={(index) =>
        draft.setImages(images.filter((_, at) => at !== index))
      }
    />
  );
  return (
    <form
      className="grid min-w-0 shrink-0 gap-1.5 [overflow-wrap:anywhere] popup-short:gap-0.5"
      onSubmit={submit}
      aria-label="Ask"
    >
      {!props.disabled && (
        <MeetingMessages draft={draft.question} edit={draft.setQuestion} />
      )}
      {attachments}
      {error ? (
        <p
          role="alert"
          className="max-h-12 overflow-y-auto text-xs text-destructive"
        >
          {error}
        </p>
      ) : null}
      <div className={CALL_COMPOSER}>
        <AttachImageButton disabled={props.disabled} onFiles={draft.attach} />
        <Textarea
          aria-label="Question"
          title={shortcutHint("New line", "Shift+Enter")}
          maxLength={16000}
          rows={1}
          className={cn(
            COMPOSER_FIELD,
            "max-h-[min(8rem,22dvh)] min-h-8 field-sizing-content popup-short:max-h-11",
          )}
          disabled={props.disabled}
          onChange={(event) => draft.setQuestion(event.target.value)}
          onKeyDown={draft.onKeyDown}
          onPaste={draft.onPaste}
          placeholder={
            props.compact ? "Ask or paste an image" : "Ask a question"
          }
          value={draft.question}
        />
        <Button
          type="submit"
          size="icon-sm"
          aria-label="Ask"
          className={COMPOSER_SEND}
          title={shortcutHint("Send question", "Enter")}
          disabled={props.disabled || empty}
        >
          <SendHorizontal />
        </Button>
      </div>
      <div className="flex min-w-0 items-center gap-1">
        <ModelSwitch />
        <SendNote />
      </div>
    </form>
  );
}
