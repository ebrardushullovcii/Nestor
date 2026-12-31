import type { Page } from "playwright";
import {
  type FileIdentity,
  ledgers,
  mainFrameNavEpoch,
  given,
  order,
} from "./ledger-state";

export const controlHandle = (control: { ref?: string; index: number }) =>
  control.ref ?? `c${control.index}`;

/**
 * Notes the file Nestor put in this control, for when its input empties.
 * A chooser identifies its input only after clicking. Move the same entry
 * there so synchronous change-handler requests keep their original sequence
 * and a single selection never counts twice.
 */
export function rememberAttachedFile(
  page: Page,
  ref: string,
  file: FileIdentity,
): {
  bind: (inputRef: string, field: string | null) => void;
  rollback: () => void;
} {
  let files = given.get(page);
  if (!files) given.set(page, (files = new Map<string, FileIdentity>()));
  const selections = files;
  const previous = selections.get(ref);
  const entry: FileIdentity = {
    ...file,
    startedAfter: order.sent,
    navigationEpoch: mainFrameNavEpoch.get(page) ?? 0,
  };
  selections.set(ref, entry);
  let bound = ref;
  let replaced = previous;
  return {
    bind(inputRef, field) {
      if (inputRef === ref || selections.get(ref) !== entry) return;
      selections.delete(ref);
      bound = inputRef;
      replaced = selections.get(bound);
      entry.field = field;
      selections.set(bound, entry);
    },
    rollback() {
      if (selections.get(bound) !== entry) return;
      if (replaced) selections.set(bound, replaced);
      else selections.delete(bound);
      if (bound !== ref && previous && !selections.has(ref))
        selections.set(ref, previous);
    },
  };
}

/**
 * True when a POST/PUT/PATCH request carrying or naming the remembered file
 * for `ref` started after `rememberAttachedFile(page, ref, ...)`, ignoring
 * unrelated autosave or telemetry requests on the same page.
 */
export function hasCorrelatedUploadActivity(page: Page, ref: string): boolean {
  const entry = given.get(page)?.get(ref);
  if (!entry) return false;
  const records = ledgers.get(page);
  if (!records?.length) return false;
  const lowerName = entry.name.toLowerCase();
  const startedAfter = entry.startedAfter ?? 0;
  return records.some((record) => {
    if ((record.sequence ?? 0) <= startedAfter) return false;
    if (record.blocked) return false;
    if (record.identity === entry) return true;
    if (record.names.includes(lowerName)) return true;
    if (entry.size > 0 && record.size === entry.size) return true;
    if (lowerName.length > 0 && record.text.includes(lowerName)) return true;
    return false;
  });
}
