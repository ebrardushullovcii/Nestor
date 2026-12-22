import type { CompanionStatus } from "@nestor/contracts";
import { useState, type ReactNode } from "react";
import { Button } from "@renderer/components/ui/button";
import { Spinner } from "@renderer/components/ui/spinner";
import type { useAttempt } from "../shell/attempt";
import { ChoiceSetting, SettingRow } from "../settings/setting-fields";

/** Only the main window has it, and only where the app can use a browser. */
export const companion = () => window.nestor.browser?.companion;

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
            variant="secondary"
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
export function ExtensionSetup({
  status,
  attempt,
  done,
}: {
  status: CompanionStatus;
  attempt: ReturnType<typeof useAttempt>["attempt"];
  done: () => void;
}) {
  const { pairing } = status;
  return (
    <>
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
              variant="secondary"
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
    </>
  );
}

/** Lets the extension in for five minutes. */
export const startPairing = async () =>
  companion()?.startPairing({ profileKey: null });
