import { CONFIRM_STEP_DONE_ACTION } from "../../../shared/navigation/job-finder-browser-handoff-copy";
import { EMPLOYER_ANSWER_SCOPE } from "../../../shared/triage-format";
import { OlderWaiting } from "../../list/rows/older-waiting";
import { Bucket } from "./triage-card-frame";
import { writeKey } from "./triage-card-order";

/** A double click can land on a different employer after the first answer saves. */

/**
 * Show shared questions first, followed by employer-specific decisions,
 * browser steps and any writing or files the person still needs to supply.
 */
import type { TriageWorkbenchModel } from "../use-triage-workbench";
export function TriageBuckets({ model }: { model: TriageWorkbenchModel }) {
  const { groups, editor, picked, bulk, render, sections, runUndo } = model;
  const {
    recentGroups,
    employerChoices,
    eligibilityChoices,
    recentPages,
    writeItems,
    olderGroups,
    olderWrites,
    olderPages,
  } = groups;
  const { busy, olderResult, setOlderResult } = editor;
  const { olderUnits, olderIds, olderQuestions, olderQuestionIds, olderRoles } =
    picked;
  const { withSettled, answerCard, writeCard, pageGroup } = render;
  const { recentEmpty } = sections;
  const { bulkAction } = bulk;
  return (
    <>
      {" "}
      {(() => {
        const answerCards = withSettled(
          "answer",
          recentGroups,
          (g) => g.key,
          answerCard,
        );
        return answerCards.length ? (
          <div className="scroll-mt-24" data-needs-group="answer-once">
            <Bucket
              count={recentGroups.length}
              description="Save a reusable answer or choose which company or role gets it."
              title="Answer once"
            >
              {answerCards}
            </Bucket>
          </div>
        ) : null;
      })()}
      {(() => {
        const employerCards = withSettled(
          "employer",
          employerChoices,
          writeKey,
          writeCard,
        );
        return employerCards.length ? (
          <div className="scroll-mt-24" data-needs-group="employer-choice">
            <Bucket
              count={employerChoices.length}
              description={EMPLOYER_ANSWER_SCOPE}
              title="Answer for one employer"
            >
              {employerCards}
            </Bucket>
          </div>
        ) : null;
      })()}
      {eligibilityChoices.length ? (
        <div className="scroll-mt-24" data-needs-group="eligibility">
          <Bucket
            count={eligibilityChoices.length}
            description="Choose whether to apply. Nestor will still answer each employer accurately."
            title="Eligibility decisions"
          >
            {eligibilityChoices.map(writeCard)}
          </Bucket>
        </div>
      ) : null}
      {recentPages.length ? (
        <div className="scroll-mt-24" data-needs-group="browser-steps">
          <Bucket
            count={recentPages.reduce((sum, g) => sum + g.items.length, 0)}
            description={`After finishing the step in Nestor, select “${CONFIRM_STEP_DONE_ACTION}”. If you finish in your own browser, check the employer’s confirmation and record the result here.`}
            title="Browser steps"
          >
            {recentPages.map(pageGroup)}
          </Bucket>
        </div>
      ) : null}
      {(() => {
        const writeCards = withSettled(
          "write",
          writeItems,
          writeKey,
          writeCard,
        );
        return writeCards.length ? (
          <div className="scroll-mt-24" data-needs-group="write-upload">
            <Bucket
              count={writeItems.length}
              description="Answers and files for one employer."
              title="Write or upload"
            >
              {writeCards}
            </Bucket>
          </div>
        ) : null;
      })()}
      {olderIds.length || olderResult ? (
        <OlderWaiting
          busy={busy}
          count={olderUnits.length}
          onlyOlder={recentEmpty}
          questionCards={olderQuestions.length}
          questionIds={olderQuestionIds}
          result={olderResult}
          roles={olderRoles}
          setResult={setOlderResult}
          taskIds={olderIds}
          onAction={bulkAction}
          onUndo={(undoId) => runUndo(undoId)}
        >
          {withSettled("older-answer", olderGroups, (g) => g.key, answerCard)}
          {withSettled("older-write", olderWrites, writeKey, writeCard)}
          {olderPages.map(pageGroup)}
        </OlderWaiting>
      ) : null}
    </>
  );
}
