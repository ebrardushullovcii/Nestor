import type {
  PreparedFormAttachment,
  PreparedFormSnapshot,
} from "@nestor/contracts";

export type { PreparedFormSnapshot } from "@nestor/contracts";

/**
 * Every file in the snapshot must resolve to exactly one resume or asset
 * record with the same name and bytes, or a restart could not refill it.
 */
export function describePreparedFormAttachments(
  snapshot: PreparedFormSnapshot,
  available: readonly PreparedFormAttachment[],
): PreparedFormAttachment[] | null {
  const descriptors: PreparedFormAttachment[] = [];
  for (const file of snapshot.fields.flatMap((field) => field.files)) {
    const matches = available.filter(
      (candidate) =>
        candidate.name === file.name &&
        candidate.sha256.toLowerCase() === file.sha256.toLowerCase(),
    );
    if (matches.length !== 1) return null;
    const matched = matches[0]!;
    if (
      !descriptors.some(
        (candidate) =>
          candidate.name === matched.name &&
          candidate.sha256.toLowerCase() === matched.sha256.toLowerCase(),
      )
    )
      descriptors.push(matched);
  }
  return descriptors;
}
