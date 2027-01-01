import { z } from "zod";
import type { RoleScreenGoals } from "@nestor/contracts";
import {
  type ListingEngineModel,
  ask,
  canonicalizeStableValue,
} from "../model/ask-model";

const directorySelectionSchema = z.object({
  keep: z.array(z.number().int().nonnegative()),
});

/**
 * Ask the model which observed hub directories (such as category pages) can
 * hold postings matching the person's roles and goals. Fails open (returns null)
 * on malformed replies so legitimate directories are never silently lost.
 */
export async function selectRelevantDirectories(
  input: ListingEngineModel & {
    directories: readonly { url: string; label: string }[];
    goals: RoleScreenGoals;
  },
): Promise<string[] | null> {
  if (input.directories.length <= 1) {
    return input.directories.map((entry) => entry.url);
  }
  try {
    const answer = await ask(input, {
      instruction:
        'Choose which job-board directory or category pages could plausibly contain postings for the requested work. Return {"keep":[0,2]} with the zero-based indices of directories to read. Keep directories matching targetRoles, relatedRoles, request, or genuinely broad/ambiguous categories (such as All Jobs, Engineering, Technology, or General). Omit directories clearly limited to unrelated professions (such as Customer Support, Sales, Marketing, Finance, HR, or Design when seeking software engineering). If a directory is geographically restricted to a place clearly incompatible with goals.workPlaces, omit it; keep broad or unclear places. No explanations.',
      data: {
        goals: {
          targetRoles: input.goals.targetRoles,
          relatedRoles: input.goals.relatedRoles,
          strategy: input.goals.strategy,
          ...(input.goals.request ? { request: input.goals.request } : {}),
          ...(input.goals.workPlaces
            ? { workPlaces: canonicalizeStableValue(input.goals.workPlaces) }
            : {}),
        },
        directories: input.directories.map((entry, index) => ({
          index,
          label: entry.label,
          url: entry.url,
        })),
      },
      schema: directorySelectionSchema,

      reasoningTask: "listing_screen",
      jsonSchema: {
        name: "directory_select",
        schema: {
          type: "object",
          additionalProperties: false,
          required: ["keep"],
          properties: {
            keep: {
              type: "array",
              items: { type: "integer", minimum: 0 },
            },
          },
        },
      },
    });
    if (answer.keep.some((idx) => idx < 0 || idx >= input.directories.length)) {
      // Fail open on out-of-range indices so malformed replies cannot wipe out
      // valid directories.
      return null;
    }
    const chosen = [
      ...new Set(
        answer.keep.flatMap((idx) => {
          const entry = input.directories[idx];
          return entry ? [entry.url] : [];
        }),
      ),
    ];
    return chosen;
  } catch {
    input.signal?.throwIfAborted();
    return null;
  }
}
