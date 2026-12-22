import {
  LIVE_STATE_LIMITS,
  type LiveAssistantEvent,
  type LiveAssistantState,
  type LiveLaneState,
  type LiveSightProblem,
  type LiveImageInput,
  type LiveSpeaker,
  type LiveTurn,
} from "@nestor/contracts";
import { renameLines } from "./rename-lines";

/** Why a screenshot failed, with the question to send again. */
type ScreenshotProblem = LiveSightProblem & { question: string };

/** What a window shows: main's state plus each lane's latest report. */
export interface LiveViewState extends LiveAssistantState {
  readonly windowHidden?: boolean;
  readonly screenshotProblem?: ScreenshotProblem | null;
  /** The last picture added to this window's chat box; a new object each time. */
  readonly draftImage?: LiveImageInput;
  readonly captionSpeaker?: string | null | undefined;
  readonly captions: Partial<Record<LiveSpeaker, string>>;
  readonly lanes: Readonly<Partial<Record<LiveSpeaker, LiveLaneState>>>;
  /** Bumps when the list of past calls changed. */
  readonly historyVersion: number;
}

export function initialViewState(state: LiveAssistantState): LiveViewState {
  return { ...state, captions: {}, lanes: {}, historyVersion: 0 };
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
    turn.id === turnId ? { ...turn, answer: turn.answer + text } : turn,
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

function unavailable(meeting: NonNullable<LiveViewState["meeting"]>) {
  return meeting.blocked || meeting.mixed;
}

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
  "pending-question": (state, event) => ({
    ...state,
    pendingQuestion: event.text,
  }),
  "meeting-options": (state, event) => ({
    ...state,
    meetingOptions: event.options,
  }),
  meeting: (state, { meeting }) => ({
    ...state,
    meeting,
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
  "screenshot-error": (state, event) => ({
    ...state,
    screenshotProblem: event.message
      ? {
          message: event.message,
          question: event.question ?? "",
          ...(event.fix ? { fix: event.fix } : {}),
        }
      : null,
  }),
  "draft-image": (state, event) => ({ ...state, draftImage: event.image }),
  layer: (state, event) => ({ ...state, layerHidden: event.hidden }),
  toolbar: (state, event) => ({ ...state, toolbar: event.layout }),
  "question-preview": (state, event) => ({
    ...state,
    questionPreview: event.text,
  }),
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
  status: (state, event) => ({ ...state, status: event.status }),
  session: (state, event) =>
    event.session !== null && inCall(state, event.session.id)
      ? {
          ...state,
          session: event.session,
          captions: {},
          captionSpeaker: undefined,
          lanes: {},
        }
      : {
          ...state,
          session: event.session,
          checklists: {},
          screenshotProblem: null,
          meeting: null,
          answerContext: null,
          draft: null,
          questionPreview: "",
          pendingQuestion: "",
          lines: [],
          turns: [],
          suggestions: [],
          lanes: {},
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
      ? { ...state, turns: upsertTurn(state.turns, event.turn) }
      : state,
  "turn-delta": (state, event) => ({
    ...state,
    turns: appendDelta(state.turns, event.turnId, event.text),
  }),
  lane: (state, event) => ({
    ...state,
    lanes: { ...state.lanes, [event.lane.speaker]: event.lane },
  }),
  sound: (state, event) => ({ ...state, sound: event.sound }),
  suggestions: (state, event) => ({
    ...state,
    suggestions: event.suggestions,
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
