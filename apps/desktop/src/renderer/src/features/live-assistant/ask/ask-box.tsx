import { Button } from "@renderer/components/ui/button";
import { pressed } from "../shared/pressed";
import { standsAlone, useCardWords } from "../questions/current-question";
import { LIVE_QUESTION_LIMIT, type LiveSuggestion } from "@nestor/contracts";
import {
  useRef,
  type ClipboardEvent,
  type FormEvent,
  type KeyboardEvent,
  type RefObject,
  useLayoutEffect,
  useState,
} from "react";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupTextarea,
} from "@renderer/components/ui/input-group";
import {
  AttachedSummary,
  AttachButton,
  AttachedRow,
  isFile,
  isImage,
  useAttachments,
  type Attached,
  useFileDrop,
} from "./attachments";
import { MeetingMessages } from "./meeting-messages";
import { AnswerContext } from "./answer-context";
import { useOpenSettings } from "../shared/open-settings";
import { TextLink } from "@renderer/components/ui/text-link";
import { canAnswer } from "../models/answer-route";
import { useChatCommand, useLiveValue } from "../state/live-store";
import { VoiceAttachment, VoiceButton } from "./voice-controls";
import { SendButton } from "./send-button";
import { SkippedQuestion } from "../questions/unanswered-questions";
import { isAnswering, stopsAbove } from "../chat/shown-turns";
import { ModelSwitch } from "../models/model-switch";
import { failureText, useFailure } from "../shared/attempt";
import { useChatKey } from "./chat-keys";

/** Copied text can bring a picture of itself, from Word or Excel. The words are meant then. */
const isText = ({ types }: DataTransfer) =>
  types.includes("text/html") && types.includes("text/plain");

function useDraftState(
  question: string,
  attached: readonly Attached[],
  reading: boolean,
) {
  const voice = useLiveValue((v) => v.voice?.draft);
  const recording = voice?.recordingSince !== undefined;
  const empty =
    recording ||
    reading ||
    (!voice && !question.trim() && attached.length === 0);
  return {
    voice,
    recording,
    empty,
    nothing: empty && !reading && !recording,
    typed: !!voice || reading || !!question.trim() || attached.length > 0,
  };
}

