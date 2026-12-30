import type {
  ApplicationDetails,
  ApplicationReviewAnswer,
} from "@nestor/contracts";
import { Disclosure } from "@renderer/components/ui/disclosure";
import { CopyButton } from "../shared/copy-button";
import { allAnswersText, AnswerRow, Step } from "./browser-finish-details";

export function BrowserAnswerSheet({
  record,
  props,
  n,
  profileDetails,
  answers,
  letter,
  letterGroundedIn,
}: {
  record: ApplicationDetails | null | undefined;
  props: {
    blockedUrl?: string;
    resourcesOnly?: boolean;
    record: ApplicationDetails | null | undefined;
    disabled: boolean;
    onOpen: (browser: "own" | "nestor") => void;
    onSettle: ((sent: boolean) => void) | null;
  };
  n: number;
  profileDetails: ApplicationReviewAnswer[];
  answers: ApplicationReviewAnswer[];
  letter: {
    text: string;
    groundedIn: string[];
    reviewReason?: string | undefined;
    needsRefresh?: boolean | undefined;
    fields?: string[] | undefined;
  } | null;
  letterGroundedIn: string[];
}) {
  return (
    <Step
      aside={
        record ? (
          <CopyButton
            accessibleName="answer sheet"
            disabled={props.disabled}
            label="Copy"
            size="compact"
            text={allAnswersText(record)}
            variant="outline"
          />
        ) : null
      }
      n={n}
      title="Answer sheet"
    >
      {profileDetails.length ? (
        <section className="grid gap-2" data-own-browser-profile>
          <h4 className="text-sm font-medium">Profile details to copy</h4>
          <p className="text-sm text-foreground-soft">
            Nestor has no record of entering these details on the form.
          </p>
          <ul
            aria-label="Profile details to copy"
            className="divide-y divide-(--surface-panel-border) rounded-(--radius-field) border border-(--surface-panel-border)"
          >
            {profileDetails.map((answer) => (
              <AnswerRow
                answer={answer}
                disabled={props.disabled}
                key={answer.fieldKey}
                record={record}
              />
            ))}
          </ul>
        </section>
      ) : null}
      {answers.length ? (
        <p className="text-sm text-foreground-soft">
          {answers.length === 1 ? "1 answer" : `${answers.length} answers`}, in
          the form’s order. For a choice, pick the option shown.
        </p>
      ) : null}
      {answers.length > 0 ? (
        <ul
          aria-label="Prepared answers"
          className="divide-y divide-(--surface-panel-border) rounded-(--radius-field) border border-(--surface-panel-border)"
        >
          {answers.map((answer, index) => (
            <AnswerRow
              answer={answer}
              disabled={props.disabled}
              key={answer.fieldKey ?? `${answer.question}:${index}`}
              record={record}
            />
          ))}
        </ul>
      ) : null}
      {letter ? (
        <Disclosure
          className="text-sm"
          contentClassName="grid gap-2 pl-7.5"
          summary="Cover letter"
        >
          <p className="whitespace-pre-wrap break-words text-foreground [overflow-wrap:anywhere]">
            {letter.text}
          </p>
          {letterGroundedIn.length > 0 ? (
            <p
              className="break-words text-xs text-foreground-muted"
              data-own-browser-grounded-in
            >
              Based on {letterGroundedIn.join(" · ")}
            </p>
          ) : null}
          <div>
            <CopyButton
              accessibleName="cover letter"
              disabled={props.disabled}
              size="compact"
              text={letter.text}
              variant="outline"
            />
          </div>
        </Disclosure>
      ) : null}
    </Step>
  );
}
