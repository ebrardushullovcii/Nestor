import { useState } from "react";

import type { JobSite, UpdateJobSiteInput } from "@nestor/contracts";

export function useSiteSettingsDraft(site: JobSite) {
  const [draft, setDraft] = useState<
    Partial<Pick<JobSite, "label" | "url" | "customInstructions">>
  >({});
  const [error, setError] = useState<string | null>(null);
  const update = async (patch: Omit<UpdateJobSiteInput, "id">) => {
    try {
      await window.nestor.jobs.run("update_site", { id: site.id, ...patch });
      setError(null);
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : "Could not save this site.",
      );
      throw reason;
    }
  };
  const saveDraft = async () => {
    if (Object.keys(draft).length === 0) return;
    const patch = { ...draft };
    try {
      await update(patch);
      setDraft((current) => {
        const next = { ...current };
        if (current.label === patch.label) delete next.label;
        if (current.url === patch.url) delete next.url;
        if (current.customInstructions === patch.customInstructions)
          delete next.customInstructions;
        return next;
      });
    } catch {
      /* The field and its error stay visible for correction. */
    }
  };

  return { draft, setDraft, update, saveDraft, error, setError };
}
