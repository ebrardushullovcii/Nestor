import {
  type LiveAssistantSettings,
  type LiveAssistantStatus,
  type LiveInterview,
  type LiveSettingsSection,
} from "@nestor/contracts";
import { useState } from "react";
import { Button } from "@renderer/components/ui/button";
import { Disclosure } from "@renderer/components/ui/disclosure";
import { AttachmentGroup } from "@renderer/components/ui/attachment";
import { answerOverride, answerRoute } from "../models/answer-route";
import { OpenPrivacy } from "../readiness/privacy-access";
import { SpeechDownload } from "../readiness/speech-model";
import { PictureTile } from "../shared/attachment-tile";
import { SettingRow } from "../shared/setting-fields";
import { shortcutText } from "../shared/shortcut-labels";
import { useLiveValue } from "../state/live-store";
import { TestShortcuts } from "./hotkey-settings";
import { ModelTest } from "./model-settings";
import { SoundCheck } from "./sound-check";

interface TestProps {
  settings: LiveAssistantSettings;
  status: LiveAssistantStatus;
  interview: LiveInterview;
  expanded: boolean;
  select: (section: LiveSettingsSection) => void;
}

/** A local window check is separate from testing image support with a generated chart. */
function WindowCheck() {
  const [busy, setBusy] = useState(false);
  const [preview, show] = useState<{ file: Blob; name: string; ms: number }>();
  const [failed, fail] = useState(false);
  const access = useLiveValue((view) => view.access?.screenRecording);
  async function capture() {
    setBusy(true);
    show(undefined);
    fail(false);
    const began = performance.now();
    try {
      const { bytes, name, mimeType } =
        await window.nestor.liveAssistant.testScreenshot();
      show({
        file: new Blob([new Uint8Array(bytes)], { type: mimeType }),
        name,
        ms: Math.round(performance.now() - began),
      });
    } catch {
      fail(true);
      void window.nestor.liveAssistant.refreshPrivacy().catch(() => undefined);
    } finally {
      setBusy(false);
    }
  }
  const blocked = access === "denied" || access === "restricted";
  return (
    <SettingRow
      label="Screenshot"
      layout="fit"
      hint="Put a test window behind Nestor. The preview stays here. No extension needed."
      footer={
        preview ? (
          <div className="flex items-center gap-3">
            <AttachmentGroup role="list" aria-label="Local preview">
              <PictureTile
                name={preview.name}
                file={preview.file}
                className="h-16 w-28"
                remove={{ label: "Clear preview", run: () => show(undefined) }}
              />
            </AttachmentGroup>
            <span role="status" className="text-sm">
              {preview.name} · {preview.ms} ms
            </span>
          </div>
        ) : failed ? (
          <div
            className="flex flex-wrap items-center gap-2 text-sm"
            role="alert"
          >
            {blocked ? (
              <>
                Allow screen recording, then try again.{" "}
                <OpenPrivacy page="screen" size="sm" />
              </>
            ) : (
              "Couldn’t capture a window. Make sure another app is visible and try again."
            )}
          </div>
        ) : null
      }
    >
      <Button
        size="sm"
        variant="soft"
        disabled={busy}
        pending={busy}
        onClick={() => void capture()}
      >
        Preview window
      </Button>
    </SettingRow>
  );
}

function AnswerChecks({ status, interview, select }: TestProps) {
  const task = answerOverride(interview) ?? "chat";
  const route = answerRoute(status, interview);
  const vision = answerRoute(status, interview, true);
  return (
    <div className="grid gap-2 py-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-medium">
          {task === "technical" ? "Technical answers" : "Live answers"}
        </span>
        <Button variant="soft" size="sm" onClick={() => select("model")}>
          AI settings
        </Button>
      </div>
      <p className="text-xs text-foreground-soft">
        AI tests use a short prompt or a generated chart. Your provider may
        charge for these requests.
      </p>
      {route.ready ? (
        <ModelTest setup task={task} route={route} model={route.label} />
      ) : (
        <p className="text-sm">
          {route.detail ?? "Choose a connection to test answers."}
        </p>
      )}
      {vision.ready ? (
        <ModelTest setup task="vision" route={vision} model={vision.label} />
      ) : route.ready ? (
        <p className="text-sm">
          Choose a model for screenshots in AI settings.
        </p>
      ) : null}
    </div>
  );
}

export function SetupTests(props: TestProps) {
  const { settings, status, expanded, select } = props;
  const [open, setOpen] = useState(expanded);
  const { capture, hotkeys } = settings;
  const shortcut = hotkeys.add_screenshot;
  return (
    <div className="border-b border-(--surface-panel-border) px-5 py-3">
      <Disclosure
        open={open}
        onOpenChange={setOpen}
        summary="Test my setup"
        size="field"
      >
        {open ? (
          <>
            {capture.microphone || capture.systemAudio ? (
              status.transcription.ready ? (
                <SoundCheck key={JSON.stringify(capture)} settings={settings} />
              ) : (
                <div className="py-3">
                  <SpeechDownload />
                </div>
              )
            ) : (
              <p className="py-2 text-sm text-foreground-soft">
                Audio is off. Turn on a source under Listening to test it.
              </p>
            )}
            <WindowCheck />
            <AnswerChecks
              {...props}
              key={JSON.stringify([
                settings.answer,
                settings.developer,
                status.aiChangedAt,
              ])}
            />
            <TestShortcuts apps={undefined} />
            <div className="flex flex-wrap items-center gap-2 text-xs text-foreground-soft">
              {shortcut
                ? "Add screenshot · " + shortcutText(shortcut)
                : "Add screenshot shortcut is off."}
              <Button
                variant="ghost"
                size="xs"
                onClick={() => select("shortcuts")}
              >
                Edit shortcuts
              </Button>
            </div>
          </>
        ) : null}
      </Disclosure>
    </div>
  );
}
