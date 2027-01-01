import {
  screeningInstructions,
  encodeScreeningEvidence,
} from "../listing-screening";
import { z } from "zod";
import { mapConcurrent, batches, ask } from "../model/ask-model";
import type { TitleScreen } from "./title-screen";
import { seenCard, publishRelated } from "./title-screen";

const screenVerdictRow = z.object({
  index: z.number().int().nonnegative(),
  verdict: z.unknown(),
});

function screenVerdicts(raw: unknown, titleCount: number) {
  const object = (value: unknown): value is Record<string, unknown> =>
    value !== null && typeof value === "object" && !Array.isArray(value);
  const isIndex = (key: string) => /^(?:0|[1-9]\d*)$/u.test(key);
  // Retain support for recordings and JSON replies using the old index map.
  const candidate = object(raw)
    ? (raw.keep ??
      (Object.keys(raw).every(isIndex)
        ? raw
        : Object.keys(raw).length === 1
          ? Object.values(raw)[0]
          : null))
    : null;
  if (Array.isArray(candidate)) {
    const verdicts = new Map<number, unknown>();
    for (const entry of candidate) {
      const row = screenVerdictRow.safeParse(entry);
      if (!row.success || row.data.index >= titleCount) continue;
      const { index, verdict } = row.data;
      verdicts.set(index, verdicts.has(index) ? undefined : verdict);
    }
    return verdicts;
  }
  if (
    object(candidate) &&
    Object.keys(candidate).every(
      (key) => isIndex(key) && Number(key) < titleCount,
    )
  )
    return new Map(
      Object.entries(candidate).map(([index, verdict]) => [
        Number(index),
        verdict,
      ]),
    );
  throw new z.ZodError([
    {
      code: "custom",
      path: ["keep"],
      message: "Role screen returned no unambiguous title-index map.",
    },
  ]);
}

export async function judge(
  screen: TitleScreen,
  titles: string[],
  stage: "card" | "duties",
  repair = true,
): Promise<void> {
  let remaining = titles;
  const rejected: string[] = [];
  const choices = stage === "card" ? [0, 1, 2] : [0, 1];
  try {
    const raw = await ask(screen.input, {
      instruction: `${screeningInstructions(screen.hasWorkPlaces)} Each titles row is [index, title, cardEvidence, fullListingDutyEvidence]. Evidence fields are arrays of ids into evidenceBlocks: reconstruct each field by joining those exact block strings with a newline, preserving order and repeats. Null means not supplied. Published vacancy duties are identified separately from additional visible page evidence; site navigation and a read failure are not job duties. Preserve the two-stage screening gate: first judge only the title and card evidence. A broader profession that can contain the requested specialty stays ambiguous unless the card explicitly identifies incompatible work. Missing specialty keywords, generic duties, or rank do not prove a different profession. Never infer pure management from rank alone when the advertised duties are unknown. Keep a requested, substantially overlapping or genuinely ambiguous card${screen.hasWorkPlaces ? " (unless its card text explicitly names an unreachable place or work-eligibility restriction under goals.workPlaces)" : ""} even if its full listing would receive a low fit score. Full listing duties can rescue a card that otherwise looks clearly unrelated; they cannot revoke a keep from the card gate. Return 0 only when the card is clearly a different profession${screen.hasWorkPlaces ? " or explicitly restricted to an unreachable location/eligibility scope" : ""} and the full duties, when supplied, do not rescue it. Fit is judged separately after saving. ${
        stage === "card"
          ? `In this card stage you may also return 2 for a title whose card looks like a different profession but is too thin to be sure and has no full duties supplied: Nestor then supplies its full listing (from cached feed text when already in hand, or by reading the page) and asks you again with those duties. Return 0 when the card already shows a clearly different profession${screen.hasWorkPlaces ? " or an explicitly unreachable place (never return 2 solely to check an unclear location — return 1 and let full reading and Fit judge unclear locations)" : ""}.`
          : "These are the titles you asked to check. fullListingDutyEvidence now holds their full listings, or why a read did not finish. Return 1 when the duties rescue the title and 0 when they confirm a different profession."
      }`,
      data: {
        goals: screen.wireGoals,
        ...encodeScreeningEvidence(
          titles.map((key, index) => [
            index,
            key.split("\n")[0] ?? "",
            screen.cardEvidence.get(key) || undefined,
            screen.evidence.get(key) === screen.cardEvidence.get(key)
              ? undefined
              : screen.evidence.get(key),
          ]),
        ),
      },
      schema: z.unknown(),

      reasoningTask: "listing_screen",
      jsonSchema: {
        name: "role_screen",
        schema: {
          type: "object",
          additionalProperties: false,
          required: ["keep"],
          properties: {
            keep: {
              type: "array",
              items: {
                type: "object",
                additionalProperties: false,
                required: ["index", "verdict"],
                properties: {
                  index: { type: "integer" },
                  verdict: { type: "integer", enum: choices },
                },
              },
            },
          },
        },
      },
      leadText: JSON.stringify({ goals: screen.wireGoals }).slice(0, -1),
    });
    const verdicts = screenVerdicts(raw, titles.length);
    remaining = [];
    for (const [index, key] of titles.entries()) {
      const keep = verdicts.get(index);
      if (keep === 2 && stage === "card") {
        screen.readRequests.add(key);
        screen.failedTitles.delete(key);
        continue;
      }
      if (keep !== 0 && keep !== 1) {
        remaining.push(key);
        continue;
      }
      screen.decisions.set(key, keep === 1);
      screen.failedTitles.delete(key);
      if (keep === 0) {
        screen.unrelated.add(key);
        screen.positive.delete(key);
        rejected.push(key);
      } else {
        screen.unrelated.delete(key);
        screen.positive.add(key);
      }
    }
  } catch (error) {
    screen.input.signal?.throwIfAborted();
    if (!(error instanceof SyntaxError || error instanceof z.ZodError)) {
      const reason = error instanceof Error ? error.message : String(error);
      for (const key of remaining) screen.failedTitles.set(key, reason);
      return;
    }
  }
  // A verdict is final once given; a restart must not ask for it again.
  const decided = rejected.flatMap((key) =>
    screen.groups
      .get(key)!
      .filter((card) => !screen.gone.has(card.url))
      .map((card) => seenCard(screen, card, "unrelated")),
  );
  if (decided.length) await screen.input.onSeen?.(decided);
  await publishRelated(screen);
  if (repair && remaining.length) {
    await mapConcurrent(batches(remaining, 20), 2, (batch) =>
      judge(screen, batch, stage, false),
    );
  } else {
    for (const key of remaining)
      screen.failedTitles.set(
        key,
        "Role screening did not return a usable decision. Try this site again to continue.",
      );
  }
}
