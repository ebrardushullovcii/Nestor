import type { AssistantMessagePart } from "@nestor/contracts";

/** Repeated reads of the same jobs share one list; the latest read supplies fit. */
export function consolidateJobLists(
  parts: readonly AssistantMessagePart[],
): AssistantMessagePart[] {
  const result: AssistantMessagePart[] = [];
  for (const part of parts) {
    if (part.type !== "records" || part.kind !== "jobs") {
      result.push(part);
      continue;
    }
    const ids = new Set(part.rows.map((row) => row.id));
    const previousIndex = result.findIndex(
      (candidate) =>
        candidate.type === "records" &&
        candidate.kind === "jobs" &&
        (candidate.rows.every((row) => ids.has(row.id)) ||
          part.rows.every((row) =>
            candidate.rows.some((saved) => saved.id === row.id),
          )),
    );
    const previous = result[previousIndex];
    if (previous?.type !== "records") {
      result.push({
        ...part,
        rows: [...new Map(part.rows.map((row) => [row.id, row])).values()],
      });
      continue;
    }
    const rows = new Map(previous.rows.map((row) => [row.id, row]));
    for (const row of part.rows) rows.set(row.id, row);
    const larger = part.rows.length >= previous.rows.length ? part : previous;
    result[previousIndex] = {
      ...larger,
      title: part.title ?? previous.title,
      rows: [...rows.values()],
    };
  }
  return result;
}

/** Repeated question parts for the same Needs you step or identical prompt+options render once. */
export function deduplicateQuestionParts(
  parts: readonly AssistantMessagePart[],
): AssistantMessagePart[] {
  const seen = new Set<string>();
  const result: AssistantMessagePart[] = [];
  for (const part of parts) {
    if (part.type !== "question") {
      result.push(part);
      continue;
    }
    const reqId = part.needsYouRequestId?.trim();
    const key = reqId
      ? `req:${reqId}`
      : `prompt:${part.prompt.replace(/\s+/gu, " ").trim().toLowerCase()}|${JSON.stringify(part.options)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(part);
  }
  return result;
}
