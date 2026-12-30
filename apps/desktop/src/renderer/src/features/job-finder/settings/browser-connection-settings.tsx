import { Button } from "@renderer/components/ui/button";
import {
  FeedbackLine,
  PairedBrowserRow,
  PairingCard,
  Pill,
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
  const { status, feedback } = connection;
  const { detected, selectedProfile, chooseProfile } = profiles;
  return (
    <div className="grid min-w-0">
      <ProfilePickerRow
        loading={status === null}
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
  const statusPill = pinned ? (
    pinnedOnline ? (
      <Pill tone="positive">Connected · {pinned.name}</Pill>
    ) : (
      <Pill tone="warning">Pinned browser closed</Pill>
    )
  ) : paired.length > 0 ? (
    busy?.startsWith("pin:") ? (
      <Pill tone="neutral">Selecting browser…</Pill>
    ) : (
      <Pill tone="warning">Connected · choose a browser below</Pill>
    )
  ) : (
    <Pill tone="neutral">Not connected yet</Pill>
  );
  const pinnedOffline = Boolean(pinned) && !pinnedOnline;

  return (
    <>
      {/* Status pills share the row with 32px compact buttons, so they
                take the same 32px tier (K2) instead of sitting ~26px tall. */}
      <div className="flex min-w-0 flex-wrap items-center gap-2 [&>[data-external-browser-status]]:h-8">
        {statusPill}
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
            variant="outline"
          >
            Open pinned browser
          </Button>
        ) : null}
        {pairing ? null : (
          <Button
            disabled={busy !== null}
            onClick={() => void startPairing()}
            size="compact"
            variant={paired.length > 0 ? "outline" : "primary"}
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

function ConnectedBrowserList({
  connection,
  profiles,
  pairedActions,
}: BrowserConnectionProps) {
  const { companion, launch, busy } = connection;
  const { paired, pinned, pin } = profiles;
  const { copiedExtensionsUrl, copyExtensionsUrl, testBrowser, unpair, tests } =
    pairedActions;
  if (paired.length === 0) return null;
  return (
    <ul aria-label="Connected browsers" className="grid min-w-0 gap-2">
      {paired.map((browser) => (
        <PairedBrowserRow
          browser={browser}
          copiedExtensionsUrl={copiedExtensionsUrl}
          disabled={busy !== null}
          isPinned={browser.id === pinned?.id}
          key={browser.id}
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

import { ProfilePickerRow } from "./settings-browser-profile-picker";
