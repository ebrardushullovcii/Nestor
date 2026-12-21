import { MeetingControls } from "../meeting/meeting-controls";
import { useLiveValue } from "../state/live-store";
import { MousePointerClick, SlidersHorizontal, X } from "lucide-react";
import { AssistantVisibility } from "../session/assistant-visibility";
import { useEffect, useRef, useState } from "react";
import { cva } from "class-variance-authority";
import { Button } from "@renderer/components/ui/button";
import { cn } from "@renderer/lib/utils";
import type { LiveViewState } from "../state/apply-live-event";
import { DimOpacity } from "../settings/dim-opacity";
import { QuestionMode } from "../session/question-mode";
import { EndSession } from "../session/quick-settings";

export type PopupControls = Pick<
  LiveViewState,
  "settings" | "session" | "layerHidden" | "status"
>;

/** Detached, the panel floats in the popup; docked, it opens left of the toolbar. */
const flyoutVariants = cva("absolute top-0 z-30", {
  variants: {
    layout: {
      detached: "right-0 w-[min(17.5rem,calc(100vw-24px))]",
      docked:
        "right-full w-[min(17.5rem,calc(100vw-48px))] pr-2 [@media(max-height:430px)]:fixed [@media(max-height:430px)]:top-2 [@media(max-height:430px)]:right-11",
    },
  },
  defaultVariants: { layout: "docked" },
});

function SettingsBody({
  view,
  close,
}: {
  view: PopupControls;
  close: () => void;
}) {
  const [failed, setFailed] = useState(false);
  const save = async (dimOpacity: number) => {
    setFailed(false);
    try {
      await window.nestor.liveAssistant.updateSettings({
        popup: { dimOpacity },
      });
    } catch {
      setFailed(true);
    }
  };
  return (
    <>
      <QuestionMode
        mode={view.settings.questions.mode}
        smart={view.settings.questions.smart}
        showHint
      />
      <MeetingControls questions={view.settings.questions} />
      <div className="grid gap-1 border-t border-(--surface-panel-border) pt-2">
        <strong className="text-xs">Dimmed opacity</strong>
        <DimOpacity value={view.settings.popup.dimOpacity} save={save} />
        {failed ? (
          <span role="alert" className="text-xs text-destructive">
            Couldn’t save opacity.
          </span>
        ) : null}
        <Button
          size="xs"
          variant="secondary"
          title="Send clicks through answers and pins. Use the floating toolbar to restore."
          onClick={() => {
            close();
            void window.nestor.liveAssistant.setPopupView({
              toolbar: "click-through",
            });
          }}
        >
          <MousePointerClick /> Click through answers and pins
        </Button>
      </div>
    </>
  );
}

function PanelHeader({
  view,
  detached,
  open,
  close,
}: {
  view: PopupControls;
  detached: boolean;
  open: boolean;
  close: () => void;
}) {
  return (
    <>
      <div className="flex items-center gap-1">
        <AssistantVisibility view={view} close={close} compact />
        {detached ? (
          <Button
            size="icon-xs"
            title="Close quick settings"
            aria-label="Close quick settings"
            variant="ghost"
            onClick={close}
          >
            <X />
          </Button>
        ) : null}
      </div>
      <div className="flex items-center justify-between text-xs border-t border-(--surface-panel-border) pt-2">
        <strong>Spoken questions</strong>
        {!open ? (
          <span className="text-muted-foreground">Click to keep open</span>
        ) : null}
      </div>
    </>
  );
}

/** The trigger and the flyout share a pointer boundary, including the gap between them. */
export function PopupSettings({
  view,
  detached,
}: {
  view: PopupControls;
  detached?: boolean;
}) {
  const { state, set, timer, open, shown } = usePanel();
  return (
    <div
      className={detached ? "absolute top-10 right-2 z-30" : "relative"}
      onMouseEnter={() => clearTimeout(timer.current)}
      onMouseLeave={() => {
        if (state === "preview")
          timer.current = setTimeout(() => {
            set((current) => (current === "preview" ? "closed" : current));
          }, 140);
      }}
    >
      {!detached ? (
        <Button
          size="icon-sm"
          variant="ghost"
          className={cn(shown && "bg-foreground/10 text-foreground")}
          title="Quick settings"
          aria-label="Quick settings"
          aria-expanded={shown}
          aria-pressed={open}
          onMouseEnter={() => {
            if (state === "closed") set("preview");
          }}
          onClick={() => set(open ? "closed" : "open")}
        >
          <SlidersHorizontal />
        </Button>
      ) : null}
      {shown ? (
        <div
          className={flyoutVariants({
            layout: detached ? "detached" : "docked",
          })}
        >
          <section
            aria-label="Quick settings"
            className="grid max-h-[calc(100dvh-3rem)] [@media(max-height:430px)]:max-h-[calc(100dvh-1rem)] gap-2 overflow-y-auto rounded-(--radius-panel) border border-(--surface-panel-border) bg-(--surface-panel) p-3 shadow-(--select-shadow) [&>div]:pb-0"
          >
            <PanelHeader
              view={view}
              detached={!!detached}
              open={open}
              close={() => set("closed")}
            />
            <SettingsBody close={() => set("closed")} view={view} />
          </section>
        </div>
      ) : null}
      {state === "end" ? (
        <EndSession view={view} close={() => set("closed")} />
      ) : null}
    </div>
  );
}

function usePanel() {
  const [state, set] = useState<"closed" | "preview" | "open" | "end">(
    "closed",
  );
  const layout = useLiveValue((value) => value.toolbar);
  useEffect(() => {
    if (layout?.panel) set(layout.panel === "end" ? "end" : "open");
  }, [layout]);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const open = state === "open";
  const shown = open || state === "preview";
  useEffect(() => {
    if (!shown) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") set("closed");
    };
    window.addEventListener("keydown", escape);
    return () => {
      clearTimeout(timer.current);
      window.removeEventListener("keydown", escape);
    };
  }, [shown]);
  return { state, set, timer, open, shown };
}
