import { cn } from "@renderer/lib/cn";
import { SETTINGS_MEASURE_CLASS } from "./settings-row";
import { HintTip } from "@renderer/components/ui/tooltip";
import { Disclosure } from "@renderer/components/ui/disclosure";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import {
  AiBehaviorPreferenceSchema,
  CoverLetterPreferenceSchema,
  type AiApplyingBehavior,
  type ApplicationAttestationKind,
  type CoverLetterLength,
  type CoverLetterPolicy,
  type CoverLetterPreference,
  type CoverLetterTone,
  type EligibilityConflictBehavior,
  type JobFinderSettings,
  type UpdateAiBehaviorInput,
  type WrittenAnswerLength,
} from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { Field, FieldLabel } from "@renderer/components/ui/field";
import { Input } from "@renderer/components/ui/input";
import { Textarea } from "@renderer/components/ui/textarea";
import {
  ChoiceCards,
  type ChoiceCardOption,
} from "../../components/choice-cards";
import { FormSelect } from "../../components/form-select";
import { ToggleField } from "../../components/toggle-field";
import { useAiBehaviorSliceSave } from "./settings-ai-behavior-draft";
import { SettingsSectionSaveControl } from "./settings-section-save-control";

/**
 * What Job Finder writes while it fills in an application: cover letters,
 * written answers, and the declarations it may tick. It lives inside the
 * Applying section, under the send choice it belongs with; it used to be
 * a second group also titled "Applying" inside AI behavior.
 */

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

type ApplyingWritingSlice = {
  applying: AiApplyingBehavior;
  coverLetter: CoverLetterPreference;
};

function seedSlice(settings: JobFinderSettings): ApplyingWritingSlice {
  return {
    applying: AiBehaviorPreferenceSchema.parse(settings.aiBehavior ?? {})
      .applying,
    coverLetter: CoverLetterPreferenceSchema.parse(settings.coverLetter ?? {}),
  };
}

function toInput(slice: ApplyingWritingSlice): UpdateAiBehaviorInput {
  return {
    aiBehavior: { applying: slice.applying },
    coverLetter: {
      tone: slice.coverLetter.tone,
      length: slice.coverLetter.length,
      language: slice.coverLetter.language?.trim()
        ? slice.coverLetter.language.trim()
        : null,
      sample: slice.coverLetter.sample?.trim()
        ? slice.coverLetter.sample.trim()
        : null,
    },
  };
}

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
      // On the card's one measure, like the rows above: its hairline and
      // its controls end at the same right edge instead of the card's.
      className={cn(
        "border-t border-(--surface-panel-border) pt-3",
        SETTINGS_MEASURE_CLASS,
      )}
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

export const WEEKLY_EMPLOYER_LIMIT_MIN = 1;
export const WEEKLY_EMPLOYER_LIMIT_MAX = 100;
const WEEKLY_EMPLOYER_LIMIT_ERROR =
  "Enter a whole number between 1 and 100, or leave blank for Unlimited.";

export function parseWeeklyEmployerLimit(
  raw: string,
): { ok: true; value: number | null } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: null };
  if (!/^\d+$/u.test(trimmed)) {
    return { ok: false, error: WEEKLY_EMPLOYER_LIMIT_ERROR };
  }
  const parsed = Number(trimmed);
  if (
    !Number.isSafeInteger(parsed) ||
    parsed < WEEKLY_EMPLOYER_LIMIT_MIN ||
    parsed > WEEKLY_EMPLOYER_LIMIT_MAX
  ) {
    return { ok: false, error: WEEKLY_EMPLOYER_LIMIT_ERROR };
  }
  return { ok: true, value: parsed };
}

function formatWeeklyEmployerLimit(value: number | null): string {
  return value === null ? "" : String(value);
}

