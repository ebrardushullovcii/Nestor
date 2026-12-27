import { OwnSpeech, StandingInstructions } from "./answer-style";
import type { LiveAssistantSettings } from "@nestor/contracts";
import {
  AI_REQUESTS,
  needs,
  SettingRow,
  SettingsSection,
  ToggleSetting,
  type SaveSettings,
  AdvancedSettings,
} from "../shared/setting-fields";
import { PrivacyAccess } from "../readiness/privacy-access";
import {
  BrowserExtension,
  extensionState,
  useExtension,
} from "../meeting/browser-extension";
import { answerModeHint, QuestionMode } from "../session/question-mode";

type Questions = LiveAssistantSettings["questions"];

/** What happens when the other side finishes saying something. */
export function AnswerSettings(props: {
  settings: LiveAssistantSettings;
  save: SaveSettings;
}) {
  const { questions } = props.settings;
  const extension = useExtension();
  const { status } = extension;
  const save = (patch: Partial<Questions>) => props.save({ questions: patch });
  return (
    <>
      <SettingsSection
        title="Answers"
        detail="What Nestor does when someone asks you something."
      >
        <SettingRow
          layout="fit"
          label="Answer mode"
          hint={answerModeHint(questions.mode)}
        >
          <QuestionMode bare mode={questions.mode} />
        </SettingRow>
        <StandingInstructions {...props} />
        <OwnSpeech {...props} />
        <ToggleSetting
          label="Screen questions"
          hint="When they ask about something on screen, a picture of the connected meeting goes to your AI with the question."
          footer={<PrivacyAccess page="screen" pictures />}
          checked={questions.screenQuestions}
          onChange={(screenQuestions) => save({ screenQuestions })}
        />
        <AdvancedAnswers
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

/** Names, chat and picture details most calls never need. */
function AdvancedAnswers({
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
  const { questions, interviewTools, capture } = settings;
  const missing = connected ? [] : [needs("the browser extension")];
  return (
    <AdvancedSettings>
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
