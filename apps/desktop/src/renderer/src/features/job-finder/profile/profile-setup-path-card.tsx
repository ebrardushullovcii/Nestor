import { Check, Minus } from "lucide-react";
import type { ProfileSetupState, ProfileSetupStep } from "@nestor/contracts";
import { cn } from "@renderer/lib/cn";
import { profileSetupStepDefinitions } from "./profile-setup-steps";
import {
  formatProfileSetupRequiredItemCount,
  hasProfileSetupStepReadinessBlocker,
  isFinishBlockingReviewItem,
  isProfileSetupPathStepComplete,
  isBlockingPendingReviewItem,
  isOptionalPendingReviewItem,
} from "./profile-setup-screen-helpers";
import type { ProfileSetupPathStepReadiness } from "./profile-setup-screen-helpers";

type SetupPathProps = {
  currentStep: ProfileSetupStep;
  unsavedSteps?: readonly ProfileSetupStep[];
  disabled?: boolean;
  /** Omitted means no imported resume: the Import row must then never read complete. */
  hasImportedResume?: boolean;
  onGoToStep: (step: ProfileSetupStep) => void;
  profileSetupState: ProfileSetupState;
  /**
   * Draft readiness evidence for honest per-step Complete badges; omitted or
   * null keeps the legacy chronology-only badges.
   */
  readiness?: ProfileSetupPathStepReadiness | null;
  /**
   * Draft-aware review items so stepper badges match the review queue.
   * Saved `profileSetupState.reviewItems` alone can still show "to review"
   * after the draft already filled the flagged field.
   */
  reviewItems?: ProfileSetupState["reviewItems"];
  /**
   * Steps whose section of the last resume read never finished. They say
   * so instead of "Ready to review" until the person takes the step over.
   */
  unreadImportSteps?: readonly ProfileSetupStep[];
  /** What an unread step says: not read yet, or what the read waits on. */
  unreadImportLabel?: string;
};

export function ProfileSetupPathCard(props: SetupPathProps) {
  // One compact horizontal stepper row: step name plus a small state badge.
  // Every step stays a real button (clickable, keyboard reachable) and the
  // row wraps onto a second line at narrow widths instead of scrolling.
  return (
    <nav
      aria-label="Setup steps"
      className="min-w-0"
      data-profile-setup-stepper
    >
      {/* The shared underline-tab idiom: the current step is the one accent
          underline; a finished step shows a check; a step with required
          input left shows one amber dot. Nothing else is boxed, so two steps
          can never both look current. */}
      <ol className="m-0 flex list-none flex-wrap gap-x-1 border-b border-(--border-subtle) p-0">
        {profileSetupStepDefinitions.map((step, index) => (
          <ProfileSetupPathStep
            key={step.id}
            step={step}
            index={index}
            props={props}
          />
        ))}
      </ol>
    </nav>
  );
}

function getSetupStepReviewCounts(
  props: SetupPathProps,
  step: (typeof profileSetupStepDefinitions)[number],
) {
  const stepReviewItems = (
    props.reviewItems ?? props.profileSetupState.reviewItems
  ).filter((item) => item.step === step.id);
  const pendingReviewCount = stepReviewItems.filter(
    isBlockingPendingReviewItem,
  ).length;
  // The chip counts exactly what the footer refuses to finish on.
  // Counting a different set is what left "1 required setup item"
  // standing on a step whose fields were all filled in.
  const requiredSetupItemCount = stepReviewItems.filter(
    isFinishBlockingReviewItem,
  ).length;
  const importedReviewCount = pendingReviewCount - requiredSetupItemCount;
  const optionalReviewCount = stepReviewItems.filter(
    isOptionalPendingReviewItem,
  ).length;

  return {
    pendingReviewCount,
    requiredSetupItemCount,
    importedReviewCount,
    optionalReviewCount,
  };
}

