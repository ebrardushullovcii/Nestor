import { Settings2, LockKeyhole, EyeOff, Square } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@renderer/components/ui/button";
import type { LiveViewState } from "../state/apply-live-event";
import { QuestionMode } from "../session/question-mode";
import { EndSession } from "../session/quick-settings";

export type PopupControls = Pick<
  LiveViewState,
  "settings" | "session" | "layerHidden"
>;

function SettingsBody({ view, end }: { view: PopupControls; end: () => void }) {
  return (
    <>
      <QuestionMode mode={view.settings.questions.mode} showHint />
      <div className="flex items-center justify-between gap-1 border-t border-(--surface-panel-border) pt-2">
        <Button
          size="xs"
          variant="ghost"
          title={
            view.settings.hotkeys.toggle_layer ?? "Reopen Nestor to restore"
          }
          onClick={() =>
            void window.nestor.liveAssistant.runAction("toggle_layer")
          }
        >
          <EyeOff /> Hide assistant
        </Button>
        <Button size="xs" variant="destructive" onClick={end}>
          <Square /> End call
        </Button>
      </div>
    </>
  );
}

/** The trigger and the flyout share a pointer boundary, including the gap between them. */
export function PopupSettings({ view }: { view: PopupControls }) {
  const [state, set] = useState<"closed" | "preview" | "open" | "end">(
    "closed",
  );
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
  return (
    <div
      className="relative"
      onMouseEnter={() => clearTimeout(timer.current)}
      onMouseLeave={() => {
        if (state === "preview")
          timer.current = setTimeout(() => {
            set((current) => (current === "preview" ? "closed" : current));
          }, 140);
      }}
    >
      <Button
        size="icon-sm"
        variant={open ? "primary" : "ghost"}
        aria-label="Quick settings"
        aria-expanded={shown}
        aria-pressed={open}
        onMouseEnter={() => {
          if (state === "closed") set("preview");
        }}
        onClick={() => set(open ? "closed" : "open")}
      >
        <Settings2 />
      </Button>
      {shown ? (
        <div className="absolute right-full top-0 z-30 w-[min(17.5rem,calc(100vw-48px))] pr-2">
          <section
            aria-label="Quick settings"
            className="grid max-h-[calc(100dvh-3rem)] gap-2 overflow-y-auto rounded-(--radius-panel) border border-(--surface-panel-border) bg-(--surface-panel) p-3 shadow-(--select-shadow) [&>div]:pb-0"
          >
            <div className="flex items-center justify-between text-xs">
              <strong>Spoken questions</strong>
              <span className="flex items-center gap-1 text-primary">
                {open ? (
                  <>
                    <LockKeyhole className="size-3" /> Open
                  </>
                ) : (
                  "Click to keep open"
                )}
              </span>
            </div>
            <SettingsBody view={view} end={() => set("end")} />
          </section>
        </div>
      ) : null}
      {state === "end" ? (
        <EndSession view={view} close={() => set("closed")} />
      ) : null}
    </div>
  );
}
