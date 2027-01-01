import {
  normalizeFormQuestionPrompt,
  cleanFormQuestionPrompt,
} from "@nestor/contracts";
import { normalizeSignal } from "../../page/control-classification";
import type {
  ApplyFormControl,
  ApplyFormObservation,
} from "../../page/page-types";

/** The field's own label, for binding a short review card to a live control.
 * Permission and saved-answer checks must use questionPrompt's full context. */
export function questionLabel(
  control: ApplyFormControl,
  fallback = "A question on the application form",
): string {
  if (control.repeatedQuestion) return control.repeatedQuestion.prompt;
  const label = control.label.trim();
  const group =
    control.kind === "radio" || control.answerControlType === "multi_choice"
      ? (
          control.sectionPath?.at(-1) ??
          control.groupLabel.split(" — ").at(-1) ??
          ""
        ).trim()
      : control.groupLabel.trim();
  // File tasks name the input, without its fieldset legend or required marker.
  if (control.kind === "file") {
    return label.replace(/[\s*:]+$/u, "").replace(/\s+upload$/iu, "") || "file";
  }
  const normalizedLabel = normalizeSignal(label);
  const normalizedGroup = normalizeSignal(group);
  if (
    (control.kind === "radio" ||
      (control.kind === "checkbox" &&
        control.answerControlType === "multi_choice")) &&
    group.length > 0
  )
    return group;
  const groupAddsSomething =
    normalizedGroup.length > 0 &&
    normalizedLabel.length > 0 &&
    !normalizedLabel.includes(normalizedGroup) &&
    !normalizedGroup.includes(normalizedLabel);
  const prompt = groupAddsSomething ? `${group} — ${label}` : label || group;
  return prompt || control.placeholder.trim() || fallback;
}

/** One whole question for asking, remembering, matching and checking. A hint
 * or outer section can change its conditions even when its label is unchanged. */
export function questionPrompt(control: ApplyFormControl): string {
  const base = questionLabel(control);
  if (control.kind === "file" || control.repeatedQuestion) return base;
  const normalize = normalizeFormQuestionPrompt;
  const context = (control.sectionPath ?? []).filter(
    (part) => part.trim() && !normalize(base).includes(normalize(part)),
  );
  const parts = [...context, base];
  const hint = control.hint?.trim();
  if (hint && !normalize(parts.join(" ")).includes(normalize(hint)))
    parts.push(hint);
  return parts.join(" — ");
}

/** Keep the first occurrence across resumptions; later equal wording is ambiguous. */
export function createQuestionOccurrences(
  initial: ReadonlyArray<{ prompt: string; step: string }> = [],
) {
  const first = new Map(
    initial.map((entry) => [normalizeFormQuestionPrompt(entry.prompt), entry]),
  );
  return {
    observe(page: ApplyFormObservation) {
      const step = JSON.stringify([
        page.url?.split(/[?#]/u)[0],
        page.step.index ?? (page.step.label?.trim() || null),
      ]);
      for (const control of page.controls) {
        if (
          !control.visible ||
          control.kind === "file" ||
          control.credentialRole
        )
          continue;
        delete control.repeatedQuestion;
        const prompt = questionPrompt(control);
        const key = normalizeFormQuestionPrompt(prompt);
        const earlier = first.get(key);
        // A read that could not tell the step (a page between steps or
        // just after sign-in) is not evidence of another step. On the same
        // page, a known step replaces an unknown first record (workday
        // replica, candidate 4: the Review terms box was asked as repeated).
        const unknownStep = (value: string): [unknown, unknown] | [] => {
          try {
            const parsed: unknown = JSON.parse(value);
            if (!Array.isArray(parsed)) return [];
            const entries: readonly unknown[] = parsed;
            return [entries[0], entries[1] ?? null];
          } catch {
            return [];
          }
        };
        const [earlierPage, earlierStep] = earlier
          ? unknownStep(earlier.step)
          : [];
        const [currentPage, currentStep] = unknownStep(step);
        const samePageUnknown =
          !!earlier &&
          earlierPage === currentPage &&
          (earlierStep === null || currentStep === null);
        if (!earlier || (samePageUnknown && earlierStep === null))
          first.set(key, { prompt, step });
        else if (!samePageUnknown && earlier.step !== step) {
          control.repeatedQuestion = {
            prompt: `${cleanFormQuestionPrompt(prompt)} (repeated question on ${page.step.index !== null ? `step ${page.step.index}` : page.step.label || "another step"})`,
            step,
          };
        }
      }
    },
    snapshot: () => [...first.values()],
  };
}
