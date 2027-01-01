import type { ApplyPersonRequest } from "@nestor/contracts";
import { questionPrompt } from "../form-state/question-text";
import type { ApplyFormControl } from "../types";
import type { ApplyRun } from "../run/apply-run";

export function stripObservedRefPrefix(
  run: ApplyRun,
  text: string,
  ref: string,
): string {
  const escaped = ref.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  return text
    .replace(new RegExp(`^${escaped}(?:\\s*[:—–]\\s*|\\s+-\\s+)`, "su"), "")
    .trim();
}

export function cleanNeedsYouPrompt(run: ApplyRun, text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return "";
  let current = trimmed;
  for (;;) {
    const next = current
      .replace(
        /\s*[—–-]\s*(?:please\s+)?(?:select|choose)(?:\s+(?:one|an?\s+option|from\s+the\s+list))?(?:\s*(?:\.\.\.|…))?\s*$/iu,
        "",
      )
      .replace(
        /\s+(?:please\s+)?(?:select|choose)(?:\s+(?:one|an?\s+option))?\s*(?:\.\.\.|…)\s*$/iu,
        "",
      )
      .trim();
    if (!next || next === current) break;
    current = next;
  }
  return current;
}

export function resolveHandedControl(
  run: ApplyRun,
  item: ApplyPersonRequest,
): { control: ApplyFormControl | undefined; prompt?: string } {
  if (typeof item !== "string") {
    if (!("ref" in item)) return { control: undefined };
    const control = run.page?.controls.find((entry) => entry.ref === item.ref);
    const cleaned =
      typeof item.question === "string"
        ? stripObservedRefPrefix(run, item.question.trim(), item.ref)
        : "";
    return {
      control,
      ...(cleaned ? { prompt: cleaned } : {}),
    };
  }
  const exact = run.page?.controls.find(
    (control) => control.ref === item || questionPrompt(control) === item,
  );
  if (exact) return { control: exact };
  const trimmed = item.trim();
  const prefixed = /^([a-z][a-z0-9_-]*)(?:\s*[:—–]\s*|\s+-\s+)(.*)$/su.exec(
    trimmed,
  );
  if (prefixed) {
    const [, ref, rest] = prefixed;
    const matched = run.page?.controls.find((control) => control.ref === ref);
    if (matched) {
      const cleaned = rest?.trim();
      return {
        control: matched,
        ...(cleaned ? { prompt: cleaned } : {}),
      };
    }
  }
  return { control: undefined };
}

export function handedControl(run: ApplyRun, item: ApplyPersonRequest) {
  return resolveHandedControl(run, item).control;
}

export function groupedControls(run: ApplyRun, refs: readonly string[]) {
  return (
    run.page?.controls.filter((control) => refs.includes(control.ref)) ?? []
  );
}

export function groupedPicker(
  run: ApplyRun,
  controls: readonly ApplyFormControl[],
) {
  const [control] = controls;
  return controls.length === 1 &&
    (control?.kind === "select" || control?.kind === "combobox")
    ? control
    : undefined;
}

export async function readHandedOptions(
  run: ApplyRun,
  forPerson: ApplyPersonRequest[] = [],
) {
  if (!run.config.hands.readOptions) return;
  for (const item of forPerson) {
    const control =
      typeof item !== "string" && "refs" in item
        ? groupedPicker(run, groupedControls(run, item.refs))
        : handedControl(run, item);
    if (
      !control ||
      (control.kind !== "select" && control.kind !== "combobox") ||
      control.options.some((option) => option.trim())
    )
      continue;
    const options = await run.config.hands
      .readOptions(control.ref)
      .catch(() => null);
    if (options?.length) run.handedOptions.set(control.ref, options);
  }
}
