import {
  AttachedImages,
  AttachImageButton,
  useImages,
} from "./image-attachments";
import { Camera, Send } from "lucide-react";
import {
  useState,
  type ClipboardEvent,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import { Button } from "@renderer/components/ui/button";
import { Textarea } from "@renderer/components/ui/textarea";

/** Type a question, attach or paste images, or answer from a screenshot. */
function useQuestion() {
  const [question, setQuestion] = useState("");
  const { images, setImages, attach } = useImages();
  const [error, setError] = useState<string | null>(null);
  const empty = !question.trim() && images.length === 0;

  const run = (action: () => Promise<void>) => {
    setError(null);
    action().catch((reason: unknown) =>
      setError(reason instanceof Error ? reason.message : String(reason)),
    );
  };
  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    if (empty) return;
    const input = { question, images };
    setQuestion("");
    setImages([]);
    run(() => window.nestor.liveAssistant.ask(input));
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey) submit(event);
  };
  const onPaste = (event: ClipboardEvent) =>
    void attach([...event.clipboardData.files]);
  return {
    images,
    setImages,
    attach,
    question,
    setQuestion,
    error,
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
  const attachButton = (
    <AttachImageButton
      disabled={props.disabled}
      onFiles={(files) => void draft.attach(files)}
    />
  );
  const field = (
    <Textarea
      aria-label="Question"
      rows={props.compact ? 1 : undefined}
      className={
        props.compact
          ? "min-h-9 max-h-20 min-w-0 flex-1 px-2 py-2 field-sizing-content"
          : "min-h-20"
      }
      disabled={props.disabled}
      onChange={(event) => draft.setQuestion(event.target.value)}
      onKeyDown={draft.onKeyDown}
      onPaste={draft.onPaste}
      placeholder={
        props.compact
          ? "Ask or paste an image"
          : "Ask anything, or paste an image"
      }
      value={draft.question}
    />
  );
  if (props.compact)
    return (
      <form className="grid shrink-0 gap-1" onSubmit={submit} aria-label="Ask">
        {attachments}
        {error ? (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        ) : null}
        <div className="flex items-end gap-1">
          {attachButton}
          {field}
          <Button
            type="submit"
            size="icon-sm"
            aria-label="Ask"
            disabled={props.disabled || empty}
          >
            <Send />
          </Button>
        </div>
      </form>
    );

  return (
    <form className="grid gap-2" onSubmit={submit} aria-label="Ask">
      {attachments}
      {field}
      <div className="flex items-center gap-1.5">
        {attachButton}
        <AskActions
          disabled={props.disabled}
          empty={empty}
          error={error}
          run={draft.run}
        />
      </div>
    </form>
  );
}

function AskActions({
  disabled,
  empty,
  error,
  run,
}: { disabled: boolean } & Pick<
  ReturnType<typeof useQuestion>,
  "empty" | "error" | "run"
>) {
  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label="Screenshot and answer"
        disabled={disabled}
        onClick={() =>
          run(() =>
            window.nestor.liveAssistant.runAction("screenshot_and_answer"),
          )
        }
      >
        <Camera />
      </Button>
      {error ? (
        <p
          role="alert"
          className="min-w-0 flex-1 truncate text-xs text-destructive"
        >
          {error}
        </p>
      ) : (
        <span className="flex-1" />
      )}
      <Button type="submit" size="sm" disabled={disabled || empty}>
        <Send /> Ask
      </Button>
    </>
  );
}
