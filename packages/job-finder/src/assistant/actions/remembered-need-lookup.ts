import { type NeedsYouTask, reusableAnswerCountry } from "@nestor/contracts";
import type { AssistantHostPorts } from "../turns/tool-contracts";

interface SavedAnswerBaseline {
  id: number;
  updatedAt: string;
  answer: string;
}

export interface LinkedNeedSnapshot {
  key: string;
  prompt: string;
  /** Effective reusable country from `reusableAnswerCountry(task)`, or null when non-reusable. */
  country: string | null;
  siteOrigin: string;
  answerScope?: NeedsYouTask["answerScope"] | undefined;
  factKey?: string | null | undefined;
  askedAt?: string | undefined;
  baseline?: ReadonlyMap<string, SavedAnswerBaseline | null> | undefined;
}

interface RememberedAnswerCandidate {
  key: string;
  country: string;
  siteOrigin: string;
  coordKey: string;
}

function rememberedAnswerCandidates(
  need: LinkedNeedSnapshot,
): RememberedAnswerCandidate[] {
  if (need.answerScope === "employer" || need.country === null) return [];
  const keys = need.factKey
    ? [`${need.key}#fact:${need.factKey}`, need.key]
    : [need.key];
  const siteOrigins = need.siteOrigin ? [need.siteOrigin, ""] : [""];
  const candidates: RememberedAnswerCandidate[] = [];
  for (const key of keys) {
    for (const siteOrigin of siteOrigins) {
      candidates.push({
        key,
        country: need.country,
        siteOrigin,
        coordKey: `${key}\0${need.country}\0${siteOrigin}`,
      });
    }
  }
  return candidates;
}

/**
 * Snapshot the Needs you question's exact scope/fact identity and any
 * pre-existing saved answers at those exact coordinates before the user
 * settles the question, so we never confuse an older unrelated answer with
 * one just remembered.
 */
export async function captureLinkedNeed(
  ports: Pick<AssistantHostPorts, "readCommand">,
  needId: number,
  askedAt: string,
): Promise<LinkedNeedSnapshot | null> {
  try {
    const details = await ports.readCommand("get_need", { id: needId });
    if (!details) return null;
    const { task } = details;
    const snapshot: LinkedNeedSnapshot = {
      key: task.key,
      prompt: task.prompt,
      country: reusableAnswerCountry(task),
      siteOrigin: task.scope.siteOrigin,
      answerScope: task.answerScope,
      factKey: task.factKey ?? null,
      askedAt,
      baseline: new Map(),
    };
    const candidates = rememberedAnswerCandidates(snapshot);
    if (candidates.length === 0) return snapshot;
    const baseline = new Map<string, SavedAnswerBaseline | null>();
    await Promise.all(
      candidates.map(async (candidate) => {
        const existing = await ports
          .readCommand("get_form_answer_by_key", {
            key: candidate.key,
            scope: {
              country: candidate.country,
              siteOrigin: candidate.siteOrigin,
            },
          })
          .catch(() => null);
        baseline.set(
          candidate.coordKey,
          existing && !existing.needsConfirmation
            ? {
                id: existing.id,
                updatedAt: existing.updatedAt,
                answer: existing.answer,
              }
            : null,
        );
      }),
    );
    return { ...snapshot, baseline };
  } catch {
    return null;
  }
}

/**
 * The saved answer for future forms that a settled question left behind,
 * when the person chose to remember it (Needs you's Remember, or a chat
 * answer). Matches exact key/fact identity, effective country, website
 * scope, and verifies the saved row was actually written/updated for this
 * settled question rather than being an unrelated pre-existing row.
 */
export async function rememberedAnswerFor(
  ports: Pick<AssistantHostPorts, "readCommand">,
  need: LinkedNeedSnapshot | null | undefined,
): Promise<string | null> {
  if (!need) return null;
  const candidates = rememberedAnswerCandidates(need);
  if (candidates.length === 0) return null;
  const askedAtMs = need.askedAt ? Date.parse(need.askedAt) : Number.NaN;
  let best: {
    priority: number;
    updatedAtMs: number;
    text: string;
  } | null = null;
  for (let priority = 0; priority < candidates.length; priority += 1) {
    const candidate = candidates[priority]!;
    let row;
    try {
      row = await ports.readCommand("get_form_answer_by_key", {
        key: candidate.key,
        scope: {
          country: candidate.country,
          siteOrigin: candidate.siteOrigin,
        },
      });
    } catch {
      continue;
    }
    if (!row || row.needsConfirmation) continue;
    if (
      row.scope.country !== candidate.country ||
      row.scope.siteOrigin !== candidate.siteOrigin
    ) {
      continue;
    }
    const updatedAtMs = Date.parse(row.updatedAt);
    if (!wasRememberedForNeed(need, candidate, row, { askedAtMs, updatedAtMs }))
      continue;
    const text = (row.preview || row.answer).slice(0, 300);
    if (!text) continue;
    if (ranksBeforeCurrentAnswer(best, updatedAtMs, priority)) {
      best = { priority, updatedAtMs, text };
    }
  }
  return best?.text ?? null;
}

function wasRememberedForNeed(
  need: LinkedNeedSnapshot,
  candidate: RememberedAnswerCandidate,
  row: SavedAnswerBaseline,
  { askedAtMs, updatedAtMs }: { askedAtMs: number; updatedAtMs: number },
) {
  if (need.baseline) {
    const prior = need.baseline.get(candidate.coordKey) ?? null;
    const changed =
      !prior ||
      prior.id !== row.id ||
      prior.updatedAt !== row.updatedAt ||
      prior.answer !== row.answer;
    return changed;
  } else if (
    Number.isFinite(askedAtMs) &&
    (!Number.isFinite(updatedAtMs) || updatedAtMs < askedAtMs)
  ) {
    return false;
  }
  return true;
}

function ranksBeforeCurrentAnswer(
  best: { updatedAtMs: number; priority: number } | null,
  updatedAtMs: number,
  priority: number,
) {
  return (
    !best ||
    (Number.isFinite(updatedAtMs) &&
      (!Number.isFinite(best.updatedAtMs) || updatedAtMs > best.updatedAtMs)) ||
    (updatedAtMs === best.updatedAtMs && priority < best.priority)
  );
}