function getSetupStepState(
  props: SetupPathProps,
  step: (typeof profileSetupStepDefinitions)[number],
  index: number,
) {
  const isActive = props.currentStep === step.id;
  const {
    pendingReviewCount,
    requiredSetupItemCount,
    importedReviewCount,
    optionalReviewCount,
  } = getSetupStepReviewCounts(props, step);
  const hasUnsavedChanges = props.unsavedSteps?.includes(step.id) ?? false;
  const awaitingImportedReview =
    props.hasImportedResume &&
    props.profileSetupState.status !== "completed" &&
    ["essentials", "background"].includes(step.id) &&
    !props.profileSetupState.reviewedSteps?.includes(step.id);
  // The read never reached this step's section, so it holds only
  // what the built-in reader found, or nothing. A step the person
  // already saved, or is editing, is theirs again.
  const awaitingUnreadImport =
    (props.unreadImportSteps?.includes(step.id) ?? false) &&
    props.profileSetupState.status !== "completed" &&
    !hasUnsavedChanges &&
    !props.profileSetupState.reviewedSteps?.includes(step.id);
  const isComplete = getSetupStepComplete(props, step, {
    awaitingUnreadImport,
    awaitingImportedReview,
    hasUnsavedChanges,
    pendingReviewCount,
    requiredSetupItemCount,
  });
  const isSkippedImport = isManualPathImportSkipped(
    props,
    step.id,
    index,
    isActive,
  );
  return {
    isActive,
    isSkippedImport,
    awaitingUnreadImport,
    awaitingImportedReview,
    hasUnsavedChanges,
    requiredSetupItemCount,
    importedReviewCount,
    optionalReviewCount,
    isComplete,
  };
}

type SetupStepState = ReturnType<typeof getSetupStepState>;

function getSetupStepBadge(
  step: (typeof profileSetupStepDefinitions)[number],
  state: SetupStepState,
  unreadImportLabel?: string,
) {
  const {
    isSkippedImport,
    awaitingUnreadImport,
    awaitingImportedReview,
    hasUnsavedChanges,
    requiredSetupItemCount,
    importedReviewCount,
    optionalReviewCount,
    isComplete,
  } = state;
  return isSkippedImport
    ? { label: "Skipped", variant: "outline" as const }
    : awaitingUnreadImport
      ? {
          label: unreadImportLabel ?? "Not read yet",
          variant: "outline" as const,
        }
      : awaitingImportedReview &&
          !hasUnsavedChanges &&
          requiredSetupItemCount === 0
        ? { label: "Ready to review", variant: "outline" as const }
        : hasUnsavedChanges
          ? { label: "Unsaved changes", variant: "outline" as const }
          : requiredSetupItemCount > 0
            ? {
                label: formatProfileSetupRequiredItemCount(
                  requiredSetupItemCount,
                ),
                variant: "status" as const,
              }
            : importedReviewCount > 0
              ? {
                  // F30: imported suggestions do not gate finishing setup,
                  // so the chip must not use the attention tone or the words
                  // "to review" - that is what let the stepper say
                  // "Basics 2 TO REVIEW" in the same viewport as
                  // "Everything required is in. You can finish setup."
                  label: `${importedReviewCount} suggested`,
                  variant: "outline" as const,
                }
              : optionalReviewCount > 0
                ? {
                    label: `${optionalReviewCount} optional`,
                    variant: "outline" as const,
                  }
                : // A step nothing depends on must keep saying so even when
                  // it has no pending suggestions left; otherwise it reads
                  // as mandatory in the stepper.
                  step.optional && !isComplete
                  ? { label: "Optional", variant: "outline" as const }
                  : null;
}

