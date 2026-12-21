import { useMemo, useState } from "react";
import {
  formatDate,
  formatDateTime,
} from "@renderer/features/job-finder/lib/format-date";
import type { BadgeTone } from "@renderer/features/job-finder/lib/job-finder-types";
import type {
  EditableSourceInstructionArtifact,
  JobSite,
  JobSiteYieldMetrics,
  SourceInstructionArtifact,
  UpdateJobSiteInput,
} from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { useToast } from "@renderer/components/ui/toast";
import { HintTip } from "@renderer/components/ui/tooltip";
import { useListDetailRegionId } from "@renderer/features/job-lists";
import { openUrlInJobFinderBrowser } from "../open-outside-links";
import { StatusBadge } from "../status-badge";
import { ProfileSiteAccountCard } from "./profile-site-account-card";
import { ProfileSiteYieldCard } from "./profile-site-yield-card";
import {
  DiscoveryTargetFormFields,
  DiscoveryTargetInstructions,
} from "./profile-discovery-target-row-sections";
import {
  buildLearnedInstructionIntelligenceSummaries,
  buildLearnedInstructionSections,
  normalizeEditableInstructionInput,
  updateArtifactInstructionSection,
  type LearnedInstructionField,
  type LearnedInstructionSection,
} from "./profile-source-debug-instruction-utils";

export interface SiteDebugActions {
  isSourceDebugPending: (id: string) => boolean;
  isSourceInstructionPending: (id: string) => boolean;
  onRunSourceDebug: (id: string) => void;
  onSaveSourceInstructionArtifact: (
    id: string,
    artifact: EditableSourceInstructionArtifact,
  ) => void;
  /**
   * Checks these sites one after another, as Check sites above the list
   * does (Profile's bulk site check, with its progress and Stop).
   */
  onCheckSites?: ((targets: readonly SiteCheckTarget[]) => void) | undefined;
  /** A bulk site check is running; another waits for it to finish. */
  isSiteCheckRunning?: boolean | undefined;
}

export interface SiteCheckTarget {
  id: string;
  label: string;
}

/**
 * Concise Site Check verification badge shared by the Job sites list row and
 * the above-the-fold detail header so verified sites stand out from unchecked
 * Healthy sites.
 *
 * A green "Verified" next to "Failed" read as a contradiction: the guidance
 * was verified once, but the site's latest search did not work. When the
 * site's health says it is failing, blocked or signed out, the badge only
 * says the guidance is saved, in a neutral tone, and the health line beside
 * it carries the problem.
 */
