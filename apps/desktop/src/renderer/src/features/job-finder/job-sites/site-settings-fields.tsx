import type { JobSite } from "@nestor/contracts";

import { DiscoveryTargetFormFields } from "./profile-discovery-target-row-sections";

import type { useSiteSettingsDraft } from "./use-site-settings-draft";

export function SiteSettingsFields({
  site,
  editor,
}: {
  site: JobSite;
  editor: ReturnType<typeof useSiteSettingsDraft>;
}) {
  const { draft, setDraft, saveDraft, update } = editor;
  return (
    <div
      className="min-w-0 border-t border-(--surface-panel-border) pt-4"
      onBlur={() => {
        void saveDraft();
      }}
    >
      <DiscoveryTargetFormFields
        customInstructions={
          draft.customInstructions ?? site.customInstructions ?? ""
        }
        labelValue={draft.label ?? site.label}
        instructionStatusSummary={
          site.instructionStatus === "missing"
            ? "No saved guidance yet"
            : site.instructionStatus === "validated"
              ? "Guidance ready"
              : site.instructionStatus === "draft"
                ? "Draft guidance saved"
                : "Guidance needs review"
        }
        instructionsId={`site-${site.id}-notes`}
        labelId={`site-${site.id}-label`}
        onCustomInstructionsChange={(event) =>
          setDraft((current) => ({
            ...current,
            customInstructions: event.target.value,
          }))
        }
        onLabelChange={(event) =>
          setDraft((current) => ({ ...current, label: event.target.value }))
        }
        onStartingUrlChange={(event) =>
          setDraft((current) => ({ ...current, url: event.target.value }))
        }
        startingUrl={draft.url ?? site.url}
        startingUrlId={`site-${site.id}-url`}
        targetEnabled={site.enabled}
        onToggleEnabled={(enabled) => {
          void update({ enabled }).catch(() => undefined);
        }}
      />
    </div>
  );
}
