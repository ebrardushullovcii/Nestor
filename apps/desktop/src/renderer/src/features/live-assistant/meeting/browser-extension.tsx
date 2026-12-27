import type { CompanionStatus } from "@nestor/contracts";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "@renderer/components/ui/button";
import { Spinner } from "@renderer/components/ui/spinner";
import { Problem, useAttempt } from "../shared/attempt";
import {
  SettingRow,
  SettingsSection,
  ChoiceSetting,
} from "../shared/setting-fields";

function State({
  status,
  setUp,
}: {
  status: CompanionStatus;
  setUp: () => void;
}) {
  const { label, hint, action } = extensionState(status);
  return (
    <SettingRow label={label} hint={hint}>
      {action ? (
        <Button size="sm" variant="soft" onClick={setUp}>
          {action}
        </Button>
      ) : null}
    </SettingRow>
  );
}

/** Do I need it, what does it add, and where do I get it. */
export function BrowserExtension(props: { extension: Extension }) {
  const { status, setStatus, attempt, problem } = props.extension;
  const [setting, setUp] = useState(false);
  if (!companion() || status?.extensionAvailable === false) return null;
  // Done, so a browser closed later shows that and not these steps again.
  if (setting && status && extensionState(status).connected) setUp(false);
  const begin = () =>
    void attempt(async () => {
      const next = await startPairing();
      if (next) setStatus(next);
      setUp(true);
    });
  return (
    <SettingsSection
      title="Browser extension"
      detail="Optional. Without it, Nestor takes pictures of the meeting window. With it, Nestor can also see a meeting in Chrome or Edge behind other tabs and windows, and hear only that tab."
    >
      {status && setting ? (
        <ExtensionSetup
          status={status}
          attempt={attempt}
          done={() => setUp(false)}
        />
      ) : status ? (
        <State status={status} setUp={begin} />
      ) : problem ? null : (
        <SettingRow label="Checking your browser…">{null}</SettingRow>
      )}
      <Problem text={problem} />
    </SettingsSection>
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

export function extensionState(status: CompanionStatus) {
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
          hint: "Pictures come from the meeting tab. To see it from behind other tabs, click the Nestor icon on that tab once.",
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
    hint: "You do it once per browser profile. Job Finder may then use this browser too, when a site doesn’t work in its own. You can change that in Job Finder’s settings.",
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
}: {
  children: ReactNode;
  action: string;
  open: (() => void) | undefined;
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
  const page = () =>
    void attempt(() =>
      opened(
        companion()?.launchProfile({
          profileKey: profile!.key,
          openExtensionsPage: true,
        }),
      ),
    );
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
        label="Two steps in your browser"
        hint="Nestor connects by itself after the second one."
        footer={
          <ol className="grid list-decimal gap-3 pl-5">
            <Step action="Open the Extensions page" open={profile && page}>
              On your browser’s Extensions page, turn on Developer mode at the
              top right. Leave it on, or the browser turns Nestor off.
            </Step>
            <Step action="Show the folder" open={folder}>
              Drag the highlighted browser-extension folder onto that page.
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
  done,
}: {
  status: CompanionStatus;
  attempt: ReturnType<typeof useAttempt>["attempt"];
  done: () => void;
}) {
  const { pairing } = status;
  const steps = useRef<HTMLDivElement>(null);
  // They open below the button, where the settings may already end.
  useEffect(() => {
    steps.current?.scrollIntoView({ block: "nearest" });
  }, []);
  return (
    <div ref={steps} className="scroll-mb-4">
      <Steps status={status} attempt={attempt} />
      <SettingRow
        label={pairing ? "Waiting for the extension" : "This took too long"}
        hint={
          pairing ? (
            <>
              Still waiting after the second step? Click the Nestor icon in your
              browser and type{" "}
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
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              done();
              void attempt(async () => companion()?.cancelPairing());
            }}
          >
            Cancel
          </Button>
        </div>
      </SettingRow>
    </div>
  );
}

/** Lets the extension in for five minutes. */
const startPairing = async () =>
  companion()?.startPairing({ profileKey: null });
