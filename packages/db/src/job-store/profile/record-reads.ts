import {
  ProfileRecordQuerySchema,
  ProfileRecordSchema,
  type ProfileRecord,
  type ProfileRecordCollection,
  type ProfileRecordPage,
  type ProfileRecordQuery,
} from "@nestor/contracts";

import type { JobStore } from "../shared/store";
import { column } from "./profile-values";
import { RECORD_FIELDS, recordTable, type RecordFields } from "./record-tables";

/** Reads of the profile's repeated records: jobs, schools, links and the rest. */
export function createRecordReads(store: JobStore) {
  const rows = (
    kind: ProfileRecordCollection,
    records: Record<string, unknown>[],
  ): ProfileRecord[] => {
    const spec: RecordFields = RECORD_FIELDS[kind],
      ids = records.map((row) => String(row.id));
    const children = store
      .sql(
        "SELECT owner,field,value FROM profile_items WHERE scope=? AND owner IN (SELECT value FROM json_each(?)) ORDER BY position,id",
      )
      .all(kind, JSON.stringify(ids)) as {
      owner: string;
      field: string;
      value: string;
    }[];
    const lists = new Map<string, string[]>();
    for (const child of children) {
      const key = `${child.owner}\n${child.field}`,
        values = lists.get(key) ?? [];
      values.push(child.value);
      lists.set(key, values);
    }
    return records.map((row) => {
      const record: Record<string, unknown> = { id: row.id };
      for (const field of spec.text) record[field] = row[column(field)];
      for (const field of spec.bool)
        record[field] = Boolean(row[column(field)]);
      for (const field of spec.lists)
        record[field] = lists.get(`${String(row.id)}\n${field}`) ?? [];
      return ProfileRecordSchema.parse({ collection: kind, record });
    });
  };
  const all = (kind: ProfileRecordCollection) =>
    rows(
      kind,
      store
        .sql(`SELECT * FROM ${recordTable(kind)} ORDER BY seq`)
        .all() as Record<string, unknown>[],
    );
  return {
    rows,
    all,
    experienceRequired() {
      const result = store
        .sql(
          `SELECT count(*) AS count,
        coalesce(sum((length(trim(coalesce(title,'')))>0)
          +(length(trim(coalesce(company_name,'')))>0)
          +(length(trim(coalesce(start_date,'')))>0)),0) AS filled
        FROM profile_experiences`,
        )
        .get() as { count: number; filled: number };
      return {
        filled: result.filled,
        total: result.count ? result.count * 3 : 1,
      };
    },
    get(kind: ProfileRecordCollection, id: string): ProfileRecord | null {
      const row = store
        .sql(`SELECT * FROM ${recordTable(kind)} WHERE id=?`)
        .get(id) as Record<string, unknown> | undefined;
      return row ? rows(kind, [row])[0]! : null;
    },
    counts() {
      return Object.fromEntries(
        Object.keys(RECORD_FIELDS).map((kind) => [
          kind,
          (
            store
              .sql(
                `SELECT count(*) AS n FROM ${recordTable(kind as ProfileRecordCollection)}`,
              )
              .get() as { n: number }
          ).n,
        ]),
      ) as Record<ProfileRecordCollection, number>;
    },
    list(input: ProfileRecordQuery): ProfileRecordPage {
      const query = ProfileRecordQuerySchema.parse(input),
        spec: RecordFields = RECORD_FIELDS[query.collection],
        pattern = `%${query.text.replace(/[\\%_]/gu, "\\$&")}%`,
        args = spec.text.map(() => pattern);
      const where = query.text
        ? `(${spec.text.map((field) => `${column(field)} LIKE ? ESCAPE '\\'`).join(" OR ")})`
        : "1";
      const params = query.text ? args : [],
        name = recordTable(query.collection);
      const total = (
        store
          .sql(`SELECT count(*) AS n FROM ${name} WHERE ${where}`)
          .get(...params) as { n: number }
      ).n;
      const page = store
        .sql(
          `SELECT * FROM ${name} WHERE ${where} AND seq>? ORDER BY seq LIMIT ?`,
        )
        .all(...params, query.after, query.limit + 1) as Record<
        string,
        unknown
      >[];
      const visible = page.slice(0, query.limit);
      return {
        rows: rows(query.collection, visible),
        total,
        nextCursor:
          page.length > query.limit ? Number(visible.at(-1)!.seq) : null,
      };
    },
  };
}
