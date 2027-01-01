import type { SourceInstructionArtifact } from "@nestor/contracts";

import { useToast } from "@renderer/components/ui/toast";
import { EmptyPane, ListDetailLayout } from "../lists";

import { AddSites } from "./leads/add-sites";

import { SourceLeadsButton } from "./leads/source-leads";

import {
  ProfileDiscoveryTargetRow,
  type SiteDebugActions,
} from "./details/profile-discovery-target-row";

import { ProfileSiteListPane } from "./site-list/profile-site-list-pane";
import { useProfileSiteList } from "./site-list/use-profile-site-list";
import { useProfileSiteSelection } from "./site-list/use-profile-site-selection";
import { useProfileSiteBulkActions } from "./site-list/use-profile-site-bulk-actions";

interface FindJobSitesPromptContext {
  targetRoles?: readonly string[] | undefined;
  locations?: readonly string[] | undefined;
  workModes?: readonly string[] | undefined;
  currentLocation?: string | null | undefined;
  headline?: string | null | undefined;
}
export function ProfileJobSourcesTab(
  props: SiteDebugActions & {
    accountEmail?: string | null;
    requestedFilter?: string | null;
    sourceInstructionArtifacts: readonly SourceInstructionArtifact[];
    assistantStarterContext?: FindJobSitesPromptContext | undefined;
  },
) {
  const { showToast } = useToast();

  const results = useProfileSiteList(props.requestedFilter);
  const selected = useProfileSiteSelection(results);
  const bulk = useProfileSiteBulkActions(
    results,
    selected,
    props.onCheckSites,
    showToast,
  );
  const { list } = results;
  const { site, detailError, setActiveId, yieldBySiteId } = selected;
  return (
    <section
      className="grid grid-cols-[minmax(0,1fr)] gap-2.5 pb-3"
      aria-label="Job sites"
    >
      <div className="relative flex min-w-0 flex-wrap items-start gap-2 [&>div:has(textarea)]:basis-full">
        <AddSites
          onAdded={(id) => {
            setActiveId(id);
          }}
        />
        <SourceLeadsButton />
      </div>
      {(list.error ?? detailError) ? (
        <p role="alert">{list.error ?? detailError}</p>
      ) : null}
      {/* At 1280×720, keep the split tall enough for 5+ list rows and the
          detail header + account card actions above the fold. The list
          scrolls on its own (no page bar), so the split takes that room
          and keeps S6 bottom breathing room inside the tab. */}
      <div className="split:h-[clamp(24rem,calc(100dvh-18.5rem),44rem)]">
        <ListDetailLayout
          detailId="profile-sites-list-detail"
          list={
            <ProfileSiteListPane
              results={results}
              selected={selected}
              bulk={bulk}
              debug={props}
            />
          }
          detail={
            site ? (
              <ProfileDiscoveryTargetRow
                key={site.id}
                {...props}
                target={site}
                yieldMetrics={yieldBySiteId[String(site.id)]}
                instructionArtifact={
                  props.sourceInstructionArtifacts.find(
                    (artifact) =>
                      artifact.id ===
                      (site.validatedInstructionId ?? site.draftInstructionId),
                  ) ?? null
                }
                onRemoved={() =>
                  setActiveId(
                    list.rows.find((row) => row.id !== site.id)?.id ?? null,
                  )
                }
              />
            ) : (
              <EmptyPane label="Site details">
                Pick a site to see it here.
              </EmptyPane>
            )
          }
        />
      </div>
    </section>
  );
}
