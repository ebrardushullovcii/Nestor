import { useCallback, useState } from "react";
import { Button } from "@renderer/components/ui/button";
import { ProfilePickerRow } from "./settings-browser-profile-picker";
import {
  type Feedback,
  FeedbackLine,
  PairedBrowserRow,
  PairingCard,
  BrowserConnectionStatus,
} from "./settings-external-browser-parts";

import type { BrowserCompanionBridge } from "@nestor/contracts";

import type { BrowserConnection } from "./use-browser-connection";
import type { BrowserProfileSelection } from "./use-browser-profile-selection";
import type { useBrowserPairing } from "./use-browser-pairing";
import type { usePairedBrowserActions } from "./use-paired-browser-actions";

type BrowserConnectionProps = {
  connection: BrowserConnection & { companion: BrowserCompanionBridge };
  profiles: BrowserProfileSelection;
  pairingActions: ReturnType<typeof useBrowserPairing>;
  pairedActions: ReturnType<typeof usePairedBrowserActions>;
};

export function BrowserConnectionSettings(props: BrowserConnectionProps) {
  const { connection, profiles } = props;
  const { status, statusReadFailed, feedback } = connection;
  const { detected, selectedProfile, chooseProfile } = profiles;
  return (
    <div className="grid min-w-0">
      <ProfilePickerRow
        loading={status === null && !statusReadFailed}
        failed={status === null && statusReadFailed}
        onChoose={(key) => void chooseProfile(key)}
        profiles={detected}
        selected={selectedProfile}
      />

      <div className="grid min-w-0 gap-3 border-t border-(--border) py-3 last:pb-0">
        <BrowserConnectionControls {...props} />
        <FeedbackLine feedback={feedback} testId="external-browser-feedback" />
        <ConnectedBrowserList {...props} />
      </div>
    </div>
  );
}

function BrowserConnectionControls({
  connection,
  profiles,
  pairingActions,
}: BrowserConnectionProps) {
  const { companion, launch, busy } = connection;
  const { pinned, paired, pinnedOnline, pairing, selectedProfile } = profiles;
  const { copied, startPairing, cancelPairing, copyCode } = pairingActions;
  const status = describeConnection(connection, profiles);
  const pinnedOffline = Boolean(pinned) && !pinnedOnline;

  return (
    <>
      <div className="flex min-h-8 min-w-0 flex-wrap items-center gap-2">
        <BrowserConnectionStatus tone={status.tone}>
          {status.text}
        </BrowserConnectionStatus>
        {pinnedOffline && pinned ? (
          <Button
            disabled={busy !== null}
            onClick={() =>
              void launch(
                "launch-pinned",
                () =>
                  companion.launchProfile({
                    browserId: pinned.id,
                  }),
                `Opening ${pinned.name}…`,
                `Couldn't open ${pinned.name}. Open it yourself, then come back.`,
              )
            }
            size="compact"
            variant="soft"
          >
            Open pinned browser
          </Button>
        ) : null}
        {pairing ? null : (
          <Button
            disabled={busy !== null}
            onClick={() => void startPairing()}
            size="compact"
            variant={paired.length > 0 ? "soft" : "primary"}
          >
            Connect selected browser
          </Button>
        )}
      </div>

      {pairing ? (
        <PairingCard
          copied={copied}
          disabled={busy !== null}
          onCancel={() => void cancelPairing()}
          onCopy={() => void copyCode(pairing.code)}
          onOpenExtensions={() =>
            void launch(
              "launch-extensions",
              () =>
                companion.launchProfile({
                  profileKey:
                    pairing.targetProfileKey ?? selectedProfile?.key ?? null,
                  openExtensionsPage: true,
                }),
              "Opened your browser's extensions page.",
              "Couldn't open your browser. Open it yourself and go to its extensions page.",
            )
          }
          onRevealFolder={() =>
            void launch(
              "reveal",
              () => companion.revealExtensionFolder(),
              "Opened the Nestor extension folder.",
              "Couldn't open the extension folder. Try again.",
            )
          }
          pairing={pairing}
        />
      ) : null}
    </>
  );
}

function describeConnection(
  connection: BrowserConnection,
  { pinned, paired, pinnedOnline, pairing }: BrowserProfileSelection,
): NonNullable<Feedback> {
  if (connection.status === null)
    return connection.statusReadFailed
      ? { tone: "warning", text: "Connection status unavailable" }
      : { tone: "neutral", text: "Checking connection…" };
  if (pinned)
    return pinnedOnline
      ? { tone: "positive", text: `Connected · ${pinned.name}` }
      : { tone: "warning", text: "Pinned browser offline" };
  if (connection.busy?.startsWith("pin:"))
    return { tone: "neutral", text: "Selecting browser…" };
  if (pairing) return { tone: "neutral", text: "Waiting for your browser…" };
  if (paired.some((browser) => browser.connected))
    return { tone: "warning", text: "Choose a connected browser below" };
  if (paired.length > 0)
    return { tone: "neutral", text: "Paired browsers are offline" };
  return { tone: "neutral", text: "Not connected yet" };
}

function ConnectedBrowserList({
  connection,
  profiles,
  pairedActions,
}: BrowserConnectionProps) {
  const { companion, launch, busy } = connection;
  const { paired, pinned, pinnedOnline, pin } = profiles;
  const { copiedExtensionsUrl, copyExtensionsUrl, testBrowser, unpair, tests } =
    pairedActions;
  const [menuContainer, setMenuContainer] = useState<HTMLElement>();
  const attachList = useCallback((list: HTMLUListElement | null) => {
    setMenuContainer(
      list?.closest<HTMLElement>('[role="dialog"][aria-modal="true"]') ??
        undefined,
    );
  }, []);
  if (paired.length === 0) return null;
  return (
    <ul
      aria-label="Connected browsers"
      className="grid min-w-0 divide-y divide-(--surface-panel-border)"
      ref={attachList}
    >
      {paired.map((browser) => (
        <PairedBrowserRow
          browser={browser}
          copiedExtensionsUrl={copiedExtensionsUrl}
          disabled={busy !== null}
          isPinned={browser.id === pinned?.id}
          isInUse={browser.id === pinned?.id && pinnedOnline}
          key={browser.id}
          menuContainer={menuContainer}
          onCopyExtensionsUrl={() => void copyExtensionsUrl()}
          onOpenExtensions={() =>
            void launch(
              `launch-extensions:${browser.id}`,
              () =>
                companion.launchProfile({
                  browserId: browser.id,
                  openExtensionsPage: true,
                }),
              "Opened your browser's extensions page.",
              "Couldn't open your browser. Open it yourself and go to its extensions page.",
            )
          }
          onPin={() => void pin(browser)}
          onRevealFolder={() =>
            void launch(
              "reveal",
              () => companion.revealExtensionFolder(),
              "Opened the Nestor extension folder.",
              "Couldn't open the extension folder. Try again.",
            )
          }
          onTest={() => void testBrowser(browser)}
          onUnpair={() => void unpair(browser)}
          testFeedback={tests[browser.id] ?? null}
          testing={tests[browser.id]?.text === "Checking…"}
        />
      ))}
    </ul>
  );
}
