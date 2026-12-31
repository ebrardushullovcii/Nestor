import { type NeedsYouBucket, type NeedsYouPageGroup } from "@nestor/contracts";
import { normalizeEmployerKey } from "./employer-needs-you";
import type { readTriage } from "./needs-you-triage-reads";
import type { buildTriageItems } from "./needs-you-triage-items";
import type { buildTriageAnswerCards } from "./needs-you-triage-answer-cards";
export function buildTriagePageGroups(context: {
  reads: Pick<ReturnType<typeof readTriage>, "tasks" | "liveLinks">;
  items: Pick<ReturnType<typeof buildTriageItems>, "item">;
  cards: Pick<
    ReturnType<typeof buildTriageAnswerCards>,
    "open" | "parked" | "writeUpload"
  >;
}) {
  const { reads, items, cards } = context;
  const { tasks, liveLinks } = reads;
  const { item } = items;
  const { open, parked, writeUpload } = cards;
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
  return onPage;
}
