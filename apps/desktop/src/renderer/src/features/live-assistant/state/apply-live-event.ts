import {
  LIVE_STATE_LIMITS,
  type LiveAssistantEvent,
  type LiveAssistantState,
  type LiveSpeaker,
  type LiveTurn,
  type LiveChatEvent,
  type LiveChatState,
  type LiveAssistantStatus,
  type LiveCurrentQuestion,
  type LiveSightProblem,
} from "@nestor/contracts";
import { isKeyFailure } from "@nestor/live-assistant";
import { renameLines } from "./rename-lines";

/** What a window shows: main's state and what only this window keeps. */
export interface LiveViewState extends LiveAssistantState, ChatState {
  readonly windowHidden?: boolean;
  readonly problem: CallProblem | null;
  readonly captionSpeaker?: string | null | undefined;
  readonly captions: Partial<Record<LiveSpeaker, string>>;
  /** Bumps when the list of past calls changed. */
  readonly historyVersion: number;
}

export function initialViewState(state: LiveAssistantState): LiveViewState {
  const view = { ...state, ...emptyChat };
  return { ...view, problem: null, captions: {}, historyVersion: 0 };
}

const keepLast = <T>(items: readonly T[], limit: number) =>
  items.length > limit ? items.slice(items.length - limit) : items;

function upsertTurn(
  turns: readonly LiveTurn[],
  turn: LiveTurn,
): readonly LiveTurn[] {
  const index = turns.findIndex((entry) => entry.id === turn.id);
  if (index < 0) return keepLast([...turns, turn], LIVE_STATE_LIMITS.turns);
  return turns.map((entry, at) => (at === index ? turn : entry));
}

function appendDelta(
  turns: readonly LiveTurn[],
  turnId: string,
  text: string,
): readonly LiveTurn[] {
  return turns.map((turn) =>
    turn.id === turnId
      ? { ...turn, answer: turn.answer + text, quiet: false }
      : turn,
  );
}

type Handlers = {
  readonly [K in LiveAssistantEvent["type"]]: (
    state: LiveViewState,
    event: Extract<LiveAssistantEvent, { type: K }>,
  ) => LiveViewState;
};

const inCall = (state: LiveViewState, sessionId: string) =>
  sessionId === state.session?.id;

const unavailable = (meeting: NonNullable<LiveViewState["meeting"]>) =>
  meeting.blocked || meeting.mixed;

// Silence often precedes the final caption. A conflicting name or overlap
// invalidates attribution for this draft, without changing the saved line.
function draftSpeaker(state: LiveViewState, meeting: LiveViewState["meeting"]) {
  if (
    !meeting ||
    unavailable(meeting) ||
    state.meeting?.title !== meeting.title
  )
    return null;
  const prior = state.captionSpeaker;
  if (prior === null || (prior && meeting.speaker && prior !== meeting.speaker))
    return null;
  return prior ?? (meeting.speaker || undefined);
}

export const captionSpeaker = (view: LiveViewState) =>
  view.captions.them ? view.captionSpeaker : view.meeting?.speaker;

type Command =
  | Extract<LiveChatEvent, { type: "chat-key" }>
  | Extract<LiveAssistantEvent, { type: "draft-image" }>;

interface ChatState {
  readonly typing: LiveChatState["typing"];
  /** Kept in order until the chat has acted on each one. */
  readonly chat: readonly Command[];
}

const emptyChat: ChatState = { typing: undefined, chat: [] };

function enqueue(state: LiveViewState, event: Command) {
  return { ...state, chat: [...state.chat, event] };
}

const chatHandlers = {
  "draft-image": enqueue,
  "chat-key": enqueue,
  typing: (state: LiveViewState, typing: NonNullable<ChatState["typing"]>) => ({
    ...state,
    typing,
  }),
};

