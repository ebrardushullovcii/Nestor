import { Disclosure } from "@renderer/components/ui/disclosure";
import { type ReactNode } from "react";
import {
  type AiApplyingBehavior,
  type ApplicationAttestationKind,
  type CoverLetterLength,
  type CoverLetterPolicy,
  type CoverLetterPreference,
  type CoverLetterTone,
  type EligibilityConflictBehavior,
  type WrittenAnswerLength,
} from "@nestor/contracts";

import { Field, FieldLabel } from "@renderer/components/ui/field";
import { Input } from "@renderer/components/ui/input";
import { Textarea } from "@renderer/components/ui/textarea";
import { ChoiceCards, type ChoiceCardOption } from "../../shared/fields/choice-cards";
import { FormSelect } from "../../shared/fields/form-select";
import { ToggleField } from "../../shared/fields/toggle-field";

const coverLetterPolicyOptions: readonly ChoiceCardOption<CoverLetterPolicy>[] =
  [
    {
      id: "when_required",
      label: "Only when required",
      detail: "Writes one if the form insists.",
    },
    {
      id: "when_possible",
      label: "Whenever there is room",
      detail: "Writes one for optional fields too.",
    },
    {
      id: "never",
      label: "Never",
      detail: "Leaves letter fields for you.",
    },
  ];

const writtenAnswerLengthOptions: readonly ChoiceCardOption<WrittenAnswerLength>[] =
  [
    {
      id: "short",
      label: "Short",
      detail: "A few direct sentences.",
    },
    {
      id: "full",
      label: "Full",
      detail: "A paragraph or two with specifics.",
    },
  ];

const eligibilityConflictBehaviorOptions: readonly ChoiceCardOption<EligibilityConflictBehavior>[] =
  [
    {
      id: "ask_once",
      label: "Ask for each job",
      detail: "Wait for your decision in Needs you before applying.",
    },
    {
      id: "always_apply",
      label: "Always apply",
      detail: "Apply anyway, giving employers your true details.",
    },
    {
      id: "skip",
      label: "Skip",
      detail: "Don’t apply to these jobs.",
    },
  ];

/**
 * The declarations a form can ask the person to make, in the words the person
 * would use. The first three are the routine ones every applicant accepts and
 * are on by default; the other three say something about the person and stay
 * off until they choose (ADR 0027).
 */
const declarationChoices: ReadonlyArray<{
  kind: ApplicationAttestationKind;
  label: string;
  description: string;
}> = [
  {
    kind: "truthfulness_certification",
    label: "My answers are true",
    description: '"I certify the information I gave is accurate."',
  },
  {
    kind: "privacy_notice_acknowledgement",
    label: "Privacy notice",
    description: '"I have read the candidate privacy notice."',
  },
  {
    kind: "terms_acceptance",
    label: "Site and application agreements",
    description:
      "Accepts required site and application agreements, including arbitration.",
  },
  {
    kind: "background_check_consent",
    label: "Background check",
    description:
      "Ticks background or reference check consent on forms for you. Turn it off to be asked each time.",
  },
  {
    kind: "equal_opportunity_self_identification",
    label: "Self-identification",
    description:
      'Voluntary gender, ethnicity, veteran and disability questions, answered only from your saved answers. A "No" counts as your answer too. Without a saved answer, Nestor picks "Prefer not to say" when a question is required and leaves optional ones blank.',
  },
  {
    kind: "marketing_contact_consent",
    label: "Marketing contact",
    description:
      "Allow employers to contact you about future roles and keep your data for that purpose, including for a stated period. A saved answer for matching terms takes priority.",
  },
];

const toneOptions: ReadonlyArray<{ label: string; value: CoverLetterTone }> = [
  { label: "Plain and professional", value: "plain_professional" },
  { label: "Warm", value: "warm" },
  { label: "Direct and brief", value: "direct" },
  { label: "Formal", value: "formal" },
];