function useQuestionField(
  question: string,
  add: ReturnType<typeof useAttachments>["add"],
) {
  const field = useRef<HTMLTextAreaElement>(null);
  // Not the textarea's `value`: React then writes to it after each letter, and
  // undo takes back letters one by one.
  useLayoutEffect(() => {
    const box = field.current;
    if (box && box.value !== question) box.value = question;
  }, [question]);
  const hidden = useLiveValue((view) => view.layerHidden || view.windowHidden);
  useChatCommand("draft-image", ({ image }) => {
    add(image);
    if (!hidden && document.hasFocus()) field.current?.focus();
  });
  return field;
}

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
  const field = useQuestionField(question, add);
  const { failure, setFailure } = useFailure();
  const { voice, recording, empty, nothing, typed } = useDraftState(
    question,
    attached,
    reading,
  );
  // What is missing stands above the answers; the words stay until it is there.
  const ready = useLiveValue((view) => canAnswer(view, attached.some(isImage)));

  const run = (action: () => Promise<unknown>) => {
    setFailure("");
    action().catch((reason: unknown) => setFailure(failureText(reason)));
  };
  /** `added`: words from a shortcut, after what is in the box. */
  const submit = (event?: FormEvent, added = "") => {
    event?.preventDefault();
    const asked = withAdded(question, added);
    if (recording || (!voice && !asked.trim() && attached.length === 0)) return;
    // What can't go yet stays, as typed words do.
    if (reading || !ready || asked.length > LIVE_QUESTION_LIMIT)
      return setQuestion(asked);
    const input = {
      question: asked,
      ...(voice ? { voiceId: voice.id } : {}),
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
  useSendKey(submit, run, { ready, nothing });
  const typing = useTyping(field);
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
    typed,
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
  return attached.length === 1 && attached.every(isFile)
    ? "Ask about the file"
    : "Enter to send";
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

function PictureModelNotice() {
  const openSettings = useOpenSettings();
  const needsVision = useLiveValue(
    (view) =>
      !canAnswer(view, true) &&
      (canAnswer(view) || !!view.status.overrides?.vision),
  );
  if (!needsVision) return null;
  return (
    <p role="status" className="text-xs text-foreground-soft">
      Picture attached.{" "}
      <TextLink onClick={() => openSettings("model")}>
        Choose a screenshot model
      </TextLink>{" "}
      to send it.
    </p>
  );
}

type Draft = ReturnType<typeof useQuestion>;
type DraftProps = { card: LiveSuggestion | undefined; draft: Draft };

/** A staged picture never leaves the draft on an ordinary Answer press. */
function PictureAnswer({
  card,
  draft,
}: {
  card: LiveSuggestion;
  draft: Draft;
}) {
  const { words } = useCardWords(card);
  const newer = useLiveValue(standsAlone);
  const [picture] = draft.attached;
  if (newer || !picture || !isImage(picture)) return null;
  const send = () => {
    draft.setAttached((all) => all.filter((one) => one.id !== picture.id));
    draft.run(async () => {
      try {
        await window.nestor.liveAssistant.sendSuggestion({
          id: card.id,
          question: words.text,
          heard: words.text,
          image: picture.input,
        });
      } catch (reason) {
        draft.setAttached((added) => [picture, ...added]);
        throw reason;
      }
    });
  };
  return (
    <Button type="button" size="xs" variant="soft" onClick={pressed(send)}>
      Answer with picture
    </Button>
  );
}

function DraftAttachments({ card, draft }: DraftProps) {
  const { attached, setAttached } = draft;
  if (!attached.length) return null;
  const remove = (id: number) =>
    setAttached((all) => all.filter((one) => one.id !== id));
  const together =
    card &&
    !card.passed &&
    card.picture?.state !== "ready" &&
    card.picture?.state !== "taking" &&
    !draft.blocked &&
    !draft.question.trim() &&
    attached.length === 1;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <AttachedRow attached={attached} onRemove={remove} />
      <AttachedSummary attached={attached} onRemove={remove} />
      {together ? (
        <PictureAnswer key={card.id} card={card} draft={draft} />
      ) : null}
    </div>
  );
}

export function AskBox({ card }: Pick<DraftProps, "card">) {
  const draft = useQuestion();
  const { attached, blocked, submit } = draft;
  const excess = draft.question.length - LIVE_QUESTION_LIMIT;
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
  return (
    <form
      ref={form}
      className="grid min-w-0 shrink-0 gap-1.5 [overflow-wrap:anywhere] popup-short:gap-0.5"
      onSubmit={submit}
      aria-label="Ask"
    >
      <MeetingMessages draft={draft.question} edit={draft.setQuestion} />
      <VoiceAttachment />
      <DraftAttachments card={card} draft={draft} />
      <DraftError message={error} />
      {blocked && attached.some(isImage) ? <PictureModelNotice /> : null}
      <SkippedQuestion run={draft.run} />
      <TypingNote on={draft.typing} overLimit={!!limitError} />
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
          <VoiceButton />
        </InputGroupAddon>
        <InputGroupTextarea
          ref={draft.field}
          aria-label="Question"
          data-ask
          aria-invalid={!!limitError}
          rows={1}
          // As near to the button before it as a word to its icon, at every text size.
          className="reading-text placeholder:truncate ml-[-0.25rem] self-center pl-0! max-h-[min(8rem,22dvh)] min-h-8 field-sizing-content popup-tight:max-h-18 popup-short:max-h-[calc(2lh+0.75rem)]! popup-short:border-y-6! popup-short:border-transparent! popup-short:py-0!"
          onChange={(event) => draft.setQuestion(event.target.value)}
          onKeyDown={draft.onKeyDown}
          onPaste={draft.onPaste}
          placeholder={
            draft.reading ? "Reading the file…" : placeholder(attached)
          }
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
        <ModelSwitch picture={attached.some(isImage)} />
        <AnswerContext />
      </div>
    </form>
  );
}

const SEND = ["send"] as const;

/**
 * Typing to Nestor from the meeting: its keys are typed in this page, so the
 * cursor goes where it last was in the chat box, or after its words.
 */
function useTyping(field: RefObject<HTMLTextAreaElement | null>) {
  const typing = useLiveValue((view) => view.typing);
  useLayoutEffect(() => {
    const box = field.current;
    if (!typing?.on || !box) return;
    if (document.activeElement !== box) {
      box.setSelectionRange(box.value.length, box.value.length);
      box.focus();
    }
    void window.nestor.liveAssistant
      .setPopupView("typing")
      .catch(() => undefined);
  }, [field, typing]);
  return !!typing?.on;
}

/**
 * The send shortcut, from the meeting. With `nothing` to send, it answers what
 * was just said instead. A request that goes alone leaves what is in the box
 * there, unsent; it waits there too where nothing can answer.
 */
function useSendKey(
  submit: (event?: FormEvent, added?: string) => void,
  run: (action: () => Promise<unknown>) => void,
  { ready, nothing }: { ready: boolean | undefined; nothing: boolean },
) {
  useChatKey(SEND, ({ text, alone }) => {
    if (text && alone && ready)
      return run(() => window.nestor.liveAssistant.ask({ question: text }));
    if (text?.trim() || !nothing) return submit(undefined, text);
    run(() => window.nestor.liveAssistant.runAction("answer_now"));
  });
}

function TypingNote({ on, overLimit }: { on: boolean; overLimit: boolean }) {
  return on ? (
    <p role="status" className="text-xs text-foreground-soft">
      Typing to Nestor · {overLimit ? "" : "Enter sends · "}Esc stops
    </p>
  ) : null;
}

// Echoes from this window may trail the current keystroke by several frames.
function useAnswerDraft() {
  const sessionId = useLiveValue((view) => view.session?.id);
  const remote = useLiveValue((view) => view.draft);
  const [source] = useState(() => crypto.randomUUID());
  const sequence = useRef(0);
  const [question, show] = useState(remote?.text ?? "");
  const [failed, setFailed] = useState(false);
  useLayoutEffect(() => {
    if (remote?.sessionId !== sessionId || !remote) return;
    if (remote.source === source && remote.sequence < sequence.current) return;
    show(remote.text);
    setFailed(false);
  }, [remote, sessionId, source]);
  function setQuestion(text: string) {
    show(text);
    if (!sessionId) return;
    const next = ++sequence.current;
    // Keep the entire draft locally until it fits. Ignore older sync echoes.
    if (text.length > LIVE_QUESTION_LIMIT) return;
    void window.nestor.liveAssistant
      .updateDraft({ sessionId, text, source, sequence: next })
      .catch(() => {
        if (next === sequence.current) setFailed(true);
      });
  }
  return { question, setQuestion, failed };
}

/** The chat box with words added after it, on a line of their own. */
function withAdded(question: string, added = "") {
  if (!added.trim()) return question;
  return question.trim() ? question.trimEnd() + "\n" + added : added;
}
