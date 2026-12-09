/**
 * The Needs you workbench: one read that sorts every open item into Answer
 * once, Do on a page and Write or upload, and the bulk actions behind it
 * (answer a group, skip, park, archive closed, promote saved answers), each
 * recorded in one undo entry.
 *
 * Items are sorted by their own structure (kind, input, scope, the apply
 * model's fact links), never by reading their words. Answers are the
 * person's; nothing here judges them.
 */
import {
  NEEDS_YOU_TRIAGE_COMMANDS,
  PROFILE_ANSWER_TARGETS,
  ProfileAnswerTargetSchema,
  cleanFormQuestionPrompt,
  isStepHandoverPrompt,
  isUploadRepairPrompt,
  normalizeFormQuestionPrompt,
  type AnswerNeedsYouInput,
  type AnswerNeedsYouResult,
  type NeedsYouAnswerGroup,
  type NeedsYouAnswerScope,
  type NeedsYouBucket,
  type NeedsYouPageGroup,
  type NeedsYouTask,
  type NeedsYouTriage,
  type NeedsYouTriageCommandInput,
  type NeedsYouTriageCommandOutput,
  type NeedsYouTriageItem,
  type ProfileAnswerTarget,
  type ProfileFields,
  type RememberFormAnswerInput,
} from "@nestor/contracts";
import type { SQLInputValue } from "node:sqlite";

import { invalidateEmployerFits } from "./confirmed-submission-details";
import { normalizeEmployerKey } from "./employer-needs-you";
import type { JobStore } from "./job-store";
import { toIso } from "./job-list";
import type { Task } from "./needs-you";
import { createProfileStore } from "./profile-store";

const SKIPPED_IN_NEEDS_YOU = "Skipped in Needs you.";
const STANDING_FACTS = "applicationFacts.standingFacts";

type Row = Record<string, SQLInputValue>;
type UndoTable =
  | "needs_you"
  | "applications"
  | "application_needs_you"
  | "needs_you_drafts"
  | "form_answers"
  | "profile"
  | "profile_items";
const KEYS: Record<UndoTable, readonly string[]> = {
  needs_you: ["id"],
  applications: ["id"],
  application_needs_you: ["application_id", "field_key"],
  needs_you_drafts: ["task_id"],
  form_answers: ["id"],
  profile: ["id"],
  profile_items: ["id"],
};
interface UndoItem {
  table: UndoTable;
  key: Row;
  before: Row | null;
  after: Row | null;
}

/**
 * Row snapshots for one workbench action. Undo restores a row only while it
 * is still as the action left it, so later work is never overwritten.
 */
