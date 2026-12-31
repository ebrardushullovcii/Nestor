import {
  ProfileRecordSchema,
  type ProfileRecord,
  type ProfileRecordCollection,
} from "@nestor/contracts";

import type { JobStore } from "../shared/store";
import { notifyProfile } from "./notices";
import { reconcilePreferredLinkIds } from "./preferred-links";
import {
  invalidateUnapprovedProfileResumes,
  projectResumeRecord,
  projectResumeRecordCollection,
} from "./profile-effects";
import {
  column,
  createProfileItems,
  encode,
  quote,
  type Fields,
} from "./profile-values";
import { createRecordReads } from "./record-reads";
import { RECORD_FIELDS, recordTable, type RecordFields } from "./record-tables";

const scalarFields = (kind: ProfileRecordCollection) => {
  const spec: RecordFields = RECORD_FIELDS[kind];
  return spec.text.concat(spec.bool);
};

/** Adds the record, or saves only the fields that differ from `previous`. */
function writeScalars(
  store: JobStore,
  {
    kind,
    id,
    values,
    previous,
  }: {
    kind: ProfileRecordCollection;
    id: string;
    values: Fields;
    previous: Record<string, unknown> | undefined;
  },
): boolean {
  const name = recordTable(kind);
  const fields = scalarFields(kind);
  if (!previous) {
    store
      .sql(
        `INSERT INTO ${name}(id,${fields.map((field) => quote(column(field))).join(",")}) VALUES (?,${fields.map(() => "?").join(",")})`,
      )
      .run(id, ...fields.map((field) => encode(values[field])));
    return true;
  }
  const changedFields = fields.filter(
    (field) => encode(values[field]) !== previous[column(field)],
  );
  if (!changedFields.length) return false;
  store
    .sql(
      `UPDATE ${name} SET ${changedFields.map((field) => `${quote(column(field))}=?`).join(",")} WHERE id=?`,
    )
    .run(...changedFields.map((field) => encode(values[field])), id);
  return true;
}

export function createProfileRecords(
  store: JobStore,
  withResumeEffects: <T>(write: () => T) => T,
) {
  const items = createProfileItems(store);
  const { rows, ...reads } = createRecordReads(store);
  const { all } = reads;
  const transaction = <T>(kind: ProfileRecordCollection, write: () => T) =>
    store.transaction(() =>
      kind === "links" ? withResumeEffects(write) : write(),
    );
  return {
    ...reads,
    reorder(kind: ProfileRecordCollection, ids: readonly string[]): void {
      const name = recordTable(kind);
      const rows = store
        .sql(`SELECT id,seq FROM ${name} ORDER BY seq`)
        .all() as { id: string; seq: number }[];
      if (
        rows.length !== ids.length ||
        new Set(ids).size !== rows.length ||
        rows.some((row) => !ids.includes(row.id))
      )
        throw new Error(
          "Profile order must name every current record exactly once.",
        );
      const changed = ids.flatMap((id, index) =>
        rows[index]!.id === id ? [] : [{ id, seq: rows[index]!.seq }],
      );
      if (!changed.length) return;
      transaction(kind, () => {
        const beforeSnapshot =
          kind === "links"
            ? null
            : JSON.stringify(projectResumeRecordCollection(kind, all(kind)));
        for (const row of changed)
          store.sql(`UPDATE ${name} SET seq=-seq WHERE id=?`).run(row.id);
        for (const row of changed)
          store.sql(`UPDATE ${name} SET seq=? WHERE id=?`).run(row.seq, row.id);
        if (
          kind !== "links" &&
          beforeSnapshot !==
            JSON.stringify(projectResumeRecordCollection(kind, all(kind)))
        )
          invalidateUnapprovedProfileResumes(store);
        notifyProfile(store);
      });
    },
    upsert(value: ProfileRecord): ProfileRecord {
      const parsed = ProfileRecordSchema.parse(value),
        kind = parsed.collection,
        spec: RecordFields = RECORD_FIELDS[kind],
        record = parsed.record as unknown as Record<string, unknown>;
      return transaction(kind, () => {
        const fields = scalarFields(kind),
          values = Object.fromEntries(
            fields.map((field) => [field, record[field]]),
          ) as Fields;
        const previous = store
          .sql(`SELECT * FROM ${recordTable(kind)} WHERE id=?`)
          .get(parsed.record.id) as Record<string, unknown> | undefined;
        const previousProjected =
          kind === "links" || !previous
            ? null
            : projectResumeRecord(rows(kind, [previous])[0]!);
        let changed = writeScalars(store, {
          kind,
          id: parsed.record.id,
          values,
          previous,
        });
        for (const field of spec.lists)
          changed =
            items.patch(
              { scope: kind, owner: parsed.record.id, field },
              record[field] as string[],
            ) || changed;
        if (kind === "links") {
          changed = reconcilePreferredLinkIds(store, items) || changed;
        }
        if (
          changed &&
          kind !== "links" &&
          JSON.stringify(previousProjected) !==
            JSON.stringify(projectResumeRecord(parsed))
        )
          invalidateUnapprovedProfileResumes(store);
        if (changed) notifyProfile(store);
        return parsed;
      });
    },
    remove(kind: ProfileRecordCollection, id: string): boolean {
      return transaction(kind, () => {
        const previous =
          kind === "links"
            ? undefined
            : (store
                .sql(`SELECT * FROM ${recordTable(kind)} WHERE id=?`)
                .get(id) as Record<string, unknown> | undefined);
        const previousProjected =
          kind === "links" || !previous
            ? null
            : projectResumeRecord(rows(kind, [previous])[0]!);
        const removed = store
          .sql(`DELETE FROM ${recordTable(kind)} WHERE id=?`)
          .run(id).changes;
        if (!removed) return false;
        store
          .sql("DELETE FROM profile_items WHERE scope=? AND owner=?")
          .run(kind, id);
        if (kind === "links") {
          reconcilePreferredLinkIds(store, items, { pruneWhenEmpty: true });
        }
        if (kind !== "links" && previousProjected !== null)
          invalidateUnapprovedProfileResumes(store);
        notifyProfile(store);
        return true;
      });
    },
  };
}
