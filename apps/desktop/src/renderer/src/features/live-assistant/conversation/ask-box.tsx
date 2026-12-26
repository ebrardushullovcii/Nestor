import { LIVE_QUESTION_LIMIT } from "@nestor/contracts";
import { AttachedSummary } from "./attached-summary";
import { MeetingMessages } from "./meeting-messages";
import {
  AttachButton,
  AttachedRow,
  isFile,
  isImage,
  useAttachments,
  type Attached,
} from "./attachments";
import { useFileDrop } from "./use-file-drop";
import { useAnswerDraft } from "./use-answer-draft";
import { AnswerContext } from "./answer-context";
import { canAnswer } from "../settings/answer-route";
import { useLiveValue } from "../state/live-store";
import { SendButton } from "./send-button";
import { SkippedQuestion } from "./skipped-question";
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
import { withAdded } from "./chat-keys";
import { shownQuestion, TypingNote, useSendKey, useTyped } from "./typed-words";

/** Copied text can bring a picture of itself, from Word or Excel. The words are meant then. */
const isText = ({ types }: DataTransfer) =>
  types.includes("text/html") && types.includes("text/plain");

/** Type a question, attach, paste or drop pictures and files, or answer from a screenshot. */
function useQuestion() {
  const { question, setQuestion, failed } = useAnswerDraft();
  const {
    attached,
    setAttached,
    attach: readFiles,
    add,
    reading,
  } = useAttachments();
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
  const empty = reading || (!question.trim() && attached.length === 0);
  // What is missing stands above the answers; the words stay until it is there.
  const ready = useLiveValue(canAnswer);

  const run = (action: () => Promise<unknown>) => {
    setFailure("");
    action().catch((reason: unknown) => setFailure(failureText(reason)));
  };
  /** `added`: words from a shortcut, after what is in the box. */
  const submit = (event?: FormEvent, added = "") => {
    event?.preventDefault();
    const asked = withAdded(question, added);
    if (!asked.trim() && attached.length === 0) return;
    // What can't go yet stays, as typed words do.
    if (reading || !ready || asked.length > LIVE_QUESTION_LIMIT)
      return setQuestion(asked);
    const input = {
      question: asked,
      images: attached.filter(isImage).map((one) => one.input),
      files: attached.filter(isFile).map((one) => one.read),
    };
    setQuestion("");
    setAttached([]);
    run(async () => {
      try {
        await window.nestor.liveAssistant.ask(input);
      } catch (reason) {
        // It was never asked, so it goes back, before anything typed since.
        const since = field.current?.value.trim();
        setQuestion(since ? asked + "\n" + since : asked);
        setAttached((added) => [...attached, ...added]);
        throw reason;
      }
    });
  };
  useSendKey(submit, empty && !reading ? run : undefined);
  const typing = useTyped(question, setQuestion);
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey) submit(event);
  };
  const attach = (files: File[]) => run(() => readFiles(files));
  const onPaste = (event: ClipboardEvent) => {
    const { clipboardData } = event;
    if (!clipboardData.files.length || isText(clipboardData)) return;
    // A copied file also brings its name as text.
    event.preventDefault();
    attach([...clipboardData.files]);
  };
  return {
    field,
    attached,
    setAttached,
    attach,
    question,
    setQuestion,
    typing,
    error: failure || (failed ? "Draft could not sync. Edit to retry." : null),
    reading,
    typed: reading || !!question.trim() || attached.length > 0,
    blocked: empty || !ready,
    run,
    submit,
    onKeyDown,
    onPaste,
  };
}

/** As high as one line of the field, whatever the text size, so its buttons are level with the words. */
const ONE_LINE = "min-h-[calc(2rem*var(--reading-size,1))]";

function placeholder(attached: readonly Attached[]) {
  if (!attached.length) return "Ask a question";
  if (attached.length > 1) return "Ask about these";
  return attached.every(isImage)
    ? "Ask about the picture"
    : "Ask about the file";
}

function DraftError({ message }: { message: string | null }) {
  return message ? (
    <p
      role="alert"
      className="max-h-12 overflow-y-auto text-xs text-destructive"
    >
      {message}
    </p>
  ) : null;
}

export function AskBox() {
  const draft = useQuestion();
  const { attached, blocked, submit } = draft;
  const shown = shownQuestion(draft);
  const excess = shown.length - LIVE_QUESTION_LIMIT;
  const limitError =
    excess > 0
      ? `Remove ${excess.toLocaleString()} ${excess === 1 ? "character" : "characters"} to send (limit ${LIVE_QUESTION_LIMIT.toLocaleString()}).`
      : null;
  const error = limitError || draft.error;
  const form = useRef<HTMLFormElement>(null);
  const over = useFileDrop(form, (files) => {
    draft.attach(files);
    // The next thing to do is type about it.
    draft.field.current?.focus();
  });
  const answering = useLiveValue(isAnswering);
  const above = !!useLiveValue(stopsAbove);
  const stop = answering
    ? () => draft.run(() => window.nestor.liveAssistant.stopAnswers())
    : undefined;
  const remove = (id: number) =>
    draft.setAttached((all) => all.filter((one) => one.id !== id));
  return (
    <form
      ref={form}
      className="grid min-w-0 shrink-0 gap-1.5 [overflow-wrap:anywhere] popup-short:gap-0.5"
      onSubmit={submit}
      aria-label="Ask"
    >
      <MeetingMessages draft={draft.question} edit={draft.setQuestion} />
      <AttachedRow attached={attached} onRemove={remove} />
      <DraftError message={error} />
      <SkippedQuestion run={draft.run} />
      <TypingNote on={!!draft.typing} overLimit={!!limitError} />
      <InputGroup size="composer" className="relative">
        {over ? (
          <div
            aria-hidden
            className="pointer-events-none absolute inset-0 z-10 grid place-items-center rounded-[inherit] bg-(--surface-panel) text-(length:--text-small) font-semibold text-primary outline-2 outline-offset-[-2px] outline-primary outline-dashed"
          >
            Drop to attach
          </div>
        ) : null}
        <InputGroupAddon className={ONE_LINE}>
          <AttachButton onFiles={draft.attach} />
        </InputGroupAddon>
        <InputGroupTextarea
          ref={draft.field}
          aria-label="Question"
          data-ask
          aria-invalid={!!limitError}
          rows={1}
          // As near to the button before it as a word to its icon, at every text size.
          className="reading-text placeholder:truncate ml-[-0.25rem] self-center pl-0! max-h-[min(8rem,22dvh)] min-h-8 field-sizing-content popup-tight:max-h-18 popup-short:max-h-13!"
          onChange={(event) => draft.setQuestion(event.target.value)}
          onKeyDown={draft.onKeyDown}
          onPaste={draft.onPaste}
          placeholder={
            draft.reading ? "Reading the file…" : placeholder(attached)
          }
          // The keys go to the words from the meeting until typing stops.
          readOnly={!!draft.typing}
          value={shown}
        />
        <InputGroupAddon align="inline-end" className={ONE_LINE}>
          <SendButton
            stop={stop}
            above={above}
            typed={draft.typed}
            disabled={blocked || !!limitError}
          />
        </InputGroupAddon>
      </InputGroup>
      {/* Its container is the whole column: were it this row, Chromium could leave the row empty when a card comes. */}
      <div className="group/row flex min-w-0 items-center gap-1">
        <AttachedSummary attached={attached} onRemove={remove} />
        <ModelSwitch />
        <AnswerContext />
      </div>
    </form>
  );
}
