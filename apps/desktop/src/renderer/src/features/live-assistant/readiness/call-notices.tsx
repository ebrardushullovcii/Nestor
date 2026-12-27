import { X } from "lucide-react";
import { useState } from "react";
import { Button } from "@renderer/components/ui/button";
import { MeetingBar } from "../meeting/meeting-bar";
import { CallRoundOffer } from "../schedule/round-offer";
import { saidByStatus } from "./hearing";
import { HearingNotice, useHearingProblem } from "./hearing-notice";
import { Notice, NOTICE_TEXT } from "./notice";
import { SetupNeeded, useSetupNeeded } from "./setup-needed";
import { ACTION_LABEL, shortcutText } from "../shared/shortcut-labels";
import { Problem, useAttempt } from "../shared/attempt";
import { QuietButton } from "../shared/quiet-button";
import { useLiveValue } from "../state/live-store";

/**
 * What is wrong with the sound, the setup, the meeting, or the shortcuts. One
 * notice for the first two: what Nestor already puts right by itself waits
 * behind what only the person can.
 */
export function CallNotices(props: {
  waiting: boolean;
  told: string | undefined;
}) {
  const { waiting, told } = props;
  const unheard = useHearingProblem();
  const soundProblem = !!unheard && !saidByStatus(unheard);
  const lost = unheard?.state === "refused" || unheard?.state === "lost";
  const setup = !!useSetupNeeded() && !lost;
  return (
    <>
      {setup ? <SetupNeeded /> : <HearingNotice />}
      {/* A muted microphone must not hide the meeting. Only a short popup has no room for both. */}
      <div
        className={
          waiting || soundProblem
            ? "contents popup-short:hidden popup-short:popup-picking:contents"
            : "contents"
        }
      >
        <CallRoundOffer />
        <MeetingBar told={told} />
        {soundProblem || setup ? null : <ShortcutNotice />}
      </div>
    </>
  );
}

const SEEN = "nestor.live.shortcut-clashes";

/** Said once per clash: the shortcuts another app has, and free ones instead. */
function ShortcutNotice() {
  const conflicts = useLiveValue((view) => view.status.hotkeyConflicts);
  const [seen, setSeen] = useState(() => localStorage.getItem(SEEN));
  const { attempt, problem } = useAttempt();
  const taken = (conflicts ?? []).filter(
    ({ reason, alternative }) =>
      alternative && (reason === "in_use" || reason === "system"),
  );
  const [first] = taken;
  const names = taken.map((item) => item.accelerator).join(" ");
  if (!first?.alternative || names === seen) return null;
  const dismiss = () => {
    localStorage.setItem(SEEN, names);
    setSeen(names);
  };
  const change = () =>
    void attempt(() =>
      window.nestor.liveAssistant.updateSettings({
        hotkeys: Object.fromEntries(
          taken.map((item) => [item.action, item.alternative]),
        ),
      }),
    );
  const many = taken.length > 1;
  const lost = taken.map(
    ({ accelerator, action }) =>
      `${shortcutText(accelerator)} (${ACTION_LABEL[action]})`,
  );
  return (
    <Notice weight="quiet">
      <div className="flex min-w-0 flex-1 items-start gap-1">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
          <p className={NOTICE_TEXT}>
            {many
              ? "Other apps use " + lost.join(", ") + "."
              : lost[0] + " is used by another app."}
          </p>
          <Button size="xs" variant="soft" onClick={change}>
            {many ? "Change them" : "Use " + shortcutText(first.alternative)}
          </Button>
          <Problem text={problem} />
        </div>
        <QuietButton icon={X} aria-label="Leave as it is" onClick={dismiss} />
      </div>
    </Notice>
  );
}
