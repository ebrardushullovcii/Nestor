import {
  LIVE_STATE_LIMITS,
  type LiveAssistantEvent,
  type LiveAssistantState,
  type LiveLaneState,
  type LiveSpeaker,
  type LiveTurn,
} from "@nestor/contracts";

/** What a window shows: main's state plus each lane's latest report. */
export interface LiveViewState extends LiveAssistantState {
  readonly windowHidden?: boolean;
  readonly screenshotError?: string | null;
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

const HANDLERS: Handlers = {
  "window-visibility": (state, event) => ({
    ...state,
    windowHidden: event.hidden,
  }),
  "screenshot-error": (state, event) => ({
    ...state,
    screenshotError: event.message,
  }),
  layer: (state, event) => ({ ...state, layerHidden: event.hidden }),
  brief: (state, event) => ({ ...state, brief: event.brief }),
  caption: (state, event) => ({
    ...state,
    captions: { ...state.captions, [event.speaker]: event.text },
  }),
  settings: (state, event) => ({ ...state, settings: event.settings }),
  status: (state, event) => ({ ...state, status: event.status }),
  session: (state, event) =>
    event.session !== null && inCall(state, event.session.id)
      ? { ...state, session: event.session, captions: {}, lanes: {} }
      : {
          ...state,
          session: event.session,
          screenshotError: null,
          lines: [],
          turns: [],
          suggestions: [],
          lanes: {},
          captions: {},
        },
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
