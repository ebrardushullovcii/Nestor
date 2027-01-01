import type {
  ApplyFormControl,
  ApplyFormObservation,
  ApplyPageHands,
} from "../apply/types";

export const TEXT_RETENTION_MS = 300;
export const CLEARED_TEXT_ERROR =
  "The field cleared the answer instead of keeping it. Leave it for the person or try a different control once.";

/** Refs alone are not identities: a rerender can assign one to another field. */
export function textRetentionError(
  before: ApplyFormObservation,
  after: ApplyFormObservation,
  control: ApplyFormControl,
  value: string,
): string | null {
  const current = after.controls.find((entry) => entry.ref === control.ref);
  if (
    before.url !== after.url ||
    JSON.stringify(before.step) !== JSON.stringify(after.step) ||
    !current ||
    current.kind !== control.kind ||
    current.label !== control.label ||
    current.groupLabel !== control.groupLabel
  ) {
    return "The field changed before its answer could be checked. Read the current page before trying again.";
  }
  // Page reads blank a password field's value, so an empty one proves nothing;
  // the write's own immediate read already caught a refused password.
  if (
    control.credentialRole === "password" ||
    control.credentialRole === "one_time_code"
  )
    return null;
  return value.trim().length > 0 && current.value.trim().length === 0
    ? CLEARED_TEXT_ERROR
    : null;
}

/** Type into a field, then read the page again to see that it kept the text. */
export async function typeAndCheck(
  hands: ApplyPageHands,
  before: ApplyFormObservation,
  observe: () => Promise<ApplyFormObservation>,
  ref: string,
  text: string,
): Promise<{ ok: boolean; content: string }> {
  const control = before.controls.find((entry) => entry.ref === ref);
  const written = await hands.fillText(ref, text);
  const refused = (error: string) => ({
    ok: false,
    content: `The field would not take that: ${error}`,
  });
  if (!written.ok) return refused(written.error);
  await hands.wait(TEXT_RETENTION_MS);
  const after = await observe();
  const error = control
    ? textRetentionError(before, after, control, text)
    : "The field is no longer on this page.";
  return error ? refused(error) : { ok: true, content: `Typed into ${ref}.` };
}