function createJournal(store: JobStore) {
  const { sql } = store;
  const where = (table: UndoTable) =>
    KEYS[table].map((column) => `${column} = ?`).join(" AND ");
  const keyOf = (table: UndoTable, row: Row): Row =>
    Object.fromEntries(KEYS[table].map((column) => [column, row[column]!]));
  const read = (table: UndoTable, key: Row): Row | null =>
    (sql(`SELECT * FROM ${table} WHERE ${where(table)}`).get(
      ...KEYS[table].map((column) => key[column]!),
    ) as Row | undefined) ?? null;
  const same = (a: Row | null, b: Row | null) =>
    JSON.stringify(a) === JSON.stringify(b);
  return {
    begin() {
      const items = new Map<string, Omit<UndoItem, "after">>();
      const watches: Array<{
        table: UndoTable;
        filter: string;
        params: SQLInputValue[];
      }> = [];
      const capture = (table: UndoTable, key: Row) => {
        const id = JSON.stringify([table, key]);
        if (!items.has(id))
          items.set(id, { table, key, before: read(table, key) });
      };
      return {
        capture,
        /** Every row matching now, and any the action adds that match too. */
        captureWhere(
          table: UndoTable,
          filter: string,
          params: SQLInputValue[],
        ) {
          for (const row of sql(`SELECT * FROM ${table} WHERE ${filter}`).all(
            ...params,
          ) as Row[])
            capture(table, keyOf(table, row));
          watches.push({ table, filter, params });
        },
        finish(action: string): number | null {
          for (const { table, filter, params } of watches)
            for (const row of sql(`SELECT * FROM ${table} WHERE ${filter}`).all(
              ...params,
            ) as Row[]) {
              const key = keyOf(table, row);
              const id = JSON.stringify([table, key]);
              if (!items.has(id)) items.set(id, { table, key, before: null });
            }
          const changed = [...items.values()]
            .map((item) => ({ ...item, after: read(item.table, item.key) }))
            .filter((item) => !same(item.before, item.after));
          if (!changed.length) return null;
          return Number(
            sql(
              "INSERT INTO needs_you_bulk_undo(at, action, items_json) VALUES (?, ?, ?)",
            ).run(Date.now(), action, JSON.stringify(changed)).lastInsertRowid,
          );
        },
      };
    },
    undo(undoId: number) {
      const saved = sql(
        "SELECT items_json FROM needs_you_bulk_undo WHERE id = ?",
      ).get(undoId) as { items_json: string } | undefined;
      const items = saved ? (JSON.parse(saved.items_json) as UndoItem[]) : [];
      const tables = new Set<UndoTable>();
      let changed = 0;
      let skipped = 0;
      for (const item of [...items].reverse()) {
        if (!same(read(item.table, item.key), item.after)) {
          skipped++;
          continue;
        }
        const before = item.before;
        if (before && conflicts(item.table, before)) {
          skipped++;
          continue;
        }
        if (!before) {
          sql(`DELETE FROM ${item.table} WHERE ${where(item.table)}`).run(
            ...KEYS[item.table].map((column) => item.key[column]!),
          );
        } else {
          const columns = Object.keys(before);
          sql(
            `INSERT INTO ${item.table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})
             ON CONFLICT DO UPDATE SET ${columns.map((column) => `${column} = excluded.${column}`).join(", ")}`,
          ).run(...columns.map((column) => before[column]!));
        }
        tables.add(item.table);
        changed++;
      }
      sql("DELETE FROM needs_you_bulk_undo WHERE id = ?").run(undoId);
      return { changed, skipped, tables };
    },
  };
  /** A restored row may not take another row's unique place. */
  function conflicts(table: UndoTable, before: Row): boolean {
    if (table === "form_answers")
      return !!sql(
        "SELECT 1 FROM form_answers WHERE answer_key = ? AND country = ? AND site_origin = ? AND id <> ?",
      ).get(
        before.answer_key!,
        before.country!,
        before.site_origin!,
        before.id!,
      );
    if (table === "needs_you" && before.resolved_at === null)
      return !!sql(
        "SELECT 1 FROM needs_you WHERE kind = ? AND answer_key = ? AND country = ? AND site_origin = ? AND resolved_at IS NULL AND id <> ?",
      ).get(
        before.kind!,
        before.answer_key!,
        before.country!,
        before.site_origin!,
        before.id!,
      );
    if (table === "applications" && before.job_id != null)
      return !sql("SELECT 1 FROM jobs WHERE id = ?").get(before.job_id);
    return false;
  }
}

interface Link {
  task_id: number;
  kind: string;
  application_id: number;
  state: string;
  posting_closed: number;
  disposition: string | null;
  submitted_at: number | null;
  hide_owner: string | null;
  company: string;
}

/** A posting that closed, or that the app hid as closed. */
const isClosedPosting = (link: Link) =>
  link.posting_closed === 1 || link.hide_owner === "closed_listing";
/** An application waiting on the item for a live posting, as Needs you counts it. */
const isLive = (link: Link) =>
  (["needs_you", "failed"].includes(link.state) ||
    (link.kind !== "question" && ["queued", "running"].includes(link.state))) &&
  link.posting_closed === 0 &&
  link.hide_owner !== "closed_listing" &&
  (link.disposition === null || link.disposition === "blocked") &&
  link.submitted_at === null;

