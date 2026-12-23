import type { LiveAssistantSettings } from "@nestor/contracts";
import {
  AI_REQUESTS,
  needs,
  SettingRow,
  SettingsSection,
  ToggleSetting,
  type SaveSettings,
} from "./setting-fields";
import { AdvancedSettings, turnedOn } from "./advanced-settings";
import { PrivacyAccess } from "./privacy-access";
import { BrowserExtension } from "../meeting/browser-extension";
import { extensionState, useExtension } from "../meeting/use-extension";
import { answerModeHint, QuestionMode } from "../session/question-mode";

type Questions = LiveAssistantSettings["questions"];

/** What happens when the other side finishes saying something. */
export function QuestionSettings(props: {
  settings: LiveAssistantSettings;
  save: SaveSettings;
}) {
  const { questions, capture } = props.settings;
  const extension = useExtension();
  const { status } = extension;
  const save = (patch: Partial<Questions>) => props.save({ questions: patch });
  return (
    <>
      <SettingsSection
        title="Questions"
        detail="What Nestor does when someone asks you something."
      >
        <SettingRow label="Answer mode" hint={answerModeHint(questions.mode)}>
          <QuestionMode bare mode={questions.mode} />
        </SettingRow>
        <ToggleSetting
          label="Screen questions"
          hint="When they ask about something on screen, a picture of the connected meeting goes to your AI with the question."
          footer={<PrivacyAccess page="screen" />}
          checked={questions.screenQuestions}
          onChange={(screenQuestions) => save({ screenQuestions })}
        />
        {capture.systemAudio ? (
          <ToggleSetting
            label="Speaker names"
            hint="Uses the names the meeting shows for who is talking. Unsure ones stay “Interviewer” or “Them”."
            tags={[needs("a connected meeting")]}
            checked={questions.speakerNames}
            onChange={(speakerNames) => save({ speakerNames })}
          />
        ) : (
          <SettingRow
            label="Speaker names"
            hint="Turn on Call audio first. Without it there is nobody else’s speech to name."
          >
            {null}
          </SettingRow>
        )}
        <AdvancedQuestions
          {...props}
          save={save}
          saveAll={props.save}
          connected={!!status && !!extensionState(status).connected}
        />
      </SettingsSection>
      <BrowserExtension extension={extension} />
    </>
  );
}

/** Chat and picture details most calls never need. */
function AdvancedQuestions({
  settings,
  save,
  saveAll,
  connected,
}: {
  settings: LiveAssistantSettings;
  save: (patch: Partial<Questions>) => Promise<void>;
  saveAll: SaveSettings;
  /** The browser extension is. Without it, what needs it does nothing. */
  connected: boolean;
}) {
  const { questions, interviewTools } = settings;
  const missing = connected ? [] : [needs("the browser extension")];
  return (
    <AdvancedSettings
      note={turnedOn([
        interviewTools.closingQuestions,
        questions.meetingChat,
        questions.cropPresentation,
      ])}
    >
      <ToggleSetting
        label="Questions to ask them"
        hint="Suggests two when they ask if you have any questions."
        tags={[AI_REQUESTS]}
        checked={interviewTools.closingQuestions}
        onChange={(closingQuestions) =>
          saveAll({ interviewTools: { closingQuestions } })
        }
      />
      <ToggleSetting
        label="Send only the shared screen"
        hint="Cuts people and chat out of meeting pictures. If its edges aren’t clear, Nestor asks before sending the whole tab."
        tags={missing}
        checked={questions.cropPresentation}
        onChange={(cropPresentation) => save({ cropPresentation })}
      />
      <ToggleSetting
        label="Meeting chat"
        hint="Adds a line above the chat box that opens the last three chat messages. Click one to add it to your question."
        tags={missing}
        checked={questions.meetingChat}
        onChange={(meetingChat) => save({ meetingChat })}
      />
    </AdvancedSettings>
  );
}
