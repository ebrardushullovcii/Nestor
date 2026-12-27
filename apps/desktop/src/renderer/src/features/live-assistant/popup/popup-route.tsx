import { useCallback, useEffect, useState } from "react";
import type {
  LiveAssistantSettings,
  LiveAssistantState,
  LivePopupView,
  LiveSession,
} from "@nestor/contracts";
import { ArrowLeft } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import {
  CallProblem,
  useCallProblem,
  type OwnProblem,
} from "../readiness/call-problem";
import { EndSession } from "../session/end-session";
import { ENDING_NOTE } from "../readiness/hearing";
import { useFailure } from "../shared/attempt";
import { LoadingNote } from "../shared/loading-note";
import { useLiveValue } from "../state/live-store";
import { AnswerChat } from "../chat/answer-chat";
import { keepCursor } from "../ask/cursor";
import { PopupHeader } from "./popup-header";
import { PopupToolbar } from "./popup-toolbar";
import { QuitNote } from "./quit-note";
import { ShortcutBar } from "./shortcut-bar";
import { popupCommand, watchPopupProblem } from "./popup-view";
import { SettingsPanel } from "./settings-panel";
import { usePopupView } from "./use-popup-view";
import { activeShortcut, shortcutText } from "../shared/shortcut-labels";
import { JobPanel } from "../prep/job-brief";
import { LinkCall } from "../prep/link-call";
import { answerRoute } from "../models/answer-route";
import { useCloseWhileTyping } from "../shared/use-close-while-typing";

type Layout = NonNullable<LiveAssistantState["toolbar"]>;

/**
 * What the strip asked to show in here. The notes stay until closed; other
 * panels go with the next command. Stealth leaves them as they are: turning
 * it off makes them clickable again.
 */
function usePanel(layout: Layout | undefined) {
  const [open, setOpen] = useState<Layout["panel"]>();
  useEffect(
    () =>
      setOpen((now) => layout?.panel ?? (now === "notes" ? now : undefined)),
    [layout],
  );
  const close = useCallback(() => setOpen(undefined), []);
  useCloseWhileTyping(!!open, close);
  return { open, close };
}

const closeSettings = () => popupCommand("settings");

/** Nothing here can be clicked now, so it says how to type and how to get out. */
function StealthNote() {
  const type = useLiveValue((view) => activeShortcut(view, "toggle_typing"));
  const off = useLiveValue((view) => activeShortcut(view, "toggle_stealth"));
  return (
    <p className="shrink-0 text-xs text-foreground-soft">
      {[
        "Stealth",
        "clicks go through",
        ...(type ? [shortcutText(type) + " to type"] : []),
        off
          ? shortcutText(off) + " to exit"
          : "off in Nestor’s Settings › Popup",
      ].join(" · ")}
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
  const { open, close } = usePanel(props.layout);
  const notes = open === "notes";
  const notice = useCallProblem(props.problem);
  return (
    <div
      data-scroll-gutter="none"
      className="call-popup @container flex min-w-0 flex-1 flex-col gap-2 overflow-y-auto p-2.5 pr-5 [@media(width<384px),(max-height:460px)]:pr-2.5 [@media(max-height:460px)]:gap-1 [@media(max-height:460px)]:py-1.5"
    >
      <div className="relative shrink-0">
        <PopupHeader
          names={[session.job?.company ?? "", session.title].filter(Boolean)}
        />
        <QuitNote stealth={props.appearance === "stealth"} />
      </div>
      {props.appearance === "stealth" ? <StealthNote /> : null}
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
        <SettingsPanel inside settings={settings} close={close} />
      ) : null}
      {open === "end" && !props.ending ? (
        <EndSession session={session} close={close} />
      ) : null}
    </div>
  );
}

function LivePopup({
  session,
  appearance,
}: {
  session: LiveSession;
  appearance: LivePopupView;
}) {
  const route = location.hash.split("/").at(-1);
  const floating = route === "toolbar";
  const layout = useLiveValue((view) => view.toolbar);
  const settings = useLiveValue((view) => view.settings);
  const status = useLiveValue((view) => view.status);
  const ending = !!useLiveValue((view) => view.ending);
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
        <SettingsPanel settings={settings} close={closeSettings} />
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
  const appearance = usePopupView();
  if (location.hash.endsWith("/shortcuts"))
    return session ? <ShortcutBar /> : null;
  return session ? (
    <LivePopup key={session.id} session={session} appearance={appearance} />
  ) : null;
}

/** What waits on the answers while the notes are open. */
function useWaiting() {
  const newest = useLiveValue((view) => view.turns.at(-1)?.id);
  const questions = useLiveValue(
    (view) => view.suggestions.filter(({ passed }) => !passed).length,
  );
  const [seen] = useState(newest);
  if (questions) return "New question";
  return newest === seen ? null : "New answer";
}

/** The job's page, in place of the answers until closed. */
function JobNotes(props: { session: LiveSession; close: () => void }) {
  const { session } = props;
  const brief = useLiveValue((view) => view.brief);
  const ready = useLiveValue(
    (view) => answerRoute(view.status, session.interview).ready,
  );
  const waiting = useWaiting();
  return (
    <section
      aria-label="Job notes"
      className="flex min-h-0 flex-1 flex-col gap-2"
    >
      <Button
        autoFocus
        type="button"
        size="xs"
        variant={waiting ? "primary" : "soft"}
        className="self-start"
        onClick={props.close}
      >
        <ArrowLeft />
        {waiting ?? "Back to answers"}
      </Button>
      {!session.job ? (
        <>
          <p className="text-(length:--text-small) text-foreground-soft">
            No job is linked to this call. Link one to read its brief here and
            use its posting in answers.
          </p>
          <LinkCall session={session} />
        </>
      ) : brief ? (
        <>
          {/* What scrolls goes under this line, not under the button. */}
          <div className="border-t border-(--border-subtle)" />
          <div className="reading-text -mr-2 -ml-2.5 min-h-0 flex-1 overflow-y-auto pl-2.5 scroll-edge-shadow [--scroll-edge-inset:0px]">
            <JobPanel context={session.context} brief={brief} ready={!!ready} />
          </div>
        </>
      ) : (
        <p className="text-(length:--text-small) text-foreground-soft">
          Loading the job notes…
        </p>
      )}
    </section>
  );
}
