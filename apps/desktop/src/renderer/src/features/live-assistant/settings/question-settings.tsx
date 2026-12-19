import { BrowserOptions } from "../session/browser-options";
import { ShareSettings } from "../session/share-settings";
import {
  LIVE_DEFAULT_PAUSE_MS,
  type LiveAssistantSettings,
} from "@nestor/contracts";
import {
  AI_REQUESTS,
  ChoiceSetting,
  download,
  needs,
  screenPermission,
  SettingsSection,
  TextSetting,
  ToggleSetting,
  type SaveSettings,
} from "./setting-fields";
import { AdvancedSettings, turnedOn } from "./advanced-settings";

import { QuestionMode } from "../session/question-mode";

type Questions = LiveAssistantSettings["questions"];
type SaveQuestions = (patch: Partial<Questions>) => Promise<void>;

/** What happens when the other side finishes saying something. */
export function QuestionSettings(props: {
  settings: LiveAssistantSettings;
  save: SaveSettings;
}) {
  const { questions, interviewTools } = props.settings;
  const save: SaveQuestions = (patch) => props.save({ questions: patch });
  return (
    <SettingsSection
      title="Questions"
      detail="What Nestor does when the other person asks something."
    >
      <QuestionMode mode={questions.mode} smart={questions.smart} showHint />
      <ToggleSetting
        label="Smart questions"
        hint="Skips small talk and spots follow-ups by sending short speech excerpts to your Compaction model."
        tags={[AI_REQUESTS]}
        checked={questions.smart}
        onChange={(smart) => save({ smart })}
      />
      <ToggleSetting
        label="Group follow-ups"
        hint="Adds a clarification to the question before it, within 20 seconds (a minute with Smart questions)."
        checked={questions.joinFollowUps}
        onChange={(joinFollowUps) => save({ joinFollowUps })}
      />
      <ChoiceSetting
        label="Visual questions"
        value={questions.visuals}
        options={[
          { value: "manual", label: "Manual" },
          { value: "suggest", label: "Suggest screenshot" },
          { value: "automatic", label: "Automatic" },
        ]}
        hint="Whether a screenshot of the shared window goes with questions about the screen. Pick the window in Quick settings each call."
        tags={screenPermission()}
        onChange={(visuals) => void save({ visuals })}
      />
      <ToggleSetting
        label="Show speaker names"
        hint="Labels lines with the meeting’s names instead of Them. Names are saved with the transcript."
        tags={[needs("call audio")]}
        checked={questions.speakerNames}
        onChange={(speakerNames) => save({ speakerNames })}
      />
      <ToggleSetting
        label="Track multi-part questions"
        hint="Shows a checklist when one question has several parts, and answers them in order."
        checked={interviewTools.trackParts}
        onChange={(trackParts) =>
          props.save({ interviewTools: { trackParts } })
        }
      />
      <ToggleSetting
        label="Questions to ask back"
        hint="Suggests two questions of your own when they invite them."
        tags={[AI_REQUESTS]}
        checked={interviewTools.closingQuestions}
        onChange={(closingQuestions) =>
          props.save({ interviewTools: { closingQuestions } })
        }
      />
      <AdvancedQuestions questions={questions} save={save} />
    </SettingsSection>
  );
}

/** Browser, screen-share, name-finding and timing options, folded away. */
function AdvancedQuestions({
  questions,
  save,
}: {
  questions: Questions;
  save: SaveQuestions;
}) {
  return (
    <AdvancedSettings
      note={turnedOn([
        questions.visuals !== "manual" && questions.followShare,
        questions.participants,
        questions.meetingChat,
        questions.cropPresentation,
        questions.discoverMeetings,
        questions.captionNames,
        questions.visualSpeaker,
        questions.recoverOverlap,
      ])}
    >
      <ShareSettings questions={questions} save={(patch) => void save(patch)} />
      <BrowserOptions
        questions={questions}
        save={(patch) => void save(patch)}
      />
      <ToggleSetting
        label="Suggest meeting sources"
        hint="Points out the likely meeting window or tab when a call starts. You still choose."
        checked={questions.discoverMeetings}
        onChange={(discoverMeetings) => save({ discoverMeetings })}
      />
      <NameSources questions={questions} save={save} />
      <TextSetting
        label="Pause before sending or suggesting (ms)"
        hint={`How long a silence ends their question. Default ${LIVE_DEFAULT_PAUSE_MS} ms; raise it if they pause mid-sentence. Answer now never waits.`}
        value={String(questions.waitForPauseMs)}
        onSave={(value) => save({ waitForPauseMs: Number(value) })}
      />
      <TextSetting
        label="Suggestions to keep"
        hint="Older suggestions drop off; the newest stays on top."
        value={String(questions.maxSuggestions)}
        onSave={(value) => save({ maxSuggestions: Number(value) })}
      />
    </AdvancedSettings>
  );
}

/** Extra ways to find a speaker’s name; each one turns speaker names on. */
function NameSources({
  questions,
  save,
}: {
  questions: Questions;
  save: SaveQuestions;
}) {
  const withNames = (patch: Partial<Questions>, on: boolean) =>
    save(
      on && !questions.speakerNames ? { ...patch, speakerNames: true } : patch,
    );
  const turnsOn = questions.speakerNames ? "" : " Turns on Show speaker names.";
  return (
    <>
      <ToggleSetting
        label="Caption names"
        hint={
          "Reads the speaker from the meeting’s live captions when no tile is labeled. Turn captions on in the meeting app." +
          turnsOn
        }
        checked={questions.captionNames}
        onChange={(captionNames) => withNames({ captionNames }, captionNames)}
      />
      <ToggleSetting
        label="Active tile border"
        hint={
          "As a last resort, uses the one highlighted video tile. Looks at the meeting window locally and keeps nothing." +
          turnsOn
        }
        tags={screenPermission()}
        checked={questions.visualSpeaker}
        onChange={(visualSpeaker) =>
          withNames({ visualSpeaker }, visualSpeaker)
        }
      />
      <ToggleSetting
        label="Separate overlapping voices"
        hint={
          "Experimental. Splits short moments when two people talk at once. Review those lines before sending." +
          turnsOn
        }
        tags={[download("20 MB")]}
        checked={questions.recoverOverlap}
        onChange={(recoverOverlap) =>
          withNames({ recoverOverlap }, recoverOverlap)
        }
      />
    </>
  );
}
