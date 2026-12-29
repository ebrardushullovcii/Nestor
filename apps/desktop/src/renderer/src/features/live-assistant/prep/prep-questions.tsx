import {
  type LiveInterviewBrief,
  type LivePrepare,
  type LiveSources,
  type LivePrepTurn,
  LIVE_TECHNICAL_INTERVIEWS,
} from "@nestor/contracts";
import {
  useEffect,
  useLayoutEffect,
  useState,
  type ReactNode,
  memo,
  useMemo,
  useRef,
  type RefObject,
} from "react";
import { DropdownMenu } from "radix-ui";
import { ChevronDown } from "lucide-react";
import { POPOVER_SURFACE_CLASS } from "@renderer/components/ui/popover";
import { TextLink } from "@renderer/components/ui/text-link";
import { useLiveValue } from "../state/live-store";
import { useOpenSettings } from "../shared/open-settings";
import { Button } from "@renderer/components/ui/button";
import { HintTip } from "@renderer/components/ui/tooltip";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@renderer/components/ui/input-group";
import { cn } from "@renderer/lib/utils";
import { SendButton } from "../ask/send-button";
import { AskAgain } from "../chat/answer-actions";
import {
  ANSWER_TEXT,
  ChatQuestion,
  ChatReply,
  ReplyFooter,
  Stopped,
  Writing,
} from "../chat/chat-message";
import { PinButton } from "../shared/pin-button";
import { DeleteButton } from "../shared/delete-button";

export interface PrepQuestionsProps {
  /** More ways to prepare, beside the suggestions. */
  tools: ReactNode;
  /** What this call may use, to switch on or off, and what is on now. */
  uses?: ReactNode;
  sources?: LiveSources | undefined;
  context: string;
  hasNotes: boolean;
  brief: LiveInterviewBrief;
  ready: boolean;
  run: (input: LivePrepare) => void;
}

/** What goes along with a question here, in one line. */
function received(
  jobId: number,
  sources: LiveSources | undefined,
  held: boolean,
) {
  if (sources && held)
    return "your notes and what this call was allowed to use";
  if (sources) return "your notes, recent prep messages and selected sources";
  return (jobId ? "the posting and " : "") + "your call details";
}

/**
 * "Clear chat" ends the line of what goes along, so it takes none of the chat's
 * room. Where that needs two lines, it ends the first, beside the heading.
 */
const USES_AND_CLEAR = cn(
  "flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5",
  "*:data-[slot=used-line]:contents [&_[data-slot=used-line]>span]:order-first [&>button]:ml-auto",
  "@max-[60rem]:[&>button]:-order-1 @max-[60rem]:[&_[role=group]]:basis-full",
);

function availablePrompts({
  brief,
  ready,
  context,
  hasNotes,
}: PrepQuestionsProps) {
  const asked = new Set(brief.chat?.map(({ question }) => question));
  if (brief.pendingChat) asked.add(brief.pendingChat.question);
  const suggestions = ready
    ? prepSuggestions(brief, context, hasNotes).filter(
        ({ question }) => !asked.has(question),
      )
    : [];
  return { hasChat: asked.size > 0, suggestions };
}

