import { useCallback, useEffect, useState } from "react";
import type {
  LiveAssistantSettings,
  LiveAssistantState,
  LivePopupView,
  LiveSession,
} from "@nestor/contracts";
import { CallProblem } from "../session/call-problem";
import { useCallProblem, type OwnProblem } from "../session/use-call-problem";
import { EndSession } from "../session/end-session";
import { ENDING_NOTE } from "../session/hearing";
import { useFailure } from "../shell/attempt";
import { LoadingNote } from "../shell/loading-note";
import { useLiveValue } from "../state/live-store";
import { JobNotes } from "./job-notes";
import { AnswerChat } from "../conversation/popup-chat";
import { keepCursor } from "../conversation/cursor";
import { PopupHeader } from "./popup-header";
import { PopupToolbar } from "./popup-toolbar";
import { popupCommand, watchPopupProblem } from "./popup-view";
import { SettingsPanel } from "./settings-panel";
import { usePopupView } from "./use-popup-view";
import { shortcutText } from "../settings/shortcut-labels";

type Layout = NonNullable<LiveAssistantState["toolbar"]>;

/**
 * What the strip asked to show in here. The notes stay until closed; other
 * panels go with the next command. Stealth closes them all: nothing in here
 * can be clicked then, and the answers must show.
 */
function usePanel(layout: Layout | undefined, stealth: boolean) {
  const [open, setOpen] = useState<Layout["panel"]>();
  useEffect(
    () =>
      setOpen((now) => layout?.panel ?? (now === "notes" ? now : undefined)),
    [layout],
  );
  useEffect(() => {
    if (stealth) setOpen(undefined);
  }, [stealth]);
  const close = useCallback(() => setOpen(undefined), []);
  return { open, close };
}

const closeSettings = () => popupCommand("settings");

/** Nothing here can be clicked now, so it says how to get out. */
function StealthNote({ shortcut }: { shortcut: string | null }) {
  return (
    <p className="shrink-0 text-xs text-foreground-soft">
      {shortcut
        ? `Stealth · ${shortcutText(shortcut)} turns it off`
        : "Stealth · Settings › Popup in Nestor turns it off"}
    </p>
  );
}

/** The call: its name and status, the conversation, and whatever was opened over it. */
function CallPane(props: {
  session: LiveSession;
  settings: LiveAssistantSettings;
  layout: Layout | undefined;
  ending: boolean;
  appearance: LivePopupView;
  problem: OwnProblem;
}) {
  const { session, settings } = props;
  const { open, close } = usePanel(
    props.layout,
    props.appearance === "stealth",
  );
  const notes = open === "notes";
  const notice = useCallProblem(props.problem);
  return (
    <div
      data-scroll-gutter="none"
      className="call-popup @container flex min-w-0 flex-1 flex-col gap-2 overflow-y-auto p-2.5 pr-5 [@media(width<384px),(max-height:460px)]:pr-2.5 [@media(max-height:460px)]:gap-1 [@media(max-height:460px)]:py-1.5"
    >
      <PopupHeader
        names={[session.job?.company ?? "", session.title].filter(Boolean)}
      />
      {props.appearance === "stealth" ? (
        <StealthNote shortcut={settings.hotkeys.toggle_stealth} />
      ) : null}
      {props.ending ? (
        <LoadingNote className="shrink-0 text-xs text-foreground-soft">
          {ENDING_NOTE}
        </LoadingNote>
      ) : null}
      <CallProblem notice={notice} />
      {notes ? <JobNotes session={session} close={close} /> : null}
      {/* Kept mounted, so a typed question and the reading place survive. */}
      <div className={notes ? "hidden" : "contents"}>
        <AnswerChat told={notice.told} />
      </div>
      {open === "settings" ? (
        <SettingsPanel
          inside
          settings={settings}
          appearance={props.appearance}
          close={close}
        />
      ) : null}
      {open === "end" && !props.ending ? (
        <EndSession session={session} close={close} />
      ) : null}
    </div>
  );
}

function LivePopup({ session }: { session: LiveSession }) {
  const route = location.hash.split("/").at(-1);
  const floating = route === "toolbar";
  const layout = useLiveValue((view) => view.toolbar);
  const settings = useLiveValue((view) => view.settings);
  const status = useLiveValue((view) => view.status);
  const ending = !!useLiveValue((view) => view.ending);
  const appearance = usePopupView();
  const { failure: error, setFailure } = useFailure();
  useEffect(() => watchPopupProblem(setFailure), [setFailure]);
  if (!settings || !status) return null;
  const alone = route === "settings";
  return (
    <main
      onMouseDown={keepCursor}
      className="relative flex h-screen overflow-hidden rounded-(--radius-panel) border border-(--surface-panel-border) own-edge:h-[calc(100vh-1px)] own-edge:w-[calc(100vw-1px)] own-edge:border-(--control-border) bg-(--surface-panel) text-foreground"
    >
      {alone ? (
        <SettingsPanel
          settings={settings}
          appearance={appearance}
          close={closeSettings}
        />
      ) : null}
      {alone || floating ? null : (
        <CallPane
          session={session}
          settings={settings}
          layout={layout}
          ending={ending}
          appearance={appearance}
          problem={{ text: error, dismiss: () => setFailure("") }}
        />
      )}
      {floating || (!alone && !layout?.detached) ? (
        <PopupToolbar
          floating={floating}
          layout={layout}
          view={{ session, status, settings, ending }}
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
