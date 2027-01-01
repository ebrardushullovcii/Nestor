import {
  AddJobSitesInputSchema,
  SetJobSitesEnabledInputSchema,
  type SetJobSitesEnabledInput,
  JobSiteRuntimeUpdateSchema,
  type JobSiteRuntimeUpdate,
  UpdateJobSiteInputSchema,
  parseJobSiteUrls,
  canonicalJobSiteUrl,
  jobSiteLabel,
  type AddJobSitesInput,
  type AddJobSitesResult,
  type JobSite,
  type UpdateJobSiteInput,
} from "@nestor/contracts";
import type { SQLInputValue } from "node:sqlite";
import type { createRowUndo } from "../../shared/row-undo";
import type { JobStore } from "../../shared/store";
import { NEEDS_ATTENTION, UNCHECKED_ENABLED } from "./job-site-rows";
import type { createSiteReads } from "./job-site-reads";

/** What the last site edit can take back; the caller reads it once. */
export interface LastSiteChange {
  current: { undoId: number | null; undoCount: number };
}

/** Adds, changes and removes job sites, one at a time. */
export function createSiteWrites(
  store: JobStore,
  {
    undo,
    lastChange,
    changed,
    get,
  }: {
    undo: ReturnType<typeof createRowUndo>;
    lastChange: LastSiteChange;
    changed: () => void;
    get: ReturnType<typeof createSiteReads>["get"];
  },
) {
  const { sql } = store;

  return {
    add(input: AddJobSitesInput): AddJobSitesResult {
      const parsed = parseJobSiteUrls(AddJobSitesInputSchema.parse(input).text);
      return store.transaction(() => {
        const change = undo.begin();
        let added = 0,
          duplicates = parsed.duplicates;
        const duplicateUrls = new Set(parsed.duplicateUrls);
        let firstAddedId: number | null = null;
        const insert = sql(
          "INSERT INTO job_sites (label, url) VALUES (?, ?) ON CONFLICT(url) DO NOTHING RETURNING id",
        );
        for (const url of parsed.urls) {
          if (sql("SELECT 1 FROM job_sites WHERE url = ?").get(url)) {
            duplicates++;
            duplicateUrls.add(url);
            continue;
          }
          const label = jobSiteLabel(url);
          const inserted = insert.get(label, url) as { id: number } | undefined;
          if (inserted) {
            change.capture({ table: "job_sites", id: inserted.id }, null);
            added++;
            firstAddedId ??= inserted.id;
          } else {
            duplicates++;
            duplicateUrls.add(url);
          }
        }
        lastChange.current = change.finish();
        if (added) changed();
        return {
          added,
          duplicates,
          duplicateUrls: [...duplicateUrls],
          invalid: parsed.invalid,
          firstAddedId,
        };
      });
    },
    update(input: UpdateJobSiteInput): JobSite | null {
      const value = UpdateJobSiteInputSchema.parse(input);
      return store.transaction(() => {
        const before = get(value.id);
        lastChange.current = { undoId: null, undoCount: 0 };
        if (!before) return null;
        const change = undo.begin();
        change.capture({ table: "job_sites", id: value.id });
        const columns: string[] = [];
        const values: SQLInputValue[] = [];
        const keys = {
          label: "label",
          enabled: "enabled",
          lane: "lane",
          customInstructions: "custom_instructions",
        } as const;
        for (const [key, column] of Object.entries(keys)) {
          const name = key as keyof typeof keys;
          if (value[name] !== undefined && value[name] !== before[name]) {
            columns.push(`${column} = ?`);
            values.push(
              typeof value[name] === "boolean"
                ? Number(value[name])
                : (value[name] ?? null),
            );
          }
        }
        const url =
          value.url === undefined
            ? before.url
            : canonicalJobSiteUrl(value.url)!;
        if (url !== before.url) {
          if (
            sql("SELECT 1 FROM job_sites WHERE url = ? AND id <> ?").get(
              url,
              value.id,
            )
          )
            throw new Error("That site is already in your list.");
          columns.push(
            "url = ?",
            "health = 'unknown'",
            "provider = NULL",
            "lane = 'auto'",
            "last_debug_run_id = NULL",
            "last_verified_at = NULL",
            "stale_reason = NULL",
            "sign_in_state = 'unknown'",
            "site_profile_json = NULL",
            "last_searched_at = NULL",
            "validated_instruction_id = NULL",
            "draft_instruction_id = NULL",
            "instruction_status = 'missing'",
          );
          values.push(url);
        }
        if (columns.length) {
          sql(`UPDATE job_sites SET ${columns.join(", ")} WHERE id = ?`).run(
            ...values,
            value.id,
          );
          changed();
        }
        lastChange.current = change.finish();
        return get(value.id);
      });
    },
    record(
      id: number,
      input: JobSiteRuntimeUpdate,
      notify = true,
    ): JobSite | null {
      const patch = JobSiteRuntimeUpdateSchema.parse(input);
      return store.transaction(() => {
        const site = get(id);
        if (!site) return null;
        const names = {
          provider: "provider",
          lane: "lane",
          health: "health",
          lastSearchedAt: "last_searched_at",
          signInState: "sign_in_state",
          instructionStatus: "instruction_status",
          validatedInstructionId: "validated_instruction_id",
          draftInstructionId: "draft_instruction_id",
          lastDebugRunId: "last_debug_run_id",
          lastVerifiedAt: "last_verified_at",
          staleReason: "stale_reason",
        } as const;
        const columns: string[] = [],
          values: SQLInputValue[] = [];
        for (const name of Object.keys(names) as (keyof typeof names)[]) {
          if (patch[name] !== undefined && patch[name] !== site[name]) {
            columns.push(`${names[name]} = ?`);
            values.push(patch[name] ?? null);
            Object.assign(site, { [name]: patch[name] });
          }
        }
        if (columns.length) {
          sql(`UPDATE job_sites SET ${columns.join(", ")} WHERE id = ?`).run(
            ...values,
            id,
          );
          if (notify) changed();
        }
        return site;
      });
    },
    setEnabled(input: SetJobSitesEnabledInput): number {
      const value = SetJobSitesEnabledInputSchema.parse(input);
      return store.transaction(() => {
        const ids =
          "all" in value.selection
            ? value.selection.except
            : value.selection.ids;
        const selection = `id ${"all" in value.selection ? "NOT IN" : "IN"} (SELECT value FROM json_each(?))`;
        const text = value.text.toLowerCase();
        const filter =
          value.filter === "enabled"
            ? "enabled = 1"
            : value.filter === "disabled"
              ? "enabled = 0"
              : value.filter === "needs_attention"
                ? NEEDS_ATTENTION
                : value.filter === "unchecked"
                  ? UNCHECKED_ENABLED
                  : "1";
        const change = undo.begin();
        const selected =
          sql(`SELECT id FROM job_sites WHERE enabled <> ? AND ${selection} AND ${filter}
          AND (instr(lower(label), ?) > 0 OR instr(lower(url), ?) > 0)`).all(
            Number(value.enabled),
            JSON.stringify(ids),
            text,
            text,
          ) as { id: number }[];
        for (const row of selected)
          change.capture({ table: "job_sites", id: row.id });
        const result = sql(
          `UPDATE job_sites SET enabled = ? WHERE enabled <> ? AND ${selection} AND ${filter} AND (instr(lower(label), ?) > 0 OR instr(lower(url), ?) > 0)`,
        ).run(
          Number(value.enabled),
          Number(value.enabled),
          JSON.stringify(ids),
          text,
          text,
        );
        lastChange.current = change.finish();
        if (result.changes) changed();
        return Number(result.changes);
      });
    },
    remove(id: number): boolean {
      return store.transaction(() => {
        const change = undo.begin();
        change.capture({ table: "job_sites", id });
        const removed = Boolean(
          sql("DELETE FROM job_sites WHERE id = ?").run(id).changes,
        );
        lastChange.current = change.finish();
        if (removed) changed();
        return removed;
      });
    },
  };
}