export function describeSiteVerification(
  site: Pick<JobSite, "instructionStatus" | "lastVerifiedAt"> &
    Partial<Pick<JobSite, "health">>,
): {
  listLabel: string;
  detailLabel: string;
  /** What the badge means, for its hover and focus hint. */
  hint: string;
  tone: BadgeTone;
} | null {
  const verifiedDate = site.lastVerifiedAt
    ? formatDate(site.lastVerifiedAt)
    : null;
  const healthNeedsAttention =
    site.health === "failed" ||
    site.health === "blocked" ||
    site.health === "needs_sign_in";
  switch (site.instructionStatus) {
    case "validated":
      if (healthNeedsAttention) {
        return {
          listLabel: verifiedDate
            ? `Guidance saved · ${verifiedDate}`
            : "Guidance saved",
          detailLabel: verifiedDate
            ? `Search guidance saved · ${verifiedDate}`
            : "Search guidance saved",
          hint: "Saved site-reading rules make future searches here faster and cheaper. The last search hit a problem, so check the site again once it works.",
          tone: "neutral",
        };
      }
      return {
        listLabel: verifiedDate ? `Verified · ${verifiedDate}` : "Verified",
        detailLabel: verifiedDate
          ? `Guidance ready · Verified ${verifiedDate}`
          : "Guidance ready · Verified",
        hint: `Saved site-reading rules${verifiedDate ? `, verified by a site check on ${verifiedDate}` : ""}. Future searches follow them, so they read this site faster and use less AI. The date is when they were last verified, not a fresh check: check the site again to verify them against the site as it is today. Sites counted as unchecked have no verified rules yet.`,
        tone: "positive",
      };
    case "draft":
      return {
        listLabel: "Draft guidance",
        detailLabel: "Draft guidance saved",
        hint: "Draft site-reading rules from a site check. Once verified, future searches follow them and run faster and cheaper.",
        tone: "active",
      };
    case "stale":
    case "unsupported":
      return {
        listLabel: "Needs review",
        detailLabel: "Guidance needs review",
        hint: "The saved site-reading rules no longer match this site. Check the site again to refresh them.",
        tone: "warning",
      };
    case "missing":
      return null;
  }
}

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
  const learnedInstructionSections = useMemo(
    () => buildLearnedInstructionSections(props.instructionArtifact),
    [props.instructionArtifact],
  );
  const learnedInstructionIntelligenceSummaries = useMemo(
    () =>
      buildLearnedInstructionIntelligenceSummaries(props.instructionArtifact),
    [props.instructionArtifact],
  );
  const [editingInstruction, setEditingInstruction] = useState<{
    field: LearnedInstructionField;
    normalizedKey: string;
  } | null>(null);
  const [editingInstructionValue, setEditingInstructionValue] = useState("");
  const [pendingInstructionAction, setPendingInstructionAction] = useState<{
    field: LearnedInstructionField;
    kind: "edit" | "remove";
    normalizedKey: string;
  } | null>(null);
  const isInstructionSavePending = props.isSourceInstructionPending(targetId);
  const isTargetSourceDebugPending = props.isSourceDebugPending(targetId);
  const saveInstructionArtifact = (
    artifact: EditableSourceInstructionArtifact,
  ) => props.onSaveSourceInstructionArtifact(targetId, artifact);
  const beginEditingInstruction = (
    section: LearnedInstructionSection,
    line: LearnedInstructionSection["lines"][number],
  ) => {
    setEditingInstruction({
      field: section.field,
      normalizedKey: line.normalizedKey,
    });
    setEditingInstructionValue(line.sourceText);
  };

  const cancelEditingInstruction = () => {
    setEditingInstruction(null);
    setEditingInstructionValue("");
  };

  const persistEditedInstruction = () => {
    if (!props.instructionArtifact || !editingInstruction) {
      return;
    }

    const nextValue = normalizeEditableInstructionInput(
      editingInstruction.field,
      editingInstructionValue,
    );
    if (!nextValue) {
      return;
    }

    saveInstructionArtifact(
      updateArtifactInstructionSection(
        props.instructionArtifact,
        editingInstruction.field,
        editingInstruction.normalizedKey,
        nextValue,
      ),
    );
    setPendingInstructionAction({
      field: editingInstruction.field,
      kind: "edit",
      normalizedKey: editingInstruction.normalizedKey,
    });
    cancelEditingInstruction();
  };

  const removeInstructionLine = (
    section: LearnedInstructionSection,
    line: LearnedInstructionSection["lines"][number],
  ) => {
    if (!props.instructionArtifact) {
      return;
    }

    saveInstructionArtifact(
      updateArtifactInstructionSection(
        props.instructionArtifact,
        section.field,
        line.normalizedKey,
        null,
      ),
    );
    setPendingInstructionAction({
      field: section.field,
      kind: "remove",
      normalizedKey: line.normalizedKey,
    });

    if (
      editingInstruction?.field === section.field &&
      editingInstruction.normalizedKey === line.normalizedKey
    ) {
      cancelEditingInstruction();
    }
  };

  const verification = describeSiteVerification(site);

  return (
    <section
      aria-label="Site details"
      className="surface-panel-shell flex min-h-0 min-w-0 flex-col overflow-hidden rounded-(--radius-panel) border border-(--surface-panel-border)"
      id={detailId}
    >
      <header className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2 border-b border-(--surface-panel-border) px-4 py-2.5">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
          <h2 className="min-w-0 break-words font-display text-lg font-semibold">
            {site.label}
          </h2>
          {/* The separator is its own spaced item, so a wrapped or long
              address never runs into it ("arbeitnow.com/· Last"). */}
          <p className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 text-xs text-foreground-muted">
            <span className="min-w-0 break-all text-sm text-foreground-soft">
              {site.url}
            </span>
            {site.lastSearchedAt ? (
              <>
                <span aria-hidden="true">·</span>
                <span className="whitespace-nowrap">
                  Last searched {formatDateTime(site.lastSearchedAt)}
                </span>
              </>
            ) : null}
          </p>
          {verification ? (
            <HintTip content={verification.hint}>
              <span className="inline-flex shrink-0">
                <StatusBadge className="shrink-0" tone={verification.tone}>
                  {verification.detailLabel}
                </StatusBadge>
              </span>
            </HintTip>
          ) : null}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => openUrlInJobFinderBrowser(site.url)}
          >
            Open site
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => props.onRunSourceDebug(targetId)}
            pending={isTargetSourceDebugPending}
          >
            Check site
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => {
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
            }}
          >
            Remove
          </Button>
        </div>
      </header>
      <div
        // Compact rhythm plus a bottom clearance: the last control in the
        // pane always scrolls fully clear of the panel's bottom border.
        className="@container/site-detail grid min-h-0 min-w-0 flex-1 grid-cols-[minmax(0,1fr)] content-start gap-4 overflow-y-auto px-4 pt-4 pb-6 scroll-pb-6"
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
        <div
          className="min-w-0"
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
        <DiscoveryTargetInstructions
          editingInstruction={editingInstruction}
          editingInstructionValue={editingInstructionValue}
          intelligenceSummaries={learnedInstructionIntelligenceSummaries}
          isEditingInstructionPending={
            isInstructionSavePending &&
            pendingInstructionAction?.kind === "edit" &&
            pendingInstructionAction.field === editingInstruction?.field &&
            pendingInstructionAction.normalizedKey ===
              editingInstruction?.normalizedKey
          }
          isInstructionEditPending={(section, line) =>
            isInstructionSavePending &&
            pendingInstructionAction?.kind === "edit" &&
            pendingInstructionAction.field === section.field &&
            pendingInstructionAction.normalizedKey === line.normalizedKey
          }
          isInstructionRemovePending={(section, line) =>
            isInstructionSavePending &&
            pendingInstructionAction?.kind === "remove" &&
            pendingInstructionAction.field === section.field &&
            pendingInstructionAction.normalizedKey === line.normalizedKey
          }
          isInstructionSavePending={isInstructionSavePending}
          instructionArtifact={props.instructionArtifact}
          onBeginEditingInstruction={beginEditingInstruction}
          onCancelEditingInstruction={cancelEditingInstruction}
          onChangeEditingInstructionValue={setEditingInstructionValue}
          onPersistEditedInstruction={persistEditedInstruction}
          onRemoveInstructionLine={removeInstructionLine}
          sections={learnedInstructionSections}
          targetId={targetId}
        />
      </div>
    </section>
  );
}
