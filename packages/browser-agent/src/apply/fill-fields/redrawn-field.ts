import { questionPrompt } from "../form-state/question-text";
import type { FillBatch } from "./fill-batch";
import type {
  ApplyFormControl,
  ApplyFormObservation,
} from "../../page/page-types";

function nativeIdentity(control: ApplyFormControl): unknown[] {
  try {
    return JSON.parse(control.nativeIdentity ?? "[]") as unknown[];
  } catch {
    return [];
  }
}

// The form element itself may be new, so its scope is not part of the
// field's identity.
function fieldIdentity(control: ApplyFormControl) {
  const native = nativeIdentity(control);
  return JSON.stringify([
    control.kind,
    control.label,
    questionPrompt(control),
    native[0] ?? null,
    native[1] ?? null,
    control.frame ?? null,
  ]);
}

/**
 * A page that redraws its form (a client-rendered page replacing its server
 * HTML) gives the same field a new handle. The entry follows the field the
 * model chose: the control with the same kind, question, label, id, name and
 * frame, in the same place among any identical ones.
 */
export function findRedrawnField(batch: FillBatch, ref: string): string | null {
  const before = batch.plannedPage;
  const after = batch.run.page;
  const control = before?.controls.find((c) => c.ref === ref);
  if (!before || !after || !control) return null;
  const wanted = fieldIdentity(control);
  const same = (observation: ApplyFormObservation) =>
    observation.controls.filter((c) => fieldIdentity(c) === wanted);
  const was = same(before);
  const now = same(after);
  const match =
    was.length === now.length ? now[was.indexOf(control)] : undefined;
  return match && match.ref !== ref ? match.ref : null;
}
