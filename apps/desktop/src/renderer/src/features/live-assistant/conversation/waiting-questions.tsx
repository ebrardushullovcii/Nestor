import { memo, useLayoutEffect, useMemo, type RefObject } from "react";
import type { LiveSuggestion } from "@nestor/contracts";
import { activeShortcut } from "../settings/shortcut-labels";
import { useLiveValue } from "../state/live-store";
import type { WaitingRoom } from "./answer-room";
import { CurrentQuestion, showsAlone, standsAlone } from "./current-question";
import type { useShownTurns } from "./shown-turns";
import {
  SuggestionList,
  useQuestionInUse,
  useVisible,
} from "./suggestion-list";

const Suggestions = memo(SuggestionList);

/** Below the answers: what waits for the person to answer it. */
export function WaitingQuestions(props: {
  box: RefObject<HTMLDivElement | null>;
  rooms: WaitingRoom;
  waits: readonly LiveSuggestion[];
  inUse: ReturnType<typeof useQuestionInUse>;
}) {
  const { rooms, waits } = props;
  const sendShortcut = useLiveValue((view) =>
    activeShortcut(view, "send_suggestion"),
  );
  const dismissShortcut = useLiveValue((view) =>
    activeShortcut(view, "dismiss_suggestion"),
  );
  const ending = !!useLiveValue((view) => view.ending);
  // What they say after a question that waits stands above it.
  const saying = useLiveValue(
    (view) => showsAlone(view) || (standsAlone(view) && !!waits.length),
  );
  const visible = useVisible(waits, props.inUse, !!saying);
  const { box } = props;
  const { grown } = visible;
  // Without room for one more, its top is out of view: the one they point at stays in its place.
  useLayoutEffect(() => {
    const list = box.current;
    if (!list || !grown) return;
    list.scrollTop = list.scrollHeight;
    return () => list.scrollTo({ top: 0 });
  }, [box, grown, waits]);
  return (
    <div
      ref={box}
      style={grown ? undefined : { maxHeight: rooms.one.opened }}
      className="-mr-2 flex min-w-0 min-h-11 flex-col gap-2 overflow-y-auto *:shrink-0 overscroll-contain empty:hidden scroll-edge-shadow [--scroll-edge-inset:0px] after:-mt-2 [overflow-wrap:anywhere] popup-short:gap-1 popup-short:after:-mt-1 popup-short:[overflow-anchor:none] popup-picking:hidden"
    >
      {saying ? (
        <CurrentQuestion
          room={waits.length ? rooms.newest : rooms.one}
          dismissShortcut={dismissShortcut}
          setEditing={props.inUse.setEditing}
        />
      ) : null}
      {ending ? null : (
        <Suggestions
          suggestions={waits}
          inUse={props.inUse}
          saying={!!saying}
          rooms={rooms}
          list={visible}
          sendShortcut={sendShortcut}
          dismissShortcut={dismissShortcut}
        />
      )}
    </div>
  );
}

/** What waits below the answers, and what of it went by among them. */
export function useWaiting(shown: ReturnType<typeof useShownTurns>) {
  const suggestions = shown?.suggestions;
  const inUse = useQuestionInUse(suggestions);
  const { editing, held, before } = inUse;
  const [waits, passed] = useMemo(() => {
    const stays = ({ id, passed: over }: LiveSuggestion) =>
      !over || id === editing || id === before || !!held?.ids.includes(id);
    const list = suggestions?.filter(({ skipped }) => !skipped) ?? [];
    return [list.filter(stays), list.filter((entry) => !stays(entry))];
  }, [suggestions, editing, held, before]);
  // Heard only, without a card.
  const heard = !!useLiveValue(showsAlone);
  const above = !!shown?.turns.length || passed.length > 0;
  const asked = heard || waits.length > 0;
  return {
    inUse,
    waits,
    passed,
    empty: !above && !asked,
    alone: !above && asked,
  };
}
