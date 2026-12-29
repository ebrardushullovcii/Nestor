import type { LiveHotkeyAction } from "@nestor/contracts";
import {
  activeShortcut,
  keysText,
  shortcutKeys,
} from "../shared/shortcut-labels";
import type { LiveViewState } from "../state/apply-live-event";

type View = Pick<
  LiveViewState,
  "settings" | "status" | "session" | "popupShown" | "quitAsked"
>;

interface Listed {
  /** More than one shares a row, such as both ways to scroll. */
  readonly actions: readonly LiveHotkeyAction[];
  readonly label: string;
  /** What it says at another time. The bar keeps room for it, so it never changes its size. */
  readonly or?: string;
  /** Said now, for a moment. */
  readonly news?: boolean;
}

const eitherWay = (first: string, second: string, now: boolean) =>
  now ? { label: second, or: first } : { label: first, or: second };

/** What is used most, first for the call and then for Nestor itself. */
const listed = (view: View): readonly (readonly Listed[])[] => [
  [
    { actions: ["answer_now"], label: "Answer now" },
    { actions: ["screenshot_and_answer"], label: "Answer screen" },
    { actions: ["add_screenshot"], label: "Add screen" },
    { actions: ["toggle_typing"], label: "Type" },
    { actions: ["send_chat"], label: "Send" },
    { actions: ["scroll_up", "scroll_down"], label: "Scroll" },
  ],
  [
    {
      actions: ["toggle_popup"],
      ...eitherWay("Hide popup", "Show popup", view.popupShown === false),
    },
    { actions: ["move_popup"], label: "Move › 1–9 / ↔↕" },
    { actions: ["toggle_layer"], label: "Hide all" },
    { actions: ["toggle_stealth"], label: "Stealth" },
    {
      actions: ["toggle_pause"],
      ...eitherWay("Pause", "Resume", view.session?.status === "paused"),
    },
    { actions: ["toggle_shortcuts"], label: "Hide this" },
    {
      actions: ["quit_app"],
      ...eitherWay("Quit (twice)", "Again to quit", !!view.quitAsked),
      news: !!view.quitAsked,
    },
  ],
];

/** Its keys as this computer writes them: what is held, and the key pressed with it. */
function split(combo: string) {
  const keys = shortcutKeys(combo);
  const key = keys.pop() ?? "";
  return { held: keys, key, same: [...keys].sort().join(" ") };
}
type Combo = ReturnType<typeof split>;

/** The keys most of them are pressed with. */
function mostHeld(combos: readonly Combo[]): Combo | undefined {
  const count = (one: Combo) =>
    combos.filter(({ same }) => same === one.same).length;
  return combos.reduce<Combo | undefined>(
    (best, one) => (best && count(best) >= count(one) ? best : one),
    undefined,
  );
}

/**
 * The call's shortcuts as they are set now, without those that are off or that
 * this computer won't give. What nearly all are pressed with is `held` once;
 * `others` need other keys, so they are written in full.
 */
export function shortcutRows(view: View) {
  const groups = listed(view).map((group) =>
    group.flatMap(({ actions, ...said }) => {
      const combos = actions.flatMap((action) => {
        const combo = activeShortcut(view, action);
        return combo ? [split(combo)] : [];
      });
      return combos.length ? [{ ...said, combos }] : [];
    }),
  );
  const most = mostHeld(groups.flat().flatMap(({ combos }) => combos));
  const isShort = ({ combos }: { combos: readonly Combo[] }) =>
    combos.every(({ same }) => same === most?.same);
  const others = groups.flat().filter((row) => !isShort(row));
  return {
    held: keysText(most?.held ?? []),
    groups: groups
      .map((group) =>
        group.filter(isShort).map(({ combos, ...said }) => ({
          ...said,
          keys: combos.map(({ key }) => key),
        })),
      )
      .filter((group) => group.length),
    others: others.map(({ combos, ...said }) => ({
      ...said,
      keys: combos.map(({ held, key }) => keysText([...held, key])),
    })),
  };
}