const lengthOptions: ReadonlyArray<{
  label: string;
  value: CoverLetterLength;
}> = [
  { label: "Short — about 120 words", value: "short" },
  { label: "Standard — about a page", value: "standard" },
  { label: "Detailed — a fuller page", value: "detailed" },
];
/**
 * The choices most people set once and leave: closed under a line that says
 * where they stand, so the common ones read first. Still their only home.
 */
function MoreChoices(props: {
  summary: string;
  testId?: string;
  children: ReactNode;
}) {
  return (
    <Disclosure
      className="border-t border-(--border) pt-3"
      contentClassName="mt-1 grid min-w-0 gap-3"
      data-testid={props.testId}
      size="field"
      summary={props.summary}
      summaryClassName="h-auto min-h-8 px-0 text-(length:--text-body) text-foreground"
    >
      {props.children}
    </Disclosure>
  );
}

type EditApplying = (
  next: (current: AiApplyingBehavior) => Partial<AiApplyingBehavior>,
  when?: "now" | "after_typing",
) => void;

export function ApplyingWritingChoices({
  applying,
  editApplying,
}: {
  applying: AiApplyingBehavior;
  editApplying: EditApplying;
}) {
  return (
    <>
      <div
        className="grid min-w-0 gap-2 border-b border-(--border) pb-3"
        data-testid="settings-represent-me"
      >
        <ToggleField
          checked={applying.representMe}
          description="Nestor writes personal answers in your voice, including prompts asking for your own words. When off, those wait for you."
          hint="Routine fields and enabled agreements stay active. Nestor answers AI-use questions honestly and leaves required human-only responses and false no-AI declarations for you."
          label="Let Nestor represent me"
          onCheckedChange={(representMe) =>
            editApplying(() => ({ representMe }))
          }
        />
      </div>

      <div
        className="grid min-w-0 gap-2 border-b border-(--border) pb-3"
        data-testid="settings-work-history-complete"
      >
        <ToggleField
          checked={applying.workHistoryComplete}
          description="When a form asks if you worked at a company that isn’t in your CV or Profile, Nestor answers No instead of asking you."
          hint="Turn this on only if your original CV and Profile list every employer you have worked for. Past applications, interviews and referrals are still asked separately."
          label="My CV history is complete — answer No for unlisted employers"
          onCheckedChange={(workHistoryComplete) =>
            editApplying(() => ({ workHistoryComplete }))
          }
        />
      </div>

      <Field data-testid="settings-eligibility-conflict">
        <FieldLabel>When a job I pick has an eligibility conflict</FieldLabel>
        <ChoiceCards
          aria-label="When a job you pick has an eligibility conflict"
          columns={3}
          onChange={(eligibilityConflictBehavior) =>
            editApplying(() => ({ eligibilityConflictBehavior }))
          }
          options={eligibilityConflictBehaviorOptions}
          value={applying.eligibilityConflictBehavior}
        />
        <p className="text-(length:--text-small) leading-5 text-muted-foreground">
          A conflict is a residence, work-permit or language requirement you
          don’t meet. This covers jobs you pick yourself when the form accepts
          your true details. Daily run picks don’t change, and a low fit score
          never counts. Choosing “Always apply” in Needs you turns this on.
          Existing requests stay in Needs you until you decide.
        </p>
      </Field>
      <div className="grid min-w-0 gap-3">
        <Field>
          <FieldLabel>Cover letters</FieldLabel>
          <ChoiceCards
            aria-label="When to write a cover letter"
            columns={3}
            onChange={(coverLetterPolicy) =>
              editApplying(() => ({ coverLetterPolicy }))
            }
            options={coverLetterPolicyOptions}
            value={applying.coverLetterPolicy}
          />
        </Field>
        <Field>
          <FieldLabel>Written answers</FieldLabel>
          <ChoiceCards
            aria-label="How long written answers are"
            columns={2}
            onChange={(writtenAnswerLength) =>
              editApplying(() => ({ writtenAnswerLength }))
            }
            options={writtenAnswerLengthOptions}
            value={applying.writtenAnswerLength}
          />
        </Field>
      </div>
    </>
  );
}

