import { X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Button } from "@renderer/components/ui/button";
import type {
  LiveAssistantSettings,
  LiveAssistantState,
  LiveSession,
} from "@nestor/contracts";
import { EndSession } from "../session/end-session";
import { useLiveValue } from "../state/live-store";
import { SightFix } from "../meeting/sight-fix";
import { JobNotes } from "./job-notes";
import { AnswerChat } from "./popup-chat";
import { PopupHeader } from "./popup-header";
import { PopupToolbar } from "./popup-toolbar";
import { popupCommand, watchPopupProblem } from "./popup-view";
import { SettingsPanel } from "./settings-panel";
import { usePopupView } from "./use-popup-view";

/** A failed button or screenshot, with the way out when there is one. */
function PopupProblem(props: { error: string; dismiss: () => void }) {
  const screenshot = useLiveValue((view) => view.screenshotProblem);
  const [dismissed, dismiss] = useState(screenshot);
  const shown = screenshot && screenshot !== dismissed ? screenshot : null;
  if (!props.error && !shown) return null;
  return (
    <div
      role="alert"
      className="flex shrink-0 items-start gap-1 border-l-2 border-l-destructive pl-2 text-xs"
    >
      <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        {shown ? (
          <SightFix
            problem={shown}
            wholeTab={() =>
              window.nestor.liveAssistant.screenshotWholeTab(shown.question)
            }
          />
        ) : (
          props.error
        )}
      </div>
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label="Dismiss"
        onClick={() => {
          dismiss(screenshot);
          props.dismiss();
        }}
      >
        <X />
      </Button>
    </div>
  );
}

type Layout = NonNullable<LiveAssistantState["toolbar"]>;

/** What the strip asked to show in here. The notes stay until closed; other panels go with the next command. */
function usePanel(layout: Layout | undefined) {
  const [open, setOpen] = useState<Layout["panel"]>();
  useEffect(
    () =>
      setOpen((now) => layout?.panel ?? (now === "notes" ? now : undefined)),
    [layout],
  );
  const close = useCallback(() => setOpen(undefined), []);
  return { open, close };
}

const closeSettings = () => popupCommand("settings");

/** The call: its name and status, the conversation, and whatever was opened over it. */
function CallPane(props: {
  session: LiveSession;
  settings: LiveAssistantSettings;
  layout: Layout | undefined;
  error: string;
  dismiss: () => void;
}) {
  const { session, settings } = props;
  const { open, close } = usePanel(props.layout);
  const notes = open === "notes";
  return (
    <div
      data-scroll-gutter="none"
      className="call-popup flex min-w-0 flex-1 flex-col gap-2 overflow-y-auto p-2.5 pr-5 [@media(width<384px),(max-height:460px)]:pr-2.5 [@media(max-height:460px)]:gap-1 [@media(max-height:460px)]:py-1.5"
    >
      <PopupHeader title={session.title} />
      <PopupProblem error={props.error} dismiss={props.dismiss} />
      {notes ? <JobNotes context={session.context} close={close} /> : null}
      {/* Kept mounted, so a typed question and the reading place survive. */}
      <div className={notes ? "hidden" : "contents"}>
        <AnswerChat />
      </div>
      {open === "settings" ? (
        <SettingsPanel inside settings={settings} close={close} />
      ) : null}
      {open === "end" ? <EndSession session={session} close={close} /> : null}
    </div>
  );
}

function LivePopup({ session }: { session: LiveSession }) {
  const route = location.hash.split("/").at(-1);
  const floating = route === "toolbar";
  const layout = useLiveValue((view) => view.toolbar);
  const settings = useLiveValue((view) => view.settings);
  const status = useLiveValue((view) => view.status);
  const { view: appearance, focus } = usePopupView();
  const [error, setError] = useState("");
  useEffect(() => watchPopupProblem(setError), []);
  if (!settings || !status) return null;
  const alone = route === "settings";
  return (
    <main
      onPointerDown={focus}
      className="relative flex h-screen overflow-hidden rounded-(--radius-panel) border border-(--surface-panel-border) bg-(--surface-panel) text-foreground"
    >
      {alone ? (
        <SettingsPanel settings={settings} close={closeSettings} />
      ) : null}
      {alone || floating ? null : (
        <CallPane
          session={session}
          settings={settings}
          layout={layout}
          error={error}
          dismiss={() => setError("")}
        />
      )}
      {floating || (!alone && !layout?.detached) ? (
        <PopupToolbar
          floating={floating}
          collapsed={!!layout?.collapsed}
          menu={layout?.menu}
          view={{ session, status, settings }}
          appearance={appearance}
        />
      ) : null}
    </main>
  );
}

export function PopupRoute() {
  const session = useLiveValue((view) => view.session);
  return session ? <LivePopup key={session.id} session={session} /> : null;
}