function ProfileSetupPathStep({
  step,
  index,
  props,
}: {
  step: (typeof profileSetupStepDefinitions)[number];
  index: number;
  props: SetupPathProps;
}) {
  const state = getSetupStepState(props, step, index);
  const { isActive, isComplete, isSkippedImport } = state;
  const stateBadge = getSetupStepBadge(step, state, props.unreadImportLabel);
  return (
    <li className="min-w-0" key={step.id}>
      <button
        aria-current={isActive ? "step" : undefined}
        className={cn(
          "relative inline-flex min-h-10 max-w-full items-center gap-2 rounded-t-(--radius-small) px-3 py-2 text-left text-sm transition-colors duration-(--duration-fast) focus-visible:outline-none focus-ring disabled:cursor-not-allowed disabled:opacity-60",
          "after:absolute after:inset-x-2 after:-bottom-px after:h-0.5 after:rounded-full",
          isActive
            ? "font-medium text-(--text-headline) after:bg-primary"
            : "text-foreground-soft after:bg-transparent hover:bg-secondary/40 hover:text-foreground",
        )}
        data-profile-setup-stepper-step={step.id}
        data-step-state={
          isActive
            ? "current"
            : isComplete || isSkippedImport
              ? "done"
              : stateBadge?.variant === "status"
                ? "needs-input"
                : "todo"
        }
        disabled={props.disabled}
        onClick={() => props.onGoToStep(step.id)}
        title={step.summary}
        type="button"
      >
        <span
          aria-hidden
          className={cn(
            "inline-flex size-5 shrink-0 items-center justify-center rounded-full text-xs tabular-nums",
            isSkippedImport
              ? "border border-(--border-subtle) text-foreground-muted"
              : isComplete
                ? "text-(--success-text)"
                : isActive
                  ? "bg-primary text-primary-foreground"
                  : "border border-(--border-subtle) text-foreground-muted",
          )}
        >
          {isSkippedImport ? (
            <Minus className="size-3.5" />
          ) : isComplete ? (
            <Check className="size-4" />
          ) : (
            index + 1
          )}
        </span>
        <span className="truncate">{step.label}</span>
        {/* The number already turns into a check, so a second
                    "Complete" chip only widened the step and reflowed the
                    whole stepper (and the page under it) on every advance. */}
        {isComplete ? <span className="sr-only">Complete</span> : null}
        {stateBadge?.variant === "status" ? (
          // Required input left: one amber dot. The footer names
          // exactly what is missing; the words stay for assistive tech.
          <>
            <span
              aria-hidden
              className="size-2 shrink-0 rounded-full bg-(--warning-text)"
            />
            <span className="sr-only">{stateBadge.label}</span>
          </>
        ) : stateBadge ? (
          <span className="shrink-0 text-xs text-foreground-muted">
            {stateBadge.label}
          </span>
        ) : null}
      </button>
    </li>
  );
}

function getSetupStepComplete(
  props: SetupPathProps,
  step: (typeof profileSetupStepDefinitions)[number],
  {
    awaitingUnreadImport,
    awaitingImportedReview,
    hasUnsavedChanges,
    pendingReviewCount,
    requiredSetupItemCount,
  }: {
    awaitingUnreadImport: boolean;
    awaitingImportedReview: boolean | undefined;
    hasUnsavedChanges: boolean;
    pendingReviewCount: number;
    requiredSetupItemCount: number;
  },
) {
  return (
    !awaitingUnreadImport &&
    !awaitingImportedReview &&
    !hasUnsavedChanges &&
    ((props.profileSetupState.reviewedSteps?.includes(step.id) &&
      requiredSetupItemCount === 0 &&
      !hasProfileSetupStepReadinessBlocker(props.readiness, step.id)) ||
      isProfileSetupPathStepComplete({
        currentStep: props.currentStep,
        hasImportedResume: props.hasImportedResume ?? false,
        pendingBlockingReviewCount: pendingReviewCount,
        readiness: props.readiness ?? null,
        setupStatus: props.profileSetupState.status,
        stepId: step.id,
      }))
  );
}
// The manual path never imports. Once setup has moved past Import,
// that step is settled, not open: it shows a quiet check and says
// it was skipped, so the manual path's first step looks as finished
// as the import path's without claiming a resume was read.

function isManualPathImportSkipped(
  props: SetupPathProps,
  stepId: ProfileSetupStep,
  index: number,
  isActive: boolean,
) {
  return (
    stepId === "import" &&
    !props.hasImportedResume &&
    // A read that failed is not a skipped import: a file was chosen.
    !(props.unreadImportSteps?.includes("import") ?? false) &&
    !isActive &&
    (props.profileSetupState.status === "completed" ||
      profileSetupStepDefinitions.findIndex(
        (entry) => entry.id === props.currentStep,
      ) > index)
  );
}