export function ApplyingDeclarations({
  applying,
  editApplying,
}: {
  applying: AiApplyingBehavior;
  editApplying: EditApplying;
}) {
  const enabledDeclarationCount = applying.preApprovedDeclarations.filter(
    (kind) => declarationChoices.some((choice) => choice.kind === kind),
  ).length;
  return (
    <MoreChoices
      summary={`Declarations it may tick for you: ${enabledDeclarationCount} of ${declarationChoices.length} allowed`}
    >
      <p className="text-(length:--text-small) leading-5 text-muted-foreground">
        Any box not allowed here is left for you, and the run carries on with
        the rest of the form.
      </p>
      <div className="grid min-w-0" data-testid="settings-ai-declarations">
        {declarationChoices.map((choice) => (
          <ToggleField
            checked={applying.preApprovedDeclarations.includes(choice.kind)}
            description={choice.description}
            key={choice.kind}
            label={choice.label}
            onCheckedChange={(checked) =>
              editApplying((applying) => ({
                preApprovedDeclarations: checked
                  ? [
                      ...new Set([
                        ...applying.preApprovedDeclarations,
                        choice.kind,
                      ]),
                    ]
                  : applying.preApprovedDeclarations.filter(
                      (kind) => kind !== choice.kind,
                    ),
              }))
            }
          />
        ))}
      </div>
    </MoreChoices>
  );
}

export function CoverLetterStyle({
  coverLetter,
  editCoverLetter,
  sendTypedText,
  ids,
}: {
  coverLetter: CoverLetterPreference;
  editCoverLetter: (
    next: Partial<CoverLetterPreference>,
    when?: "now" | "after_typing",
  ) => void;
  sendTypedText: () => Promise<unknown>;
  ids: {
    toneId: string;
    lengthId: string;
    languageId: string;
    sampleId: string;
  };
}) {
  const { toneId, lengthId, languageId, sampleId } = ids;
  return (
    <MoreChoices
      summary="How a letter reads: its sound, length, language and an example"
      testId="settings-ai-cover-letter-style"
    >
      <p className="max-w-[72ch] text-(length:--text-description) leading-5 text-foreground-soft">
        How a letter should read. A letter only ever says things your resume,
        your profile, and the posting already support; these change how it
        sounds, never what it claims.
      </p>
      <div className="grid min-w-0 gap-3 md:grid-cols-2">
        <Field>
          <FieldLabel htmlFor={toneId}>How it should sound</FieldLabel>
          <FormSelect
            onValueChange={(value) =>
              editCoverLetter({ tone: value as CoverLetterTone })
            }
            options={toneOptions}
            triggerId={toneId}
            value={coverLetter.tone}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor={lengthId}>How long</FieldLabel>
          <FormSelect
            onValueChange={(value) =>
              editCoverLetter({ length: value as CoverLetterLength })
            }
            options={lengthOptions}
            triggerId={lengthId}
            value={coverLetter.length}
          />
        </Field>
      </div>
      <Field>
        <FieldLabel htmlFor={languageId}>Language</FieldLabel>
        <Input
          id={languageId}
          onBlur={() => void sendTypedText()}
          onChange={(event) =>
            editCoverLetter(
              { language: event.target.value || null },
              "after_typing",
            )
          }
          placeholder="Leave empty to match the job posting"
          value={coverLetter.language ?? ""}
        />
        <p className="text-sm leading-5 text-foreground-soft">
          Left empty, letters are written in whatever language the posting uses,
          which is usually what the employer expects.
        </p>
      </Field>
      <Field>
        <FieldLabel htmlFor={sampleId}>
          A letter of your own, as an example
        </FieldLabel>
        <Textarea
          id={sampleId}
          maxLength={8_000}
          onBlur={() => void sendTypedText()}
          onChange={(event) =>
            editCoverLetter(
              { sample: event.target.value || null },
              "after_typing",
            )
          }
          placeholder="Paste a letter you wrote yourself"
          rows={5}
          value={coverLetter.sample ?? ""}
        />
        <p className="text-sm leading-5 text-foreground-soft">
          Optional. Job Finder copies how you sound, not what you said — nothing
          from this letter is reused as a fact about another job.
        </p>
      </Field>
    </MoreChoices>
  );
}
