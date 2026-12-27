import {
  memo,
  useLayoutEffect,
  useMemo,
  type RefObject,
  useEffect,
  useState,
  type FocusEvent,
} from "react";
import type { LiveSuggestion } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { HintTip } from "@renderer/components/ui/tooltip";
import { activeShortcut } from "../shared/shortcut-labels";
import { useLiveValue } from "../state/live-store";
import type { WaitingRoom } from "./question-room";
import { CurrentQuestion, showsAlone, standsAlone } from "./current-question";
import type { useShownTurns } from "../chat/shown-turns";
import { SuggestionCard, type SuggestionKeys } from "./suggestion-card";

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

/** Where the person points, and all that was shown then. */
interface Held {
  readonly at: string;
  readonly ids: readonly string[];
}

/** From one question to the next is still in the list, and so is the mouse when only the focus leaves. */
const releaseProps = (release: () => void) => ({
  onPointerLeave: release,
  onBlur: ({ currentTarget, relatedTarget }: FocusEvent<HTMLElement>) => {
    if (currentTarget.contains(relatedTarget)) return;
    if (!currentTarget.matches(":hover")) release();
  },
});

/**
 * The question being edited, all that were shown when one was last pointed at,
 * and the one that was the newest before this one. The newest stands on top, so
 * while those below it stay, nothing moves from under the person.
 */
function useQuestionInUse(list: readonly LiveSuggestion[] = []) {
  const [editing, setEditing] = useState<string>();
  const [held, hold] = useState<Held>();
  const [all, showAll] = useState(false);
  // A hidden window doesn't say that the mouse left it.
  const hidden = useLiveValue((view) => !view.popupShown || !!view.layerHidden);
  useEffect(() => hold(undefined), [hidden]);
  // Once answered or dismissed, it can't report that the pointer left it.
  if (held && !list.some(({ id }) => id === held.at)) hold(undefined);
  const newest = list.find(({ passed }) => !passed)?.id;
  const [seen, see] = useState({ newest, before: newest });
  // Below the newest, so a press meant for it never hits that.
  if (seen.newest !== newest) see({ newest, before: newest && seen.newest });
  const { before } = seen;
  return useMemo(
    () => ({ editing, setEditing, held, hold, before, all, showAll }),
    [editing, held, before, all],
  );
}
type InUse = ReturnType<typeof useQuestionInUse>;

/**
 * Which of those that wait are shown: the newest and the one before it, unless
 * something they say now has that place. `grown`: one more came while the
 * person pointed at one, so the box makes room for it.
 */
function useVisible(
  waits: readonly LiveSuggestion[],
  { all, before, editing, held }: InUse,
  saying: boolean,
) {
  return useMemo(() => {
    const shown = waits.filter(
      ({ id }, index) => index === 0 || (id === before && !saying),
    );
    const visible = waits.filter(
      (entry) =>
        all ||
        shown.includes(entry) ||
        held?.ids.includes(entry.id) ||
        entry.id === editing,
    );
    const grown = !!held && !all && visible.length > 2;
    return { shown, visible, grown };
  }, [waits, all, before, editing, held, saying]);
}

/** Opens and closes the questions behind those that are shown. */
function MoreButton(props: {
  all: boolean;
  behind: number;
  show: (all: boolean) => void;
}) {
  const { all, behind, show } = props;
  if (behind < 1) return null;
  const tip = all ? "Show only the newest" : "Read or answer the earlier ones";
  return (
    <HintTip content={tip}>
      <Button
        size="xs"
        variant="link"
        className="shrink-0 px-1"
        aria-expanded={all}
        onClick={() => show(!all)}
      >
        {all ? "Show newest" : `${behind} earlier`}
      </Button>
    </HintTip>
  );
}

/**
 * What they asked, waiting for the person to answer, edit or dismiss. Only the
 * newest and the one before it are shown, so the answer above keeps its space.
 * While they say something newer, that stands above in the place of the newest.
 */
function SuggestionList(
  props: SuggestionKeys & {
    suggestions: readonly LiveSuggestion[];
    inUse: InUse;
    saying: boolean;
    rooms: WaitingRoom;
    list: ReturnType<typeof useVisible>;
  },
) {
  const { suggestions, rooms, saying } = props;
  const { editing, setEditing, held, hold, all, showAll } = props.inUse;
  const { shown, visible } = props.list;
  const holdAt = (at: string) => () =>
    hold({ at, ids: visible.map(({ id }) => id) });
  const newest = shown.length > 1 ? rooms.newest : rooms.one;
  const hidden = suggestions.length - visible.length;
  if (!suggestions.length) return null;
  return (
    <ul
      aria-label="Questions waiting"
      data-popup-area="waiting"
      className="grid min-w-0 gap-2 popup-short:gap-1"
      {...releaseProps(() => hold(undefined))}
    >
      {visible.map((suggestion) => {
        const { id } = suggestion;
        const first = suggestion === suggestions[0];
        return (
          <li
            key={id}
            className="min-w-0"
            onPointerEnter={holdAt(id)}
            onFocus={holdAt(id)}
          >
            <SuggestionCard
              suggestion={suggestion}
              earlier={saying || !first}
              editing={id === editing}
              setEditing={(on) => setEditing(on ? id : undefined)}
              room={saying || !first ? rooms.earlier : newest}
              pointed={!!held}
              behind={first ? hidden : 0}
              more={
                first ? (
                  <MoreButton
                    all={all}
                    behind={all ? suggestions.length - shown.length : hidden}
                    show={showAll}
                  />
                ) : null
              }
              sendShortcut={first ? props.sendShortcut : null}
              dismissShortcut={first ? props.dismissShortcut : null}
            />
          </li>
        );
      })}
    </ul>
  );
}