export function SettingsApplyingWritingSection(props: {
  onUpdateAiBehavior: (
    input: UpdateAiBehaviorInput,
    options?: { undo?: () => void },
  ) => Promise<boolean | void> | void;
  settings: JobFinderSettings;
}) {
  const toneId = useId();
  const lengthId = useId();
  const languageId = useId();
  const sampleId = useId();
  const pacingId = useId();
  const pacingHelpId = useId();
  const pacingErrorId = useId();
  const initialLimit = seedSlice(props.settings).applying
    .maxApplicationsPerEmployerPerWeek;
  const [pacingInput, setPacingInput] = useState<{
    text: string;
    error: string | null;
  }>(() => ({
    text: formatWeeklyEmployerLimit(initialLimit),
    error: null,
  }));
  const revertingInvalidPacingRef = useRef(false);

  const {
    cancelPendingTextSave,
    draft,
    edit,
    hasUnsavedChanges,
    saveState,
    sendTypedText,
  } = useAiBehaviorSliceSave({
    settings: props.settings,
    seed: seedSlice,
    toInput,
    onUpdateAiBehavior: props.onUpdateAiBehavior,
    anchorId: "settings-application-authority",
    label: "Applying",
    order: 4,
    saveLabel: "Save applying writing",
    failedMessage:
      "Applying writing was not saved. Retry before leaving this page.",
    savedMessage: "Applying writing saved.",
    undoneMessage: "Applying writing change undone.",
    validationError: pacingInput.error,
    validationDirtyReason:
      "Fix the weekly employer limit in Applying (must be 1–100 or blank)",
  });

  const draftLimit = draft.applying.maxApplicationsPerEmployerPerWeek;
  const prevDraftLimitRef = useRef(draftLimit);
  useEffect(() => {
    if (draftLimit === prevDraftLimitRef.current) return;
    prevDraftLimitRef.current = draftLimit;
    if (revertingInvalidPacingRef.current) {
      revertingInvalidPacingRef.current = false;
      return;
    }
    setPacingInput((current) => {
      const parsed = parseWeeklyEmployerLimit(current.text);
      if (parsed.ok && parsed.value === draftLimit && !current.error) {
        return current;
      }
      return {
        text: formatWeeklyEmployerLimit(draftLimit),
        error: null,
      };
    });
  }, [draftLimit]);

  const editApplying = (
    next: (current: AiApplyingBehavior) => Partial<AiApplyingBehavior>,
    when: "now" | "after_typing" = "now",
  ) =>
    edit(
      (current) => ({
        ...current,
        applying: { ...current.applying, ...next(current.applying) },
      }),
      when,
    );
  const editCoverLetter = (
    next: Partial<CoverLetterPreference>,
    when: "now" | "after_typing" = "now",
  ) =>
    edit(
      (current) => ({
        ...current,
        coverLetter: { ...current.coverLetter, ...next },
      }),
      when,
    );

  const writesLetters = draft.applying.coverLetterPolicy !== "never";
  const enabledDeclarationCount = draft.applying.preApprovedDeclarations.filter(
    (kind) => declarationChoices.some((choice) => choice.kind === kind),
  ).length;

  return (
    <div
      className="grid min-w-0 gap-3 border-t border-(--surface-panel-border) pt-4"
      data-testid="settings-ai-applying"
    >
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
        <div className="grid min-w-0 gap-1">
          <h4 className="font-semibold text-(--text-headline)">
            What it writes
          </h4>
          <p className="max-w-[72ch] text-(length:--text-description) leading-5 text-foreground-soft">
            How Nestor represents you, handles conflicts on jobs you pick, and
            writes while filling in an application. Changing permissions can
            automatically resume waiting applications and send them if you
            already allowed sending.
          </p>
        </div>
        <SettingsSectionSaveControl
          hasUnsavedChanges={hasUnsavedChanges}
          isSaveDisabled={Boolean(pacingInput.error)}
          onSave={() => void sendTypedText()}
          saveState={saveState}
          subject="applying writing"
          effect="Changes to permissions can resume waiting applications."
        />
      </div>

      <div
        className={cn(
          "grid min-w-0 gap-2 border-b border-(--surface-panel-border) pb-3",
          SETTINGS_MEASURE_CLASS,
        )}
        data-testid="settings-represent-me"
      >
        <ToggleField
          checked={draft.applying.representMe}
          description="Let Nestor write personal answers in your voice, including prompts asking for your own words. When off, those prompts wait for you. Routine fields and enabled agreements stay active. Nestor answers AI-use questions honestly and leaves required human-only responses and false no-AI declarations for you."
          label="Let Nestor represent me"
          onCheckedChange={(representMe) =>
            editApplying(() => ({ representMe }))
          }
        />
      </div>

      <div
        className={cn(
          "grid min-w-0 gap-2 border-b border-(--surface-panel-border) pb-3",
          SETTINGS_MEASURE_CLASS,
        )}
        data-testid="settings-work-history-complete"
      >
        <ToggleField
          checked={draft.applying.workHistoryComplete}
          description="Your original CV and Profile list every employer you have worked for. When a form asks whether you have worked at a company that isn’t there, Nestor answers No instead of asking you. Past applications, interviews and referrals are still asked separately."
          label="My CV history is complete — answer No for unlisted employers"
          onCheckedChange={(workHistoryComplete) =>
            editApplying(() => ({ workHistoryComplete }))
          }
        />
      </div>

      <Field
        className={SETTINGS_MEASURE_CLASS}
        data-testid="settings-eligibility-conflict"
      >
        <FieldLabel>When a job I pick has an eligibility conflict</FieldLabel>
        <ChoiceCards
          aria-label="When a job you pick has an eligibility conflict"
          columns={3}
          onChange={(eligibilityConflictBehavior) =>
            editApplying(() => ({ eligibilityConflictBehavior }))
          }
          options={eligibilityConflictBehaviorOptions}
          value={draft.applying.eligibilityConflictBehavior}
        />
        <p className="text-(length:--text-small) leading-5 text-muted-foreground">
          A conflict is a residence, work-permit or language requirement you
          don’t meet. This covers jobs you pick yourself when the form accepts
          your true details. Daily run picks don’t change, and a low fit score
          never counts. Choosing “Always apply” in Needs you turns this on.
          Existing requests stay in Needs you until you decide.
        </p>
      </Field>
      <div
        className={cn(
          "grid min-w-0 gap-3 lg:grid-cols-[3fr_2fr]",
          SETTINGS_MEASURE_CLASS,
        )}
      >
        {/* Both groups fill the shared grid row (label row, then a 1fr card
            row) so all five cards share one top and one bottom edge. */}
        <Field className="grid-rows-[auto_1fr] content-stretch">
          <FieldLabel>Cover letters</FieldLabel>
          <ChoiceCards
            aria-label="When to write a cover letter"
            columns={3}
            onChange={(coverLetterPolicy) =>
              editApplying(() => ({ coverLetterPolicy }))
            }
            options={coverLetterPolicyOptions}
            value={draft.applying.coverLetterPolicy}
          />
        </Field>
        <Field className="grid-rows-[auto_1fr] content-stretch">
          <FieldLabel>Written answers</FieldLabel>
          <ChoiceCards
            aria-label="How long written answers are"
            columns={2}
            onChange={(writtenAnswerLength) =>
              editApplying(() => ({ writtenAnswerLength }))
            }
            options={writtenAnswerLengthOptions}
            value={draft.applying.writtenAnswerLength}
          />
        </Field>
      </div>

      <Field
        className={SETTINGS_MEASURE_CLASS}
        data-testid="settings-employer-pacing"
      >
        <FieldLabel htmlFor={pacingId}>
          Max applications per employer (7 days)
        </FieldLabel>
        <div className="flex flex-wrap items-center gap-2">
          <HintTip content="Batch Apply (Apply to all and Daily run) sends at most this many applications to one employer in any 7 days. Individual Apply is never blocked. Blank means no limit.">
          <Input
            aria-describedby={
              pacingInput.error
                ? `${pacingErrorId} ${pacingHelpId}`
                : pacingHelpId
            }
            aria-invalid={Boolean(pacingInput.error)}
            className="w-36"
            id={pacingId}
            inputMode="numeric"
            onBlur={() => {
              if (pacingInput.error) return;
              const parsed = parseWeeklyEmployerLimit(pacingInput.text);
              if (parsed.ok) {
                const normalized = formatWeeklyEmployerLimit(parsed.value);
                if (normalized !== pacingInput.text) {
                  setPacingInput({ text: normalized, error: null });
                }
                void sendTypedText();
              }
            }}
            onChange={(event) => {
              const raw = event.target.value;
              const parsed = parseWeeklyEmployerLimit(raw);
              if (parsed.ok) {
                setPacingInput({ text: raw, error: null });
                editApplying(
                  () => ({ maxApplicationsPerEmployerPerWeek: parsed.value }),
                  "after_typing",
                );
                return;
              }
              setPacingInput({ text: raw, error: parsed.error });
              cancelPendingTextSave((current, committed) => {
                if (
                  current.applying.maxApplicationsPerEmployerPerWeek ===
                  committed.applying.maxApplicationsPerEmployerPerWeek
                ) {
                  return current;
                }
                revertingInvalidPacingRef.current = true;
                return {
                  ...current,
                  applying: {
                    ...current.applying,
                    maxApplicationsPerEmployerPerWeek:
                      committed.applying.maxApplicationsPerEmployerPerWeek,
                  },
                };
              });
            }}
            placeholder="Unlimited"
            type="text"
            value={pacingInput.text}
          />
          </HintTip>
          {draft.applying.maxApplicationsPerEmployerPerWeek !== null ||
          Boolean(pacingInput.error) ? (
            <Button
              onClick={() => {
                setPacingInput({ text: "", error: null });
                editApplying(() => ({
                  maxApplicationsPerEmployerPerWeek: null,
                }));
              }}
              size="field"
              type="button"
              variant="outline"
            >
              Unlimited
            </Button>
          ) : (
            <Button
              onClick={() => {
                setPacingInput({ text: "3", error: null });
                editApplying(() => ({ maxApplicationsPerEmployerPerWeek: 3 }));
              }}
              size="field"
              type="button"
              variant="outline"
            >
              Use default (3)
            </Button>
          )}
        </div>
        {pacingInput.error ? (
          <p
            className="text-(length:--text-small) leading-5 text-destructive"
            data-testid="settings-employer-pacing-error"
            id={pacingErrorId}
            role="alert"
          >
            {pacingInput.error}
          </p>
        ) : null}
        <p
          className="text-(length:--text-small) leading-5 text-muted-foreground"
          id={pacingHelpId}
        >
          Limits how many applications Apply queues or sends to the same
          employer in a rolling 7-day window (1–100). Leave blank or choose
          Unlimited for no limit.
        </p>
      </Field>

      <MoreChoices
        summary={`Declarations it may tick for you: ${enabledDeclarationCount} of ${declarationChoices.length} allowed`}
      >
        <p className="text-(length:--text-small) leading-5 text-muted-foreground">
          Any box not allowed here is left for you, and the run carries on with
          the rest of the form.
        </p>
        <div
          className="grid min-w-0 gap-2 sm:grid-cols-2 lg:grid-cols-3"
          data-testid="settings-ai-declarations"
        >
          {declarationChoices.map((choice) => (
            <ToggleField
              checked={draft.applying.preApprovedDeclarations.includes(
                choice.kind,
              )}
              // In a multi-column grid every cell keeps its hairline and top
              // padding; the list-only first-row reset would lift cell one
              // 12px above its row neighbours.
              className="first:border-t first:pt-3"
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

      {writesLetters ? (
        <MoreChoices
          summary="How a letter reads: its sound, length, language and an example"
          testId="settings-ai-cover-letter-style"
        >
          <p className="max-w-[72ch] text-(length:--text-description) leading-5 text-foreground-soft">
            How a letter should read. A letter only ever says things your
            resume, your profile, and the posting already support; these change
            how it sounds, never what it claims.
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
                value={draft.coverLetter.tone}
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
                value={draft.coverLetter.length}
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
              value={draft.coverLetter.language ?? ""}
            />
            <p className="text-sm leading-5 text-foreground-soft">
              Left empty, letters are written in whatever language the posting
              uses, which is usually what the employer expects.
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
              value={draft.coverLetter.sample ?? ""}
            />
            <p className="text-sm leading-5 text-foreground-soft">
              Optional. Job Finder copies how you sound, not what you said —
              nothing from this letter is reused as a fact about another job.
            </p>
          </Field>
        </MoreChoices>
      ) : null}
    </div>
  );
}