export function PrepQuestions(props: PrepQuestionsProps) {
  const { brief, ready, run, context, tools, sources } = props;
  const openSettings = useOpenSettings();
  const { interview } = brief;
  const local = useLiveValue(({ status }) => status.answer.local?.tool);
  const jobId = brief.facts.job.id;
  const ask = (question: string) =>
    run({ context, jobId, interview, action: "ask", question, sources });
  const stop = brief.pendingChat
    ? () => run({ jobId, interview, action: "stop" })
    : undefined;
  const { hasChat, suggestions } = availablePrompts(props);
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-2 text-(length:--text-small) leading-5">
      {brief.chat?.length ? (
        <div className="@container shrink-0">
          <div className={USES_AND_CLEAR}>
            {props.uses}
            <ClearChat brief={brief} run={run} />
          </div>
        </div>
      ) : (
        props.uses
      )}
      {hasChat ? <PrepChat brief={brief} ask={ask} /> : null}
      {/* Beside the box they fill, also once there is a conversation. */}
      <div className="mt-auto flex flex-wrap items-center gap-2 pb-1">
        {hasChat ? (
          <MorePrompts
            suggestions={suggestions}
            ask={ask}
            busy={!!brief.generating}
          />
        ) : (
          suggestions.map(({ label, question }) => (
            <HintTip key={label} content={label}>
              <Button
                type="button"
                size="sm"
                variant="soft"
                disabled={!!brief.generating}
                className="max-w-full [&>span]:min-w-0"
                onClick={() => ask(question)}
              >
                <span className="truncate">{label}</span>
              </Button>
            </HintTip>
          ))
        )}
        {tools}
      </div>
      {ready ? null : (
        <p className="text-(length:--text-small) text-foreground-soft">
          <TextLink onClick={() => openSettings("model")}>
            {local ? "Check your AI connection" : "Choose a model"}
          </TextLink>{" "}
          for prep chat.
        </p>
      )}
      <PrepAsk brief={brief} ready={ready} ask={ask} stop={stop} />
      {ready ? (
        <p className="text-(length:--text-small) text-foreground-soft">
          Saved here. Your AI receives{" "}
          {received(jobId, sources, sources === brief.sources)}.
        </p>
      ) : null}
      {brief.error ? (
        <p role="alert" className="text-destructive">
          {brief.error}
        </p>
      ) : null}
    </div>
  );
}

/** One line to ask about the role, in the call's question box. */
function PrepAsk(props: {
  brief: LiveInterviewBrief;
  ready: boolean;
  ask: (question: string) => void;
  stop: (() => void) | undefined;
}) {
  const { chat, generating, pendingChat, facts } = props.brief;
  const [question, setQuestion] = useState("");
  const response = chat?.at(-1);
  useEffect(() => {
    if (response)
      setQuestion((value) => (value.trim() === response.question ? "" : value));
  }, [response]);
  const about = facts.job.company || "this call";
  // The question stays in the box until its answer is there.
  const typed = !!question.trim() && question.trim() !== pendingChat?.question;
  const busy = !!generating && !pendingChat;
  const disabled = !props.ready || !typed || busy;
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (!disabled) props.ask(question);
      }}
    >
      <InputGroup size="composer">
        <InputGroupInput
          disabled={!props.ready}
          aria-label={"Ask about " + about}
          placeholder={"Ask about " + about}
          value={question}
          maxLength={2000}
          onChange={(event) => setQuestion(event.target.value)}
        />
        <InputGroupAddon align="inline-end">
          <SendButton stop={props.stop} typed={typed} disabled={disabled} />
        </InputGroupAddon>
      </InputGroup>
    </form>
  );
}

/** Questions and answers about the role, the newest in view. */
function PrepChat({
  brief,
  ask,
}: {
  brief: LiveInterviewBrief;
  ask: (question: string) => void;
}) {
  const { pendingChat } = brief;
  const next = pendingChat?.question;
  // One that was stopped and asked again has its place further down.
  const chat = useMemo(
    () =>
      brief.chat?.filter(
        ({ stopped, question }, at, all) =>
          !stopped ||
          (question !== next &&
            !all.slice(at + 1).some((later) => later.question === question)),
      ),
    [brief.chat, next],
  );
  const again = useRef(ask);
  again.current = ask;
  const log = useRef<HTMLDivElement>(null);
  // Follow a new question, then respect someone scrolling up while the
  // answer arrives, including the last update when it moves into history.
  const following = useRef(true);
  useLayoutEffect(() => {
    if (next) following.current = true;
  }, [next]);
  useLayoutEffect(() => {
    const pane = log.current;
    if (pane && following.current) pane.scrollTop = pane.scrollHeight;
  }, [chat?.length, pendingChat?.answer, next]);
  return (
    <div
      ref={log}
      role="log"
      aria-label="Prep chat"
      onScroll={({ currentTarget: pane }) => {
        following.current =
          pane.scrollHeight - pane.clientHeight - pane.scrollTop <= 2;
      }}
      // The text scrolls within this pane instead of sizing the whole card.
      className="-mr-2 grid min-h-40 min-w-0 flex-1 content-start gap-6 overflow-y-auto pt-1 [contain:size]"
    >
      {chat?.length ? <CompletedPrep chat={chat} ask={again} /> : null}
      {pendingChat ? (
        <div className="grid gap-2" aria-busy="true">
          <ChatQuestion text={pendingChat.question} />
          {pendingChat.answer ? (
            <div className="max-w-[75ch]">
              <ChatReply answer={pendingChat.answer} ending="writing">
                <Writing />
              </ChatReply>
            </div>
          ) : (
            <p className={ANSWER_TEXT}>Waiting for AI…</p>
          )}
        </div>
      ) : null}
    </div>
  );
}

