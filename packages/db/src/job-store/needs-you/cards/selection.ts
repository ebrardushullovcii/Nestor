import type { NeedsYouTask } from "@nestor/contracts";
import type { SQLInputValue } from "node:sqlite";
import { normalizeEmployerKey } from "../employers/employer-needs-you";
import { NEEDS_YOU_ITEM_IS_OPEN_WORK } from "../../status/status";
import type { JobStore } from "../../shared/store";
import { readOpenEmployerNeedsYouRows } from "../employers/employer-needs-you-rows";

export const totalCap = 1000;

export const matchText = (text: string) =>
  (text.match(/[\p{L}\p{N}]+/gu) ?? [])
    .map((word) => `"${word}"*`)
    .join(" AND ");

/** Only current, non-archived siblings can hold up another application. */
export function activeEmployerTasks(
  store: Pick<JobStore, "sql">,
  includeParked = false,
) {
  return readOpenEmployerNeedsYouRows(store, { includeParked });
}

export function selectionFilter(
  store: Pick<JobStore, "sql">,
  {
    tab,
    text = "",
    kind = null,
    employer = "",
  }: {
    tab: "tasks" | "saved";
    text?: string;
    kind?: NeedsYouTask["kind"] | null;
    employer?: string;
  },
) {
  const filters =
    tab === "tasks"
      ? ["resolved_at IS NULL", NEEDS_YOU_ITEM_IS_OPEN_WORK]
      : ["1"];
  const params: SQLInputValue[] = [];
  if (tab === "tasks" && kind !== null) {
    filters.push("kind = ?");
    params.push(kind);
  }
  if (tab === "tasks" && employer.trim()) {
    const key = normalizeEmployerKey(employer.trim());
    const employerTaskIds = activeEmployerTasks(store, true)
      .filter(
        (row) =>
          (key && row.employerKey === key) ||
          row.company.toLowerCase() === employer.trim().toLowerCase(),
      )
      .map((row) => row.taskId);
    filters.push("id IN (SELECT value FROM json_each(?))");
    params.push(JSON.stringify(employerTaskIds));
  }
  if (text) {
    const match = matchText(text);
    const index = tab === "tasks" ? "needs_you_text" : "form_answers_text";
    if (tab === "tasks") {
      const tokens = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
      const companyTaskIds = tokens.length
        ? activeEmployerTasks(store, true)
            .filter((row) => {
              const haystack =
                `${row.company} ${row.employerKey} ${row.prompt}`.toLowerCase();
              return tokens.every((token) => haystack.includes(token));
            })
            .map((row) => row.taskId)
        : [];
      if (match && companyTaskIds.length > 0) {
        filters.push(
          `(id IN (SELECT rowid FROM ${index} WHERE ${index} MATCH ?) OR id IN (SELECT value FROM json_each(?)))`,
        );
        params.push(match, JSON.stringify(companyTaskIds));
      } else if (match) {
        filters.push(
          `id IN (SELECT rowid FROM ${index} WHERE ${index} MATCH ?)`,
        );
        params.push(match);
      } else if (companyTaskIds.length > 0) {
        filters.push("id IN (SELECT value FROM json_each(?))");
        params.push(JSON.stringify(companyTaskIds));
      } else {
        filters.push("0");
      }
    } else {
      filters.push(
        match
          ? `id IN (SELECT rowid FROM ${index} WHERE ${index} MATCH ?)`
          : "0",
      );
      if (match) params.push(match);
    }
  }
  return { where: filters.join(" AND "), params };
}
