import type { LiveAssistantSettings } from "@nestor/contracts";
import {
  AI_REQUESTS,
  download,
  needs,
  SettingRow,
  SettingsSection,
  ToggleSetting,
  type SaveSettings,
} from "./setting-fields";
import { AdvancedSettings, turnedOn } from "./advanced-settings";
import { PrivacyAccess } from "./privacy-access";
import { BrowserExtension } from "../meeting/browser-extension";
import { answerModeHint, QuestionMode } from "../session/question-mode";

type Questions = LiveAssistantSettings["questions"];

/** What happens when the other side finishes saying something. */
export function QuestionSettings(props: {
  settings: LiveAssistantSettings;
  save: SaveSettings;
}) {
  const { questions, capture } = props.settings;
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
        <AdvancedQuestions {...props} save={save} saveAll={props.save} />
      </SettingsSection>
      <BrowserExtension />
    </>
  );
}

/** Chat, picture and checking details most calls never need. */
function AdvancedQuestions({
  settings,
  save,
  saveAll,
}: {
  settings: LiveAssistantSettings;
  save: (patch: Partial<Questions>) => Promise<void>;
  saveAll: SaveSettings;
}) {
  const { questions, interviewTools } = settings;
  return (
    <AdvancedSettings
      note={turnedOn([
        questions.checkUnclear === "on",
        interviewTools.closingQuestions,
        questions.meetingChat,
        questions.cropPresentation,
        questions.speakerNames && questions.recoverOverlap,
      ])}
    >
      <ToggleSetting
        label="Check unclear questions"
        hint="When it isn’t clear whether they asked something, your AI gets those words and decides. Off, nothing is checked: only clear questions count, and only clear words about their screen take a picture."
        tags={[AI_REQUESTS]}
        checked={questions.checkUnclear === "on"}
        onChange={(on) => save({ checkUnclear: on ? "on" : "off" })}
      />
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
        tags={[needs("the browser extension")]}
        checked={questions.cropPresentation}
        onChange={(cropPresentation) => save({ cropPresentation })}
      />
      <ToggleSetting
        label="Meeting chat"
        hint="Shows the last three chat messages above the chat box, so you can add one to your question."
        tags={[needs("the browser extension")]}
        checked={questions.meetingChat}
        onChange={(meetingChat) => save({ meetingChat })}
      />
      {questions.speakerNames ? (
        <ToggleSetting
          label="Separate overlapping voices"
          hint="Splits moments when two people talk at once. Experimental, so check those lines."
          tags={[download("20 MB")]}
          checked={questions.recoverOverlap}
          onChange={(recoverOverlap) => save({ recoverOverlap })}
        />
      ) : null}
    </AdvancedSettings>
  );
}
