import { randomUUID } from "node:crypto";
import {
  BatchManageJobSourcesInputSchema,
  canonicalJobSiteUrl,
  jobSiteLabel,
  siteComparisonKey,
  type BatchAddedJobSite,
  type BatchManageJobSourcesInput,
  type BatchManageJobSourcesResult,
  type BatchRemovedJobSite,
  type BatchSkippedJobSite,
} from "@nestor/contracts";
import type { createRowUndo } from "../../shared/row-undo";
import type { JobStore } from "../../shared/store";
import type { createSiteReads } from "../profiles/job-site-reads";
import type { LastSiteChange } from "../profiles/job-site-writes";

/** The assistant's changes to several sites at once. */
export function createSiteBatches(
  store: JobStore,
  {
    undo,
    siteIndex,
    lastChange,
    changed,
  }: {
    undo: ReturnType<typeof createRowUndo>;
    siteIndex: ReturnType<typeof createSiteReads>["siteIndex"];
    lastChange: LastSiteChange;
    changed: () => void;
  },
) {
  const { sql } = store;

  return {
    batchManage(
      input: BatchManageJobSourcesInput,
      /** Additional identities for provider host aliases, resolved by Job Finder. */
      aliasKey?: (url: string) => string | null,
    ): BatchManageJobSourcesResult {
      const parsed = BatchManageJobSourcesInputSchema.parse(input);
      return store.transaction(() => {
        const change = undo.begin();
        const { keysFor, existingByKey, existingRows } = siteIndex(
          parsed.action === "add" ? aliasKey : undefined,
        );

        if (parsed.action === "add") {
          const batchId =
            parsed.batchId ??
            `site_batch_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
          const added: BatchAddedJobSite[] = [];
          const skippedDuplicates: BatchSkippedJobSite[] = [];
          const invalid: string[] = [];
          const insert = sql(
            `INSERT INTO job_sites
              (label, url, provider, added_by, batch_id, added_reason, added_request_summary)
             VALUES (?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(url) DO NOTHING RETURNING id`,
          );
          for (const source of parsed.sources) {
            const canonical = canonicalJobSiteUrl(source.url);
            if (!canonical) {
              invalid.push(source.url);
              continue;
            }
            const keys = keysFor(canonical);
            const existing = keys
              .map((key) => existingByKey.get(key))
              .find(Boolean);
            if (existing) {
              skippedDuplicates.push({
                url: source.url,
                canonicalUrl: canonical,
                label: existing.label,
                existingId: existing.id,
              });
              continue;
            }
            const label = source.label?.trim() || jobSiteLabel(canonical);
            const reason = source.reason?.trim() || null;
            const region = source.region?.trim() || null;
            const storedReason = reason
              ? region && !reason.toLowerCase().includes(region.toLowerCase())
                ? `${reason} (${region})`.slice(0, 500)
                : reason.slice(0, 500)
              : region
                ? `Region: ${region}`.slice(0, 500)
                : null;
            const provider = source.provider?.trim() || null;
            const inserted = insert.get(
              label,
              canonical,
              provider,
              parsed.addedBy,
              batchId,
              storedReason,
              parsed.requestSummary ?? null,
            ) as { id: number } | undefined;
            if (inserted) {
              change.capture({ table: "job_sites", id: inserted.id }, null);
              const row = {
                id: inserted.id,
                label,
                url: canonical,
                batchId,
                enabled: 1,
              };
              for (const key of keys) existingByKey.set(key, row);
              added.push({
                id: inserted.id,
                label,
                url: canonical,
                provider,
                reason,
                region,
                addedBy: parsed.addedBy,
                batchId,
              });
            } else {
              const race = sql(
                "SELECT id, label FROM job_sites WHERE url = ?",
              ).get(canonical) as { id: number; label: string } | undefined;
              skippedDuplicates.push({
                url: source.url,
                canonicalUrl: canonical,
                label: race?.label ?? label,
                existingId: race?.id ?? null,
              });
            }
          }
          lastChange.current = change.finish();
          if (added.length > 0) changed();
          return {
            action: "add",
            batchId,
            added,
            skippedDuplicates,
            removed: [],
            invalid,
          };
        }

        const removed: BatchRemovedJobSite[] = [];
        const invalid: string[] = [];
        const targets: {
          id: number;
          label: string;
          url: string;
          batchId: string | null;
        }[] = [];
        const seenIds = new Set<number>();
        if (parsed.sources.length > 0) {
          for (const source of parsed.sources) {
            const canonical = canonicalJobSiteUrl(source.url);
            if (!canonical) {
              invalid.push(source.url);
              continue;
            }
            const existing = existingByKey.get(siteComparisonKey(canonical));
            if (
              existing &&
              (!parsed.batchId || existing.batchId === parsed.batchId) &&
              !seenIds.has(existing.id)
            ) {
              seenIds.add(existing.id);
              targets.push(existing);
            }
          }
        } else if (parsed.batchId) {
          for (const row of existingRows) {
            if (row.batchId === parsed.batchId && !seenIds.has(row.id)) {
              seenIds.add(row.id);
              targets.push(row);
            }
          }
        }
        for (const target of targets) {
          change.capture({ table: "job_sites", id: target.id });
          const deleted = Boolean(
            sql("DELETE FROM job_sites WHERE id = ?").run(target.id).changes,
          );
          if (deleted) {
            removed.push({
              id: target.id,
              label: target.label,
              url: target.url,
              batchId: target.batchId,
            });
          }
        }
        lastChange.current = change.finish();
        if (removed.length > 0) changed();
        return {
          action: "remove",
          batchId: parsed.batchId ?? null,
          added: [],
          skippedDuplicates: [],
          removed,
          invalid,
        };
      });
    },
  };
}
