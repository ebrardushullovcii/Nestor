import { MeetingBar } from "../meeting/meeting-bar";
import { ShortcutNotice } from "../popup/shortcut-notice";
import { HearingNotice, useHearingProblem } from "../session/hearing-notice";
import { SetupNeeded, useSetupNeeded } from "../settings/setup-needed";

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
  const soundProblem = !!unheard && unheard.state !== "quiet";
  const setup = !!useSetupNeeded() && unheard?.state !== "lost";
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
        <MeetingBar told={told} />
        {soundProblem || setup ? null : <ShortcutNotice />}
      </div>
    </>
  );
}
