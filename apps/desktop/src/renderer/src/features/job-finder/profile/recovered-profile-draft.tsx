import { useEffect, useState } from "react";
import type { ProfileEditsDraft } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import {
  getDraftRecordEdits,
  buildRecoveredProfilePatch,
} from "./recovered-profile-patch";
import { RecoveredProfileChanges } from "./recovered-profile-changes";

/** A conflict never applies itself. The person can inspect and recover the kept changes. */
export function RecoveredProfileDraft({
  onRestored,
}: {
  onRestored: () => Promise<void>;
}) {
  const [draft, setDraft] = useState<ProfileEditsDraft | null>(null),
    [error, setError] = useState<string | null>(null),
    [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    void window.nestor.jobs
      .run("get_profile_draft", {})
      .then((row) => {
        if (live) setDraft(row);
      })
      .catch((reason: unknown) => {
        if (live)
          setError(
            reason instanceof Error
              ? reason.message
              : "Could not load kept edits.",
          );
      });
    return () => {
      live = false;
    };
  }, []);
  if (!draft) return error ? <p role="alert">{error}</p> : null;
  const edits = draft.edits;
  const recordEdits = getDraftRecordEdits(edits);
  async function recover() {
    if (!draft) return;
    setBusy(true);
    setError(null);
    try {
      const patch = await buildRecoveredProfilePatch(draft, recordEdits);
      await window.nestor.jobs.run("commit_profile_edits", patch);
      setDraft(null);
      await onRestored();
    } catch (reason: unknown) {
      setError(
        reason instanceof Error
          ? reason.message
          : "Could not restore your edits.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <aside
      className="mb-4 rounded-lg border p-4"
      aria-label="Recovered profile edits"
    >
      <p>
        Your unsaved edits were kept. Review them before replacing the current
        saved values.
      </p>
      <RecoveredProfileChanges edits={edits} recordEdits={recordEdits} />
      {error ? <p role="alert">{error}</p> : null}
      <Button disabled={busy} onClick={() => void recover()}>
        Restore my edits
      </Button>
      <Button
        variant="ghost"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          void window.nestor.jobs
            .run("clear_profile_draft", { id: draft.id })
            .then(() => setDraft(null))
            .catch((reason: unknown) =>
              setError(
                reason instanceof Error
                  ? reason.message
                  : "Could not discard kept edits.",
              ),
            )
            .finally(() => setBusy(false));
        }}
      >
        Discard kept edits
      </Button>
    </aside>
  );
}
