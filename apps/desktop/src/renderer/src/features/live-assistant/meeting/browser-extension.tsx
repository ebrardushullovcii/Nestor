import type { CompanionStatus } from "@nestor/contracts";
import {
  useEffect,
  useRef,
  useState,
  type RefObject,
  type ReactNode,
} from "react";
import { Button } from "@renderer/components/ui/button";
import { desktopPlatform } from "@renderer/components/workspace/platform";
import { Dialog } from "@renderer/components/ui/dialog";
import { Spinner } from "@renderer/components/ui/spinner";
import { pasteAddress } from "@renderer/lib/paste-address";
import { Problem, useAttempt } from "../shared/attempt";
import { SettingRow, ChoiceSetting } from "../shared/setting-fields";

/** Do I need it, what does it add, and where do I get it. */
export function BrowserExtension(props: { extension: Extension }) {
  if (!companion() || props.extension.status?.extensionAvailable === false)
    return null;
  return <Connection extension={props.extension} />;
}

/** Reuse the same pairing flow beside the source that needs it. */
export function MeetingTabSetup() {
  const extension = useExtension();
  if (!companion() || extension.status?.extensionAvailable === false)
    return (
      <SettingRow
        label="Browser extension unavailable"
        hint="Choose another call source to hear the meeting."
      >
        {null}
      </SettingRow>
    );
  return <Connection extension={extension} forAudio />;
}

function Connection({
  extension,
  forAudio,
}: {
  extension: Extension;
  forAudio?: boolean;
}) {
  const { status, setStatus, attempt, problem } = extension;
  const [setting, setUp] = useState(false);
  const state = status && extensionState(status, forAudio);
  const confirmation = useRef<HTMLSpanElement>(null);
  // The button that opened setup disappears on success. Return the keyboard
  // to the confirmation instead, also when setup is inside Settings.
  useEffect(() => {
    if (setting && state?.connected) {
      setUp(false);
      confirmation.current?.focus({ preventScroll: true });
      confirmation.current?.scrollIntoView({ block: "nearest" });
    }
  }, [setting, state?.connected]);
  const begin = () =>
    void attempt(async () => {
      const next = await startPairing();
      if (next) setStatus(next);
      setUp(true);
    });
  return (
    <>
      {state ? (
        <ConnectionRow
          state={state}
          forAudio={!!forAudio}
          begin={begin}
          confirmation={confirmation}
        />
      ) : problem ? null : (
        <SettingRow label="Checking your browser…">{null}</SettingRow>
      )}
      {status && setting ? (
        <ExtensionSetup
          status={status}
          attempt={attempt}
          problem={problem}
          done={() => setUp(false)}
        />
      ) : (
        <Problem text={problem} />
      )}
    </>
  );
}

function ConnectionRow({
  state,
  forAudio,
  begin,
  confirmation,
}: {
  state: ReturnType<typeof extensionState>;
  forAudio: boolean;
  begin: () => void;
  confirmation: RefObject<HTMLSpanElement | null>;
}) {
  if (forAudio && state.action)
    return (
      <AudioSetupAction label={state.label} hint={state.hint} begin={begin} />
    );
  return (
    <SettingRow
      layout="fit"
      label={forAudio ? state.label : "Browser extension · " + state.label}
      hint={
        state.connected ? (
          <span
            ref={confirmation}
            role="status"
            tabIndex={-1}
            className="scroll-my-4"
          >
            {state.hint}
          </span>
        ) : (
          state.hint
        )
      }
    >
      {state.action ? (
        <Button type="button" size="sm" variant="soft" onClick={begin}>
          {state.action}
        </Button>
      ) : null}
    </SettingRow>
  );
}

/** In the narrow call setup column the action comes before the explanation. */
function AudioSetupAction({
  label,
  hint,
  begin,
}: {
  label: string;
  hint: string;
  begin: () => void;
}) {
  return (
    <div className="grid gap-1 border-t border-(--surface-panel-border) pt-2 pb-3 last:pb-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-(length:--text-body) font-medium text-foreground">
          {label}
        </h4>
        <Button type="button" size="sm" variant="soft" onClick={begin}>
          Set up extension
        </Button>
      </div>
      <p className="text-(length:--text-small) leading-5 text-foreground-soft">
        {hint}
      </p>
    </div>
  );
}

type Extension = ReturnType<typeof useExtension>;

/** The browser extension as it is now, followed while the settings are open. */
export function useExtension() {
  const [status, setStatus] = useState<CompanionStatus>();
  const { attempt, problem } = useAttempt();
  useEffect(() => {
    const bridge = companion();
    if (!bridge) return;
    let open = true;
    const show = (next: CompanionStatus) => {
      if (open) setStatus(next);
    };
    void attempt(async () => show(await bridge.getStatus()));
    const stop = bridge.onStatusChanged(show);
    return () => {
      open = false;
      stop();
    };
    // Once, when the settings open.
  }, []);
  return { status, setStatus, attempt, problem };
}

const PAIRING_NOTE =
  "Pairing lets Job Finder switch to this browser if needed. To opt out, choose Job Finder → Settings → App & device → Built-in browser only.";

