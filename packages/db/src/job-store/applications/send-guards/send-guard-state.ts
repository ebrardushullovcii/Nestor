import type { SendGuardState } from "../../../application-authority-repository-types";
import type { JobStore } from "../../shared/store";
import { TABLES, type Collection, type Table } from "./send-guard-tables";
import {
  type SendGuardCache,
  type ValidatedRow,
  deepFreeze,
  entryBytes,
} from "./send-guard-cache";
import { sendGuardLoader } from "./send-guard-load";
import type { SendGuardReadScope } from "../../../application-authority/send-guard-scope";

export function sendGuardStateStore(store: JobStore, cache: SendGuardCache) {
  const { sql } = store;
  const { validated, deleteEntry, putEntry } = cache;
  const lazyState = sendGuardLoader(store, cache);
  function write(
    key: Collection,
    before: Map<string, string>,
    after: readonly { id: string }[],
  ): Array<{ value: ValidatedRow; json: string }> {
    // Each table parses and keys only its own rows.
    const spec = TABLES[key] as unknown as Omit<
      Table<Collection>,
      "parse" | "keys"
    > & {
      parse(value: unknown): ValidatedRow;
      keys(value: ValidatedRow): (string | number)[];
    };
    const ids = new Set<string>();
    for (const value of after) {
      if (ids.has(value.id)) throw new Error("Two send records share an id.");
      ids.add(value.id);
    }
    for (const id of before.keys())
      if (!ids.has(id))
        throw new Error("Send records are kept; none may be removed.");
    const changed: Array<{
      value: ValidatedRow;
      json: string;
    }> = [];
    for (const rawValue of after) {
      const initialJson = JSON.stringify(rawValue);
      if (before.get(rawValue.id) === initialJson) continue;
      const parsed = spec.parse(rawValue);
      const parsedJson = JSON.stringify(parsed);
      if (before.get(parsed.id) === parsedJson) continue;
      if (spec.once && before.has(parsed.id))
        throw new Error("A send record written once may not change.");
      changed.push({ value: parsed, json: parsedJson });
    }
    if (changed.length === 0) return changed;
    // The one active authority is a unique index: the row leaving that
    // status is written before the row taking it.
    changed.sort(
      (left, right) =>
        Number("status" in left.value && left.value.status === "active") -
        Number("status" in right.value && right.value.status === "active"),
    );
    const columns = ["id", ...spec.columns, "value"];
    const upsert = sql(
      `INSERT INTO ${spec.name}(${columns.join(",")}) VALUES(${columns.map(() => "?").join(",")})
      ON CONFLICT(id) DO UPDATE SET ${columns
        .slice(1)
        .map((column) => `${column}=excluded.${column}`)
        .join(",")}`,
    );
    for (const { value, json } of changed)
      upsert.run(value.id, ...spec.keys(value), json);
    return changed;
  }

  const stateStore = {
    read: (scope?: SendGuardReadScope) => lazyState(null, scope),
    mutate<T>(
      operation: (state: SendGuardState) => T,
      scope?: SendGuardReadScope,
    ): T {
      const touched = new Map<Collection, Set<string>>();
      const written = new Map<
        Collection,
        Array<{ value: ValidatedRow; json: string }>
      >();
      const outerTransaction = store.db.isTransaction;
      const markTouched = (key: Collection, id: string) => {
        let ids = touched.get(key);
        if (!ids) {
          ids = new Set();
          touched.set(key, ids);
        }
        ids.add(id);
      };
      const prunePending = () => {
        for (const [key, ids] of touched) {
          const cache = validated[key];
          for (const id of ids) deleteEntry(cache, id);
        }
        for (const [key, rows] of written) {
          const cache = validated[key];
          for (const { value } of rows) deleteEntry(cache, value.id);
        }
      };
      try {
        const result = store.transaction(() => {
          const loaded = new Map<Collection, Map<string, string>>();
          const state = lazyState(loaded, scope, markTouched);
          const outcome = operation(state);
          for (const [key, before] of loaded) {
            const changed = write(key, before, state[key] ?? []);
            if (changed.length > 0) written.set(key, changed);
          }
          return outcome;
        });
        if (outerTransaction) {
          prunePending();
        } else {
          for (const [key, rows] of written) {
            const cache = validated[key];
            for (const { value, json } of rows) {
              putEntry(cache, value.id, {
                raw: json,
                value: deepFreeze(structuredClone(value)),
                canonical: json,
                bytes: entryBytes(value.id, json, json),
              });
            }
          }
        }
        return result;
      } catch (error) {
        prunePending();
        throw error;
      }
    },
  };
  return stateStore;
}
