import { X } from "lucide-react";
import {
  useLayoutEffect,
  useMemo,
  useRef,
  type PointerEvent,
  type RefObject,
} from "react";
import { Button } from "@renderer/components/ui/button";
import { cn } from "@renderer/lib/utils";
import { useLiveValue } from "../state/live-store";
import { popupAttempt, popupSend } from "./popup-view";
import { shortcutRows } from "./shortcut-rows";

/** The window is exactly as big as what it shows, whatever shortcuts are set. */
function useFit(bar: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const shown = bar.current;
    if (!shown) return;
    let last = "";
    const fit = () => {
      // Where the page draws the window's edge, that ends a pixel later.
      const edge = "ownEdge" in document.documentElement.dataset ? 1 : 0;
      const box = shown.getBoundingClientRect();
      const width = Math.ceil(box.width) + edge;
      const height = Math.ceil(box.height) + edge;
      if (last === width + "x" + height) return;
      last = width + "x" + height;
      popupSend({ fit: { width, height } });
    };
    fit();
    const sizes = new ResizeObserver(fit);
    sizes.observe(shown);
    return () => sizes.disconnect();
  }, [bar]);
}

function useRows() {
  const settings = useLiveValue((view) => view.settings);
  const status = useLiveValue((view) => view.status);
  const session = useLiveValue((view) => view.session);
  const popupShown = useLiveValue((view) => view.popupShown);
  const quitAsked = useLiveValue((view) => view.quitAsked);
  return useMemo(
    () =>
      settings && status
        ? shortcutRows({
            settings,
            status,
            session: session ?? null,
            quitAsked: quitAsked ?? null,
            ...(popupShown === undefined ? {} : { popupShown }),
          })
        : null,
    [settings, status, session, popupShown, quitAsked],
  );
}

function Rows(props: { rows: ReturnType<typeof shortcutRows>["others"] }) {
  return (
    <ul className="col-span-2 grid grid-cols-subgrid gap-y-1 border-t border-(--surface-panel-border) py-2">
      {props.rows.map(({ label, or, news, keys }) => (
        <li
          key={label}
          className={cn(
            "col-span-2 grid grid-cols-subgrid rounded-(--radius-small)",
            news && "bg-primary/15 font-semibold",
          )}
        >
          <kbd className="flex h-5 min-w-7.5 items-center justify-center justify-self-start rounded-(--radius-small) border border-(--surface-panel-border) bg-(--input) px-1 font-sans text-xs font-medium text-foreground">
            {/* Arrows need no space between them, names such as PageDown do. */}
            {keys.join(keys.some((key) => key.length > 1) ? " " : "")}
          </kbd>
          <span className="text-(length:--text-small) leading-5 whitespace-nowrap text-foreground">
            {label}
            {or ? (
              <span aria-hidden className="invisible block h-0">
                {or}
              </span>
            ) : null}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** Only once the app behind is in front: a Mac would turn to another window of Nestor. */
const close = () =>
  popupAttempt(async () => {
    const api = window.nestor.liveAssistant;
    await api.setPopupView({ drag: "end" });
    await api.runAction("toggle_shortcuts");
  });

function grab(event: PointerEvent<HTMLElement>) {
  if (event.button !== 0 || !event.isPrimary) return;
  if ((event.target as Element).closest("button")) return;
  popupSend({ drag: "start" });
  event.currentTarget.setPointerCapture(event.pointerId);
}
function drag(event: PointerEvent<HTMLElement>) {
  if (event.currentTarget.hasPointerCapture(event.pointerId))
    popupSend({ drag: "move" });
}

/** Main hears of every press, so the app in front keeps the keyboard. */
function letGo({ target }: PointerEvent<HTMLElement>) {
  if (!(target as Element).closest("button")) popupSend({ drag: "end" });
}

/** The call's shortcuts to glance at. Every part of it but the x drags the window. */
export function ShortcutBar() {
  const bar = useRef<HTMLElement>(null);
  const rows = useRows();
  useFit(bar);
  if (!rows) return null;
  const { held, groups, others } = rows;
  const off = !groups.length && !others.length;
  return (
    <main
      ref={bar}
      aria-label="Call shortcuts"
      onPointerDown={grab}
      onPointerMove={drag}
      onPointerUp={letGo}
      className="h-max w-max min-w-30 cursor-default overflow-hidden rounded-(--radius-panel) border border-(--surface-panel-border) own-edge:border-(--control-border) bg-(--surface-panel) px-2.5 text-foreground select-none"
    >
      <header className="flex items-center justify-between gap-3 py-1">
        <h1 className="text-(length:--text-small) font-semibold whitespace-nowrap">
          {held ? held + " +" : off ? "Shortcuts are off" : "Shortcuts"}
        </h1>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          aria-label="Hide shortcut bar"
          className="-mr-1.5"
          onClick={close}
        >
          <X className="size-3.5" />
        </Button>
      </header>
      <div className="grid grid-cols-[auto_1fr] gap-x-2">
        {[...groups, others].map((group) =>
          group.length ? <Rows key={group[0]?.label} rows={group} /> : null,
        )}
      </div>
    </main>
  );
}
