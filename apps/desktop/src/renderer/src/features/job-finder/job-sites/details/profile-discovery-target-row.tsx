import type {
  JobSite,
  JobSiteYieldMetrics,
  SourceInstructionArtifact,
} from "@nestor/contracts";

import { useToast } from "@renderer/components/ui/toast";

import { useListDetailRegionId } from "../../lists";

import { ProfileSiteAccountCard } from "../accounts/profile-site-account-card";
import { ProfileSiteYieldCard } from "./profile-site-yield-card";
import { DiscoveryTargetInstructions } from "./profile-discovery-target-row-sections";

import type { SiteDebugActions } from "./site-debug-actions";
export type { SiteDebugActions } from "./site-debug-actions";
import { SiteDetailHeader } from "./site-detail-header";
import { SiteSettingsFields } from "./site-settings-fields";
import { useSiteSettingsDraft } from "./use-site-settings-draft";
import { useSiteInstructionEditor } from "./use-site-instruction-editor";

export function ProfileDiscoveryTargetRow(
  props: SiteDebugActions & {
    target: JobSite;
    accountEmail?: string | null;
    yieldMetrics?: JobSiteYieldMetrics | undefined;
    instructionArtifact: SourceInstructionArtifact | null;
    onRemoved: () => void;
  },
) {
  const site = props.target,
    targetId = String(site.id);
  const detailId = useListDetailRegionId();
  const { showToast } = useToast();

  const editor = useSiteSettingsDraft(site);
  const { checking, instructions } = useSiteInstructionEditor(targetId, props);
  const { error, setError } = editor;

  function remove() {
    void window.nestor.jobs
      .run("remove_site", { id: site.id })
      .then(() => {
        props.onRemoved();
        showToast({
          title: "Site removed",
          description: "Its saved jobs stay in your list.",
          tone: "success",
        });
      })
      .catch((reason: unknown) =>
        setError(
          reason instanceof Error
            ? reason.message
            : "Could not remove this site.",
        ),
      );
  }

  return (
    <section
      aria-label="Site details"
      className="surface-panel-shell flex min-h-0 min-w-0 flex-col overflow-hidden rounded-(--radius-panel) border border-(--surface-panel-border)"
      id={detailId}
    >
      <SiteDetailHeader
        site={site}
        checking={checking}
        onCheck={() => props.onRunSourceDebug(targetId)}
        onRemove={remove}
      />
      <div
        // Compact rhythm plus a bottom clearance: the last control in the
        // pane always scrolls fully clear of the panel's bottom border. The
        // shadow marker adds one more gap to it.
        className="@container/site-detail grid min-h-0 min-w-0 flex-1 grid-cols-[minmax(0,1fr)] content-start gap-4 overflow-y-auto px-4 pt-4 pb-2 scroll-pb-6 scroll-edge-shadow [--scroll-edge-inset:0.5rem]"
      >
        {error ? (
          <p role="alert" className="text-sm text-(--warning-text)">
            {error}
          </p>
        ) : null}
        <ProfileSiteAccountCard
          key={`${site.id}:${site.url}`}
          site={site}
          accountEmail={props.accountEmail ?? null}
        />
        <ProfileSiteYieldCard
          metrics={props.yieldMetrics}
          siteLabel={site.label}
        />

        <SiteSettingsFields site={site} editor={editor} />
        <DiscoveryTargetInstructions {...instructions} />
      </div>
    </section>
  );
}
