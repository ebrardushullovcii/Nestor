import { controlValueFingerprint } from "../../page/field-answers";
import { questionPrompt } from "./question-text";
import type {
  ApplyFormControl,
  ApplyFormObservation,
} from "../../page/page-types";
import type { FieldWriteChange } from "../../page/describe-fields";

/** What a field shows, in words, from its committed value; "" when empty. */
function shownFieldValue(control: ApplyFormControl): string {
  const fp = controlValueFingerprint(control);
  if (!fp) return "";
  if (fp === "checked") return "ticked";
  const [, value] = JSON.parse(fp) as [string, string | string[]];
  return Array.isArray(value) ? value.join(", ") : value;
}

interface FieldWrite {
  screen: string;
  field: string;
  group: string | undefined;
  wrote: string;
  wroteFp: string;
  beforeFp: string;
  /** How often the field has changed away from the model's writes. */
  times: number;
  /** What the field shows while it no longer holds the write. */
  changed?: { shows: string; fp: string };
  /** The latest read placed and read this field. */
  placed: boolean;
}

const unreadable = (control: ApplyFormControl) =>
  control.valueReadability === "opaque" ||
  control.valueReadability === "unreadable";

/**
 * The model's latest write to each field, what the field showed just before
 * it, and whether the field has since shown something else. Exact value
 * equality only: a field that reverts, clears or replaces an answer becomes
 * a fact for the model, never a judgment about what the answer means.
 */
export function createFieldWriteLedger(deps: {
  /** Private values (secrets, mailbox codes) are never recorded. */
  isPrivate: (value: string, field: string) => boolean;
}) {
  const writes = new Map<string, FieldWrite>();
  return {
    /** Record a write the model made, keyed by the field's provenance key. */
    remember(
      screen: string,
      key: string,
      after: ApplyFormControl,
      before: ApplyFormControl | undefined,
    ) {
      const field = questionPrompt(after);
      const wrote = shownFieldValue(after);
      const group = after.choiceGroupKey || undefined;
      // Choosing an option in a group changes its siblings by design: the
      // chosen option is the write, an option left unticked is not.
      if (group) {
        if (!controlValueFingerprint(after)) {
          writes.delete(key);
          return;
        }
        for (const [other, write] of writes)
          if (write.screen === screen && write.group === group)
            writes.delete(other);
      }
      if (
        after.credentialRole === "password" ||
        after.credentialRole === "one_time_code" ||
        unreadable(after) ||
        deps.isPrivate(wrote, field) ||
        (before !== undefined && deps.isPrivate(shownFieldValue(before), field))
      ) {
        writes.delete(key);
        return;
      }
      writes.set(key, {
        screen,
        field,
        group,
        wrote,
        wroteFp: controlValueFingerprint(after),
        beforeFp: before ? controlValueFingerprint(before) : "",
        times: writes.get(key)?.times ?? 0,
        placed: true,
      });
    },
    /** The field went back to what it showed before the model's last write. */
    restoresEarlierValue(screen: string, key: string, fp: string): boolean {
      const write = writes.get(key);
      return (
        write?.screen === screen &&
        write.wroteFp !== fp &&
        write.beforeFp === fp
      );
    },
    /** Fields, by current handle, that no longer hold the model's last write. */
    noteChanges(
      observation: ApplyFormObservation,
      screen: string,
      keyFor: (control: ApplyFormControl) => string,
      keyCounts: ReadonlyMap<string, number>,
    ): ReadonlyMap<string, FieldWriteChange> {
      // A field this read cannot place or read keeps its state unreported.
      for (const write of writes.values())
        if (write.screen === screen) write.placed = false;
      const changes = new Map<string, FieldWriteChange>();
      for (const control of observation.controls) {
        const key = keyFor(control);
        const write = writes.get(key);
        if (
          !write ||
          write.screen !== screen ||
          keyCounts.get(key) !== 1 ||
          unreadable(control)
        )
          continue;
        const fp = controlValueFingerprint(control);
        if (fp === write.wroteFp) {
          delete write.changed;
          write.placed = true;
          continue;
        }
        const shows = shownFieldValue(control);
        if (deps.isPrivate(shows, write.field)) continue;
        write.placed = true;
        if (!write.changed) write.times += 1;
        write.changed = { shows, fp };
        if (!deps.isPrivate(write.wrote, write.field))
          changes.set(control.ref, { youSet: write.wrote, times: write.times });
      }
      return changes;
    },
    /** One data line for the model's action history, or "" when none. */
    fact(screen: string): string {
      const changed = [...writes.values()]
        .filter(
          (write) =>
            write.screen === screen &&
            write.placed &&
            write.changed &&
            !deps.isPrivate(write.wrote, write.field),
        )
        .map((write) => ({
          field: write.field,
          youSet: write.wrote,
          nowShows: write.changed!.shows,
          ...(write.changed!.fp === write.beforeFp
            ? { sameAsBeforeYourWrite: true }
            : {}),
          timesChangedAfterYourWrites: write.times,
        }));
      return changed.length
        ? `Fields on this screen that no longer hold your last write to them (data): ${JSON.stringify(changed)}`
        : "";
    },
    /** A send was pressed: the form's earlier writes are no longer the point. */
    clear() {
      writes.clear();
    },
  };
}