// Avoid parsing every completed Markdown answer again on each streamed word.
const CompletedPrep = memo(function CompletedPrep({
  chat,
  ask,
}: {
  chat: LivePrepTurn[];
  ask: RefObject<(question: string) => void>;
}) {
  return chat.map(({ question, answer, stopped }, index) => (
    <div key={index} className="group/turn grid min-w-0 gap-2">
      <ChatQuestion text={question} />
      <div className="max-w-[75ch]">
        {answer ? (
          <ChatReply answer={answer} ending={stopped ? "cut" : undefined}>
            <ReplyFooter answer={answer}>
              <PinButton
                label="Pin prep answer"
                snapshot={() => ({ kind: "prep", title: question, answer })}
              />
            </ReplyFooter>
          </ChatReply>
        ) : null}
        {stopped ? (
          <div className="grid gap-1">
            <Stopped />
            <AskAgain retry={() => ask.current(question)} />
          </div>
        ) : null}
      </div>
    </div>
  ));
});

interface PrepSuggestion {
  label: string;
  question: string;
}

/** Once the chat starts, keep the composer and the conversation in view. */
function MorePrompts({
  suggestions,
  ask,
  busy,
}: {
  suggestions: PrepSuggestion[];
  ask: (question: string) => void;
  busy: boolean;
}) {
  if (!suggestions.length) return null;
  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger asChild>
        <Button type="button" size="sm" variant="soft" disabled={busy}>
          Prep ideas <ChevronDown />
        </Button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          aria-label="Prep ideas"
          align="start"
          side="top"
          sideOffset={6}
          collisionPadding={8}
          className={cn(
            POPOVER_SURFACE_CLASS,
            "static max-h-(--radix-dropdown-menu-content-available-height) p-1",
          )}
        >
          {suggestions.map(({ label, question }) => (
            <DropdownMenu.Item
              key={label}
              onSelect={() => ask(question)}
              className="flex min-h-8 cursor-pointer items-center rounded-(--radius-small) px-2 text-(length:--text-small) outline-none data-highlighted:bg-accent"
            >
              {label}
            </DropdownMenu.Item>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

/** First questions for what is known about the call. Nothing is asked until one is pressed. */
function prepSuggestions(
  { facts, interview }: LiveInterviewBrief,
  context: string,
  hasNotes: boolean,
): PrepSuggestion[] {
  const { company, id } = facts.job;
  const technical = LIVE_TECHNICAL_INTERVIEWS.includes(interview);
  const known = !!id || !!context.trim() || interview !== "general";
  const list: (PrepSuggestion | false)[] = [
    !known && {
      label: "Plan the call",
      question:
        "Help me plan this call. Ask me about the people and goal first, then suggest a short agenda.",
    },
    known && {
      label: id ? "Likely questions for this role" : "Likely questions",
      question: `Which ${technical ? "technical " : ""}questions are they most likely to ask me${id ? " for this role" : " in this call"}, and what should each answer include?`,
    },
    {
      label: "Questions to ask them",
      question: "What are the best questions for me to ask them, and why?",
    },
    !!company && {
      label: "About the company",
      question: `What should I know about ${company} before this call?`,
    },
    !id &&
      known && {
        label: "Plan my opening",
        question:
          "Using the call details, suggest a short opening and the first point to cover.",
      },
    hasNotes && {
      label: "Sum up my notes",
      question: "Sum up what I should remember from my notes for this call.",
    },
  ];
  return list.filter((item): item is PrepSuggestion => !!item);
}

function ClearChat({
  brief,
  run,
}: {
  brief: LiveInterviewBrief;
  run: (input: LivePrepare) => void;
}) {
  return (
    <DeleteButton
      disabled={!!brief.generating}
      title="Clear this prep chat?"
      description="This deletes these questions and answers. Your calls and notes stay."
      sure="Delete chat"
      act={() =>
        run({
          action: "clearChat",
          jobId: brief.facts.job.id,
          interview: brief.interview,
        })
      }
    >
      Clear chat
    </DeleteButton>
  );
}