function rankCompanies(links: readonly Link[]): string[] {
  const counts = new Map<string, number>();
  for (const link of links) {
    const company = link.company.trim();
    if (company) counts.set(company, (counts.get(company) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([company]) => company);
}

/** The per-application items: a form's own button or a refused upload. */
const perApplicationPrompt = (prompt: string) =>
  isStepHandoverPrompt(prompt) || isUploadRepairPrompt(prompt);

export interface NeedsYouBulkDeps {
  changed: () => void;
  get: (id: number) => Task | undefined;
  toTask: (row: Task) => NeedsYouTask;
  inputOf: (row: Task) => string;
  validateAnswer: (task: Task, answer: string) => string;
  resolve: (task: Task, answer: string | null) => number;
  writeAnswer: (input: RememberFormAnswerInput) => number;
  answerOne: (input: AnswerNeedsYouInput) => AnswerNeedsYouResult;
  bumpFactsRevision: () => void;
  savedAnswersChanged: () => void;
}

export function createNeedsYouBulk(store: JobStore, deps: NeedsYouBulkDeps) {
  const { sql } = store;
  const journal = createJournal(store);

  const openTasks = () =>
    sql(`SELECT t.*, s.id AS source_id, s.label AS source_label, s.url AS source_url
      FROM needs_you t LEFT JOIN source_needs_you sn ON sn.task_id = t.id
      LEFT JOIN job_sites s ON s.id = sn.source_id
      WHERE t.resolved_at IS NULL ORDER BY t.id`).all() as Task[];
  /** Each open item's applications in their current attempt. */
  const openLinks = () =>
    sql(`SELECT n.task_id, t.kind, a.id AS application_id, a.state, a.posting_closed,
        a.disposition, a.submitted_at, j.hide_owner, j.company
      FROM application_needs_you n
      JOIN needs_you t ON t.id = n.task_id
      JOIN applications a ON a.id = n.application_id AND a.attempt = n.attempt
      JOIN jobs j ON j.id = a.job_id
      WHERE t.resolved_at IS NULL
      ORDER BY n.task_id, a.id`).all() as unknown as Link[];

  function triage(): NeedsYouTriage {
    const tasks = openTasks();
    const links = openLinks();
    const linksByTask = new Map<number, Link[]>();
    const openByApplication = new Map<number, Set<number>>();
    for (const link of links) {
      linksByTask.set(link.task_id, [
        ...(linksByTask.get(link.task_id) ?? []),
        link,
      ]);
      if (isLive(link))
        openByApplication.set(
          link.application_id,
          (openByApplication.get(link.application_id) ?? new Set()).add(
            link.task_id,
          ),
        );
    }
    const liveLinks = (ids: Iterable<number>) =>
      [...ids].flatMap((id) => (linksByTask.get(id) ?? []).filter(isLive));
    /** Every posting behind the item closed (an item with none is not "closed"). */
    const closedItem = (ids: readonly number[]) => {
      const all = ids.flatMap((id) => linksByTask.get(id) ?? []);
      return all.length > 0 && all.every(isClosedPosting);
    };
    const item = (task: Task, bucket: NeedsYouBucket): NeedsYouTriageItem => {
      const all = linksByTask.get(task.id) ?? [];
      const live = all.filter(isLive);
      return {
        task: deps.toTask(task),
        bucket,
        waiting: new Set(live.map((link) => link.application_id)).size,
        companies: rankCompanies(live.length ? live : all),
        closed: closedItem([task.id]),
        antiBot: task.kind === "captcha" || Boolean(task.blocked_url),
      };
    };

    // Reusable questions join when the model linked them, or when they ask
    // the same thing in the same format.
    const parent = new Map<number, number>();
    const find = (id: number): number => {
      let root = id;
      while (parent.get(root) !== undefined && parent.get(root) !== root)
        root = parent.get(root)!;
      parent.set(id, root);
      return root;
    };
    const union = (a: number, b: number) => {
      const [ra, rb] = [find(a), find(b)];
      if (ra !== rb) parent.set(Math.max(ra, rb), Math.min(ra, rb));
    };
    const reusable = tasks.filter(
      (task) =>
        task.kind === "question" &&
        task.source_id == null &&
        task.input !== "file" &&
        task.answer_scope !== "employer" &&
        !perApplicationPrompt(task.prompt),
    );
    const open = new Set(reusable.map((task) => task.id));
    const byKey = new Map<string, number>();
    const join = (key: string, id: number) => {
      const first = byKey.get(key);
      if (first === undefined) byKey.set(key, id);
      else union(first, id);
    };
    for (const task of reusable) {
      find(task.id);
      const country =
        deps.toTask(task).askReason?.eligibilityContext?.country ??
        task.country;
      if (task.fact_key) join(`fact|${country}|${task.fact_key}`, task.id);
      if (task.profile_target)
        join(`profile|${country}|${task.profile_target}`, task.id);
      if (task.same_as_task_id && open.has(task.same_as_task_id))
        union(task.id, task.same_as_task_id);
      join(
        `prompt|${country}|${deps.inputOf(task)}|${task.options_json}|${normalizeFormQuestionPrompt(task.prompt)}`,
        task.id,
      );
    }
    const groups = new Map<number, Task[]>();
    for (const task of reusable)
      groups.set(find(task.id), [...(groups.get(find(task.id)) ?? []), task]);

    const parked: NeedsYouTriageItem[] = [];
    const writeUpload: NeedsYouTriageItem[] = [];
    const answerOnce: NeedsYouAnswerGroup[] = [];
    for (const members of groups.values()) {
      const lead = members[0]!;
      const companies = rankCompanies(liveLinks(members.map((m) => m.id)));
      const linked = members.some(
        (m) =>
          m.answer_scope === "global" ||
          m.fact_key ||
          m.profile_target ||
          m.same_as_task_id,
      );
      // A lone free-text question for one employer is that employer's to
      // answer; anything linked, structured or asked more widely is a fact.
      const fact =
        linked ||
        deps.inputOf(lead) !== "text" ||
        members.length > 1 ||
        companies.length > 1;
      const active = members.filter((m) => !m.parked_at);
      for (const m of members)
        if (m.parked_at)
          parked.push(item(m, fact ? "answer_once" : "write_upload"));
      if (!active.length) continue;
      if (!fact) {
        writeUpload.push(item(lead, "write_upload"));
        continue;
      }
      const ids = new Set(active.map((m) => m.id));
      const live = liveLinks(ids);
      const waiting = new Set(live.map((link) => link.application_id));
      const unlocks = [...waiting].filter((applicationId) =>
        [...(openByApplication.get(applicationId) ?? [])].every((id) =>
          ids.has(id),
        ),
      ).length;
      const target = active.find((m) => m.profile_target)?.profile_target;
      const profileTarget = target
        ? ProfileAnswerTargetSchema.safeParse(target).data
        : undefined;
      const declared = active.find((m) => m.answer_scope)?.answer_scope as
        | NeedsYouAnswerScope
        | undefined;
      const head = active[0]!;
      answerOnce.push({
        key: `group:${head.id}`,
        taskIds: active.map((m) => m.id),
        lead: deps.toTask(head),
        unlocks,
        waiting: waiting.size,
        companies: rankCompanies(live),
        suggestedScope:
          declared ??
          (profileTarget ||
          head.fact_key ||
          deps.inputOf(head) !== "text" ||
          companies.length > 1
            ? "global"
            : "employer"),
        ...(profileTarget ? { profileTarget } : {}),
        closed: closedItem([...ids]),
        oldestOpenedAt: toIso(Math.min(...active.map((m) => m.opened_at))),
      });
    }
    answerOnce.sort(
      (a, b) =>
        b.unlocks - a.unlocks ||
        b.waiting - a.waiting ||
        a.taskIds[0]! - b.taskIds[0]!,
    );

    const pages = new Map<string, NeedsYouPageGroup>();
    for (const task of tasks) {
      if (open.has(task.id)) continue;
      const isQuestion = task.kind === "question" && task.source_id == null;
      const bucket: NeedsYouBucket = isQuestion ? "write_upload" : "on_page";
      const entry = item(task, bucket);
      if (task.parked_at) {
        parked.push(entry);
        continue;
      }
      if (isQuestion) {
        writeUpload.push(entry);
        continue;
      }
      let key: string;
      let label: string;
      if (task.source_id != null) {
        let host = task.source_url ?? "";
        try {
          host = new URL(host).hostname.replace(/^www\./u, "");
        } catch {
          /* Keep the stored text. */
        }
        key = `site:${host}`;
        label = host || (task.source_label ?? "Job site");
      } else {
        const company = entry.companies[0] ?? "";
        key = `employer:${normalizeEmployerKey(company) ?? company}`;
        label = company || "Other steps";
      }
      const group = pages.get(key) ?? { key, label, waiting: 0, items: [] };
      group.items.push(entry);
      pages.set(key, group);
    }
    for (const group of pages.values())
      group.waiting = new Set(
        liveLinks(group.items.map((entry) => entry.task.id)).map(
          (link) => link.application_id,
        ),
      ).size;
    const onPage = [...pages.values()].sort(
      (a, b) =>
        b.waiting - a.waiting || a.items[0]!.task.id - b.items[0]!.task.id,
    );
    writeUpload.sort((a, b) => b.waiting - a.waiting || a.task.id - b.task.id);
    parked.sort((a, b) => a.task.id - b.task.id);
    return NEEDS_YOU_TRIAGE_COMMANDS.needs_you_triage.output.parse({
      answerOnce,
      onPage,
      writeUpload,
      parked,
      total: tasks.length,
    });
  }

  type Journal = ReturnType<typeof journal.begin>;
  /** The items, their waiting applications, links and drafts, before a change. */
  function captureTasks(entry: Journal, ids: readonly number[]) {
    if (!ids.length) return;
    const list = JSON.stringify([...new Set(ids)]);
    entry.captureWhere("needs_you", "id IN (SELECT value FROM json_each(?))", [
      list,
    ]);
    entry.captureWhere(
      "needs_you_drafts",
      "task_id IN (SELECT value FROM json_each(?))",
      [list],
    );
    entry.captureWhere(
      "applications",
      "id IN (SELECT application_id FROM application_needs_you WHERE task_id IN (SELECT value FROM json_each(?)))",
      [list],
    );
  }
  function captureAnswers(entry: Journal, key: string, country: string) {
    entry.captureWhere("form_answers", "answer_key = ? AND country = ?", [
      key,
      country,
    ]);
  }

  /** Writes the answer to the typed Profile field, or adds it as a standing fact. */
  function saveToProfile(
    entry: Journal,
    lead: Task,
    answer: string,
    target: ProfileAnswerTarget | undefined,
  ) {
    entry.capture("profile", { id: 1 });
    const profile = createProfileStore(store);
    const kind = target ? PROFILE_ANSWER_TARGETS[target].value : "list";
    if (target && kind !== "list") {
      let value: string | number | boolean;
      if (kind === "boolean") {
        if (answer !== "Yes" && answer !== "No")
          throw new Error(
            `${PROFILE_ANSWER_TARGETS[target].label} takes Yes or No.`,
          );
        value = answer === "Yes";
      } else if (kind === "number") {
        value = Number(answer);
        if (!Number.isInteger(value) || value < 0)
          throw new Error(
            `${PROFILE_ANSWER_TARGETS[target].label} takes a whole number.`,
          );
      } else value = answer;
      profile.patch({ fields: { [target]: value } as ProfileFields });
      return;
    }
    entry.captureWhere(
      "profile_items",
      "scope = 'profile' AND owner = '1' AND field = ?",
      [STANDING_FACTS],
    );
    const question = cleanFormQuestionPrompt(lead.prompt) || lead.prompt;
    let shown = answer;
    if (deps.inputOf(lead) === "multi_choice")
      try {
        shown = (JSON.parse(answer) as string[]).join(", ");
      } catch {
        /* Stored as given. */
      }
    const fact = `${question}: ${shown}`;
    const facts = profile.read().applicationFacts?.standingFacts ?? [];
    // One line per question: a newer answer replaces the older one.
    profile.patch({
      lists: {
        [STANDING_FACTS]: [
          ...facts.filter((line) => !line.startsWith(`${question}: `)),
          fact,
        ],
      },
    });
  }

  /** Open questions the model linked to the same fact as any of `ids`. */
  function linkedQuestions(ids: readonly number[]): Task[] {
    return sql(`WITH chosen AS (SELECT t.* FROM needs_you t
        WHERE t.id IN (SELECT value FROM json_each(?)))
      SELECT t.* FROM needs_you t
      WHERE t.kind = 'question' AND t.resolved_at IS NULL
        AND t.id NOT IN (SELECT id FROM chosen)
        AND NOT EXISTS (SELECT 1 FROM needs_you_drafts d WHERE d.task_id = t.id)
        AND (
          EXISTS (SELECT 1 FROM chosen c WHERE c.fact_key IS NOT NULL
            AND c.fact_key = t.fact_key AND c.country = t.country)
          OR EXISTS (SELECT 1 FROM chosen c WHERE c.profile_target IS NOT NULL
            AND c.profile_target = t.profile_target AND c.country = t.country)
          OR t.same_as_task_id IN (SELECT id FROM chosen)
          OR t.id IN (SELECT same_as_task_id FROM chosen)
        ) ORDER BY t.id`).all(JSON.stringify(ids)) as Task[];
  }

  function answerGroup(
    input: NeedsYouTriageCommandInput<"answer_needs_you_group">,
  ): NeedsYouTriageCommandOutput<"answer_needs_you_group"> {
    const value =
      NEEDS_YOU_TRIAGE_COMMANDS.answer_needs_you_group.input.parse(input);
    return store.transaction(() => {
      const chosen = value.taskIds
        .map((id) => deps.get(id))
        .filter(
          (task): task is Task =>
            !!task && task.kind === "question" && task.resolved_at === null,
        );
      const lead = chosen[0];
      if (!lead)
        throw new Error("These questions were already answered or closed.");
      // Refuses an answer that does not fit the question shown.
      const answer = deps.validateAnswer(lead, value.answer);
      const entry = journal.begin();
      const leftOpen: number[] = [];
      let resolved = 0;
      let queued = 0;
      let savedToProfile = false;

      if (value.answerScope === "employer") {
        captureTasks(
          entry,
          chosen.map((task) => task.id),
        );
        for (const task of chosen)
          captureAnswers(entry, task.answer_key, task.country);
        for (const task of chosen) {
          let fitted: string;
          try {
            fitted = deps.validateAnswer(task, answer);
          } catch {
            leftOpen.push(task.id);
            continue;
          }
          const outcome = deps.answerOne({
            id: task.id,
            answer: fitted,
            // A file or a form's own button belongs to one application.
            remember:
              task.input !== "file" && !perApplicationPrompt(task.prompt),
          });
          if (outcome.resolved) resolved++;
          queued += outcome.queued;
        }
        return { ...result(), undoId: entry.finish("answer") };
      }

      const all = [...chosen, ...linkedQuestions(chosen.map((t) => t.id))];
      captureTasks(
        entry,
        all.map((task) => task.id),
      );
      const fitted = new Map<number, string>();
      for (const task of all)
        try {
          fitted.set(task.id, deps.validateAnswer(task, answer));
        } catch {
          leftOpen.push(task.id);
        }
      // One answer for every site: saved under each key the forms used,
      // replacing any copy kept to one site.
      const keys = new Map<string, Task>();
      for (const task of all)
        if (fitted.has(task.id) && task.input !== "file")
          keys.set(JSON.stringify([task.answer_key, task.country]), task);
      for (const task of keys.values()) {
        captureAnswers(entry, task.answer_key, task.country);
        sql(
          "DELETE FROM form_answers WHERE answer_key = ? AND country = ? AND site_origin <> ''",
        ).run(task.answer_key, task.country);
        const eligibility = deps.toTask(task).askReason?.eligibilityContext;
        deps.writeAnswer({
          key: task.answer_key,
          scope: { country: task.country, siteOrigin: "" },
          prompt: task.prompt,
          input: deps.inputOf(task) as NeedsYouTask["input"],
          options: JSON.parse(task.options_json) as string[],
          answer: fitted.get(task.id)!,
          ...(eligibility
            ? {
                kind: eligibility.kind,
                proofEntryIds: [`eligibility:${eligibility.fingerprint}`],
              }
            : {}),
        });
      }
      const target =
        value.profileTarget ??
        ProfileAnswerTargetSchema.safeParse(
          all.find((task) => task.profile_target)?.profile_target,
        ).data;
      saveToProfile(entry, lead, answer, target);
      savedToProfile = true;
      for (const task of all) {
        const text = fitted.get(task.id);
        if (text === undefined || deps.get(task.id)?.resolved_at !== null)
          continue;
        queued += deps.resolve(task, text);
        resolved++;
      }
      // Every other paused form reads the new fact on its next check.
      deps.bumpFactsRevision();
      deps.savedAnswersChanged();
      deps.changed();
      return { ...result(), undoId: entry.finish("answer") };

      function result() {
        return { resolved, queued, leftOpen, savedToProfile };
      }
    });
  }

  function skip(
    input: NeedsYouTriageCommandInput<"skip_needs_you">,
  ): NeedsYouTriageCommandOutput<"skip_needs_you"> {
    const { taskIds } =
      NEEDS_YOU_TRIAGE_COMMANDS.skip_needs_you.input.parse(input);
    return store.transaction(() => {
      const ids = JSON.stringify(taskIds);
      const applications =
        sql(`SELECT DISTINCT a.id, a.state, j.company FROM application_needs_you n
        JOIN applications a ON a.id = n.application_id AND a.attempt = n.attempt
        JOIN jobs j ON j.id = a.job_id
        WHERE n.task_id IN (SELECT value FROM json_each(?)) AND a.submitted_at IS NULL
          AND a.state IN ('queued', 'running', 'submitting', 'needs_you', 'failed')`).all(
          ids,
        ) as Array<{ id: number; state: string; company: string }>;
      const skippable = applications.filter(
        (a) => !["running", "submitting"].includes(a.state),
      );
      const appIds = JSON.stringify(skippable.map((a) => a.id));
      const affected = (
        sql(`SELECT DISTINCT task_id AS id FROM application_needs_you
          WHERE application_id IN (SELECT value FROM json_each(?))
          UNION SELECT value FROM json_each(?)`).all(appIds, ids) as {
          id: number;
        }[]
      ).map((row) => row.id);
      const openBefore = (
        sql(
          "SELECT count(*) AS n FROM needs_you WHERE id IN (SELECT value FROM json_each(?)) AND resolved_at IS NULL",
        ).get(JSON.stringify(affected)) as { n: number }
      ).n;
      const entry = journal.begin();
      captureTasks(entry, affected);
      entry.captureWhere(
        "application_needs_you",
        "application_id IN (SELECT value FROM json_each(?))",
        [appIds],
      );
      const now = Date.now();
      for (const application of skippable) {
        sql(`UPDATE applications SET state = 'stopped', disposition = 'skipped', error = ?,
          updated_at = ?, answer_recheck_at = NULL WHERE id = ?`).run(
          SKIPPED_IN_NEEDS_YOU,
          now,
          application.id,
        );
        sql("DELETE FROM application_needs_you WHERE application_id = ?").run(
          application.id,
        );
      }
      // An item nothing else waits on closes (the link triggers close most);
      // a job site's sign-in stays.
      sql(`UPDATE needs_you SET resolved_at = ? WHERE id IN (SELECT value FROM json_each(?))
        AND resolved_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM application_needs_you n JOIN applications a ON a.id = n.application_id
          WHERE n.task_id = needs_you.id AND n.attempt = a.attempt
            AND a.state IN ('queued', 'running', 'submitting', 'needs_you', 'failed'))
        AND NOT EXISTS (SELECT 1 FROM source_needs_you s WHERE s.task_id = needs_you.id)`).run(
        now,
        JSON.stringify(affected),
      );
      sql(`DELETE FROM needs_you_drafts WHERE task_id IN (SELECT value FROM json_each(?))
        AND EXISTS (SELECT 1 FROM needs_you t WHERE t.id = task_id AND t.resolved_at IS NOT NULL)`).run(
        JSON.stringify(affected),
      );
      const openAfter = (
        sql(
          "SELECT count(*) AS n FROM needs_you WHERE id IN (SELECT value FROM json_each(?)) AND resolved_at IS NULL",
        ).get(JSON.stringify(affected)) as { n: number }
      ).n;
      for (const company of new Set(skippable.map((a) => a.company)))
        invalidateEmployerFits(store, company);
      deps.changed();
      return {
        skipped: skippable.length,
        closedItems: openBefore - openAfter,
        running: applications.length - skippable.length,
        undoId: entry.finish("skip"),
      };
    });
  }

  function park(
    input: NeedsYouTriageCommandInput<"park_needs_you">,
  ): NeedsYouTriageCommandOutput<"park_needs_you"> {
    const { taskIds, parked } =
      NEEDS_YOU_TRIAGE_COMMANDS.park_needs_you.input.parse(input);
    return store.transaction(() => {
      const entry = journal.begin();
      entry.captureWhere(
        "needs_you",
        "id IN (SELECT value FROM json_each(?))",
        [JSON.stringify(taskIds)],
      );
      const result = sql(
        `UPDATE needs_you SET parked_at = ? WHERE id IN (SELECT value FROM json_each(?))
         AND resolved_at IS NULL AND parked_at IS ${parked ? "" : "NOT "}NULL`,
      ).run(parked ? Date.now() : null, JSON.stringify(taskIds));
      if (result.changes) deps.changed();
      return {
        changed: Number(result.changes),
        undoId: entry.finish(parked ? "park" : "unpark"),
      };
    });
  }

  function archiveClosed(
    input: NeedsYouTriageCommandInput<"archive_closed_needs_you">,
  ): NeedsYouTriageCommandOutput<"archive_closed_needs_you"> {
    const value =
      NEEDS_YOU_TRIAGE_COMMANDS.archive_closed_needs_you.input.parse(input);
    return store.transaction(() => {
      const { answerOnce, onPage, writeUpload, parked } = triage();
      const closed = new Set<number>();
      for (const group of answerOnce)
        if (group.closed) for (const id of group.taskIds) closed.add(id);
      for (const entry of [
        ...onPage.flatMap((group) => group.items),
        ...writeUpload,
        ...parked,
      ])
        if (entry.closed) closed.add(entry.task.id);
      const chosen = value.taskIds
        ? value.taskIds.filter((id) => closed.has(id))
        : [...closed];
      if (!chosen.length) return { archived: 0, undoId: null };
      const entry = journal.begin();
      captureTasks(entry, chosen);
      // Closed postings do not continue: the items close without queueing.
      const result =
        sql(`UPDATE needs_you SET resolved_at = ? WHERE id IN (SELECT value FROM json_each(?))
        AND resolved_at IS NULL`).run(Date.now(), JSON.stringify(chosen));
      sql(
        "DELETE FROM needs_you_drafts WHERE task_id IN (SELECT value FROM json_each(?))",
      ).run(JSON.stringify(chosen));
      deps.changed();
      return {
        archived: Number(result.changes),
        undoId: entry.finish("archive"),
      };
    });
  }

  function promoteAnswers(
    input: NeedsYouTriageCommandInput<"promote_form_answers">,
  ): NeedsYouTriageCommandOutput<"promote_form_answers"> {
    const { ids } =
      NEEDS_YOU_TRIAGE_COMMANDS.promote_form_answers.input.parse(input);
    return store.transaction(() => {
      const rows = sql(
        "SELECT id, answer_key, country, site_origin FROM form_answers WHERE id IN (SELECT value FROM json_each(?)) AND site_origin <> '' ORDER BY updated_at, id",
      ).all(JSON.stringify(ids)) as Array<{
        id: number;
        answer_key: string;
        country: string;
        site_origin: string;
      }>;
      if (!rows.length) return { promoted: 0, queued: 0, undoId: null };
      const entry = journal.begin();
      for (const row of rows)
        captureAnswers(entry, row.answer_key, row.country);
      const waiting = sql(`SELECT t.* FROM needs_you t JOIN json_each(?) k
          ON json_extract(k.value, '$[0]') = t.answer_key AND json_extract(k.value, '$[1]') = t.country
        WHERE t.kind = 'question' AND t.resolved_at IS NULL
          AND (t.reuse_prompt = 1 OR t.ask_reason_json IS NULL)
          AND NOT EXISTS (SELECT 1 FROM needs_you_drafts d WHERE d.task_id = t.id)`).all(
        JSON.stringify(rows.map((row) => [row.answer_key, row.country])),
      ) as Task[];
      captureTasks(
        entry,
        waiting.map((task) => task.id),
      );
      const now = Date.now();
      for (const row of rows) {
        const global = sql(
          "SELECT id FROM form_answers WHERE answer_key = ? AND country = ? AND site_origin = ''",
        ).get(row.answer_key, row.country) as { id: number } | undefined;
        if (global) {
          // The newest site answer becomes the one for every site.
          sql(`UPDATE form_answers SET (prompt, prompt_key, answer, input, options_json, kind, label,
              role_families_json, proof_entry_ids_json, needs_confirmation, option_fallback_json, updated_at) =
            (SELECT prompt, prompt_key, answer, input, options_json, kind, label,
              role_families_json, proof_entry_ids_json, needs_confirmation, option_fallback_json, ?
             FROM form_answers WHERE id = ?) WHERE id = ?`).run(
            now,
            row.id,
            global.id,
          );
          sql("DELETE FROM form_answers WHERE id = ?").run(row.id);
        } else
          sql(
            "UPDATE form_answers SET site_origin = '', updated_at = ? WHERE id = ?",
          ).run(now, row.id);
      }
      let queued = 0;
      for (const task of waiting) {
        const saved = sql(
          "SELECT answer FROM form_answers WHERE answer_key = ? AND country = ? AND site_origin = '' AND needs_confirmation = 0",
        ).get(task.answer_key, task.country) as { answer: string } | undefined;
        if (!saved) continue;
        try {
          queued += deps.resolve(task, deps.validateAnswer(task, saved.answer));
        } catch {
          /* Another site's options: the form's next check decides. */
        }
      }
      deps.bumpFactsRevision();
      deps.savedAnswersChanged();
      deps.changed();
      return { promoted: rows.length, queued, undoId: entry.finish("promote") };
    });
  }

  function undo(
    input: NeedsYouTriageCommandInput<"undo_needs_you_bulk">,
  ): NeedsYouTriageCommandOutput<"undo_needs_you_bulk"> {
    const { undoId } =
      NEEDS_YOU_TRIAGE_COMMANDS.undo_needs_you_bulk.input.parse(input);
    return store.transaction(() => {
      const { changed, skipped, tables } = journal.undo(undoId);
      if (tables.has("form_answers")) {
        deps.savedAnswersChanged();
        deps.bumpFactsRevision();
      }
      if (tables.has("profile") || tables.has("profile_items"))
        store.notify({ cause: "profile", stages: [], ids: [], searchId: null });
      if (changed) deps.changed();
      return { changed, skipped };
    });
  }

  return {
    triage,
    answerGroup,
    skip,
    park,
    archiveClosed,
    promoteAnswers,
    undo,
  };
}