export function extensionState(status: CompanionStatus, forAudio = false) {
  const browser = status.pairedBrowsers.find(
    ({ id }) => id === status.pinnedBrowserId,
  );
  const name = browser?.name ?? "your browser";
  if (browser?.connected)
    return browser.updateRequired
      ? {
          label: "Needs a reload",
          hint: `Nestor was updated. Press the reload arrow on the Nestor card on ${name}’s Extensions page.`,
        }
      : {
          label: "Connected to " + name,
          hint: forAudio
            ? "On the meeting tab, choose Nestor in the browser’s Extensions menu to share sound and pictures."
            : "Choose Nestor in the meeting tab’s Extensions menu to see it behind other tabs.",
          connected: true,
        };
  if (browser)
    return {
      label: "Not connected right now",
      hint: `Open ${name} and Nestor connects by itself. If it doesn’t, check on its Extensions page that Developer mode and Nestor are on.`,
      action: "Set it up again",
    };
  return {
    label: "Not set up",
    hint:
      (forAudio
        ? "To skip the extension, select All apps or your meeting app under Call source. "
        : "Optional for Chrome and Edge. Isolate one tab’s audio and capture it behind other tabs. ") +
      PAIRING_NOTE,
    action: "Set it up",
  };
}

/** Only the main window has it, and only where the app can use a browser. */
const companion = () => window.nestor.browser?.companion;

/** Opens something on this computer, or says that it didn't. */
async function opened(result: Promise<{ launched: boolean }> | undefined) {
  if (!(await result)?.launched)
    throw new Error("That didn’t open. Try again, or open it yourself.");
}

function Step({
  children,
  action,
  open,
  note,
}: {
  children: ReactNode;
  action: string;
  open: (() => void) | undefined;
  note?: string | undefined;
}) {
  return (
    <li className="text-(length:--text-small) leading-5 text-foreground">
      <div className="grid gap-2">
        <span>{children}</span>
        {open ? (
          <Button
            size="sm"
            variant="soft"
            className="justify-self-start"
            onClick={open}
          >
            {action}
          </Button>
        ) : null}
        {note ? (
          <span role="status" className="text-foreground-soft">
            {note}
          </span>
        ) : null}
      </div>
    </li>
  );
}

/** The two things only the person can do in their browser. The rest follows by itself. */
function Steps({
  status,
  attempt,
}: {
  status: CompanionStatus;
  attempt: ReturnType<typeof useAttempt>["attempt"];
}) {
  const profiles = status.detectedProfiles;
  const [chosen, choose] = useState<string>();
  const profile =
    profiles.find(({ key }) => key === chosen) ??
    profiles.find((item) => item.isDefaultSystemBrowser) ??
    profiles[0];
  const [copied, setCopied] = useState<string>();
  const page = () =>
    void attempt(async () => {
      const result = companion()?.launchProfile({
        profileKey: profile!.key,
        openExtensionsPage: true,
      });
      await opened(result);
      setCopied((await result)?.copiedAddress);
    });
  const folder = () =>
    void attempt(() => opened(companion()?.revealExtensionFolder()));
  return (
    <>
      {profile && profiles.length > 1 ? (
        <ChoiceSetting
          label="Browser"
          hint="The one you join meetings with."
          value={profile.key}
          options={profiles.map((item) => ({
            value: item.key,
            label: item.browserLabel + " · " + item.profileLabel,
          }))}
          onChange={choose}
        />
      ) : null}
      <SettingRow
        layout="below"
        label="Two steps in your browser"
        hint="Nestor usually connects automatically after the second step."
        footer={
          <ol className="grid list-decimal gap-3 pl-5">
            <Step
              action="Open the Extensions page"
              open={profile && page}
              note={copied && pasteAddress(copied)}
            >
              In Chrome or Edge, turn on Developer mode at the top right. Leave
              it on, or the browser turns Nestor off.
            </Step>
            <Step action="Show the folder" open={folder}>
              Drag the highlighted browser-extension folder from{" "}
              {desktopPlatform() === "darwin"
                ? "Finder"
                : "the window that opens"}{" "}
              onto the Extensions page.
            </Step>
          </ol>
        }
      >
        {null}
      </SettingRow>
    </>
  );
}

/** The steps, and the wait for the extension to connect by itself. */
function ExtensionSetup({
  status,
  attempt,
  problem,
  done,
}: {
  status: CompanionStatus;
  attempt: ReturnType<typeof useAttempt>["attempt"];
  problem: string;
  done: () => void;
}) {
  const { pairing } = status;
  const cancel = () => {
    done();
    void attempt(async () => companion()?.cancelPairing());
  };
  return (
    <Dialog
      open
      title="Set up the browser extension"
      size="lg"
      onClose={cancel}
    >
      <Steps status={status} attempt={attempt} />
      <SettingRow
        layout="fit"
        label={pairing ? "Waiting for the extension" : "This took too long"}
        hint={
          pairing ? (
            <>
              Still waiting? Open your browser’s Extensions menu, choose Nestor
              and enter{" "}
              <span className="font-semibold whitespace-nowrap text-foreground tabular-nums select-all">
                {pairing.code}
              </span>
              .
            </>
          ) : (
            "Start again and Nestor waits another five minutes."
          )
        }
      >
        <div className="flex items-center gap-2">
          {pairing ? (
            <Spinner className="size-4" />
          ) : (
            <Button
              size="sm"
              variant="soft"
              onClick={() => void attempt(startPairing)}
            >
              Start again
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={cancel}>
            Cancel
          </Button>
        </div>
      </SettingRow>
      <Problem text={problem} />
    </Dialog>
  );
}

/** Lets the extension in for five minutes. */
const startPairing = async () =>
  companion()?.startPairing({ profileKey: null });
