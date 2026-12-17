import { BrowserOptions } from "../session/browser-options";
import { ShareSettings } from "../session/share-settings";
import {
  LIVE_DEFAULT_PAUSE_MS,
  type LiveAssistantSettings,
} from "@nestor/contracts";
import {
  ToggleSetting,
  ChoiceSetting,
  SettingsSection,
  TextSetting,
  type SaveSettings,
} from "./setting-fields";

import { QuestionMode } from "../session/question-mode";

/** What happens when the other side finishes saying something. */
export function QuestionSettings(props: {
  settings: LiveAssistantSettings;
  save: SaveSettings;
}) {
  const { questions } = props.settings;
  const save = (patch: Partial<LiveAssistantSettings["questions"]>) =>
    props.save({ questions: patch });
  return (
    <SettingsSection title="Questions">
      <QuestionMode mode={questions.mode} smart={questions.smart} showHint />
      <ToggleSetting
        label="Group follow-ups"
        hint="Add clarifications to the same question for up to 20 seconds. Smart questions keeps unfinished setups for up to a minute. Your edits stay in place."
        checked={questions.joinFollowUps}
        onChange={(joinFollowUps) => save({ joinFollowUps })}
      />
      <ToggleSetting
        label="Smart questions"
        hint="Filter small talk and identify follow-ups with the Compaction model, or Chat if shared. Sends short speech excerpts after pauses in Suggest and Automatic. May use credits."
        checked={questions.smart}
        onChange={(smart) => save({ smart })}
      />
      <ToggleSetting
        label="Track multi-part questions"
        hint="Show a checklist for distinct questions and ask AI to address each part in order."
        checked={props.settings.interviewTools.trackParts}
        onChange={(trackParts) =>
          props.save({ interviewTools: { trackParts } })
        }
      />
      <ToggleSetting
        label="Questions to ask back"
        hint="When invited, suggest two questions based on the interview. Uses your answer mode."
        checked={props.settings.interviewTools.closingQuestions}
        onChange={(closingQuestions) =>
          props.save({ interviewTools: { closingQuestions } })
        }
      />
      <ChoiceSetting
        label="Visual questions"
        value={questions.visuals}
        options={[
          { value: "manual", label: "Manual" },
          { value: "suggest", label: "Suggest screenshot" },
          { value: "automatic", label: "Automatic" },
        ]}
        hint="Choose a window or tab in Quick settings each call. Automatic sends that selection to the screenshot model for visual questions in Automatic answer mode when sharing is detected. Otherwise you choose."
        onChange={(visuals) => void save({ visuals })}
      />
      <BrowserOptions
        questions={questions}
        save={(patch) => void save(patch)}
      />
      <ShareSettings questions={questions} save={(patch) => void save(patch)} />
      <ToggleSetting
        label="Suggest meeting sources"
        hint="Suggest meeting windows and count likely meeting tabs in your paired browser at call start or resume. You choose the source."
        checked={questions.discoverMeetings}
        onChange={(discoverMeetings) => save({ discoverMeetings })}
      />
      <Names questions={questions} save={save} />
      <TextSetting
        label="Pause before sending or suggesting (ms)"
        hint={`Default is ${LIVE_DEFAULT_PAUSE_MS} ms. Choose 200–30,000 ms. Increase it for mid-sentence pauses. Smart questions can take up to one extra pause (max 2 seconds). Answer now skips both waits.`}
        value={String(questions.waitForPauseMs)}
        onSave={(value) => save({ waitForPauseMs: Number(value) })}
      />
      <TextSetting
        label="Suggestions to keep"
        hint="Older ones drop off; the newest is always on top."
        value={String(questions.maxSuggestions)}
        onSave={(value) => save({ maxSuggestions: Number(value) })}
      />
    </SettingsSection>
  );
}

function Names({
  questions,
  save,
}: {
  questions: LiveAssistantSettings["questions"];
  save: (patch: Partial<LiveAssistantSettings["questions"]>) => Promise<void>;
}) {
  return (
    <>
      {" "}
      <ToggleSetting
        label="Show speaker names"
        hint="With call audio, use the selected meeting’s speaker labels when available. Names are saved with the transcript and may be included in AI context. Uncertain speech stays labeled Them."
        checked={questions.speakerNames}
        onChange={(speakerNames) => save({ speakerNames })}
      />
      {questions.speakerNames ? (
        <>
          <ToggleSetting
            label="Separate overlapping voices"
            hint="Experimental · Requires Parakeet live English. Use available participant tracks from the connected audio tab or retry short overlaps locally. Downloads Conv-TasNet (20 MB). Review results before sending."
            checked={questions.recoverOverlap}
            onChange={(recoverOverlap) => save({ recoverOverlap })}
          />
          <ToggleSetting
            label="Caption names"
            hint="If no active speaker is labeled, try names from visible meeting captions. Turn captions on in the meeting app."
            checked={questions.captionNames}
            onChange={(captionNames) => save({ captionNames })}
          />
          <ToggleSetting
            label="Active tile border"
            hint="As a last resort, check for one highlighted, named tile. This may sample the selected window locally. Samples are discarded."
            checked={questions.visualSpeaker}
            onChange={(visualSpeaker) => save({ visualSpeaker })}
          />
        </>
      ) : null}
    </>
  );
}
