import {
  LIVE_STATE_LIMITS,
  type LiveAssistantEvent,
  type LiveAssistantState,
  type LiveChatKey,
  type LiveImageInput,
  type LiveSpeaker,
  type LiveTurn,
} from "@nestor/contracts";
import {
  asking,
  problemAfter,
  toProblem,
  withStatus,
  type CallProblem,
} from "./call-problem";
import { renameLines } from "./rename-lines";

/** What a window shows: main's state and what only this window keeps. */
export interface LiveViewState extends LiveAssistantState {
  readonly windowHidden?: boolean;
  readonly problem: CallProblem | null;
  /** The last picture added to this window's chat box; a new object each time. */
  readonly draftImage?: LiveImageInput;
  /** The last chat shortcut pressed for this window; a new object each time. */
  readonly chatKey?: { readonly key: LiveChatKey };
  readonly captionSpeaker?: string | null | undefined;
  readonly captions: Partial<Record<LiveSpeaker, string>>;
  /** Bumps when the list of past calls changed. */
  readonly historyVersion: number;
}

export function initialViewState(state: LiveAssistantState): LiveViewState {
  return { ...state, problem: null, captions: {}, historyVersion: 0 };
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
  "draft-image": (state, event) => ({ ...state, draftImage: event.image }),
  "chat-key": (state, { key }) => ({ ...state, chatKey: { key } }),
  layer: (state, event) => ({ ...state, layerHidden: event.hidden }),
  ending: (state, event) => ({ ...state, ending: event.ending }),
  "speech-model": (state, event) => ({
    ...state,
    speechDownload: event.download,
  }),
  access: (state, { access }) => ({ ...state, access }),
  popup: (state, { shown, pinned }) => ({
    ...state,
    popupShown: shown,
    pinned,
  }),
  toolbar: (state, event) => ({ ...state, toolbar: event.layout }),
  "current-question": (state, { question }) => asking(state, question),
  draft: (state, event) =>
    inCall(state, event.draft.sessionId)
      ? { ...state, draft: event.draft }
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
  caption: (state, event) => ({
    ...state,
    captionSpeaker:
      event.speaker === "me"
        ? state.captionSpeaker
        : event.text
          ? draftSpeaker(state, state.meeting)
          : undefined,
    captions: { ...state.captions, [event.speaker]: event.text },
  }),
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
          draft: null,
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
          problem: problemAfter(state, { turnId: event.turn.id }),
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
