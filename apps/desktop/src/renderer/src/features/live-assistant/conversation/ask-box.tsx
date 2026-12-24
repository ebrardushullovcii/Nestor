import { AttachedSummary } from "./attached-summary";
import { MeetingMessages } from "./meeting-messages";
import {
  AttachedImages,
  AttachImageButton,
  useImages,
} from "./image-attachments";
import { useAnswerDraft } from "./use-answer-draft";
import { AnswerContext } from "./answer-context";
import { canAnswer } from "../settings/answer-route";
import { useLiveValue } from "../state/live-store";
import { SendButton } from "./send-button";
import { isAnswering, stopsAbove } from "./shown-turns";
import { ModelSwitch } from "../models/model-switch";
import {
  useEffect,
  useRef,
  type ClipboardEvent,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupTextarea,
} from "@renderer/components/ui/input-group";
import { failureText, useFailure } from "../shell/attempt";

/** Type a question, attach or paste images, or answer from a screenshot. */
function useQuestion() {
  const { question, setQuestion, failed } = useAnswerDraft();
  const { images, setImages, attach: readImages, add, reading } = useImages();
  const field = useRef<HTMLTextAreaElement>(null);
  const shot = useLiveValue((view) => view.draftImage);
  const last = useRef(shot);
  useEffect(() => {
    if (!shot || last.current === shot) return;
    last.current = shot;
    add(shot);
    // The next thing to do is type about it.
    field.current?.focus();
  }, [shot, add]);
  const { failure, setFailure } = useFailure();
  const empty = reading || (!question.trim() && images.length === 0);
  // What is missing stands above the answers; the words stay until it is there.
  const ready = useLiveValue(canAnswer);

  const run = (action: () => Promise<void>) => {
    setFailure("");
    action().catch((reason: unknown) => setFailure(failureText(reason)));
  };
  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    if (empty || !ready) return;
    const input = { question, images: images.map((image) => image.input) };
    setQuestion("");
    setImages([]);
    run(async () => {
      try {
        await window.nestor.liveAssistant.ask(input);
      } catch (reason) {
        // It was never asked, so it goes back, before anything typed since.
        const since = field.current?.value.trim();
        setQuestion(since ? question + "\n" + since : question);
        setImages((added) => [...images, ...added]);
        throw reason;
      }
    });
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
    field,
    images,
    setImages,
    attach,
    question,
    setQuestion,
    error: failure || (failed ? "Draft could not sync. Edit to retry." : null),
    typed: reading || !!question.trim() || images.length > 0,
    blocked: empty || !ready,
    run,
    submit,
    onKeyDown,
    onPaste,
  };
}

/** As high as one line of the field, whatever the text size, so its buttons are level with the words. */
const ONE_LINE = "min-h-[calc(2rem*var(--reading-size,1))]";

export function AskBox() {
  const draft = useQuestion();
  const { images, error, blocked, submit } = draft;
  const answering = useLiveValue(isAnswering);
  const above = !!useLiveValue(stopsAbove);
  const stop = answering
    ? () => draft.run(() => window.nestor.liveAssistant.stopAnswers())
    : undefined;
  const remove = (index: number) =>
    draft.setImages(images.filter((_, at) => at !== index));
  return (
    <form
      className="grid min-w-0 shrink-0 gap-1.5 [overflow-wrap:anywhere] popup-short:gap-0.5"
      onSubmit={submit}
      aria-label="Ask"
    >
      <MeetingMessages draft={draft.question} edit={draft.setQuestion} />
      <AttachedImages images={images} onRemove={remove} />
      {error ? (
        <p
          role="alert"
          className="max-h-12 overflow-y-auto text-xs text-destructive"
        >
          {error}
        </p>
      ) : null}
      <InputGroup size="composer">
        <InputGroupAddon className={ONE_LINE}>
          <AttachImageButton onFiles={draft.attach} />
        </InputGroupAddon>
        <InputGroupTextarea
          ref={draft.field}
          aria-label="Question"
          maxLength={16000}
          rows={1}
          // As near to the button before it as a word to its icon, at every text size.
          className="reading-text placeholder:truncate ml-[-0.25rem] self-center pl-0! max-h-[min(8rem,22dvh)] min-h-8 field-sizing-content popup-tight:max-h-18 popup-short:max-h-13!"
          onChange={(event) => draft.setQuestion(event.target.value)}
          onKeyDown={draft.onKeyDown}
          onPaste={draft.onPaste}
          placeholder={
            images.length ? "Ask about the picture" : "Ask a question"
          }
          value={draft.question}
        />
        <InputGroupAddon align="inline-end" className={ONE_LINE}>
          <SendButton
            stop={stop}
            above={above}
            typed={draft.typed}
            disabled={blocked}
          />
        </InputGroupAddon>
      </InputGroup>
      <div className="@container flex min-w-0 items-center gap-1">
        <AttachedSummary images={images} onRemove={remove} />
        <ModelSwitch />
        <AnswerContext />
      </div>
    </form>
  );
}
