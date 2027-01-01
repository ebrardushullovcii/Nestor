import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { PreparedApplicationSnapshot } from "../preparation/prepared-application-snapshot";

interface VerifiedResumeArtifactCheck {
  ok: boolean;
  sha256?: string;
  reason?: string;
}

/**
 * Verifies that the prepared résumé file recorded in the snapshot
 * still exists on disk with its exact SHA-256 hash so stale-tab replay never
 * needs to re-tailor or regenerate the resume.
 */
export async function verifyPreparedResumeArtifact(
  snapshot: PreparedApplicationSnapshot,
): Promise<VerifiedResumeArtifactCheck> {
  const expectedSha = snapshot.resumeArtifact.sha256.toLowerCase();
  if (!expectedSha) {
    return {
      ok: false,
      reason: "Prepared resume snapshot has no recorded SHA-256 hash.",
    };
  }
  try {
    const bytes = await readFile(snapshot.resumeArtifact.filePath);
    const actualSha = createHash("sha256").update(bytes).digest("hex");
    if (actualSha !== expectedSha) {
      return {
        ok: false,
        sha256: actualSha,
        reason: "Prepared resume bytes changed on disk.",
      };
    }
    return { ok: true, sha256: actualSha };
  } catch (error) {
    return {
      ok: false,
      reason:
        error instanceof Error
          ? error.message
          : "Prepared resume is unavailable on disk.",
    };
  }
}