const HANDLERS: Handlers = {
  checklists: (state, event) =>
    inCall(state, event.sessionId)
      ? { ...state, checklists: event.checklists }
      : state,
  "meeting-options": (state, event) => ({
    ...state,
    meetingOptions: event.options,
  }),
  meeting: (state, { meeting }) => ({
    ...state,
    meeting,
    problem: problemAfter(state, { meeting }),
    captionSpeaker: state.captions.them
      ? draftSpeaker(state, meeting)
      : undefined,
  }),
  "answer-context": (state, { context }) =>
    inCall(state, context.sessionId)
      ? { ...state, answerContext: context }
      : state,
  "window-visibility": (state, event) => ({
    ...state,
    windowHidden: event.hidden,
  }),
  problem: (state, event) => ({ ...state, problem: toProblem(event) }),
  ...chatHandlers,
  "mac-icons": (state, { icons }) => ({ ...state, macIcons: icons }),
  layer: (state, { hidden }) => inView(state, { layerHidden: hidden }, !hidden),
  ending: (state, event) => ({ ...state, ending: event.ending }),
  "quit-asked": (state, { asked }) => ({ ...state, quitAsked: asked }),
  "speech-model": (state, event) => ({
    ...state,
    speechDownload: event.download,
  }),
  access: (state, { access }) => ({
    ...state,
    access,
    // A manual screenshot is never retried without another press.
    problem:
      state.problem?.fix === "allow-access" &&
      access.screenRecording === "granted" &&
      state.access?.screenRecording !== "granted"
        ? null
        : state.problem,
  }),
  popup: (state, { shown, pinned }) =>
    inView(state, { popupShown: shown, pinned }, shown),
  toolbar: (state, event) => ({ ...state, toolbar: event.layout }),
  "current-question": (state, { question }) => asking(state, question),
  voice: (state, { sessionId, voice }) =>
    inCall(state, sessionId) ? { ...state, voice } : state,
  draft: (state, event) =>
    inCall(state, event.draft.sessionId)
      ? { ...state, draft: event.draft }
      : state,
  "draft-attachments": (state, { attachments }) =>
    inCall(state, attachments.sessionId)
      ? { ...state, draftAttachments: attachments }
      : state,
  "prep-text": (state, { surface, answer }) => {
    const brief = state[surface];
    if (!brief?.pendingChat) return state;
    return {
      ...state,
      [surface]: { ...brief, pendingChat: { ...brief.pendingChat, answer } },
    };
  },
  browsing: (state, event) => ({ ...state, browsing: event.brief }),
  brief: (state, event) => ({ ...state, brief: event.brief }),
  caption: (state, { speaker, text }) => {
    const name =
      speaker === "me"
        ? state.captionSpeaker
        : text
          ? draftSpeaker(state, state.meeting)
          : undefined;
    if (state.captions[speaker] === text && state.captionSpeaker === name)
      return state;
    return {
      ...state,
      captionSpeaker: name,
      captions: { ...state.captions, [speaker]: text },
    };
  },
  settings: (state, { settings }) => ({
    ...state,
    settings,
    captionSpeaker:
      settings.questions.speakerNames || !state.captions.them
        ? state.captionSpeaker
        : null,
  }),
  status: (state, event) => withStatus(state, event.status),
  session: (state, event) =>
    event.session !== null && inCall(state, event.session.id)
      ? {
          ...state,
          session: event.session,
          captions: {},
          captionSpeaker: undefined,
        }
      : {
          ...state,
          session: event.session,
          checklists: {},
          problem: null,
          meeting: null,
          answerContext: null,
          voice: null,
          draft: null,
          draftAttachments: null,
          ...emptyChat,
          currentQuestion: null,
          coming: [],
          lines: [],
          turns: [],
          suggestions: [],
          captions: {},
          captionSpeaker: undefined,
        },
  "speaker-edit": (state, { edit }) =>
    inCall(state, edit.sessionId)
      ? {
          ...state,
          lines: renameLines(state.lines, edit.lineId, edit.name),
        }
      : state,
  line: (state, event) =>
    inCall(state, event.line.sessionId)
      ? {
          ...state,
          lines: keepLast(
            [...state.lines, event.line],
            LIVE_STATE_LIMITS.lines,
          ),
        }
      : state,
  turn: (state, event) =>
    inCall(state, event.turn.sessionId)
      ? {
          ...state,
          turns: upsertTurn(state.turns, event.turn),
          // A text answer can arrive while someone reads a screenshot error.
          problem:
            event.turn.attachments.length &&
            event.turn.status === "done" &&
            state.problem?.question !== undefined
              ? null
              : state.problem,
        }
      : state,
  "turn-delta": (state, event) => ({
    ...state,
    turns: appendDelta(state.turns, event.turnId, event.text),
  }),
  sound: (state, event) => ({ ...state, sound: event.sound }),
  suggestions: (state, { suggestions, question, coming }) => ({
    ...asking(state, question),
    suggestions,
    coming,
  }),
  history: (state) => ({ ...state, historyVersion: state.historyVersion + 1 }),
};

/** Applies one event from main; pure, so every window derives the same view. */
export function applyLiveEvent(
  state: LiveViewState,
  event: LiveAssistantEvent,
): LiveViewState {
  const handle = HANDLERS[event.type] as (
    state: LiveViewState,
    event: LiveAssistantEvent,
  ) => LiveViewState;
  return handle(state, event);
}

/** What didn’t work in the call. A failed picture has its question, to send again. */
type CallProblem = LiveSightProblem & {
  question?: string;
  untilHeard?: boolean;
  untilShown?: boolean;
};

function toProblem({
  message,
  question,
  fix,
  untilHeard,
  untilShown,
}: Extract<LiveAssistantEvent, { type: "problem" }>): CallProblem | null {
  if (!message) return null;
  return {
    message,
    ...(question === undefined ? {} : { question }),
    ...(fix ? { fix } : {}),
    ...(untilHeard ? { untilHeard } : {}),
    ...(untilShown ? { untilShown } : {}),
  };
}

const inSight = (meeting: LiveViewState["meeting"]) =>
  !!meeting && !meeting.blocked && !meeting.checking;

/** Nothing was heard to answer, until they say something. */
const asking = (
  state: LiveViewState,
  question: LiveCurrentQuestion | null,
): LiveViewState => ({
  ...state,
  currentQuestion: question,
  problem: question && state.problem?.untilHeard ? null : state.problem,
});

/** What asked to show Nestor or its popup is over once it shows. */
const inView = (
  state: LiveViewState,
  change: Pick<LiveViewState, "layerHidden" | "popupShown" | "pinned">,
  shown: boolean,
): LiveViewState => ({
  ...state,
  ...change,
  problem: shown && state.problem?.untilShown ? null : state.problem,
});

/** What failed for want of a key is over once another key or company answers. */
function withStatus(
  state: LiveViewState,
  status: LiveAssistantStatus,
): LiveViewState {
  const other = status.aiChangedAt !== state.status.aiChangedAt;
  const over = other && isKeyFailure(state.problem?.message);
  return { ...state, status, problem: over ? null : state.problem };
}

/** Reconnecting resolves a meeting failure, not a separate screenshot failure. */
function problemAfter(
  { problem, meeting }: LiveViewState,
  next: Pick<LiveViewState, "meeting">,
) {
  const reconnect =
    problem?.fix === "reconnect" || problem?.fix === "choose-source";
  return reconnect && inSight(next.meeting) && !inSight(meeting)
    ? null
    : problem;
}
